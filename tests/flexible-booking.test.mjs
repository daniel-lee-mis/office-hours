import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../src/database.mjs';
import {FLEX_WEEKLY,availableAppointments} from '../src/schedule.mjs';
import {CalendarWorker} from '../src/calendar.mjs';
import {MailWorker} from '../src/mail.mjs';

const date='2026-11-19',now=Date.parse('2026-11-12T13:00:00+09:00');
function fixture(t){
  const s=new Store(':memory:',{clock:()=>now,location:'A301'});t.after(()=>s.close());
  s.saveSettings('prof',{...s.settings(),weekly:FLEX_WEEKLY});
  const fields={date,studentId:'ST0001',name:'학생',department:'경영',contactPhone:'010-1234-5678',question:'상담 요청'};
  const book=(id,start,duration,extra={})=>{
    s.upsertIdentity(id,id+'@example.invalid');
    return s.create(id,{...fields,studentId:'ST00'+id,start,duration,...extra},'flexible-request-'+id);
  };
  return {s,fields,book};
}

test('empty hour offers only the two edges for each duration',()=>{
  for(const [duration,starts] of [[15,['12:00','12:45']],[30,['12:00','12:30']],[45,['12:00','12:15']]]){
    assert.deepEqual(availableAppointments(FLEX_WEEKLY[4],[],duration).map(s=>s.start),starts);
  }
  assert.throws(()=>availableAppointments(FLEX_WEEKLY[4],[],20),e=>e.code==='INVALID_DURATION');
});
test('interior starts are rejected and a long booking occupies every covered block',t=>{
  const {s,book}=fixture(t);
  assert.throws(()=>book('a','12:15',15),e=>e.code==='SLOT_UNAVAILABLE');
  const b=book('a','12:00',45);
  assert.equal(b.slot.end,'12:45');assert.equal(b.duration,45);
  const day=s.availability().find(d=>d.date===date);
  assert.deepEqual(day.bookedRanks,[1,2,3]);assert.equal(day.remaining,1);
  assert.deepEqual(day.options[15].map(slot=>slot.start),['12:45']);
  assert.deepEqual(day.options[30],[]);
  assert.throws(()=>book('b','12:15',30),e=>e.code==='SLOT_UNAVAILABLE');
  book('b','12:45',15);assert.equal(s.availability().find(d=>d.date===date).remaining,0);
});
test('cancellation reopens the gap without moving another confirmed appointment',t=>{
  const {s,book}=fixture(t),a=book('a','12:00',30),b=book('b','12:45',15);
  s.cancel('a',a.id,a.version);
  assert.equal(s.view(s.booking(b.id)).slot.start,'12:45');assert.equal(s.booking(b.id).version,b.version);
  assert.deepEqual(s.bookingOptions(date,30).map(slot=>slot.start),['12:00','12:15']);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM outbox WHERE kind='moved'").get().n,0);
});
test('an unchanged start remains editable after a cancellation joins the free intervals',t=>{
  const {s,fields,book}=fixture(t),a=book('a','12:00',15),b=book('b','12:15',15);
  s.cancel('a',a.id,a.version);
  const edited=s.update('b',b.id,{...fields,studentId:'ST00b',date,version:b.version,start:'12:15',duration:15,question:'수정 내용'});
  assert.equal(edited.slot.start,'12:15');assert.equal(edited.question,'수정 내용');
});
test('duration edits and date changes atomically release old occupancy and retain contact',t=>{
  const {s,fields,book}=fixture(t),a=book('a','12:00',30);book('b','12:45',15);
  assert.throws(()=>s.update('a',a.id,{...fields,version:a.version,start:'12:00',duration:60}),e=>e.code==='INVALID_DURATION');
  assert.equal(s.view(s.booking(a.id)).slot.end,'12:30');
  const edited=s.update('a',a.id,{...fields,version:a.version,start:'12:00',duration:45});
  assert.equal(edited.slot.end,'12:45');
  const moved=s.update('a',a.id,{...fields,date:'2026-11-26',start:'12:30',duration:30,version:edited.version});
  assert.equal(moved.slot.end,'13:00');assert.equal(moved.contactPhone,fields.contactPhone);
  assert.equal(s.booking(a.id).state,'cancelled');
});
test('shared courses and separate schedules both protect overlapping intervals',t=>{
  const {s,book}=fixture(t);
  const shared=s.saveCourse('prof',{title:'MIS',year:2026,term:'fall',poolId:1,active:true});
  const other=s.saveCourse('prof',{title:'독립',year:2026,term:'fall',poolId:0,active:true});
  book('a','12:00',30);
  assert.throws(()=>book('b','12:15',15,{courseId:shared.id}),e=>e.code==='SLOT_UNAVAILABLE');
  assert.throws(()=>book('c','12:00',30,{courseId:other.id}),e=>e.code==='SLOT_UNAVAILABLE');
  book('b','12:45',15,{courseId:shared.id});
});
test('closing a shared day preserves each cancelled appointment interval in booking history',t=>{
  const {s,book}=fixture(t);
  const shared=s.saveCourse('prof',{title:'MIS',year:2026,term:'fall',poolId:1,active:true});
  const first=book('a','12:00',45),last=book('b','12:45',15,{courseId:shared.id});
  s.setDay('prof',date,true,'미운영',shared.id);
  const cancelled=s.db.prepare("SELECT booking_id,previous_slot FROM booking_events WHERE kind='day_cancelled' ORDER BY booking_id").all();
  assert.deepEqual(cancelled.map(row=>[row.booking_id,row.previous_slot]),[
    [first.id,date+' 12:00~12:45'],[last.id,date+' 12:45~13:00'],
  ]);
});
test('request replay includes start and duration and does not duplicate a reservation',t=>{
  const {s,book}=fixture(t),a=book('a','12:30',30);
  assert.equal(book('a','12:30',30).id,a.id);
  assert.throws(()=>book('a','12:00',30),e=>e.code==='REQUEST_CONFLICT');
  assert.equal(s.db.prepare("SELECT count(*) n FROM bookings WHERE state='active'").get().n,1);
});
test('professor assignment supports long consultations and prevents overlap',t=>{
  const {s,book}=fixture(t);
  const b=s.assignSlot('prof',1,{date,rank:1,name:'지정 학생',duration:45},'flexible-assignment-key');
  assert.equal(b.slot.end,'12:45');assert.equal(b.duration,45);
  assert.throws(()=>book('a','12:15',15),e=>e.code==='SLOT_UNAVAILABLE');
  assert.equal(book('a','12:45',15).slot.end,'13:00');
});
test('long consultation duration reaches mail, Calendar, Markdown and reminder',async t=>{
  const {s,book}=fixture(t),b=book('a','12:00',45),calls=[];
  const worker=new CalendarWorker(s,{calendarMode:'gog',calendarId:'primary'},async args=>{calls.push(args);return args[0]==='events'?{events:[]}:{id:'test-event'};});
  await worker.once();
  assert.ok(calls.find(args=>args[0]==='create').includes(date+'T12:45:00+09:00'));
  assert.match(s.db.prepare('SELECT body FROM outbox WHERE booking_id=?').get(b.id).body,/12:00~12:45/);
  assert.match(s.markdown({id:b.id}),/12:00–12:45/);
  s.db.prepare("UPDATE outbox SET state='sent'").run();s.clock=()=>Date.parse('2026-11-18T12:00:00+09:00');
  const sent=[];await new MailWorker(s,{mailMode:'gog'},async item=>{sent.push(item);return{id:'reminder'};}).once();
  assert.match(sent[0].body,/12:00~12:45/);
});
test('long appointments and legacy timetable snapshots survive database reopen',()=>{
  const folder=mkdtempSync(path.join(tmpdir(),'flexible-booking-')),file=path.join(folder,'state.sqlite');let s;
  try{
    s=new Store(file,{clock:()=>now});s.upsertIdentity('a','a@example.invalid');
    const old=s.create('a',{date,studentId:'ST0001',name:'학생',department:'경영',contactPhone:'010-1234-5678',question:'이전 예약'},'legacy-snapshot-request');
    s.saveSettings('prof',{...s.settings(),weekly:FLEX_WEEKLY});
    assert.equal(s.view(s.booking(old.id)).slot.end,'12:15');
    s.upsertIdentity('b','b@example.invalid');
    const b=s.create('b',{date:'2026-11-26',studentId:'ST0002',name:'학생',department:'경영',contactPhone:'010-1234-5678',question:'신규 예약',start:'12:15',duration:45},'new-flexible-request');
    s.close();s=new Store(file,{clock:()=>now});
    assert.equal(s.view(s.booking(b.id)).slot.end,'13:00');assert.equal(s.view(s.booking(b.id)).duration,45);
    assert.equal(s.schedule(date).flexible,undefined);
  }finally{s?.close();rmSync(folder,{recursive:true});}
});
