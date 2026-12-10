import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {inTerm,validateCourse} from '../src/courses.mjs';
import {CalendarWorker,CalendarError} from '../src/calendar.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const BASE=Date.parse('2026-11-06T10:00:00+09:00');
const fields={date:'2026-11-12',studentId:'202600001',name:'테스트',contactPhone:'010-1234-5678',department:'경영',question:'상담 질문'};
function setup(t){let now=BASE;const s=new Store(':memory:',{clock:()=>now});t.after(()=>s.close());for(const u of ['a','b','c','d','e'])s.upsertIdentity(u,u+'@example.invalid');return {s,time:v=>now=v};}
const course=(s,poolId=1)=>s.saveCourse('admin',{title:'MIS개론',year:2026,term:'fall',active:true,poolId});
const book=(s,u='a',courseId=1)=>s.create(u,{...fields,courseId,studentId:'20260000'+u},'test-booking-key-'+u+'-'+courseId);
test('archive follows the end of the last month in Korea, including winter rollover and custom gaps',t=>{
 const {s,time}=setup(t);
 const winter=s.saveCourse('prof',{title:'겨울',year:2026,term:'winter',active:true,poolId:1});
 const custom=s.saveCourse('prof',{title:'특강',year:2026,term:'custom',months:[11,3],active:true,poolId:1});
 time(Date.parse('2026-08-01T00:00:00+09:00'));assert.equal(s.course(custom.id).archived,false);
 time(Date.parse('2026-12-01T00:00:00+09:00'));assert.equal(s.course(custom.id).archived,true);
 time(Date.parse('2027-01-31T23:59:59+09:00'));assert.equal(s.course(winter.id).archived,false);
 time(Date.parse('2027-02-01T00:00:00+09:00'));assert.deepEqual(s.courses(),[]);
 assert.ok(s.courses(true).every(c=>c.archived));
});
test('manual archive preserves history, restore reopens the course, purge protects upcoming bookings and outstanding notifications',t=>{
 const {s}=setup(t),c=course(s),b=book(s,'a',c.id);
 const manage=(action,config={})=>s.manageCourse('prof',c.id,{action,version:s.course(c.id).version,historyCount:1},config);
 manage('archive');assert.ok(!s.courses().some(v=>v.id===c.id));assert.equal(s.mine('a')[0].courseOpen,false);
 assert.match(s.markdown({courseId:c.id}),/상담 질문/);assert.throws(()=>book(s,'b',c.id));
 manage('restore');assert.ok(s.courses().some(v=>v.id===c.id));
 assert.throws(()=>manage('delete'),e=>e.code==='COURSE_IN_USE');
 s.adminCancel('prof',b.id,b.version,'테스트 정리');
 assert.throws(()=>manage('delete',{calendarMode:'gog'}),e=>e.code==='COURSE_SYNC');
 assert.throws(()=>manage('delete',{mailMode:'gog'}),e=>e.code==='COURSE_SYNC');
 manage('delete');assert.deepEqual(s.mine('a'),[]);assert.equal(s.course(1).pool_id,1);
 assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM requests').get().n,0);
});
test('deleting the last course is permanent across restart and the professor can open a new one',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'oh-empty-')),file=path.join(dir,'courses.sqlite');let s;
 try{s=new Store(file,{clock:()=>BASE});s.manageCourse('prof',1,{action:'delete',version:s.course(1).version,historyCount:0});
 s.close();s=new Store(file,{clock:()=>BASE});assert.deepEqual(s.courses(true),[]);
 assert.ok(course(s).id>1);}finally{s?.close();rmSync(dir,{recursive:true});}
});
test('semester presets, winter rollover, and custom months',()=>{
 for(const [term,yes,no] of [['spring','2026-06-30','2026-07-01'],['summer','2026-07-01','2026-08-01'],['winter','2027-01-31','2026-01-31'],['fall','2026-09-01','2027-09-01']]){const c=validateCourse({title:'과목',year:2026,term,active:true});assert.ok(inTerm(yes,c));assert.equal(inTerm(no,c),false);}
 const c=validateCourse({title:'특강',year:2026,term:'custom',months:[2,8],active:true});assert.ok(inTerm('2026-08-01',c));assert.equal(inTerm('2026-09-01',c),false);assert.throws(()=>validateCourse({...c,months:[]}));
});
test('shared courses share three seats and cancellation shifts across courses',t=>{
 const {s}=setup(t),c=course(s);const a=book(s),b=book(s,'b',c.id);book(s,'c',c.id);assert.throws(()=>book(s,'d'),e=>e.code==='FULL');assert.equal(s.availability(c.id)[0].remaining,0);assert.equal(b.rank,2);s.cancel('a',a.id,1);assert.equal(s.view(s.booking(b.id)).slot.start,'12:00');assert.equal(s.adminData(fields.date,c.id).bookings.length,2);assert.doesNotMatch(s.markdown({courseId:c.id}),/비즈니스시스템분석및설계/);
});
test('separate schedules prevent collisions and allow distinct times',t=>{
 const {s}=setup(t),c=course(s,0);const legacy=s.settings(c.pool_id);Object.assign(legacy.weekly[4],{flexible:false,end:'13:00',buffer:5,maxBookings:3});s.saveSettings('admin',legacy,c.pool_id);book(s);assert.throws(()=>book(s,'b',c.id),e=>e.code==='TIME_CONFLICT');const w=s.settings(c.pool_id);Object.assign(w.weekly[4],{start:'14:00',end:'15:00'});s.saveSettings('admin',w,c.pool_id);assert.equal(book(s,'b',c.id).slot.start,'14:00');
});
test('private notes survive feedback email and unchanged saves do not resend',t=>{
 const {s}=setup(t),b=book(s);const f=s.saveFeedback('admin',b.id,{version:0,notes:'학생용 안내',nextSteps:'다음 단계',privateNotes:'교수자비밀'});assert.equal(f.status,'completed');assert.equal(s.view(s.booking(b.id)).interviewStatus,'completed');const mail=s.db.prepare("SELECT * FROM outbox WHERE kind='feedback'").get();assert.equal(mail.recipient,'a@example.invalid');assert.match(mail.subject,/^\[발신전용\]/);assert.match(mail.body,/회신이 불가/);assert.match(mail.body,/학생용 안내/);assert.doesNotMatch(mail.body,/교수자비밀/);
 s.saveFeedback('admin',b.id,{...f,privateNotes:'수정한 비공개 메모'});s.saveFeedback('admin',b.id,s.feedback(b.id));assert.equal(s.db.prepare("SELECT count(*) n FROM outbox WHERE kind='feedback'").get().n,1);assert.doesNotMatch(JSON.stringify(s.mine('a')),/수정한 비공개/);
});
test('teacher cancellation requires memo, preserves it, and keeps later times after cutoff',t=>{
 const {s,time}=setup(t),a=book(s),b=book(s,'b');assert.throws(()=>s.adminCancel('admin',a.id,1,''));time(Date.parse('2026-11-12T11:01:00+09:00'));s.adminCancel('admin',a.id,1,'개별 상담 취소');assert.equal(s.booking(b.id).rank,2);assert.equal(s.view(s.booking(a.id)).interviewStatus,'cancelled');assert.match(s.markdown({id:a.id}),/개별 상담 취소/);assert.deepEqual(s.availability()[0].bookedRanks,[2]);assert.throws(()=>s.saveFeedback('admin',a.id,{notes:'피드백',nextSteps:'',version:0}),e=>e.code==='CANCELLED');
});
test('specific-day closure cancels all shared courses and also works for empty dates',t=>{
 const {s}=setup(t),c=course(s);book(s);book(s,'b',c.id);s.setDay('admin',fields.date,true,'학회 참석',c.id);assert.ok(s.availability()[0].operatingClosed);assert.equal(s.db.prepare("SELECT count(*) n FROM bookings WHERE state='active'").get().n,0);assert.throws(()=>book(s,'c'),e=>e.code==='DAY_CLOSED');s.setDay('admin','2026-12-31',true,'미운영');assert.ok(s.exceptions().some(d=>d.date==='2026-12-31'&&d.closed));s.setDay('admin',fields.date,false,'',c.id);assert.equal(s.availability()[0].remaining,3);
});
test('inactive course cannot accept new bookings but permits existing cancellation',t=>{
 const {s}=setup(t),b=book(s),c=s.course();s.saveCourse('admin',{...c,poolId:c.pool_id,active:false});assert.throws(()=>book(s,'b'),e=>e.code==='INVALID_DATE');s.cancel('a',b.id,1);assert.equal(s.booking(b.id).state,'cancelled');
});
test('cross-course same student records survive restart and old private feedback migration',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'oh-migration-')),file=path.join(dir,'test.sqlite');let s;
 try{s=new Store(file,{clock:()=>BASE});s.upsertIdentity('a','a@example.invalid');const c=course(s),b=book(s);book(s,'a',c.id);s.db.prepare("INSERT INTO feedback(booking_id,notes,next_steps,updated,actor) VALUES(?,?,?,?,?)").run(b.id,'기존 비밀','이전 할 일',BASE,'admin');s.db.prepare("DELETE FROM app_meta WHERE key='multicourse-v3'").run();s.close();s=new Store(file,{clock:()=>BASE});assert.equal(s.feedback(b.id).notes,'');assert.match(s.feedback(b.id).privateNotes,/기존 비밀/);assert.equal(s.mine('a').length,2);assert.equal(s.db.prepare("SELECT count(*) n FROM outbox WHERE kind='feedback'").get().n,0);}finally{s?.close();rmSync(dir,{recursive:true});}
});
const config={calendarMode:'gog',calendarId:'primary'};
test('calendar creates, updates same event after resequence, then deletes on cancellation',async t=>{
 const {s}=setup(t),a=book(s),b=book(s,'b'),calls=[];const worker=new CalendarWorker(s,config,async args=>{calls.push(args);return args[0]==='events'?{events:[]}:{event:{id:'event-'+calls.length}};});await worker.once();await worker.once();assert.equal(calls.filter(x=>x[0]==='create').length,2);assert.ok(calls.find(x=>x[0]==='create').includes('2026-11-12T12:00:00+09:00'));s.cancel('a',a.id,1);await worker.once();await worker.once();assert.ok(calls.some(x=>x[0]==='delete'));assert.ok(calls.some(x=>x[0]==='update'&&x.includes('2026-11-12T12:00:00+09:00')));assert.equal(s.db.prepare('SELECT state FROM calendar_sync WHERE booking_id=?').get(b.id).state,'synced');
});
test('uncertain create is looked up before retry and never blindly duplicated',async t=>{
 const {s,time}=setup(t),b=book(s);let creates=0,found=false;
 const worker=new CalendarWorker(s,config,async args=>{if(args[0]==='events')return {events:found?[{id:'recovered'}]:[]};if(args[0]==='create'){creates++;throw new CalendarError('응답 소실',true);}return {id:'recovered'};});await worker.once();time(BASE+60001);await worker.once();assert.equal(creates,1);assert.equal(s.db.prepare('SELECT state FROM calendar_sync').get().state,'uncertain');found=true;time(BASE+180002);await worker.once();assert.equal(creates,1);assert.equal(s.db.prepare('SELECT event_id FROM calendar_sync WHERE booking_id=?').get(b.id).event_id,'recovered');
});
test('in-flight booking change is synchronized again and disabled mode never calls gog',async t=>{
 const {s}=setup(t),b=book(s);const off=new CalendarWorker(s,{calendarMode:'disabled'},()=>{throw Error('must not run');});assert.equal(await off.once(),false);
 const worker=new CalendarWorker(s,config,async args=>{if(args[0]==='events')return [];if(args[0]==='create')s.adminCancel('admin',b.id,1,'취소');return {id:'event-1'};});await worker.once();assert.equal(s.db.prepare('SELECT state FROM calendar_sync').get().state,'pending');await worker.once();assert.equal(s.db.prepare('SELECT state FROM calendar_sync').get().state,'synced');
});
