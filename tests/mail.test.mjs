import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {AbsenceDomain} from '../src/absence-domain.mjs';
import {MailWorker,MailError,sendGog} from '../src/mail.mjs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
function fixture(t) {
  let time=Date.parse('2026-11-06T10:00:00+09:00');const s=new Store(':memory:',{clock:()=>time});t.after(()=>s.close());
  s.upsertIdentity('u','person@example.test');const b=s.create('u',{date:'2026-11-12',studentId:'202600001',name:'학생',contactPhone:'010-1234-5678',department:'경영',question:'질문'},'unique-mail-request-key');
  return {s,b,advance:()=>{time+=3600001;},row:()=>s.db.prepare('SELECT * FROM outbox ORDER BY id LIMIT 1').get()};
}
test('disabled mail mode never calls sender',async t=>{
  const {s,row}=fixture(t);let called=false;const w=new MailWorker(s,{mailMode:'disabled'},async()=>{called=true;});
  await w.once();assert.equal(called,false);assert.equal(row().state,'pending');
});
test('successful Gmail receipt recorded and repeated polling does not resend',async t=>{
  const {s,row}=fixture(t);let n=0;const w=new MailWorker(s,{mailMode:'gog'},async()=>{n++;return{id:'message-123'};});
  await w.once();await w.once();assert.equal(n,1);assert.equal(row().state,'sent');assert.equal(row().receipt,'message-123');
});
test('definite failures retry with backoff and stop after five attempts',async t=>{
  const {s,row,advance}=fixture(t);const w=new MailWorker(s,{mailMode:'gog'},async()=>{throw new MailError('권한 거부');});
  await w.once();assert.equal(row().state,'retry');assert.equal(await w.once(),false);
  for(let i=0;i<4;i++){advance();await w.once();}assert.equal(row().state,'failed');assert.equal(row().attempts,5);
});
test('uncertain delivery blocks automatic resend and later messages to same person',async t=>{
  const {s,b,row,advance}=fixture(t);s.update('u',b.id,{...b,question:'변경 질문'});
  let n=0;const w=new MailWorker(s,{mailMode:'gog'},async()=>{n++;throw new MailError('결과 불명',true);});
  await w.once();advance();await w.once();assert.equal(n,1);assert.equal(row().state,'uncertain');
});
test('unexpected sender failure is uncertain, not automatically retried',async t=>{
  const {s,row}=fixture(t);await new MailWorker(s,{mailMode:'gog'},async()=>{throw new Error('socket');}).once();assert.equal(row().state,'uncertain');
});
test('stale in-flight claim becomes uncertain after process interruption',async t=>{
  const {s,row,advance}=fixture(t);s.db.prepare("UPDATE outbox SET state='sending'").run();advance();
  let n=0;await new MailWorker(s,{mailMode:'gog'},async()=>{n++;return{id:'x'};}).once();assert.equal(row().state,'uncertain');assert.equal(n,0);
});
test('gog adapter passes content via stdin, no shell, no CC/BCC',async()=>{
  let args,options,body='';
  const fake=(exe,a,o)=>{
    assert.equal(exe,'/safe/gog-wrapper');args=a;options=o;
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();child.kill=()=>{};
    child.stdin.on('data',d=>{body+=d;});child.stdin.on('finish',()=>{child.stdout.write('{"message_id":"abc"}');child.emit('close',0);});return child;
  };
  const result=await sendGog({gogExecutable:'/safe/gog-wrapper',mailAccount:'professor@example.test'},{recipient:'student@example.test',subject:'[발신전용] 예약 완료',body:'본문 $(no-shell)'},fake);
  assert.equal(result.id,'abc');assert.equal(options.shell,false);assert.equal(body,'본문 $(no-shell)');assert.ok(args.includes('--body-file'));assert.ok(!args.includes('--bcc'));assert.ok(!args.includes('--cc'));
});

test('booking receipt delivers the saved multiline request to the authenticated email',async t=>{
  const {s}=fixture(t);
  const request='다음 학기 수강 계획을 검토하고 싶습니다.\n전공 프로젝트와 인턴십 일정을 함께 조율하고 싶습니다.';
  s.upsertIdentity('other','other@example.invalid');
  s.create('other',{date:'2026-11-12',studentId:'S0002',name:'테스트',contactPhone:'010-1234-5678',department:'경영',question:request,email:'ignored@example.invalid'},'second-mail-request-key');
  const deliveries=[];
  const worker=new MailWorker(s,{mailMode:'gog'},async item=>{deliveries.push(item);return {id:'test-'+item.id};});
  await worker.once();await worker.once();
  const receipt=deliveries.find(m=>m.recipient==='other@example.invalid');
  assert.ok(receipt.body.includes('상담요청사항\n'+request+'\n'));
  assert.ok(!deliveries.find(m=>m.recipient==='person@example.test').body.includes(request));
});

test('booking reminders and previously queued mail are skipped for a retired student',async t=>{
  const {s,row}=fixture(t);
  const domain=new AbsenceDomain(s,{production:true,files:{}});
  domain.onboard('u',{studentNumber:'202600001',name:'학생',department:'경영',agreement:true});
  s.db.prepare("INSERT INTO app_meta VALUES('reminder-24h-enabled-at',?)").run(String(s.clock()));
  domain.manageStudent('prof','u',{action:'retire'});
  s.clock=()=>Date.parse('2026-11-11T13:00:00+09:00');
  let calls=0;
  const worker=new MailWorker(s,{mailMode:'gog'},async()=>{calls++;return {id:'test'};});
  assert.equal(await worker.once(),false);
  assert.equal(await worker.once(),false);
  assert.equal(calls,0);
  assert.equal(row().state,'skipped');
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM outbox WHERE kind='reminder_24h'").get().n,0);
});

test('after account replacement old queued mail is skipped and new feedback is sent to the current address',async t=>{
  const {s,b}=fixture(t);
  const domain=new AbsenceDomain(s,{production:true,files:{}});
  const profile={studentNumber:'202600001',name:'학생',department:'경영',agreement:true};
  domain.onboard('u',profile);
  const oldFeedback=s.saveFeedback('prof',b.id,{version:0,notes:'이전 주소로 생성된 상담 결과'});
  s.db.prepare("UPDATE outbox SET state='retry' WHERE kind='feedback'").run();
  domain.manageStudent('prof','u',{action:'retire'});
  const newLogin=domain.authenticateGoogle('next-login','current@example.test');
  assert.equal(domain.onboard(newLogin,profile).pending,true);
  domain.approveRejoin('prof',newLogin);
  s.saveFeedback('prof',b.id,{version:oldFeedback.version,notes:'새 계정에 전달할 상담 결과'});

  const deliveries=[];
  const worker=new MailWorker(s,{mailMode:'gog'},async item=>{deliveries.push(item);return {id:'test'};});
  assert.equal(await worker.once(),true);
  assert.equal(await worker.once(),false);
  assert.deepEqual(deliveries.map(item=>item.recipient),['current@example.test']);
  assert.match(deliveries[0].body,/새 계정에 전달할 상담 결과/);
  assert.doesNotMatch(deliveries[0].body,/이전 주소로 생성된 상담 결과/);
  assert.deepEqual(s.db.prepare('SELECT state FROM outbox ORDER BY id').all().map(item=>item.state),['skipped','skipped','sent']);
});
