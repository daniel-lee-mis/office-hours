import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_WEEKLY,FLEX_WEEKLY,validateWeekly,makeSlots} from '../src/schedule.mjs';
import {Store} from '../src/database.mjs';

test('operating ranges accept every quarter-hour length from one to two hours',()=>{
  for(const flexible of [false,true])for(const length of [60,75,90,105,120]){
    const endMinutes=12*60+length;
    const end=String(Math.floor(endMinutes/60))+':'+String(endMinutes%60).padStart(2,'0');
    const rule=validateWeekly(DEFAULT_WEEKLY.map(row=>({...row,...(row.weekday===4?{flexible,end}:{})})))[4];
    assert.equal(rule.end,end);
    if(flexible)assert.equal(makeSlots(rule).length,length/15);
  }
});

test('enabled schedules reject off-grid clock times and lengths outside 60 through 120 minutes',()=>{
  for(const flexible of [false,true])for(const [start,end] of [
    ['12:10','13:10'],['12:00','13:10'],['12:00','12:45'],['12:00','12:55'],
    ['12:00','14:15'],['12:00','14:30'],['22:45','23:30'],
  ])assert.throws(()=>validateWeekly(DEFAULT_WEEKLY.map(row=>({...row,...(row.weekday===4?{flexible,start,end}:{})}))),e=>e.code==='INVALID_SCHEDULE');
});

test('closed weekdays may retain old timing but cannot be enabled without meeting the new limits',()=>{
  const weekly=DEFAULT_WEEKLY.map(row=>({...row,enabled:false,end:'12:55'}));
  assert.equal(validateWeekly(weekly).filter(row=>row.enabled).length,0);
  weekly[4].enabled=true;
  assert.throws(()=>validateWeekly(weekly),e=>e.code==='INVALID_SCHEDULE');
});

test('extending to two hours preserves booked dates and adds capacity on unbooked dates',t=>{
  const store=new Store(':memory:',{initialWeekly:FLEX_WEEKLY,clock:()=>Date.parse('2026-11-12T13:00:00+09:00')});t.after(()=>store.close());
  for(const id of ['a','b'])store.upsertIdentity(id,id+'@example.invalid');
  const fields={studentId:'ST0001',name:'학생',department:'경영',contactPhone:'010-0000-0000',question:'상담 요청'};
  const booking=store.create('a',{...fields,date:'2026-11-19',start:'12:00',duration:15},'limits-snapshot-before');
  const queued=store.db.prepare('SELECT COUNT(*) n FROM outbox').get().n;
  const settings=store.settings();settings.weekly[4].end='14:00';store.saveSettings('prof',settings);
  assert.equal(store.schedule('2026-11-19').end,'13:00');
  assert.equal(store.view(store.booking(booking.id)).slot.end,'12:15');
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM outbox').get().n,queued);
  const future=store.availability().find(day=>day.date==='2026-11-26');
  assert.equal(future.rule.end,'14:00');assert.equal(future.capacity,8);
  assert.ok(future.options[45].some(option=>option.start==='13:15'));
  const later=store.create('b',{...fields,studentId:'ST0002',date:'2026-11-26',start:'13:15',duration:45},'limits-booking-after');
  assert.equal(later.slot.end,'14:00');
});
