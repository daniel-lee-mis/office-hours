import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
const date='2026-11-12';
function setup(t) {
  const s=new Store(':memory:',{clock:()=>Date.parse('2026-11-08T09:00:00+09:00'),location:'연구실'});
  t.after(()=>s.close());
  const second=s.saveCourse('prof',{title:'MIS개론',year:2026,term:'fall',active:true,poolId:1});
  const assign=(rank,more={},key='assigned-test-request-'+rank)=>s.assignSlot('prof',1,{date,rank,name:'지정 학생',...more},key);
  const book=(n,day=date)=>{
    const id='google-'+n;s.upsertIdentity(id,n+'@example.invalid');
    return s.create(id,{courseId:second.id,date:day,name:'자율 학생',studentId:'ST000'+n,contactPhone:'010-1234-5678',department:'경영',question:'상담 요청'},'student-book-request-'+n);
  };
  return {s,assign,book,second};
}
test('fixed appointment occupies the chosen shared slot and survives cancellation and movement',t=>{
  const {s,assign,book,second}=setup(t);
  const settings=s.settings();
  Object.assign(settings.weekly[4],{duration:10,maxBookings:4});
  s.saveSettings('prof',settings);
  const fixed=assign(3,{phone:'010-1234-5678',location:'개별 면담실'});
  const a=book(1),b=book(2),c=book(3);
  assert.deepEqual([a.rank,b.rank,c.rank],[1,2,4]);
  s.cancel('google-1',a.id,a.version);
  for(const courseId of [1,second.id]) {
    const usage=s.adminDateUsage(courseId);
    assert.deepEqual(usage.find(d=>d.date===date),{date,count:3,courseCount:courseId===1?1:2,capacity:4,closed:false});
    assert.equal(usage.find(d=>d.date==='2026-11-26').count,0);
  }
  assert.deepEqual([s.booking(b.id).rank,s.booking(c.id).rank,s.booking(fixed.id).rank],[1,2,3]);
  assert.equal(s.availability(second.id)[0].nextSlot.rank,4);
  const publicView=JSON.stringify(s.availability(second.id));
  assert.doesNotMatch(publicView,/010-|지정 학생|개별 면담실|example.invalid|ST000/);
  assert.equal(s.adminData(date).bookings[0].contactPhone,'010-1234-5678');
  const later=book(4,'2026-11-26');
  const moved=s.update('google-4',later.id,{...later,date});
  assert.equal(moved.rank,4);
  s.adminCancel('prof',fixed.id,fixed.version,'면담 취소');
  assert.equal(s.booking(moved.id).rank,3);
});
test('optional email, optional phone, single delivery, same-slot race and idempotent retries',t=>{
  const {s,assign}=setup(t);
  const a=assign(2,{email:'student@example.invalid',location:'A301'});
  assert.equal(assign(2,{email:'student@example.invalid',location:'A301'}).id,a.id);
  assert.throws(()=>assign(2,{name:'다른 학생'},'another-assignment-key'),e=>e.code==='SLOT_UNAVAILABLE');
  assert.throws(()=>assign(1,{email:' student@example.invalid '}),e=>e.code==='DUPLICATE');
  const b=assign(1);const c=assign(3,{phone:'010-1234-5678'});
  assert.equal(s.adminData(date).bookings.length,3);
  const mail=s.db.prepare('SELECT * FROM outbox').all();assert.equal(mail.length,1);
  assert.equal(mail[0].recipient,'student@example.invalid');assert.match(mail[0].body,/12:20~12:35/);assert.match(mail[0].body,/A301/);
  for(const fixed of [b,c]){
    s.saveFeedback('prof',fixed.id,{version:0,notes:'상담 결과',privateNotes:'교수 메모'});
    s.adminCancel('prof',fixed.id,s.booking(fixed.id).version,'취소');
    assert.equal(s.db.prepare('SELECT count(*) n FROM outbox WHERE booking_id=?').get(fixed.id).n,0);
  }
  assert.equal(s.db.prepare('SELECT count(*) n FROM calendar_sync').get().n,3);
});
test('invalid contacts, ranks, closed days and expired dates never reserve seats',t=>{
  const {s,assign}=setup(t);
  for (const [rank,extra] of [[1,{email:'bad'}],[1,{phone:'abc'}],[9,{}],[0,{}],[1,{name:' '}],[1,{date:'2026-10-01'}]])assert.throws(()=>assign(rank,extra));
  s.setDay('prof',date,true,'휴무');assert.throws(()=>assign(1),e=>e.code==='DAY_CLOSED');
  assert.equal(s.db.prepare('SELECT count(*) n FROM bookings').get().n,0);
  assert.equal(s.db.prepare('SELECT count(*) n FROM users').get().n,0);
});
