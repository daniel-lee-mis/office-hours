import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../src/database.mjs';
import {seedDemo} from '../src/demo.mjs';
const BASE=Date.parse('2026-11-06T10:00:00+09:00');
const input=(date='2026-11-12')=>({date,studentId:'202600001',name:'테스트 학생',contactPhone:'010-1234-5678',department:'경영학부',question:'사전 질문'});
function fixture(t){let now=BASE;const s=new Store(':memory:',{clock:()=>now});t.after(()=>s.close());s.upsertIdentity('student','student@example.invalid');return {s,time:v=>{now=v;}};}
test('weekday schedule generates correct slots and one-hour cutoff',t=>{
  const {s,time}=fixture(t);const config=s.settings();Object.assign(config.weekly[1],{enabled:true,start:'14:00',end:'15:00',duration:15,buffer:5,maxBookings:4});s.saveSettings('admin',config);
  const d=s.availability().find(d=>d.date==='2026-11-09');assert.equal(d.capacity,3);assert.equal(d.deadline,'2026-11-09 13:00');
  assert.deepEqual(d.slots.map(v=>v.start),['14:00','14:20','14:40']);
  const b=s.create('student',input(d.date),'weekday-booking-request');assert.equal(b.slot.start,'14:00');
  time(Date.parse('2026-11-09T13:00:00+09:00')+1);assert.throws(()=>s.cancel('student',b.id,1),e=>e.code==='CLOSED');
});
test('existing booked date retains timetable after weekly settings change',t=>{
  const {s}=fixture(t);const b=s.create('student',input(),'booking-snapshot-request');const n=s.db.prepare('SELECT count(*) n FROM outbox').get().n;
  const c=s.settings();Object.assign(c.weekly[4],{start:'15:00',end:'16:00',duration:20,buffer:0,maxBookings:3});s.saveSettings('admin',c);
  assert.equal(s.view(s.booking(b.id)).slot.start,'12:00');assert.equal(s.availability().find(d=>d.date==='2026-11-12').deadline,'2026-11-12 11:00');
  assert.equal(s.availability().find(d=>d.date==='2026-11-19').nextSlot.start,'15:00');assert.equal(s.db.prepare('SELECT count(*) n FROM outbox').get().n,n);
});
test('zero buffer and configured cap both enforced',t=>{
  const {s}=fixture(t);const c=s.settings();Object.assign(c.weekly[4],{end:'13:00',duration:10,buffer:0,maxBookings:3});s.saveSettings('admin',c);
  assert.deepEqual(s.slots('2026-11-12').map(v=>v.start),['12:00','12:10','12:20']);
});
test('turning off weekdays preserves historical snapshot but does not open new dates',t=>{
  const {s}=fixture(t);s.create('student',input(),'booking-before-disable');const c=s.settings();c.weekly.forEach(v=>v.enabled=false);s.saveSettings('admin',c);
  assert.deepEqual(s.dates(),['2026-11-12']);assert.equal(s.availability()[0].capacity,3);
});
test('empty weekly calendar allowed without creating slots',t=>{
  const {s}=fixture(t);const c=s.settings();c.weekly.forEach(v=>v.enabled=false);s.saveSettings('admin',c);assert.deepEqual(s.availability(),[]);
});
test('invalid ranges, impossible durations, duplicate days and stale versions rejected',t=>{
  const {s}=fixture(t);
  for(const change of [c=>c.weekly[4].end='11:00',c=>c.weekly[4].duration=0,c=>c.weekly[4].buffer=-5,c=>c.weekly[4].maxBookings=100,c=>c.weekly[4].duration=120,c=>c.weekly[4].start='25:00',c=>c.weekly[5].weekday=4]){
    const c=s.settings();change(c);assert.throws(()=>s.saveSettings('admin',c),e=>e.code==='INVALID_SCHEDULE');
  }
  const c=s.settings();s.saveSettings('admin',c);assert.throws(()=>s.saveSettings('admin',c),e=>e.code==='STALE_SETTINGS');
});
test('private notes do not change rank or queue email and have optimistic version',t=>{
  const {s}=fixture(t);const b=s.create('student',input(),'booking-feedback-request');
  const f=s.saveFeedback('admin',b.id,{notes:'',nextSteps:'',privateNotes:'교수자 비공개 메모',version:0});
  assert.equal(f.version,1);assert.equal(s.booking(b.id).version,1);assert.equal(s.booking(b.id).rank,1);
  assert.equal(s.db.prepare('SELECT count(*) n FROM outbox').get().n,1);assert.doesNotMatch(JSON.stringify(s.mine('student')),/비공개|notes|feedback/);
  assert.throws(()=>s.saveFeedback('admin',b.id,{...f,version:0}),e=>e.code==='STALE_FEEDBACK');
});
test('past interviews can still receive feedback and remain selectable',t=>{
  const {s,time}=fixture(t);const b=s.create('student',input(),'booking-old-feedback');time(Date.parse('2027-02-01T12:00:00+09:00'));
  s.saveFeedback('admin',b.id,{status:'completed',notes:'나중에 보완한 기록',nextSteps:'',version:0});
  assert.ok(s.adminDates().includes('2026-11-12'));assert.equal(s.adminData('2026-11-12').bookings[0].feedback.notes,'나중에 보완한 기록');
});
test('course overview includes bookings across dates and respects instructor cancellation visibility',t=>{
  const {s}=fixture(t);
  const course=s.saveCourse('admin',{title:'다른 교과목',year:2026,term:'fall',active:true,poolId:0});
  const upcoming=s.create('student',input(),'visible-course-booking');
  const studentCancelled=s.create('student',input('2026-11-19'),'student-cancelled-booking');
  const instructorCancelled=s.create('student',input('2026-11-26'),'instructor-cancelled-booking');
  const otherCourse=s.create('student',{...input('2026-12-03'),courseId:course.id,start:'12:00',duration:15},'other-course-booking');
  s.cancel('student',studentCancelled.id,studentCancelled.version);
  s.adminCancel('admin',instructorCancelled.id,instructorCancelled.version,'개별 상담 취소');
  const records=s.adminOverview(1).bookings;
  assert.deepEqual(records.map(booking=>booking.id),[upcoming.id,instructorCancelled.id]);
  assert.deepEqual(s.adminOverview(course.id).bookings.map(booking=>booking.id),[otherCourse.id]);
  assert.deepEqual(records[0],s.adminData(upcoming.date,1).bookings[0]);
  assert.equal(records[1].cancellationReason,'개별 상담 취소');
});
test('Markdown export scopes individual, date, all and escapes raw HTML',t=>{
  const {s}=fixture(t);const first=s.create('student',input(),'booking-export-one');const second=s.create('student',input('2026-11-19'),'booking-export-two');
  s.saveFeedback('admin',first.id,{status:'completed',notes:'<script>alert(1)</script>\n상담 피드백',nextSteps:'후속 작업',version:0});
  const md=s.markdown({id:first.id});assert.match(md,/사전 질문/);assert.match(md,/상담 피드백/);assert.match(md,/후속 작업/);assert.match(md,/&lt;script&gt;/);assert.doesNotMatch(md,/<script>/);assert.doesNotMatch(md,/2026-11-19/);
  assert.match(s.markdown({date:'2026-11-19'}),new RegExp('#'+second.id));assert.match(s.markdown(),/기록 수: 2건/);
});
test('sample data is idempotent, contains history and feedback, and creates no mail',t=>{
  const {s}=fixture(t);assert.equal(seedDemo(s),true);assert.equal(seedDemo(s),false);
  assert.equal(s.db.prepare('SELECT count(*) n FROM bookings').get().n,4);assert.equal(s.db.prepare('SELECT count(*) n FROM feedback').get().n,2);assert.equal(s.db.prepare('SELECT count(*) n FROM outbox').get().n,0);
});
test('settings, timetable snapshots and feedback survive restart',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'office-hours-admin-'));const file=path.join(dir,'test.sqlite');let s;
  try{
    s=new Store(file,{clock:()=>BASE});s.upsertIdentity('student','student@example.invalid');const b=s.create('student',input(),'persistent-booking-key');
    s.saveFeedback('admin',b.id,{status:'completed',notes:'영속 기록',nextSteps:'다음 상담',version:0});const c=s.settings();Object.assign(c.weekly[4],{start:'12:15',end:'13:15'});s.saveSettings('admin',c);s.close();
    s=new Store(file,{clock:()=>BASE});assert.equal(s.feedback(b.id).notes,'영속 기록\n\n다음 상담');assert.equal(s.settings().weekly[4].start,'12:15');assert.equal(s.view(s.booking(b.id)).slot.start,'12:00');
  }finally{s?.close();rmSync(dir,{recursive:true});}
});

test('editing a legacy two-part result preserves follow-up text and keeps private edits out of mail',t=>{
  const {s}=fixture(t);
  const booking=s.create('student',input(),'legacy-result-request');
  s.db.prepare("INSERT INTO feedback(booking_id,status,notes,next_steps,private_notes,updated,actor) VALUES(?,'completed',?,?,?,?,?)")
    .run(booking.id,'상담 내용','합의한 후속 작업','개인 메모',BASE,'admin');
  const read=s.feedback(booking.id);
  assert.equal(read.notes,'상담 내용\n\n합의한 후속 작업');
  assert.match(s.markdown({id:booking.id}),/합의한 후속 작업/);
  assert.doesNotMatch(s.markdown({id:booking.id}),/### 후속 할 일/);
  const saved=s.saveFeedback('admin',booking.id,{notes:read.notes,privateNotes:'수정한 비공개 메모',version:read.version});
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='feedback'").get().n,0);
  s.saveFeedback('admin',booking.id,{notes:saved.notes+'\n결과 보완',privateNotes:saved.privateNotes,version:saved.version});
  const mail=s.db.prepare("SELECT body FROM outbox WHERE kind='feedback'").get().body;
  assert.match(mail,/합의한 후속 작업/);
  assert.doesNotMatch(mail,/비공개 메모/);
  assert.equal(s.feedback(booking.id).status,'completed');
});
