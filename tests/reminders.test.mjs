import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {MailWorker,MailError} from '../src/mail.mjs';
import {prepareReminders} from '../src/reminders.mjs';
import {DEFAULT_WEEKLY,FLEX_WEEKLY} from '../src/schedule.mjs';

function fixture(t,weekly=DEFAULT_WEEKLY){
  let now=Date.parse('2026-11-10T10:00:00+09:00');
  const store=new Store(':memory:',{clock:()=>now,initialWeekly:weekly,location:'연구실 A301',origin:'https://example.invalid'});t.after(()=>store.close());
  const input={date:'2026-11-12',start:'12:00',duration:15,studentId:'ST0001',name:'학생',department:'경영',contactPhone:'010-1234-5678',question:'상담 첫째 줄\n둘째 줄',topic:'진로 관련'};
  const book=(id='s',more={})=>{store.upsertIdentity(id,id+'@example.invalid');return store.create(id,{...input,studentId:'ST000'+id,...more},'reminder-request-'+id);};
  const deliveries=[],worker=new MailWorker(store,{mailMode:'gog'},async item=>{deliveries.push(item);return {id:'receipt-'+deliveries.length};});
  const at=value=>{now=Date.parse(value+'+09:00');},prepare=()=>store.tx(()=>prepareReminders(store,now));
  const rows=()=>store.db.prepare("SELECT * FROM outbox WHERE kind LIKE 'reminder_%' ORDER BY id").all();
  const silence=()=>store.db.prepare("UPDATE outbox SET state='sent' WHERE kind NOT LIKE 'reminder_%'").run();
  const old=(booking,kind='reminder_previous_day',state='pending',available=0)=>store.db.prepare('INSERT INTO outbox(booking_id,version,kind,recipient,subject,body,state,available,updated) VALUES(?,?,?,?,?,?,?,?,?)').run(booking.id,booking.version,kind,store.booking(booking.id).email,'old reminder','old content',state,available,now);
  const pending=(booking,time)=>old(booking,'reminder_24h','pending',Date.parse(time+'+09:00'));
  prepare(); // Activate the new policy before advancing the fake clock.
  return {store,input,book,worker,deliveries,at,prepare,rows,silence,old,pending};
}

test('student gets immediate confirmation and one reminder exactly 24 hours before the selected appointment',async t=>{
  const f=fixture(t,FLEX_WEEKLY);f.book('s',{start:'12:45'});await f.worker.once();
  assert.equal(f.deliveries.length,1);assert.equal(f.deliveries[0].kind,'booked');
  for(const time of ['2026-11-11T12:00:00','2026-11-11T12:44:59']){f.at(time);assert.equal(await f.worker.once(),false);}
  f.at('2026-11-11T12:45:00');await f.worker.once();assert.equal(f.deliveries.length,2);
  const mail=f.deliveries[1];assert.equal(mail.kind,'reminder_24h');assert.match(mail.subject,/24시간 전/);assert.match(mail.body,/12:45~13:00/);
  for(const value of ['연구실 A301','상담 첫째 줄\n둘째 줄','회신이 불가','진로 관련'])assert.ok(mail.body.includes(value));
  assert.ok(mail.body.includes('신청·변경 마감: 2026-11-11 12:00 전까지 (한국 시간)'));
  assert.ok(mail.body.includes('취소 마감: 2026-11-12 11:00까지 (한국 시간)'));
  assert.equal(await f.worker.once(),false);f.at('2026-11-12T08:00:00');assert.equal(await f.worker.once(),false);assert.equal(f.deliveries.length,2);
});

test('legacy bookings made after the current intake cutoff preserve reminder eligibility by appointment time',async t=>{
  const f=fixture(t,FLEX_WEEKLY),late=f.book('s',{start:'12:45'});
  f.store.db.prepare('UPDATE bookings SET created=? WHERE id=?').run(Date.parse('2026-11-11T12:45:01+09:00'),late.id);
  f.at('2026-11-11T12:45:01');await f.worker.once();
  assert.equal(f.deliveries.length,1);assert.equal(f.deliveries[0].kind,'booked');assert.equal(await f.worker.once(),false);
  f.at('2026-11-12T08:00:00');assert.equal(await f.worker.once(),false);assert.equal(f.rows().length,0);
  const g=fixture(t,FLEX_WEEKLY),exact=g.book('s',{start:'12:45'});
  g.store.db.prepare('UPDATE bookings SET created=? WHERE id=?').run(Date.parse('2026-11-11T12:45:00+09:00'),exact.id);
  g.at('2026-11-11T12:45:00');await g.worker.once();await g.worker.once();
  assert.deepEqual(g.deliveries.map(item=>item.kind),['booked','reminder_24h']);
});

test('pending reminders reflect legacy advancement and cancelled applicants are skipped',async t=>{
  const f=fixture(t),first=f.book('a'),second=f.book('b');f.silence();f.at('2026-11-11T12:00:00');f.prepare();
  f.store.cancel('a',first.id,first.version);f.silence();await f.worker.once();
  assert.equal(f.deliveries.length,1);assert.equal(f.deliveries[0].recipient,'b@example.invalid');assert.match(f.deliveries[0].body,/12:00~12:15/);
  assert.equal(f.rows().find(row=>row.booking_id===first.id).state,'skipped');assert.equal(f.rows().find(row=>row.booking_id===second.id).state,'sent');
});

test('moving a pending reminder to a later time never blocks the immediate change email',async t=>{
  const f=fixture(t,FLEX_WEEKLY),b=f.book();f.silence();f.pending(b,'2026-11-11T12:00:00');f.at('2026-11-11T11:59:59');
  const changed=f.store.update('s',b.id,{...f.input,start:'12:45',version:b.version});
  await f.worker.once();assert.equal(f.deliveries[0].kind,'updated');assert.equal(f.rows()[0].state,'pending');
  assert.equal(f.rows()[0].available,Date.parse('2026-11-11T12:45:00+09:00'));
  f.at('2026-11-11T12:44:59');assert.equal(await f.worker.once(),false);
  f.at('2026-11-11T12:45:00');await f.worker.once();assert.equal(f.deliveries[1].kind,'reminder_24h');assert.match(f.deliveries[1].body,/12:45~13:00/);
  assert.throws(()=>f.store.update('s',changed.id,{...f.input,start:'12:45',question:'리마인드 후 수정',version:changed.version}),{status:409});
  await f.worker.once();
  assert.equal(f.deliveries.filter(item=>item.kind==='reminder_24h').length,1);
});

test('a reminder moved to an earlier due time is not delayed until its old due time',async t=>{
  const f=fixture(t,FLEX_WEEKLY),b=f.book('s',{start:'12:45'});f.silence();f.pending(b,'2026-11-11T12:45:00');f.at('2026-11-11T11:59:59');
  f.store.update('s',b.id,{...f.input,start:'12:00',version:b.version});f.silence();
  f.at('2026-11-11T12:00:00');await f.worker.once();
  assert.match(f.deliveries[0].body,/12:00~12:15/);assert.equal(f.rows()[0].state,'sent');
});

test('uncertain change mail blocks even a reminder with an earlier queue ID',async t=>{
  const f=fixture(t,FLEX_WEEKLY),b=f.book();f.silence();f.pending(b,'2026-11-11T12:00:00');f.at('2026-11-11T11:59:59');
  f.store.update('s',b.id,{...f.input,start:'12:45',version:b.version});
  const failure=new MailWorker(f.store,{mailMode:'gog'},async()=>{throw new MailError('결과 불명',true);});
  await failure.once();f.at('2026-11-11T12:45:00');assert.equal(await f.worker.once(),false);assert.equal(f.deliveries.length,0);
});

test('date changes retire the old reminder and schedule one reminder for the new appointment',async t=>{
  const f=fixture(t),b=f.book();f.silence();f.pending(b,'2026-11-11T12:00:00');f.at('2026-11-11T11:59:59');
  const moved=f.store.update('s',b.id,{...f.input,date:'2026-11-19',version:b.version});f.silence();assert.equal(await f.worker.once(),false);assert.equal(f.rows()[0].state,'skipped');
  f.at('2026-11-18T12:00:00');await f.worker.once();assert.match(f.deliveries[0].body,/2026-11-19/);
  assert.throws(()=>f.store.update('s',moved.id,{...f.input,date:moved.date,question:'수정',version:moved.version}),{status:409});
  assert.equal(await f.worker.once(),false);assert.equal(f.deliveries.length,1);
});

test('retry refreshes queued mail content; pending reminders expire at appointment start',async t=>{
  const f=fixture(t),b=f.book();f.silence();f.at('2026-11-11T12:00:00');
  const fail=new MailWorker(f.store,{mailMode:'gog'},async()=>{throw new MailError('일시 오류');});await fail.once();assert.equal(f.rows()[0].state,'retry');
  f.store.db.prepare("UPDATE outbox SET body='마감 규칙 개정 전 본문' WHERE booking_id=? AND kind='reminder_24h'").run(b.id);
  f.at('2026-11-11T12:02:00');await f.worker.once();
  assert.match(f.deliveries[0].body,/신청·변경 마감: 2026-11-11 12:00 전까지/);
  assert.doesNotMatch(f.deliveries[0].body,/마감 규칙 개정 전 본문/);
  const g=fixture(t);g.book();g.silence();g.at('2026-11-11T12:00:00');await new MailWorker(g.store,{mailMode:'gog'},async()=>{throw new MailError('일시 오류');}).once();
  g.at('2026-11-12T12:00:00');assert.equal(await g.worker.once(),false);assert.equal(g.rows()[0].state,'skipped');
});

test('concurrent workers and uncertain delivery never duplicate the reminder',async t=>{
  const f=fixture(t);f.book();f.silence();f.at('2026-11-11T12:00:00');let count=0;
  const send=async()=>{count++;throw new MailError('접수 결과 불명',true);};
  await Promise.all([new MailWorker(f.store,{mailMode:'gog'},send).once(),new MailWorker(f.store,{mailMode:'gog'},send).once()]);
  assert.equal(count,1);assert.equal(f.rows()[0].state,'uncertain');await f.worker.once();assert.equal(f.deliveries.length,0);
});

test('activation never sends past-due reminders retroactively',async t=>{
  const f=fixture(t);f.book();f.silence();
  f.store.db.prepare("UPDATE app_meta SET value=? WHERE key='reminder-24h-enabled-at'").run(String(Date.parse('2026-11-12T09:00:00+09:00')));
  f.at('2026-11-12T10:00:00');assert.equal(await f.worker.once(),false);assert.equal(f.rows().length,0);
});

test('old noon/morning pending and retry notices are retired without a duplicate old-style email',async t=>{
  const f=fixture(t),b=f.book();f.silence();f.old(b);f.old(b,'reminder_same_day','retry');
  f.at('2026-11-11T12:00:00');await f.worker.once();
  assert.equal(f.deliveries.length,1);assert.equal(f.deliveries[0].kind,'reminder_24h');
  assert.ok(f.rows().filter(row=>row.kind!=='reminder_24h').every(row=>row.state==='skipped'));
});

test('already sent or uncertain legacy reminders are not followed by a new 24-hour reminder',async t=>{
  for(const state of ['sent','sending','uncertain','failed']){
    const f=fixture(t,FLEX_WEEKLY),b=f.book('s',{start:'12:45'});f.silence();f.old(b,'reminder_previous_day',state);
    f.at('2026-11-11T12:45:00');assert.equal(await f.worker.once(),false);assert.equal(f.rows().filter(row=>row.kind==='reminder_24h').length,0);
  }
});

test('late-evening appointment uses the exact previous-day clock time in Korea',async t=>{
  const f=fixture(t,FLEX_WEEKLY.map(row=>({...row,start:'22:00',end:'23:00'})));f.book('s',{start:'22:45'});f.silence();
  f.at('2026-11-11T22:44:59');assert.equal(await f.worker.once(),false);f.at('2026-11-11T22:45:00');await f.worker.once();assert.match(f.deliveries[0].body,/22:45~23:00/);
});

test('completed, cancelled, closed and no-email appointments receive no reminder',async t=>{
  const f=fixture(t),b=f.book();f.store.assignSlot('prof',1,{date:b.date,rank:2,name:'이메일 없는 배정'},'reminder-no-email');
  f.store.saveFeedback('prof',b.id,{notes:'상담 완료',version:0});f.silence();f.at('2026-11-11T12:00:00');assert.equal(await f.worker.once(),false);
  f.store.setDay('prof',b.date,true,'출장');f.silence();f.at('2026-11-12T08:00:00');assert.equal(await f.worker.once(),false);
});

test('professor assignment with email gets one reminder for its assigned start time',async t=>{
  const f=fixture(t,FLEX_WEEKLY);f.store.assignSlot('prof',1,{date:f.input.date,rank:2,duration:45,name:'배정 학생',email:'assigned@example.invalid'},'assigned-24h-reminder');f.silence();
  f.at('2026-11-11T12:00:00');assert.equal(await f.worker.once(),false);f.at('2026-11-11T12:15:00');await f.worker.once();
  assert.equal(f.deliveries[0].recipient,'assigned@example.invalid');assert.match(f.deliveries[0].body,/12:15~13:00/);assert.match(f.deliveries[0].body,/교수가 지정한 시간/);
});

test('professor view hides student cancellations and date-change predecessors, retaining instructor cancellations',t=>{
  const f=fixture(t),a=f.book('a'),b=f.book('b'),c=f.book('c');f.store.cancel('a',a.id,a.version);
  const refreshed=f.store.booking(b.id);f.store.adminCancel('prof',b.id,refreshed.version,'교수자 취소');
  const current=f.store.booking(c.id);f.store.update('c',c.id,{...f.input,studentId:current.student_id,date:'2026-11-19',version:current.version});
  const data=f.store.adminData(a.date);assert.deepEqual(data.bookings.map(row=>row.id),[b.id]);assert.ok(data.mail.every(row=>row.booking_id===b.id));
  assert.equal(f.store.mine('a')[0].state,'cancelled');assert.equal(f.store.booking(a.id).state,'cancelled');
});
