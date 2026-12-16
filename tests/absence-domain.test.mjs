import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {AbsenceDomain, DAY, PRODUCTION_NOTICE_VERSION} from '../src/absence-domain.mjs';
import {AbsenceWorker} from '../src/absence-runtime.mjs';
import {testPDF} from '../prototype/domain.mjs';

const start=Date.parse('2026-11-19T08:00:00+09:00');
const register=(studentNumber='202600001')=>({studentNumber,name:'테스트 학생',department:'경영학부',agreement:true});
const document={name:'신청서.pdf',kind:'application',base64:testPDF().toString('base64')};

function fixture(t){
  let now=start;
  const store=new Store(':memory:',{clock:()=>now});
  const stored=new Map();
  const files={
    async put(bytes){const key='private-'+stored.size;stored.set(key,bytes);return key;},
    async get(key){return stored.get(key);},
    async remove(key){stored.delete(key);},
  };
  const domain=new AbsenceDomain(store,{files,production:true});
  t.after(()=>store.close());
  const open=()=>{
    const schedule=domain.lectureConfig(1);
    schedule.weekly=schedule.weekly.map(w=>({...w,enabled:w.day===4,start:'09:00',end:'12:00'}));
    return domain.saveLecture('instructor',1,schedule);
  };
  const report=(userId,date='2026-11-26')=>domain.report(userId,{courseId:1,date,category:'menstrual',reason:'비공개 사유',responsibility:true,privacy:true});
  return {store,domain,files,stored,open,report,setNow:value=>{now=value;}};
}

test('production starts without test users or reportable dates and accepts a legacy Google session',t=>{
  const {domain,store,open}=fixture(t);
  assert.equal(domain.db.prepare('SELECT count(*) n FROM proto_identities').get().n,0);
  assert.deepEqual(domain.sessions(1),[]);
  assert.throws(()=>domain.authenticateGoogle('demo-student','fake@example.invalid'),{code:'ACCOUNT'});
  store.upsertIdentity('legacy-google-sub','Legacy@example.invalid');
  assert.equal(domain.onboard('legacy-google-sub',register()).pending,false);
  assert.equal(domain.authenticateGoogle('legacy-google-sub','legacy@example.invalid'),'legacy-google-sub');
  assert.throws(()=>domain.authenticateGoogle('other-sub','Legacy@example.invalid'),{code:'ACCOUNT_EMAIL'});
  assert.throws(()=>domain.onboard('legacy-google-sub',register('202600010')),{code:'PROFILE_LOCKED'});
  open();
  assert.equal(domain.sessions(1).length>0,true);
});

test('student registration and profile correction require single-line identity fields',t=>{
  const {domain}=fixture(t);
  const student=domain.authenticateGoogle('identity-one','first@example.invalid');
  assert.throws(()=>domain.onboard(student,{...register(),name:'첫 줄\n둘째 줄'}),{code:'FIELDS'});
  assert.throws(()=>domain.onboard(student,{...register(),department:'첫 줄\r둘째 줄'}),{code:'FIELDS'});
  const details={...register(),name:'  김'.padEnd(62,'김')+' ',department:' '+'학'.repeat(100)+' '};
  assert.equal(domain.onboard(student,details).pending,false);
  assert.equal(domain.profile(student).name,details.name.trim());
  assert.equal(domain.profile(student).department,details.department.trim());
  assert.throws(()=>domain.manageStudent('instructor',student,{
    ...register(),action:'correct',name:'첫 줄\n둘째 줄',reason:'검증용 이유',
  }),{code:'FIELDS'});
  assert.equal(domain.profile(student).name,details.name.trim());
});

test('professor-approved replacement has the same absence history and the old session stays revoked',t=>{
  const {domain,store,open,report}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.invalid');
  domain.onboard(student,register());
  const absence=report(student);
  const old=store.createSession(student);
  const replacement=domain.authenticateGoogle('identity-two','second@example.invalid');
  assert.throws(()=>domain.onboard(replacement,register()),{code:'DUPLICATE_STUDENT'});
  assert.throws(()=>domain.owned(absence.id,replacement),{code:'NOT_FOUND'});
  domain.manageStudent('instructor',student,{action:'retire'});
  assert.equal(store.session(old.raw),undefined);
  assert.throws(()=>domain.authenticateGoogle('identity-one','first@example.invalid'),{code:'ACCOUNT_RETIRED'});
  assert.equal(domain.onboard(replacement,register()).pending,true);
  assert.throws(()=>domain.onboard(replacement,register('202600002')),{code:'REJOIN_PENDING'});
  const transient=store.createSession(replacement);
  domain.approveRejoin('instructor',replacement);
  assert.equal(store.session(transient.raw),undefined);
  assert.equal(domain.authenticateGoogle('identity-two','second@example.invalid'),student);
  assert.equal(domain.ownRows(student)[0].id,absence.id);
  assert.deepEqual(domain.quota(student,1),{used:1,limit:2});
  assert.equal(store.user(student).email,'second@example.invalid');
});

test('production mail snapshots recipients, keeps evidence private, and retains records when purge is not enabled',async t=>{
  const {domain,open,report,setNow,stored}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.invalid');
  domain.onboard(student,register());
  const absence=report(student);
  assert.equal(domain.row(absence.id).notice_version,PRODUCTION_NOTICE_VERSION);
  setNow(Date.parse('2026-11-19T09:00:00+09:00'));
  assert.equal((await domain.maintenance()).reminded,0);
  const firstReminder=Date.parse('2026-11-20T09:00:00+09:00');
  setNow(firstReminder-1);
  assert.equal((await domain.maintenance()).reminded,0);
  setNow(firstReminder);
  assert.equal((await domain.maintenance()).reminded,1);
  assert.equal((await domain.maintenance()).reminded,0);
  setNow(firstReminder+DAY);
  assert.equal((await domain.maintenance()).reminded,1);
  const uploaded=await domain.submit(student,absence.id,{version:absence.version,files:[document]});
  assert.equal(uploaded.state,'submitted');
  assert.equal(uploaded.files,undefined);
  assert.equal(uploaded.reason,undefined);
  await assert.rejects(domain.submit(student,absence.id,{version:uploaded.version,files:[document]}),{code:'SUBMISSION_CLOSED'});
  setNow(absence.deadline+1);
  assert.deepEqual(await domain.maintenance(),{reminded:0,expired:0,purged:0,failed:0});
  domain.process('instructor',absence.id,{version:uploaded.version,state:'rejected',note:'비공개 심사 메모'});
  const messages=domain.db.prepare('SELECT recipient,kind,subject,body FROM proto_mail ORDER BY id').all();
  assert.deepEqual(messages.map(msg=>msg.kind),['receipt','reminder-daily-2026-11-20-1','reminder-daily-2026-11-21-1','submitted','result-3']);
  assert.ok(messages.every(msg=>msg.recipient==='first@example.invalid'&&msg.subject.startsWith('[발신전용]')));
  assert.doesNotMatch(messages.map(msg=>msg.body).join('\n'),/비공개|증빙\.pdf|내부 테스트/);
  for(const message of messages.slice(0,3)){
    assert.match(message.body,/학교 제출기한 이내라면 담당 교수에게 문의/);
    assert.doesNotMatch(message.body,/결석 처리됩니다/);
  }
  assert.match(messages.at(-1).body,/처리 결과: 반려/);
  setNow(domain.row(absence.id).retention+1);
  assert.equal((await domain.maintenance()).purged,0);
  assert.equal(stored.size,1);
  assert.equal(domain.adminView(absence.id).files[0].name,
    `유고결석신청서류_${absence.courseTitle}_테스트 학생_202600001_${absence.date}_생리.pdf`);
});

test('supplement reminders begin the following morning and stop at the original deadline',async t=>{
  const {domain,store,open,report,setNow}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.test');
  domain.onboard(student,register());
  const absence=report(student);
  const finalMorning=Date.parse('2026-12-03T09:00:00+09:00');
  setNow(finalMorning-DAY);
  const supplement=domain.process('instructor',absence.id,{
    version:absence.version,state:'supplement_requested',reason:'비공개 보완 사유',
  });
  assert.equal(supplement.supplement_deadline,absence.deadline);
  assert.equal((await domain.maintenance()).reminded,0);
  setNow(finalMorning-1);
  assert.equal((await domain.maintenance()).reminded,0);
  setNow(finalMorning);
  assert.equal((await domain.maintenance()).reminded,1);
  assert.equal((await domain.maintenance()).reminded,0);
  const reminder=domain.mailbox(student).find(m=>m.kind===`reminder-daily-2026-12-03-${supplement.version}`);
  assert.match(reminder.body,/2026-12-03 23:59/);
  assert.match(reminder.body,/보완 제출이 마감됩니다/);
  assert.match(reminder.body,/학교 제출기한 이내라면 담당 교수에게 문의/);
  assert.doesNotMatch(reminder.body,/비공개 보완 사유|결석 처리됩니다/);
  const sent=[];
  const worker=new AbsenceWorker(store,domain,{},async item=>{sent.push(item.subject);return {id:'synthetic'};});
  while(await worker.once()){}
  assert.deepEqual(sent,[
    '[발신전용] 유고결석 신고 접수',
    '[발신전용] 유고결석 서류 보완요청',
    '[발신전용] 유고결석 보완서류 제출 안내',
  ]);
  setNow(absence.deadline+1);
  assert.deepEqual(await domain.maintenance(),{reminded:0,expired:1,purged:0,failed:0});
  assert.equal(domain.row(absence.id).state,'supplement_expired');
});

test('the daily rollout skips legacy mail and does not duplicate a reminder already sent today',async t=>{
  const {domain,store,open,report,setNow}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.test');
  domain.onboard(student,register());
  const absence=report(student);
  const sent=[];
  const worker=new AbsenceWorker(store,domain,{},async item=>{sent.push(item.subject);return {id:'synthetic'};});
  assert.equal(await worker.once(),true);
  const today=Date.parse('2026-11-22T09:00:00+09:00');
  setNow(today-60000);
  for(const kind of ['reminder-7','reminder-1'])domain.mail(domain.row(absence.id),kind,'legacy','legacy');
  store.db.prepare("INSERT INTO absence_mail_delivery(id,state,available,updated,receipt) SELECT id,'sent',created,created,'legacy-receipt' FROM proto_mail WHERE kind='reminder-7'").run();
  setNow(today);
  assert.equal(await worker.once(),false);
  assert.deepEqual(store.db.prepare(`SELECT d.state FROM absence_mail_delivery d JOIN proto_mail m USING(id)
    WHERE m.kind LIKE 'reminder-%' ORDER BY m.id`).all().map(r=>r.state),['sent','skipped','skipped']);
  setNow(today+DAY);
  assert.equal(await worker.once(),true);
  assert.equal(await worker.once(),false);
  assert.deepEqual(sent,['[발신전용] 유고결석 신고 접수','[발신전용] 유고결석 증빙서류 제출 안내']);
});

test('answer closes a pending case, preserves the private note and sends only the explicit reply once',async t=>{
  const {domain,store,open,report,setNow,stored}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.com');
  const other=domain.authenticateGoogle('identity-two','second@example.com');
  domain.onboard(student,register());
  domain.onboard(other,register('202600002'));
  const absence=report(student);
  store.db.prepare('UPDATE proto_absences SET note=? WHERE id=?').run('교수자 내부 메모',absence.id);
  const sent=[];
  const worker=new AbsenceWorker(store,domain,{},async item=>{sent.push(item);return {id:'fake-gmail-receipt'};});
  assert.equal(await worker.once(),true);
  setNow(absence.deadline-DAY);
  assert.equal((await domain.maintenance()).reminded,1);

  const result=domain.process('instructor',absence.id,{
    version:absence.version,state:'answered',reply:'  확인했습니다.\n내일 수업에서 말씀드리겠습니다.  ',note:'요청에 섞인 메모',
  });
  assert.equal(result.state,'answered');
  assert.equal(result.note,'교수자 내부 메모');
  assert.equal(result.reply,'확인했습니다.\n내일 수업에서 말씀드리겠습니다.');
  assert.equal(domain.studentView(absence.id,student).stateLabel,'처리 완료');
  assert.equal(domain.studentView(absence.id,student).reply,result.reply);
  assert.equal(domain.studentView(absence.id,student).note,undefined);
  assert.throws(()=>domain.studentView(absence.id,other),{code:'NOT_FOUND'});
  assert.deepEqual(domain.mailbox(other),[]);
  assert.throws(()=>domain.process('instructor',absence.id,{version:result.version,state:'answered'}),{code:'STATE'});
  assert.throws(()=>domain.process('instructor',absence.id,{version:result.version,state:'rejected',note:'중복 처리'}),{code:'STATE'});
  await assert.rejects(domain.submit(student,absence.id,{version:result.version,files:[document]}),{code:'SUBMISSION_CLOSED'});
  assert.equal(stored.size,0);

  assert.equal(await worker.once(),true);
  assert.equal(await worker.once(),false);
  assert.deepEqual(sent.map(item=>item.recipient),['first@example.com','first@example.com']);
  assert.match(sent[1].body,/처리 결과: 처리 완료\n\n교수자 안내\n확인했습니다\.\n내일 수업에서 말씀드리겠습니다\./);
  assert.doesNotMatch(sent[1].body,/교수자 내부 메모|요청에 섞인 메모|비공개 사유/);
  assert.deepEqual(store.db.prepare('SELECT state FROM absence_mail_delivery ORDER BY id').all().map(row=>row.state),['sent','skipped','sent']);
  setNow(absence.deadline+1);
  assert.equal((await domain.maintenance()).expired,0);
});

test('legacy database adds reply storage and can close a case without text after evidence expires',async t=>{
  const {domain,store,files,open,report,setNow}=fixture(t);
  open();
  const student=domain.authenticateGoogle('identity-one','first@example.invalid');
  domain.onboard(student,register());
  const absence=report(student);
  store.db.exec('ALTER TABLE proto_absences DROP COLUMN reply');
  const migrated=new AbsenceDomain(store,{files,production:true});
  assert.equal(migrated.adminView(absence.id).reply,'');
  setNow(absence.deadline+1);
  assert.equal((await migrated.maintenance()).expired,1);
  const expired=migrated.studentView(absence.id,student);
  assert.equal(expired.reply,undefined);
  assert.throws(()=>migrated.process('instructor',absence.id,{state:'answered',version:expired.version,reply:'가'.repeat(1001)}),{code:'FIELDS'});
  const result=migrated.process('instructor',absence.id,{state:'answered',version:expired.version});
  assert.equal(result.reply,'');
  assert.equal(result.submitted,null);
  const mail=migrated.mailbox(student).filter(item=>item.kind.startsWith('result-'));
  assert.equal(mail.length,1);
  assert.match(mail[0].body,/처리 결과: 처리 완료/);
  assert.doesNotMatch(mail[0].body,/교수자 안내/);
});
