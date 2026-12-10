import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/database.mjs';
import { FLEX_WEEKLY } from '../src/schedule.mjs';

const first='2026-11-12',next='2026-11-19';
const bookingAt=Date.parse('2026-11-11T14:15:00+09:00');
const cancellationAt=Date.parse('2026-11-12T13:15:00+09:00');
const closed={code:'CLOSED'};
const input=(student,date=first,start='14:15')=>({date,start,duration:15,studentId:'20260000'+student,name:'학생'+student,contactPhone:'010-1234-5678',department:'경영학부',question:'면담 요청 내용'});

function fixture(t){
  let now=bookingAt-1;
  const store=new Store(':memory:',{clock:()=>now,initialWeekly:FLEX_WEEKLY});
  t.after(()=>store.close());
  const schedule=store.settings();
  Object.assign(schedule.weekly[4],{start:'14:15',end:'15:15'});
  store.saveSettings('instructor',schedule);
  for(const id of [1,2,3])store.upsertIdentity('u'+id,`student${id}@example.invalid`);
  return {
    store,
    clock:value=>{now=value;},
    create:(student,date=first,start='14:15')=>store.create('u'+student,input(student,date,start),`request-for-student-${student}-${date}`),
  };
}

test('cutoffs use the saved office-hours start even for a later slot, and close at distinct boundaries',t=>{
  const {store,clock,create}=fixture(t);
  const firstBooking=create(1),laterBooking=create(2,first,'15:00');
  const open=store.availability().find(day=>day.date===first);
  assert.equal(open.canBook,true);
  assert.equal(open.bookingDeadline,'2026-11-11 14:15');
  assert.equal(open.cancellationDeadline,'2026-11-12 13:15');
  assert.equal(open.deadline,open.cancellationDeadline);
  assert.equal(laterBooking.bookingDeadline,open.bookingDeadline);
  const mail=store.db.prepare("SELECT body FROM outbox WHERE booking_id=? AND kind='booked'").get(laterBooking.id).body;
  assert.match(mail,/신청·변경 마감: 2026-11-11 14:15 전까지/);
  assert.match(mail,/취소 마감: 2026-11-12 13:15까지/);

  const config=store.settings();
  Object.assign(config.weekly[4],{start:'15:15',end:'16:15'});
  store.saveSettings('instructor',config);
  assert.equal(store.bookingIntake(next).bookingDeadline,'2026-11-18 15:15');
  clock(bookingAt);
  const date=store.availability().find(day=>day.date===first);
  assert.equal(date.canBook,false);
  assert.equal(date.closed,true);
  assert.equal(date.operatingClosed,false);
  assert.equal(date.remaining,0);
  assert.deepEqual(date.options,{15:[],30:[],45:[]});
  assert.equal(store.bookingIntake(first).canBook,false);
  assert.throws(()=>create(3),closed);
  assert.throws(()=>store.update('u2',laterBooking.id,{...laterBooking,question:'수정'}),closed);
  assert.equal(store.mine('u2')[0].canChange,false);
  assert.equal(store.mine('u2')[0].canCancel,true);

  clock(cancellationAt);
  assert.equal(store.cancel('u1',firstBooking.id,1).state,'cancelled');
  clock(cancellationAt+1);
  assert.equal(store.mine('u2')[0].canCancel,false);
  assert.throws(()=>store.cancel('u2',laterBooking.id,1),closed);
});

test('moving a booking after either date closes leaves the original and notification records intact',t=>{
  const {store,clock,create}=fixture(t);
  const a=create(1),b=create(2,next);
  clock(bookingAt);
  assert.throws(()=>store.update('u1',a.id,{...input(1,next),version:a.version}),closed);
  assert.throws(()=>store.update('u2',b.id,{...input(2,first),version:b.version}),closed);
  assert.equal(store.mine('u1')[0].state,'active');
  assert.equal(store.mine('u2')[0].date,next);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM outbox').get().total,2);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM calendar_sync WHERE version<>1').get().total,0);
});

test('cutoff is rechecked at write time and never permits a partially accepted booking',t=>{
  const {store,clock,create}=fixture(t);
  const choose=store.chooseAppointment.bind(store);
  store.chooseAppointment=(...args)=>{
    const choice=choose(...args);
    clock(bookingAt);
    return choice;
  };
  assert.throws(()=>create(1),closed);
  assert.deepEqual(store.mine('u1'),[]);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS total FROM outbox').get().total,0);
  assert.equal(store.user('u1').name,'');
});

test('professor assignment and cancellation keep their existing controls after student intake closes',t=>{
  const {store,clock}=fixture(t);
  clock(bookingAt);
  assert.equal(store.adminData(first).canAssign,true);
  const firstAssigned=store.assignSlot('instructor',1,{date:first,rank:1,name:'지정 학생'},'assignment-key-before-cutoff');
  assert.equal(firstAssigned.canChange,false);
  assert.equal(firstAssigned.canCancel,false);
  clock(cancellationAt+1);
  assert.equal(store.adminData(first).canAssign,false);
  assert.throws(()=>store.assignSlot('instructor',1,{date:first,rank:2,name:'다른 지정 학생'},'assignment-key-after-cutoff'),closed);
  assert.equal(store.adminCancel('instructor',firstAssigned.id,firstAssigned.version,'교수자 취소').state,'cancelled');
});
