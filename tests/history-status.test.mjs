import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {seedOctoberHistory} from '../src/sample-history.mjs';
const now=Date.parse('2026-11-07T12:00:00+09:00');
function fixture(t){const s=new Store(':memory:',{clock:()=>now});t.after(()=>s.close());return s;}
test('closed date and reason remain visible across shared courses, including dates without bookings',t=>{
 const s=fixture(t),c=s.saveCourse('admin',{title:'MIS개론',year:2026,term:'fall',active:true,poolId:1});
 s.setDay('admin','2026-11-12',true,'학회 참석');
 assert.equal(s.adminData('2026-11-12',c.id).closureReason,'학회 참석');
 assert.equal(s.adminData('2026-11-12',c.id).operatingClosed,true);
 s.clock=()=>Date.parse('2026-12-01T12:00:00+09:00');
 assert.ok(s.adminDates(c.id).includes('2026-11-12'));
});
test('October samples are complete, idempotent, exportable and never deliver mail or calendar writes',t=>{
 const s=fixture(t);assert.equal(seedOctoberHistory(s),6);assert.equal(seedOctoberHistory(s),0);
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM bookings').get().n,6);
 for(const d of ['2026-10-08','2026-10-15','2026-10-22','2026-10-29']){
  assert.ok(s.adminDates().includes(d));
  for(const b of s.adminData(d).bookings){assert.equal(b.isSample,true);assert.equal(b.interviewStatus,'completed');assert.ok(b.feedback.notes);assert.ok(b.feedback.privateNotes);}
 }
 const b=s.adminData('2026-10-08').bookings[0];
 s.saveFeedback('admin',b.id,{...b.feedback,notes:'수정한 더미 피드백'});
 s.adminCancel('admin',b.id,s.booking(b.id).version,'더미 취소');
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,0);
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM calendar_sync').get().n,0);
 assert.match(s.markdown(),/더미/);assert.match(s.markdown(),/수정한 더미 피드백/);
});
test('history insertion preserves existing records and rolls back on closed dates',t=>{
 const s=fixture(t);s.upsertIdentity('existing','existing@example.invalid');
 const b=s.create('existing',{date:'2026-11-12',studentId:'REAL0001',name:'기존',contactPhone:'010-1234-5678',department:'경영',question:'기존 질문'},'existing-before-history');
 const before=JSON.stringify(s.booking(b.id));seedOctoberHistory(s);assert.equal(JSON.stringify(s.booking(b.id)),before);
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,1);
 const other=s.saveCourse('admin',{title:'별도 과목',year:2026,term:'fall',active:true,poolId:0});
 s.db.prepare('INSERT INTO pool_days VALUES(?,?,1,?)').run(other.pool_id,'2026-10-15','휴무');
 assert.throws(()=>seedOctoberHistory(s,other.id),/closed date/);
 assert.equal(s.db.prepare('SELECT COUNT(*) n FROM bookings WHERE course_id=?').get(other.id).n,0);
});
