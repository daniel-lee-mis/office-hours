import { randomUUID } from 'node:crypto';
import { PRODUCTION_NOTICE_VERSION, RESPONSIBILITY, STATES, TYPES } from './absence-domain.mjs';
import { fail } from './rules.mjs';

const fileLimit = 10 * 1024 * 1024;
const chunkSize = 512 * 1024;
const chunkBodyLimit = 720000;
const uploadLifetime = 15 * 60 * 1000;
const downloadLifetime = 30 * 1000;
const totalUploadLimit = 4 * fileLimit;
const activeUploadLimit = 40;

function fileBatch(input, kinds) {
  let total = 0;
  const files = input.map((file, index) => {
    const name = typeof file?.name === 'string' ? file.name.trim() : '';
    if (!name || name.length > 140 || !/\.pdf$/i.test(name) || /[\\/\u0000-\u001f\u007f]/.test(name)) {
      fail(400, 'PDF_REQUIRED', 'PDF 파일 이름을 확인해 주세요.');
    }
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 50 || file.bytes > fileLimit) {
      fail(400, 'FILE_SIZE', 'PDF 파일 크기를 확인해 주세요.');
    }
    total += file.bytes;
    return { name, kind: kinds[index], size: file.bytes, received: 0 };
  });
  if (total > fileLimit) fail(413, 'FILE_SIZE', 'PDF 합계 용량은 10MB 이하여야 합니다.');
  return { files, total };
}

function chunk(value) {
  if (typeof value !== 'string' || !value || value.length > 4 * Math.ceil(chunkSize / 3) || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    fail(400, 'INVALID_CHUNK', '파일 전송 내용을 확인해 주세요.');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > chunkSize || bytes.toString('base64') !== value) fail(400, 'INVALID_CHUNK', '파일 전송 내용을 확인해 주세요.');
  return bytes;
}

export function createAbsenceApi(domain, store, config, readBody, directUploads = null) {
  const uploads = new Map();
  const downloads = new Map();
  const notFound = () => fail(404, 'NOT_FOUND', '요청을 찾을 수 없습니다.');
  const isInstructor = email => config.admins.includes(email.toLowerCase());
  const directEnabled = !!(directUploads && config.absenceDirectDrive?.enabled);

  function prune(now) {
    for (const [id, batch] of uploads) {
      if (!batch.finishing && batch.expires <= now) uploads.delete(id);
    }
    for (const [id, file] of downloads) {
      if (file.expires <= now) downloads.delete(id);
    }
  }

  async function upload(req, user, caseId, action, send, authorize) {
    domain.owned(caseId, user.id);
    const input = await readBody(req, action === 'chunk' ? chunkBodyLimit : undefined);
    authorize();
    domain.requireProfile(user.id);
    const now = store.clock();
    prune(now);
    const record = domain.owned(caseId, user.id);
    if (directEnabled) {
      if (action === 'start') {
        domain.checkSubmission(record, input.version);
        const { files } = fileBatch(input.files, domain.documentKinds(record, input.files));
        return send(await directUploads.start(user.id, caseId, input.version, files, authorize));
      }
      if (action === 'finish') {
        return send({case:await directUploads.finish(user.id, caseId, input.uploadId, authorize)});
      }
      if (action === 'abort') {
        directUploads.abort(user.id, caseId, input.uploadId);
        return send({ok:true});
      }
      fail(409, 'DIRECT_UPLOAD', '페이지를 새로고침해 Drive 직접 제출을 이용해 주세요.');
    }
    if (action === 'start') {
      domain.checkSubmission(record, input.version);
      const { files, total } = fileBatch(input.files, domain.documentKinds(record, input.files));
      const previous = uploads.get(user.id);
      if (previous?.finishing) fail(409, 'UPLOAD_BUSY', '이전 제출을 처리하고 있습니다.');
      const reserved = [...uploads.values()].reduce((sum, batch) => sum + batch.total, 0) - (previous?.total || 0);
      if ((!previous && uploads.size >= activeUploadLimit) || reserved + total > totalUploadLimit) {
        fail(503, 'UPLOAD_BUSY', '서류 전송 요청이 많습니다. 잠시 후 다시 시도해 주세요.');
      }
      for (const file of files) file.bytes = Buffer.alloc(file.size);
      const batch = { id: randomUUID(), caseId, version: input.version, files, total, expires: now + uploadLifetime };
      uploads.set(user.id, batch);
      return send({ uploadId: batch.id });
    }

    const batch = uploads.get(user.id);
    if (!batch || batch.id !== input.uploadId || batch.caseId !== caseId) fail(404, 'UPLOAD_NOT_FOUND', '파일 전송이 만료되었습니다. PDF를 다시 선택해 주세요.');
    if (batch.finishing) fail(409, 'UPLOAD_BUSY', '이미 제출을 처리하고 있습니다.');
    if (action === 'abort') {
      uploads.delete(user.id);
      return send({ ok: true });
    }
    domain.checkSubmission(record, batch.version);

    if (action === 'chunk') {
      const file = Number.isSafeInteger(input.fileIndex) ? batch.files[input.fileIndex] : null;
      const offset = input.offset;
      if (!file || !Number.isSafeInteger(offset) || offset < 0 || offset > file.received) {
        fail(409, 'CHUNK_OFFSET', '파일 전송 순서를 확인해 주세요.');
      }
      const bytes = chunk(input.base64), end = offset + bytes.length;
      if (end > file.size) fail(400, 'FILE_SIZE', '전송된 파일 크기를 확인해 주세요.');
      if (offset === file.received) {
        bytes.copy(file.bytes, offset);
        file.received = end;
      } else if (end > file.received || !bytes.equals(file.bytes.subarray(offset, end))) {
        fail(409, 'CHUNK_OFFSET', '파일 전송 순서를 확인해 주세요.');
      }
      batch.expires = now + uploadLifetime;
      return send({ received: file.received });
    }

    if (batch.files.some(file => file.received !== file.size)) fail(409, 'UPLOAD_INCOMPLETE', 'PDF 전송이 완료되지 않았습니다.');
    batch.finishing = true;
    try {
      const files = batch.files.map(file => ({ name: file.name, kind: file.kind, base64: file.bytes.toString('base64') }));
      return send({ case: await domain.submit(user.id, caseId, { version: batch.version, files }, { authorize }) });
    } finally {
      uploads.delete(user.id);
    }
  }

  async function download(url, user, id, send, authorize) {
    const document = store.db.prepare('SELECT * FROM proto_documents WHERE id=?').get(id);
    if (!document) fail(404, 'NOT_FOUND', '서류를 찾을 수 없습니다.');
    const name = domain.documentName(document);
    if (directUploads) {
      if (url.searchParams.get('view') !== 'drive') {
        fail(409,'DRIVE_VIEW','페이지를 새로고침해 Drive에서 PDF를 열어 주세요.');
      }
      const link = await domain.files.viewer(document.file_key, name);
      authorize();
      if (!store.db.prepare('SELECT 1 FROM proto_documents WHERE id=? AND file_key=?').get(id,document.file_key)) notFound();
      if (document.name !== name) store.db.prepare('UPDATE proto_documents SET name=? WHERE id=?').run(name,id);
      domain.audit(user.id, 'document_view_requested', document.absence_id, { documentId:id });
      return send({url:link});
    }
    const offset = Number(url.searchParams.get('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % chunkSize !== 0 || offset >= document.bytes) {
      fail(400, 'FILE_OFFSET', '서류 전송 위치를 확인해 주세요.');
    }
    if (document.bytes < 50 || document.bytes > fileLimit) fail(500, 'FILE_SIZE', '저장된 서류를 불러올 수 없습니다.');
    const key = user.id + ':' + id, now = store.clock();
    prune(now);
    let cached = downloads.get(key);
    if (!cached) {
      if (downloads.size >= 2) downloads.delete(downloads.keys().next().value);
      cached = { expires: now + downloadLifetime, content: domain.files.get(document.file_key) };
      downloads.set(key, cached);
    }
    let bytes;
    try {
      bytes = await cached.content;
    } catch (error) {
      if (downloads.get(key) === cached) downloads.delete(key);
      throw error;
    }
    if (!Buffer.isBuffer(bytes) || bytes.length !== document.bytes) {
      downloads.delete(key);
      fail(500, 'FILE_SIZE', '저장된 서류를 불러올 수 없습니다.');
    }
    // Retention cleanup can remove the record while the storage request is pending.
    if (!store.db.prepare('SELECT 1 FROM proto_documents WHERE id=? AND file_key=?').get(id, document.file_key)) notFound();
    authorize();
    if (offset === 0) domain.audit(user.id, 'document_downloaded', document.absence_id, { documentId: id });
    return send({ name, bytes: bytes.length, offset, base64: bytes.subarray(offset, offset + chunkSize).toString('base64') });
  }

  async function dispatch({ req, url, user, admin, session, send, authorize }) {
    const route = url.pathname.slice('/api/absence'.length);
    const get = req.method === 'GET', post = req.method === 'POST';
    const read = async () => {
      const input = await readBody(req);
      authorize();
      return input;
    };
    if (!get && !post) fail(405, 'METHOD', '지원하지 않는 요청입니다.');
    if (route === '/bootstrap' && get) {
      const profile = user ? domain.profile(user.id) : null;
      return send({
        enabled: true, csrf: session.csrf,
        driveViewer: !!directUploads,
        user: user ? { id: user.id, email: user.email, admin, profile, name: user.name, studentId: user.student_id, department: user.department } : null,
        profileRequired: Boolean(user && !admin && (!profile || profile.retired)),
        pendingRejoin: user && !admin ? domain.rejoinStatus(user.id) : null,
        courses: store.courses(admin), types: TYPES, states: STATES,
        notice: RESPONSIBILITY, noticeVersion: PRODUCTION_NOTICE_VERSION, serverTime: store.clock(),
      });
    }
    if (!user) fail(401, 'AUTH_REQUIRED', '구글 로그인 후 이용해 주세요.');
    if (route.startsWith('/admin/')) {
      if (!admin) fail(403, 'ADMIN_ONLY', '교수자만 접근할 수 있습니다.');
      if (route === '/admin/dashboard' && get) {
        if (url.searchParams.has('courseId')) {
          const selected = url.searchParams.get('courseId');
          if (!/^[1-9]\d*$/.test(selected) || !Number.isSafeInteger(Number(selected))) {
            fail(400, 'COURSE', '교과목을 선택해 주세요.');
          }
          return send({ cases: domain.courseCases(Number(selected)) });
        }
        // Older tabs still request the original instructor overview.
        return send({
          cases: domain.adminRows(), students: domain.students(), rejoins: domain.rejoinRequests(),
          mail: domain.mailbox(user.id, true),
          purges: store.db.prepare('SELECT * FROM proto_purges ORDER BY deleted DESC LIMIT 30').all(),
          failures: store.db.prepare('SELECT id,attempts,last_attempt FROM proto_maintenance_failures').all(),
          audit: store.db.prepare('SELECT actor,action,entity_id,created FROM proto_audit ORDER BY id DESC LIMIT 50').all(),
        });
      }
      if (route === '/admin/students' && get) {
        const selected = url.searchParams.get('courseId');
        if (selected === 'unassigned') {
          return send({ students: domain.students(null), rejoins: domain.rejoinRequests(null) });
        }
        const id = Number(selected);
        if (!/^[1-9]\d*$/.test(selected ?? '') || !Number.isSafeInteger(id)) {
          fail(400, 'COURSE', '교과목을 선택해 주세요.');
        }
        store.course(id);
        return send({ students: domain.students(id), rejoins: domain.rejoinRequests(id) });
      }
      if (route === '/admin/lecture' && get) {
        const id = Number(url.searchParams.get('courseId'));
        return send({ config: domain.lectureConfig(id), exceptions: store.db.prepare('SELECT date,reason FROM proto_closed WHERE course_id=? ORDER BY date').all(id) });
      }
      if (route === '/admin/lecture' && post) {
        const input = await read();
        return send(domain.saveLecture(user.id, Number(input.courseId), input));
      }
      if (route === '/admin/lecture-exception' && post) {
        const input = await read();
        domain.closeLecture(user.id, Number(input.courseId), input);
        return send({ ok: true });
      }
      if (route === '/admin/student' && post) {
        const input = await read();
        if (typeof input.id !== 'string' || !input.id) fail(400, 'STUDENT', '학생 정보를 확인해 주세요.');
        domain.manageStudent(user.id, input.id, input);
        return send({ ok: true });
      }
      if (route === '/admin/rejoin' && post) {
        const input = await read();
        if (typeof input.loginId !== 'string' || !input.loginId) fail(400, 'REJOIN', '학생 계정을 확인해 주세요.');
        const identity = domain.identity(input.loginId);
        if (identity && isInstructor(identity.email)) fail(409, 'REJOIN', '교수자 계정을 학생 계정으로 전환할 수 없습니다.');
        domain.approveRejoin(user.id, input.loginId);
        return send({ ok: true });
      }
      const process = route.match(/^\/admin\/absences\/([a-f0-9-]{36})$/);
      if (process && post) return send(domain.process(user.id, process[1], await read()));
      const file = route.match(/^\/admin\/files\/([a-f0-9-]{36})$/);
      if (file && get) return download(url, user, file[1], send, authorize);
      return notFound();
    }

    if (admin) fail(403, 'STUDENT_ONLY', '학생 계정에서 이용해 주세요.');
    if (route === '/onboard' && post) return send(domain.onboard(user.id, await read()));
    domain.requireProfile(user.id);
    if (route === '/my' && get) return send({ cases: domain.ownRows(user.id), mail: domain.mailbox(user.id) });
    if (route === '/sessions' && get) {
      const id = Number(url.searchParams.get('courseId'));
      return send({ sessions: domain.sessions(id), quota: domain.quota(user.id, id) });
    }
    if (route === '/absences' && post) return send({ case: domain.report(user.id, await read()) }, 201);
    const documents = route.match(/^\/absences\/([a-f0-9-]{36})\/documents\/(start|chunk|finish|abort)$/);
    if (documents && post) return upload(req, user, documents[1], documents[2], send, authorize);
    const own = route.match(/^\/absences\/([a-f0-9-]{36})$/);
    if (own && get) return send({ case: domain.studentView(own[1], user.id) });
    return notFound();
  }

  const cleanup = setInterval(() => prune(store.clock()), downloadLifetime);
  cleanup.unref();
  return {
    dispatch,
    close() {
      clearInterval(cleanup);
      uploads.clear();
      downloads.clear();
    },
  };
}
