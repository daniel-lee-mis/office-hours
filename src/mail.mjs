import { spawn } from 'node:child_process';
import { prepareAbsenceReport, prepareDigest } from './digest.mjs';
import { prepareReminders } from './reminders.mjs';

export class MailError extends Error {
  constructor(message, uncertain = false) { super(message); this.uncertain = uncertain; }
}

export function sendGog(config, item, spawnProcess = spawn) {
  return new Promise((resolve,reject) => {
    const args = ['gmail','send','--account',config.mailAccount,'--to',item.recipient,
      '--subject',item.subject,'--body-file','-','--json','--no-input'];
    let stdout = '', stderr = '', finished = false, timer;
    const child = spawnProcess(config.gogExecutable,args,{ shell:false, windowsHide:true, stdio:['pipe','pipe','pipe'] });
    const done = (error,result) => {
      if (finished) return; finished = true; clearTimeout(timer);
      if (error) reject(error); else resolve(result);
    };
    timer = setTimeout(() => { child.kill(); done(new MailError('발송 응답 시간 초과: 보낸편지함 확인 필요',true)); },45000);
    child.stdout.on('data',d => { stdout = (stdout + d).slice(-65536); });
    child.stderr.on('data',d => { stderr = (stderr + d).slice(-65536); });
    child.on('error',() => done(new MailError('메일 발송 프로그램을 실행할 수 없습니다.')));
    child.stdin.on('error',() => {});
    child.on('close',code => {
      if (finished) return;
      if (code !== 0) {
        // Never put command output (possibly containing addresses or credentials) in logs.
        const definite = /invalid_grant|insufficientPermissions|accessNotConfigured|permission denied|invalid argument|\b(400|401|403|429)\b|ENOENT/i.test(stderr);
        return done(new MailError(definite ? '인증·권한·요청 제한 오류: 재시도 대기' : '발송 결과 불명: 보낸편지함 확인 필요',!definite));
      }
      try {
        const parsed = JSON.parse(stdout);
        const id = parsed.message_id || parsed.messageId || parsed.id || parsed.data?.message_id;
        if (!id || typeof id !== 'string') throw new Error('receipt absent');
        done(null,{ id });
      } catch { done(new MailError('발송 접수번호를 확인하지 못했습니다. 보낸편지함 확인 필요',true)); }
    });
    child.stdin.end(item.body);
  });
}

export class MailWorker {
  constructor(store,config,send = item => sendGog(config,item)) { this.store=store; this.config=config; this.send=send; this.busy=false; }
  async once() {
    if (this.config.mailMode !== 'gog' || this.busy) return false;
    this.busy=true;
    try {
      const db=this.store.db, now=this.store.clock();
      let table='outbox';
      const item=this.store.tx(() => {
        prepareDigest(this.store,this.config.digestRecipient,now);
        const hasStudentProfiles=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='proto_students'").get();
        const retired=hasStudentProfiles
          ? db.prepare('SELECT 1 FROM proto_students WHERE id=? AND retired=1')
          : null;
        prepareReminders(this.store,now,booking=>!retired?.get(booking.user_id));
        // Keep the queued address as a snapshot. A stale delivery needs a new event, not a reroute.
        db.prepare(`UPDATE outbox AS o SET state='skipped',error='계정 상태 또는 수신 주소 변경으로 발송을 건너뛰었습니다.',updated=?
          WHERE o.state IN ('pending','retry') AND NOT EXISTS (
            SELECT 1 FROM bookings b JOIN users u ON u.id=b.user_id
            WHERE b.id=o.booking_id AND u.email<>'' AND lower(u.email)=lower(o.recipient)
            ${retired ? 'AND NOT EXISTS (SELECT 1 FROM proto_students s WHERE s.id=b.user_id AND s.retired=1)' : ''}
          )`).run(now);
        for (const queue of ['outbox','professor_digest','professor_weekly_reports','professor_absence_reports']) {
          db.prepare(`UPDATE ${queue} SET state='uncertain',error='작업 중단 후 결과 확인 필요',updated=? WHERE state='sending' AND updated<?`).run(now,now-120000);
        }
        const report=db.prepare(`SELECT * FROM professor_weekly_reports WHERE state IN ('pending','retry')
          AND available<=? AND due<=? AND expires>? AND recipient=? ORDER BY due,id LIMIT 1`).get(now,now,now,this.config.digestRecipient ?? null);
        let row=report;
        if (report) table='professor_weekly_reports';
        if (!row && this.config.absenceEnabled) {
          row=prepareAbsenceReport(this.store,this.config.digestRecipient,now);
          if (row) table='professor_absence_reports';
        }
        if (!row) row=db.prepare(`SELECT o.* FROM outbox o WHERE o.state IN ('pending','retry') AND o.available<=?
          AND NOT EXISTS (SELECT 1 FROM outbox prev WHERE prev.recipient=o.recipient AND prev.id<o.id AND prev.state NOT IN ('sent','skipped')
            AND (prev.kind!='reminder_24h' OR prev.available<=? OR prev.state NOT IN ('pending','retry')))
          AND (o.kind!='reminder_24h' OR NOT EXISTS (SELECT 1 FROM outbox blocked WHERE blocked.recipient=o.recipient AND blocked.id!=o.id AND blocked.state IN ('sending','uncertain','failed')))
          ORDER BY o.id LIMIT 1`).get(now,now);
        if (row) db.prepare(`UPDATE ${table} SET state='sending',attempts=attempts+1,updated=? WHERE id=?`).run(now,row.id);
        return row;
      });
      if (!item) return false;
      try {
        const receipt=await this.send(item);
        if (!receipt?.id) throw new MailError('발송 접수번호 없음',true);
        db.prepare(`UPDATE ${table} SET state='sent',receipt=?,error=NULL,updated=? WHERE id=?`).run(receipt.id,this.store.clock(),item.id);
      } catch (error) {
        const attempts=item.attempts+1;
        const state=!(error instanceof MailError) || error.uncertain ? 'uncertain' : attempts>=5 ? 'failed' : 'retry';
        db.prepare(`UPDATE ${table} SET state=?,error=?,available=?,updated=? WHERE id=?`)
          .run(state,error instanceof MailError ? error.message : '발송 결과 확인 필요',now+Math.min(3600000,30000*2**attempts),this.store.clock(),item.id);
      }
      return true;
    } finally { this.busy=false; }
  }
  start() { this.timer=setInterval(() => { this.once().catch(() => console.error('Mail worker failed; inspect outbox status.')); },5000); this.timer.unref(); }
  stop() { clearInterval(this.timer); }
}
