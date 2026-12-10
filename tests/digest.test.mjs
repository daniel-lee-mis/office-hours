import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {Store} from '../src/database.mjs';
import {AbsenceDomain} from '../src/absence-domain.mjs';
import {MailError,MailWorker} from '../src/mail.mjs';
import {loadConfig} from '../src/config.mjs';
import {FLEX_WEEKLY} from '../src/schedule.mjs';

function fixture(t,weekly=FLEX_WEEKLY){
  let time=Date.parse('2026-11-13T15:00:00+09:00');
  const store=new Store(':memory:',{clock:()=>time,initialWeekly:weekly,location:'경영관 301호'});t.after(()=>store.close());
  const admin='teacher@example.invalid',student='student@example.invalid';store.upsertIdentity('s',student);
  const fields={date:'2026-11-19',start:'12:00',duration:15,studentId:'202600001',name:'학생',contactPhone:'010-1234-5678',department:'경영',question:'상담할 내용'};
  const deliveries=[],config={mailMode:'gog',digestRecipient:admin};
  const worker=new MailWorker(store,config,async item=>{deliveries.push(item);return {id:'receipt-'+deliveries.length};});
  const book=(extra={})=>store.create('s',{...fields,...extra},'student-weekly-report');
  const reports=()=>deliveries.filter(item=>item.recipient===admin);
  return {store,admin,student,fields,book,deliveries,config,worker,reports,at:value=>{time=Date.parse(value+'+09:00');}};
}

test('professor report is sent exactly 24 hours before office-hours start and not every morning',async t=>{
  const f=fixture(t);await f.worker.once();
  for(const value of ['2026-11-14T09:00:00','2026-11-17T09:00:00']){f.at(value);assert.equal(await f.worker.once(),false);}
  f.at('2026-11-18T11:59:59');const booking=f.book();await f.worker.once();
  assert.equal(f.deliveries[0].recipient,f.student);
  assert.equal(await f.worker.once(),false);
  f.at('2026-11-18T12:00:00');assert.equal(await f.worker.once(),true);
  assert.throws(()=>f.store.update('s',booking.id,{...f.fields,question:'마감 이후 수정',version:booking.version}),{status:409});
  assert.equal(f.reports().length,1);
  const report=f.reports()[0];assert.equal(report.subject,'[발신전용] 오피스아워 신청현황 — 2026-11-19');
  assert.match(report.body,/2026-11-18 12:00 기준 신청현황/);assert.match(report.body,/2026-11-19 12:00~13:00/);
  assert.match(report.body,/예약 취소는 각 오피스아워 시작 1시간 전까지/);
  assert.equal(await f.worker.once(),true); // student's separate 24-hour reminder for a 12:00 appointment
  assert.equal(await f.worker.once(),false);assert.equal(f.reports().length,1);
  assert.equal(loadConfig({}).digestRecipient,'digest@example.test');
});

test('student intake, date change and cancellation remain immediate; cancelled applicants are absent from the weekly report',async t=>{
  const f=fixture(t),first=f.book();await f.worker.once();
  const moved=f.store.update('s',first.id,{...f.fields,date:'2026-11-26',version:first.version});await f.worker.once();
  f.store.cancel('s',moved.id,moved.version);await f.worker.once();
  assert.deepEqual(f.deliveries.map(item=>item.recipient),[f.student,f.student,f.student]);
  f.at('2026-11-14T09:00:00');assert.equal(await f.worker.once(),false);
  f.at('2026-11-18T12:00:00');await f.worker.once();
  assert.match(f.reports()[0].body,/현재 신청 없음/);
  assert.doesNotMatch(f.reports()[0].body,/상담할 내용|학생|2026-11-26|변경|→/);
});

test('report uses current applicant details including multiline requests instead of daily change snapshots',async t=>{
  const f=fixture(t),first=f.book();await f.worker.once();
  f.at('2026-11-18T11:30:00');
  const request='자료를 두 가지로 나눴습니다.\n어느 기준이 적절한지 궁금합니다.';
  const changed={...f.fields,question:request,topic:'수업 관련',referenceLink:'https://example.org/course',version:first.version};
  const updated=f.store.update('s',first.id,changed);await f.worker.once();
  f.at('2026-11-18T12:00:00');await f.worker.once();
  const report=f.reports()[0];
  for(const value of [request,'학번: 202600001','학과: 경영','이메일: '+f.student,'연락처: 010-1234-5678','장소: 경영관 301호','상담 주제: 수업 관련',changed.referenceLink])assert.ok(report.body.includes(value));
  assert.doesNotMatch(report.body,/상담할 내용|변동사항|개인 메모/);
  f.at('2026-11-18T12:01:00');f.store.cancel('s',updated.id,updated.version);
  for(let i=0;i<4;i++)await f.worker.once();
  assert.equal(f.reports().length,1);
  assert.ok(f.deliveries.some(item=>item.kind==='cancelled'));
});

test('unchanged applicants are included; cancelled applicants and their earlier time are omitted',async t=>{
  const f=fixture(t),a=f.book();await f.worker.once();
  f.store.upsertIdentity('b','b@example.invalid');
  f.store.create('b',{...f.fields,name:'유지된 신청자',studentId:'202600002',start:'12:15'},'unchanged-applicant');
  f.store.cancel('s',a.id,a.version);for(let i=0;i<3;i++)await f.worker.once();
  f.at('2026-11-18T12:00:00');await f.worker.once();
  assert.match(f.reports()[0].body,/12:15~12:30  유지된 신청자/);
  assert.doesNotMatch(f.reports()[0].body,/12:00~12:15|변경/);
});

test('shared courses and multiple operating days produce one combined report per week',async t=>{
  const weekly=FLEX_WEEKLY.map(row=>({...row,enabled:[4,5].includes(row.weekday)})),f=fixture(t,weekly);
  const course=f.store.saveCourse('prof',{title:'MIS개론',year:2026,term:'fall',poolId:1,active:true});
  f.book();await f.worker.once();f.store.upsertIdentity('b','b@example.invalid');
  f.store.create('b',{...f.fields,name:'다른 과목 신청자',studentId:'202600002',date:'2026-11-20',courseId:course.id},'shared-weekly-applicant');await f.worker.once();
  f.at('2026-11-18T12:00:00');await f.worker.once();
  assert.equal(f.reports().length,1);assert.match(f.reports()[0].body,/2026-11-19 12:00~13:00/);assert.match(f.reports()[0].body,/2026-11-20 12:00~13:00/);assert.match(f.reports()[0].body,/다른 과목 신청자/);
  f.at('2026-11-19T12:00:00');for(let i=0;i<5;i++)await f.worker.once();assert.equal(f.reports().length,1);
});

test('Monday sessions are reported on Sunday and a new week permits exactly one new report',async t=>{
  const f=fixture(t,FLEX_WEEKLY.map(row=>({...row,enabled:row.weekday===1})));await f.worker.once();
  f.at('2026-11-15T11:59:59');assert.equal(await f.worker.once(),false);
  f.at('2026-11-15T12:00:00');await f.worker.once();assert.match(f.reports()[0].subject,/2026-11-16/);
  f.at('2026-11-22T12:00:00');await f.worker.once();assert.equal(f.reports().length,2);assert.match(f.reports()[1].subject,/2026-11-23/);
});

test('report follows changed operating start but keeps frozen booked-date start',async t=>{
  const f=fixture(t);await f.worker.once();const settings=f.store.settings();Object.assign(settings.weekly[4],{start:'13:30',end:'15:00'});f.store.saveSettings('prof',settings);
  f.at('2026-11-18T12:00:00');assert.equal(await f.worker.once(),false);
  f.at('2026-11-18T13:30:00');await f.worker.once();assert.match(f.reports()[0].body,/2026-11-19 13:30~15:00/);
  const g=fixture(t);g.book();await g.worker.once();const changed=g.store.settings();Object.assign(changed.weekly[4],{start:'13:30',end:'15:00'});g.store.saveSettings('prof',changed);
  g.at('2026-11-18T12:00:00');await g.worker.once();assert.match(g.reports()[0].body,/2026-11-19 12:00~13:00/);
});

test('closed sessions and weeks with no operating course send no professor report',async t=>{
  const f=fixture(t);await f.worker.once();f.store.setDay('prof','2026-11-19',true,'미운영');
  f.at('2026-11-18T12:00:00');assert.equal(await f.worker.once(),false);assert.equal(f.reports().length,0);
  const g=fixture(t,FLEX_WEEKLY.map(row=>({...row,enabled:false})));await g.worker.once();g.at('2026-11-18T12:00:00');assert.equal(await g.worker.once(),false);
});

test('legacy daily pending reports are retired without changing student mail',async t=>{
  const f=fixture(t);f.book();
  f.store.db.prepare('INSERT INTO professor_digest(day,recipient,subject,body,available,updated) VALUES(?,?,?,?,?,?)').run('2026-11-12',f.admin,'old daily','old roster',0,0);
  await f.worker.once();assert.equal(f.deliveries[0].recipient,f.student);
  assert.equal(f.store.db.prepare('SELECT state FROM professor_digest').get().state,'skipped');
  f.at('2026-11-14T09:00:00');assert.equal(await f.worker.once(),false);
});

test('no retroactive professor mail on activation; downtime catch-up expires at session start',async t=>{
  const f=fixture(t);f.at('2026-11-19T08:00:00');assert.equal(await f.worker.once(),false);
  f.at('2026-11-25T12:00:00');await f.worker.once();assert.equal(f.reports().length,1);assert.match(f.reports()[0].subject,/2026-11-26/);
  const g=fixture(t);await g.worker.once();g.at('2026-11-19T08:00:00');await g.worker.once();assert.equal(g.reports().length,1);
  const h=fixture(t);await h.worker.once();h.at('2026-11-19T12:00:00');assert.equal(await h.worker.once(),false);assert.equal(h.reports().length,0);
});

test('definite report failure refreshes latest details on retry; uncertainty never resends automatically',async t=>{
  const f=fixture(t),booking=f.book();await f.worker.once();f.at('2026-11-18T12:00:00');let attempts=0;const bodies=[];
  const worker=new MailWorker(f.store,f.config,async item=>{
    assert.equal(item.recipient,f.admin);
    attempts++;bodies.push(item.body);if(attempts===1)throw new MailError('일시 오류');return {id:'retry-receipt'};
  });
  await worker.once();assert.equal(f.store.db.prepare('SELECT state FROM professor_weekly_reports').get().state,'retry');
  f.at('2026-11-18T12:00:10');f.store.cancel('s',booking.id,booking.version);
  f.at('2026-11-18T12:01:00');await worker.once();assert.equal(attempts,2);
  assert.match(bodies[0],/상담할 내용/);assert.match(bodies[1],/현재 신청 없음/);
  const g=fixture(t);g.store.assignSlot('prof',1,{date:g.fields.date,rank:1,name:'이메일 없는 학생',duration:15},'no-email-weekly-assignment');await g.worker.once();
  g.at('2026-11-18T12:00:00');let calls=0;
  const uncertain=new MailWorker(g.store,g.config,async()=>{calls++;throw new MailError('결과 불명',true);});
  await uncertain.once();g.at('2026-11-18T12:05:00');assert.equal(await uncertain.once(),false);assert.equal(calls,1);
  assert.equal(g.store.db.prepare('SELECT state FROM professor_weekly_reports').get().state,'uncertain');
});

test('weekly report claim is atomic across workers and remains sent after database reopen',async t=>{
  const folder=mkdtempSync(path.join(tmpdir(),'officehour-weekly-report-')),file=path.join(folder,'test.sqlite');let now=Date.parse('2026-11-13T15:00:00+09:00'),store;
  t.after(()=>{store?.close();rmSync(folder,{recursive:true});});
  store=new Store(file,{initialWeekly:FLEX_WEEKLY,clock:()=>now});
  const config={mailMode:'gog',digestRecipient:'prof@example.invalid'};await new MailWorker(store,config,async()=>{throw Error('not due');}).once();
  now=Date.parse('2026-11-18T12:00:00+09:00');let count=0;
  const send=async()=>{count++;return {id:'atomic-receipt'};};
  await Promise.all([new MailWorker(store,config,send).once(),new MailWorker(store,config,send).once()]);assert.equal(count,1);
  store.close();store=new Store(file,{initialWeekly:FLEX_WEEKLY,clock:()=>now});
  assert.equal(await new MailWorker(store,config,send).once(),false);assert.equal(count,1);
});

test('report timing follows office-hours start even when the first applicant chose a later time',async t=>{
  const f=fixture(t);f.book({start:'12:45'});await f.worker.once();
  f.at('2026-11-18T12:00:00');await f.worker.once();
  assert.equal(f.reports().length,1);assert.match(f.reports()[0].body,/12:45~13:00  학생/);
  f.at('2026-11-18T12:45:00');for(let i=0;i<3;i++)await f.worker.once();assert.equal(f.reports().length,1);
});

test('pending retries are skipped after a session closes or starts',async t=>{
  for(const closed of [true,false]){
    const f=fixture(t);await f.worker.once();f.at('2026-11-18T12:00:00');
    const worker=new MailWorker(f.store,f.config,async()=>{throw new MailError('일시 오류');});await worker.once();
    if(closed){f.store.setDay('prof','2026-11-19',true,'미운영');f.at('2026-11-18T12:01:00');}
    else f.at('2026-11-19T12:00:00');
    assert.equal(await worker.once(),false);
    assert.equal(f.store.db.prepare('SELECT state FROM professor_weekly_reports').get().state,'skipped');
  }
});

function absenceFixture(t) {
  const f=fixture(t);
  f.config.absenceEnabled=true;
  const domain=new AbsenceDomain(f.store,{files:{},production:true});
  const lecture=domain.lectureConfig(1);
  lecture.weekly=lecture.weekly.map(day=>({...day,enabled:day.day===4,start:'09:00',end:'12:00'}));
  domain.saveLecture('instructor',1,lecture);
  let nextId=202600001;
  const add=(state='pending',deadline)=>{
    const studentNumber=String(nextId++);
    const student=domain.authenticateGoogle('login-'+studentNumber,studentNumber+'@example.test');
    domain.onboard(student,{studentNumber,name:'가상 학생',department:'경영학과',agreement:true});
    const item=domain.report(student,{courseId:1,date:'2026-11-26',category:'illness',reason:'비공개 상세 사유',responsibility:true,privacy:true});
    f.store.db.prepare('UPDATE proto_absences SET state=?,deadline=? WHERE id=?').run(state,deadline??item.deadline,item.id);
    return item.id;
  };
  return {...f,add};
}

test('absence report is sent once per Monday and Friday at noon, using only actionable cases',async t=>{
  const f=absenceFixture(t);
  const pastDeadline=Date.parse('2026-11-26T23:59:59.999+09:00');
  f.add('submitted');
  f.add('submitted');
  f.add('pending',pastDeadline);
  f.add('supplement_expired',pastDeadline);
  f.add('pending');
  f.add('supplement_requested');
  f.add('processed');
  f.add('answered');
  f.add('rejected');
  for (const value of ['2026-11-27T11:59:59','2026-11-28T12:00:00','2026-11-29T12:00:00']) {
    f.at(value);
    assert.equal(await f.worker.once(),false);
  }
  f.at('2026-11-27T12:00:00');
  const send=async item=>{f.deliveries.push(item);return {id:'synthetic'};};
  await Promise.all([f.worker.once(),new MailWorker(f.store,f.config,send).once()]);
  assert.equal(f.reports().length,1);
  const [report]=f.reports();
  assert.equal(report.subject,'[발신전용] 유고결석 처리 필요 4건 — 2026-11-27');
  assert.match(report.body,/2026-11-27 12:00 \(한국 시간\)/);
  assert.match(report.body,/2026-11-26 수업 · 검토 대기 2건/);
  assert.match(report.body,/증빙 미제출 마감 1건/);
  assert.match(report.body,/보완 미제출 마감 1건/);
  assert.match(report.body,/\/absence\.html/);
  assert.doesNotMatch(report.body,/비공개 상세 사유|가상 학생|202600001|@example|첨부파일/);
  assert.equal(await f.worker.once(),false);
  f.at('2026-11-30T11:59:59');
  assert.equal(await f.worker.once(),false);
  f.at('2026-11-30T12:00:00');
  assert.equal(await f.worker.once(),true);
  assert.equal(f.reports().length,2);
  assert.match(f.reports()[1].subject,/2026-11-30/);
  assert.equal(await f.worker.once(),false);
});

test('absence report skips a noon with only student-side work, and skips a retry after the teacher closes the case',async t=>{
  const f=absenceFixture(t);
  const waiting=f.add();
  f.add('supplement_requested');
  const store=f.store;
  const change=state=>store.db.prepare('UPDATE proto_absences SET state=? WHERE id=?').run(state,waiting);
  f.at('2026-11-27T12:00:00');
  assert.equal(await f.worker.once(),false);
  change('submitted');
  f.at('2026-11-27T13:00:00');
  assert.equal(await f.worker.once(),false);
  f.at('2026-11-30T12:00:00');
  const failing=new MailWorker(store,f.config,async()=>{throw new MailError('일시 오류');});
  assert.equal(await failing.once(),true);
  assert.equal(store.db.prepare("SELECT state FROM professor_absence_reports WHERE day='2026-11-30'").get().state,'retry');
  change('processed');
  f.at('2026-11-30T12:01:00');
  assert.equal(await f.worker.once(),false);
  assert.equal(f.reports().length,0);
  assert.deepEqual(store.db.prepare('SELECT state FROM professor_absence_reports ORDER BY day').all().map(r=>r.state),['skipped','skipped']);
});
