import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../src/database.mjs';
import {cleanReferenceLink} from '../src/rules.mjs';
import {CalendarWorker} from '../src/calendar.mjs';
const now=Date.parse('2026-11-07T12:00:00+09:00');
const fields={date:'2026-11-12',studentId:'TEST0001',name:'학생',contactPhone:'010-1234-5678',department:'경영',question:'사전 질문'};
function fixture(t){const s=new Store(':memory:',{clock:()=>now,location:'교수자 안내'});t.after(()=>s.close());s.upsertIdentity('student','student@example.invalid');return s;}
test('consultation topic follows the request through intake, edit, move, admin review and export',t=>{
 const s=fixture(t);
 assert.throws(()=>s.create('student',{...fields,topic:'unknown'},'invalid-topic-0001'),e=>e.code==='INVALID_TOPIC');
 const b=s.create('student',{...fields,topic:'진로 관련'},'details-topic-0001');
 assert.match(s.db.prepare("SELECT body FROM outbox WHERE kind='booked'").get().body,/상담 주제: 진로 관련/);
 const edited=s.update('student',b.id,{...fields,topic:'기타',version:b.version});
 const moved=s.update('student',b.id,{...fields,date:'2026-11-26',version:edited.version});
 const record=s.adminData(moved.date).bookings.find(row=>row.id===moved.id);
 assert.equal(record.topic,'기타');assert.equal(record.question,fields.question);
 assert.match(s.markdown({id:moved.id}),/상담 주제: 기타/);
});
test('reference URL is optional and only HTTP(S) without credentials is accepted',()=>{
 assert.equal(cleanReferenceLink(), '');assert.equal(cleanReferenceLink('  '),'');
 assert.equal(cleanReferenceLink(' https://example.org/report?part=1&view=2 '),'https://example.org/report?part=1&view=2');
 for(const link of ['javascript:alert(1)','data:text/html,hello','file:///C:/test','https://user:pass@example.org','//example.org','https://example.org/\nfoo',123,'https://'+'a'.repeat(2000)])assert.throws(()=>cleanReferenceLink(link),e=>e.code==='INVALID_LINK');
});
test('location is shared by pool and snapshots persist for existing bookings; link survives changes and moves',t=>{
 const s=fixture(t),c=s.saveCourse('admin',{title:'MIS',year:2026,term:'fall',active:true,poolId:1});
 let settings=s.settings();s.saveSettings('admin',{...settings,location:'경영관 301호'});
 assert.equal(s.settings(s.course(c.id).pool_id).location,'경영관 301호');
 const b=s.create('student',{...fields,referenceLink:'https://example.org/report'},'details-booking-0001');
 assert.equal(b.location,'경영관 301호');assert.equal(s.mine('student')[0].referenceLink,'https://example.org/report');
 settings=s.settings();s.saveSettings('admin',{...settings,location:'온라인 상담'});
 assert.equal(s.view(s.booking(b.id)).location,'경영관 301호');
 const changed=s.update('student',b.id,{...fields,referenceLink:'https://example.org/new',version:1});
 assert.equal(changed.referenceLink,'https://example.org/new');assert.equal(changed.location,'경영관 301호');
 const moved=s.update('student',b.id,{...fields,date:'2026-11-26',referenceLink:changed.referenceLink,version:changed.version});
 assert.equal(moved.referenceLink,changed.referenceLink);assert.equal(moved.location,'온라인 상담');
 const removed=s.update('student',moved.id,{...fields,date:moved.date,referenceLink:'',version:moved.version});assert.equal(removed.referenceLink,'');
 assert.match(s.markdown(),/경영관 301호/);assert.match(s.markdown(),/https:\/\/example.org\/new/);
 assert.throws(()=>s.saveSettings('admin',{...s.settings(),location:'x\ny'}),e=>e.code==='INVALID_LOCATION');
});
test('result-only feedback omits empty follow-up text; email and calendar use booked location',async t=>{
 const s=fixture(t);s.saveSettings('admin',{...s.settings(),location:'경영관 301호'});
 const b=s.create('student',{...fields,referenceLink:'https://example.org/doc'},'details-booking-0002');
 s.saveFeedback('admin',b.id,{notes:'상담 결과만 전달합니다.',nextSteps:'',privateNotes:'비공개',version:0});
 assert.equal(s.feedback(b.id).status,'completed');
 const mail=s.db.prepare("SELECT body FROM outbox WHERE kind='feedback'").get().body;
 assert.match(mail,/상담 결과만 전달합니다/);assert.match(mail,/경영관 301호/);assert.match(mail,/https:\/\/example.org\/doc/);assert.doesNotMatch(mail,/후속 할 일|내용 없음|비공개/);
 const calls=[],worker=new CalendarWorker(s,{calendarMode:'gog',calendarId:'primary'},async args=>{calls.push(args);return args[0]==='events'?[]:{id:'test-event'};});
 await worker.once();const create=calls.find(c=>c[0]==='create');assert.equal(create[create.indexOf('--location')+1],'경영관 301호');
});
test('location and reference link survive database reopen',()=>{
 const dir=mkdtempSync(path.join(tmpdir(),'oh-details-')),file=path.join(dir,'test.sqlite');let s;
 try{s=new Store(file,{clock:()=>now});s.upsertIdentity('student','student@example.invalid');s.saveSettings('admin',{...s.settings(),location:'301호'});
 const b=s.create('student',{...fields,referenceLink:'https://example.org/doc'},'details-booking-0003');s.close();s=new Store(file,{clock:()=>now});
 assert.equal(s.settings().location,'301호');assert.equal(s.view(s.booking(b.id)).location,'301호');assert.equal(s.view(s.booking(b.id)).referenceLink,'https://example.org/doc');
 }finally{s?.close();rmSync(dir,{recursive:true});}
});

test('student contact is mandatory on intake, retained on edits and moves, and exported',t=>{
 const s=fixture(t);
 for(const contactPhone of [undefined,'','invalid','123','010\n12345678']){
   assert.throws(()=>s.create('student',{...fields,contactPhone},'phone-required-request'),e=>e.code==='INVALID_PHONE');
 }
 const b=s.create('student',{...fields,contactPhone:' +82 10-1234-5678 '},'phone-valid-request');
 assert.equal(b.contactPhone,'+82 10-1234-5678');
 assert.equal(s.create('student',{...fields,contactPhone:' +82 10-1234-5678 '},'phone-valid-request').id,b.id);
 const {contactPhone,...legacyInput}=fields;
 const edited=s.update('student',b.id,{...legacyInput,version:b.version});
 assert.equal(edited.contactPhone,b.contactPhone);
 const moved=s.update('student',b.id,{...fields,date:'2026-11-26',contactPhone:'010-8765-4321',version:edited.version});
 assert.equal(s.adminData(moved.date).bookings[0].contactPhone,'010-8765-4321');
 assert.match(s.markdown({id:moved.id}),/연락처: 010-8765-4321/);
 assert.throws(()=>s.update('student',moved.id,{...fields,date:moved.date,contactPhone:'',version:moved.version}),e=>e.code==='INVALID_PHONE');
});
test('old bookings without contact can still be edited and moved',t=>{
 const s=fixture(t),b=s.create('student',fields,'phone-legacy-request');
 s.db.prepare("UPDATE bookings SET contact_phone='' WHERE id=?").run(b.id);
 const {contactPhone,...old}=fields;
 const edited=s.update('student',b.id,{...old,version:b.version,question:'기존 예약 수정'});
 assert.equal(edited.contactPhone,'');
 const moved=s.update('student',b.id,{...old,date:'2026-11-26',version:edited.version});
 assert.equal(moved.contactPhone,'');
});
