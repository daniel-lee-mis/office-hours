import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {SLOTS,cutoff,upcomingDates,validDate} from '../src/rules.mjs';
import {loadConfig} from '../src/config.mjs';
const DATE='2026-11-12', NEXT='2026-11-19';
const BASE=Date.parse('2026-11-06T10:00:00+09:00');
function fixture(t) {
  let now=BASE;
  const s=new Store(':memory:',{clock:()=>now,location:'상담실',origin:'https://office.example'});
  t.after(()=>s.close());
  for(let i=1;i<=12;i++)s.upsertIdentity('u'+i,`student${i}@gmail.com`);
  return {s,setTime:v=>{now=v;},create:(i,date=DATE)=>s.create('u'+i,{date,studentId:'202600'+String(i).padStart(3,'0'),name:'학생'+i,contactPhone:'010-1234-5678',department:'경영학부',question:'요구사항을 어떻게 정리하나요?'},'unique-request-key-'+i+'-'+date)};
}
const errorCode=code=>e=>e.code===code;
test('three fifteen-minute slots end at 12:55, with 5-minute buffers',()=>{
  assert.deepEqual(SLOTS.map(x=>x.start),['12:00','12:20','12:40']);
  assert.equal(SLOTS[2].end,'12:55');assert.equal(new Date(cutoff(DATE)).toISOString(),'2026-11-12T02:00:00.000Z');
});
test('KST dates are valid Thursdays and limited to eight weeks',()=>{
  assert.equal(validDate('2026-11-13'),false);assert.equal(validDate('2026-02-31'),false);
  assert.equal(upcomingDates(BASE).length,8);assert.equal(upcomingDates(BASE)[0],DATE);
  assert.equal(upcomingDates(Date.parse('2026-11-11T16:00:00Z'))[0],DATE);
});
test('first three get slots in server acceptance order; fourth is rejected',t=>{
  const {s,create}=fixture(t);
  assert.deepEqual([1,2,3].map(i=>create(i).rank),[1,2,3]);
  assert.throws(()=>create(4),errorCode('FULL'));assert.equal(s.availability()[0].count,3);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,3);
});
test('cancelling first shifts everyone and queues only affected notices',t=>{
  const {s,create}=fixture(t);const rows=[1,2,3].map(i=>create(i));
  s.cancel('u1',rows[0].id,rows[0].version);
  assert.deepEqual([2,3].map(i=>s.mine('u'+i)[0].rank),[1,2]);
  assert.equal(create(4).slot.start,'12:40');
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='moved'").get().n,2);
  const moved=s.db.prepare("SELECT * FROM outbox WHERE kind='moved' ORDER BY id LIMIT 1").get();
  assert.match(moved.subject,/12:20 → 12:00/);assert.match(moved.subject,/^\[발신전용\]/);assert.match(moved.body,/회신이 불가/);
  assert.doesNotMatch(moved.body,/요구사항을 어떻게/);
});
test('cancelling in middle keeps earlier booking unchanged',t=>{
  const {s,create}=fixture(t);const rows=[1,2,3].map(i=>create(i));
  s.cancel('u2',rows[1].id,1);
  assert.equal(s.booking(rows[0].id).version,1);assert.equal(s.mine('u3')[0].rank,2);
});
test('cancelling last does not send time-change messages',t=>{
  const {s,create}=fixture(t);const rows=[1,2,3].map(i=>create(i));s.cancel('u3',rows[2].id,1);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='moved'").get().n,0);
});
test('duplicate student/account per date rejected; other date allowed',t=>{
  const {s,create}=fixture(t);create(1);
  assert.throws(()=>s.create('u2',{date:DATE,studentId:'202600001',name:'중복',contactPhone:'010-1234-5678',department:'경영',question:'질문'},'another-unique-key'),errorCode('DUPLICATE'));
  assert.equal(create(1,NEXT).rank,1);
});
test('identical request retry is idempotent; changed payload with same key rejected',t=>{
  const {s,create}=fixture(t);const first=create(1);assert.equal(create(1).id,first.id);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,1);
  assert.throws(()=>s.create('u1',{date:DATE,studentId:'202600001',name:'학생1',contactPhone:'010-1234-5678',department:'경영학부',question:'다른 질문'},'unique-request-key-1-'+DATE),errorCode('REQUEST_CONFLICT'));
});
test('question edit preserves rank and sequence; no-op edit sends nothing',t=>{
  const {s,create}=fixture(t);create(1);const b=create(2);
  const changed=s.update('u2',b.id,{...b,question:'수정한 질문'});
  assert.equal(changed.rank,2);assert.equal(changed.id,b.id);assert.equal(changed.version,2);
  const n=s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n;s.update('u2',b.id,changed);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,n);
});
test('move to a full date retains original booking and emits no notices',t=>{
  const {s,create}=fixture(t);const original=create(1);for(let i=2;i<=4;i++)create(i,NEXT);
  assert.throws(()=>s.update('u1',original.id,{...original,date:NEXT}),errorCode('FULL'));
  assert.equal(s.booking(original.id).state,'active');assert.equal(s.booking(original.id).date,DATE);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,4);
});
test('move joins destination tail and compresses original date in one transaction',t=>{
  const {s,create}=fixture(t);const b=create(1);create(2);create(3,NEXT);
  const moved=s.update('u1',b.id,{...b,date:NEXT});assert.equal(moved.rank,2);assert.notEqual(moved.id,b.id);
  assert.equal(s.mine('u2')[0].rank,1);assert.equal(s.booking(b.id).state,'cancelled');
});
test('cancel and rebook joins tail instead of reclaiming original priority',t=>{
  const {s,create}=fixture(t);const b=create(1);create(2);s.cancel('u1',b.id,1);
  const newB=s.create('u1',{...b},'fresh-request-after-cancel');assert.equal(newB.rank,2);assert.ok(newB.id>b.id);
});
test('11:00 exact allowed, one millisecond later rejected for all slots',t=>{
  const {s,create,setTime}=fixture(t);const rows=[1,2,3].map(i=>create(i));
  setTime(cutoff(DATE));s.cancel('u3',rows[2].id,1);
  setTime(cutoff(DATE)+1);
  assert.throws(()=>s.cancel('u1',rows[0].id,1),errorCode('CLOSED'));
  assert.throws(()=>s.update('u2',rows[1].id,{...rows[1],question:'새 질문'}),errorCode('CLOSED'));
  assert.throws(()=>create(5),errorCode('CLOSED'));
});
test('another user cannot update/cancel a booking',t=>{
  const {s,create}=fixture(t);const b=create(1);
  assert.throws(()=>s.cancel('u2',b.id,1),errorCode('NOT_FOUND'));
  assert.throws(()=>s.update('u2',b.id,{...b}),errorCode('NOT_FOUND'));
});
test('stale browser version cannot silently overwrite a moved booking',t=>{
  const {s,create}=fixture(t);const a=create(1),b=create(2);s.cancel('u1',a.id,1);
  assert.throws(()=>s.cancel('u2',b.id,b.version),errorCode('STALE'));
});
test('day closure cancels all, sends one notice each; reopening does not restore',t=>{
  const {s,create}=fixture(t);create(1);create(2);
  s.setDay('professor',DATE,true,'휴강');assert.equal(s.availability()[0].operatingClosed,true);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM bookings WHERE state='active'").get().n,0);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='day_cancelled'").get().n,2);
  assert.throws(()=>create(3),errorCode('DAY_CLOSED'));s.setDay('professor',DATE,false);assert.equal(create(3).rank,1);
});
test('failed email outbox insertion rolls reservation and profile changes back',t=>{
  const {s,create}=fixture(t);s.db.exec('DROP TABLE outbox');assert.throws(()=>create(1));
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,0);assert.equal(s.user('u1').name,'');
});
test('public availability exposes counts only, no identities/questions',t=>{
  const {s,create}=fixture(t);create(1);assert.doesNotMatch(JSON.stringify(s.availability()),/학생1|gmail|202600001|요구사항/);
});
test('demo cannot bind externally or use production/live mail',()=>{
  for(const extra of [{HOST:'0.0.0.0'},{NODE_ENV:'production'},{MAIL_MODE:'gog'}])assert.throws(()=>loadConfig({DEMO_MODE:'true',...extra}));
  assert.throws(()=>loadConfig({NODE_ENV:'production',APP_ORIGIN:'http://example.com'}));
});
