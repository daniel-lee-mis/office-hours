import { randomUUID } from 'node:crypto';
import { DAY, validateEvidencePdf } from './absence-domain.mjs';
import { fail } from './rules.mjs';

const lifetime = 15 * 60000;
const finishLease = 10 * 60000;
// Keep cleanup records beyond Drive's one-week upload-session lifetime.
const cleanupWindow = 8 * DAY;
const directKey = id => 'drive-direct:' + id;

export class DirectEvidenceUploads {
  constructor(store, domain, drive, scan) {
    this.store = store;
    this.domain = domain;
    this.drive = drive;
    this.scan = scan;
    this.db = store.db;
    this.reaping = false;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS absence_drive_uploads (
        id TEXT PRIMARY KEY, student TEXT NOT NULL, absence TEXT NOT NULL, version INTEGER NOT NULL,
        files TEXT NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL,
        cleanup_after INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS absence_drive_uploads_student ON absence_drive_uploads(student, created);
      CREATE INDEX IF NOT EXISTS absence_drive_uploads_cleanup ON absence_drive_uploads(state, cleanup_after, expires);
    `);
  }

  async start(userId, caseId, version, files, authorize) {
    const now = this.store.clock();
    const uploadId = randomUUID();
    const { inbox, folder } = this.drive.settings;
    await this.drive.checkFolder(inbox);
    await this.drive.checkFolder(folder);
    const ids = await this.drive.reserve(files.length);
    const reserved = files.map((file, index) => ({ ...file, driveId: ids[index] }));
    this.store.tx(() => {
      authorize();
      this.domain.checkSubmission(this.domain.owned(caseId, userId), version);
      if (this.db.prepare("SELECT 1 FROM absence_drive_uploads WHERE student=? AND state='finishing' AND expires>?").get(userId,now)) {
        fail(409, 'UPLOAD_BUSY', '이전 제출을 처리하고 있습니다.');
      }
      const count = this.db.prepare('SELECT count(*) AS total FROM absence_drive_uploads WHERE student=? AND created>?').get(userId, now-lifetime).total;
      const active = this.db.prepare("SELECT count(*) AS total FROM absence_drive_uploads WHERE state<>'discarded' AND expires>?").get(now).total;
      if (count >= 6 || active >= 40) fail(429, 'UPLOAD_BUSY', '서류 전송 요청이 많습니다. 잠시 후 다시 시도해 주세요.');
      this.db.prepare("UPDATE absence_drive_uploads SET state='discarded' WHERE student=? AND state IN ('starting','ready')").run(userId);
      this.db.prepare(`
        INSERT INTO absence_drive_uploads (id,student,absence,version,files,state,created,expires)
        VALUES (?,?,?,?,?,'starting',?,?)
      `).run(uploadId,userId,caseId,version,JSON.stringify(reserved),now,now+lifetime);
    });
    try {
      const uploadUrls = [];
      for (const file of reserved) uploadUrls.push(await this.drive.issue(file, uploadId));
      authorize();
      this.domain.checkSubmission(this.domain.owned(caseId, userId), version);
      const result = this.db.prepare("UPDATE absence_drive_uploads SET state='ready' WHERE id=? AND state='starting'").run(uploadId);
      if (!result.changes) fail(409, 'UPLOAD_BUSY', '다른 전송이 시작되었습니다. 새로고침해 주세요.');
      return { uploadId, uploadUrls };
    } catch (error) {
      this.discard(uploadId);
      throw error;
    }
  }

  batch(userId, caseId, id) {
    const batch = this.db.prepare('SELECT * FROM absence_drive_uploads WHERE id=? AND student=? AND absence=?')
      .get(typeof id === 'string' ? id : '', userId, caseId);
    if (!batch || batch.expires <= this.store.clock() || batch.state === 'discarded') {
      fail(404, 'UPLOAD_NOT_FOUND', '파일 전송이 만료되었습니다. PDF를 다시 선택해 주세요.');
    }
    if (batch.state !== 'ready') fail(409, 'UPLOAD_BUSY', '파일을 처리하고 있습니다.');
    return batch;
  }

  discard(id) {
    this.db.prepare("UPDATE absence_drive_uploads SET state='discarded',cleanup_after=0 WHERE id=?").run(id);
  }

  abort(userId, caseId, id) {
    this.discard(this.batch(userId,caseId,id).id);
  }

  async finish(userId, caseId, uploadId, authorize) {
    const batch = this.batch(userId,caseId,uploadId);
    const record = this.domain.owned(caseId,userId);
    this.domain.checkSubmission(record,batch.version);
    const claimed = this.db.prepare("UPDATE absence_drive_uploads SET state='finishing',expires=? WHERE id=? AND state='ready'")
      .run(this.store.clock()+finishLease, batch.id);
    if (!claimed.changes) fail(409, 'UPLOAD_BUSY', '파일을 처리하고 있습니다.');
    const files = JSON.parse(batch.files);
    try {
      for (const file of files) {
        const bytes = await this.drive.readStaged(file,batch.id);
        validateEvidencePdf(bytes);
        await this.scan(bytes);
      }
      const names = this.domain.evidenceNames(record,files.length);
      for (const [index,file] of files.entries()) await this.drive.publish(file.driveId,names[index]);
      this.domain.commitSubmission(userId,caseId,batch.version,files.map((file,index) => ({
        ...file, name:names[index], id:randomUUID(), key:directKey(file.driveId),
      })),authorize,() => {
        const completed = this.db.prepare("DELETE FROM absence_drive_uploads WHERE id=? AND state='finishing' AND expires>?")
          .run(batch.id,this.store.clock());
        if (!completed.changes) fail(409, 'UPLOAD_NOT_FOUND', '파일 전송이 만료되었습니다. PDF를 다시 선택해 주세요.');
      });
    } catch (error) {
      this.discard(batch.id);
      throw error;
    }
    return this.domain.studentView(caseId,userId);
  }

  async maintenance(now) {
    if (this.reaping) return;
    this.reaping = true;
    try {
      this.db.prepare("UPDATE absence_drive_uploads SET state='discarded' WHERE state<>'discarded' AND expires<=?").run(now);
      const expired = this.db.prepare(`
        SELECT id,files,created FROM absence_drive_uploads
        WHERE state='discarded' AND cleanup_after<=? ORDER BY cleanup_after,created LIMIT 4
      `).all(now);
      for (const batch of expired) {
        const claimed = this.db.prepare('UPDATE absence_drive_uploads SET cleanup_after=? WHERE id=? AND cleanup_after<=?')
          .run(now + 15 * 60000,batch.id,now);
        if (!claimed.changes) continue;
        try {
          for (const file of JSON.parse(batch.files)) await this.drive.remove(file.driveId);
          if (now >= batch.created + cleanupWindow) {
            this.db.prepare('DELETE FROM absence_drive_uploads WHERE id=?').run(batch.id);
          } else {
            this.db.prepare('UPDATE absence_drive_uploads SET cleanup_after=? WHERE id=?').run(now+DAY,batch.id);
          }
        } catch {
          console.error('Expired direct evidence cleanup failed.');
        }
      }
    } finally {
      this.reaping = false;
    }
  }
}
