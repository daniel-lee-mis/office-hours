import test from 'node:test';
import assert from 'node:assert/strict';
import {Store} from '../src/database.mjs';
import {AbsenceDomain,DAY} from '../src/absence-domain.mjs';
import {AbsenceWorker,DriveEvidenceFiles} from '../src/absence-runtime.mjs';
import {MailError} from '../src/mail.mjs';

test('Drive rejects a shared folder before writing and never relies on its link',async ()=>{
  const config={absenceDriveFolder:'folder-a12345',absenceDriveClient:'drive-output',
    gogExecutable:'gog',mailAccount:'owner@example.com',absenceScannerExecutable:'scan'};
  const called=[];
  const execute=async (file,args)=>{
    called.push({file,args});
    if(file==='scan')return {};
    assert.ok(args.includes('drive-output'));
    return {stdout:JSON.stringify({permissions:[
      {type:'user',role:'owner',emailAddress:config.mailAccount},{type:'anyone',role:'reader'},
    ]})};
  };
  await assert.rejects(new DriveEvidenceFiles(config,execute).put(Buffer.from('sample')),/restricted/);
  assert.deepEqual(called.map(c=>c.args[1]),[undefined,'permissions']);
});

test('Drive cleanup treats the installed CLI file-not-found response as already removed',async ()=>{
  const id='synthetic-evidence-id';
  const execute=async ()=>{
    throw Object.assign(new Error('Command failed'),{stderr:'Google API error (404 notFound): File not found: '+id});
  };
  const files=new DriveEvidenceFiles({gogExecutable:'gog',mailAccount:'owner@example.com'},execute);
  await assert.rejects(files.drive(['get',id]),{notFound:true});
  await files.remove(id);
});

test('opening an old private Drive attachment restores its submitted filename',async ()=>{
  const id='old-evidence-id';
  const account='owner@example.com';
  const expected='-유고결석 신청서.pdf';
  let name='123e4567-e89b-12d3-a456-426614174000.pdf';
  let renames=0;
  const execute=async (_command,args)=>{
    const [service,action]=args;
    assert.equal(service,'drive');
    if(action==='permissions')return {stdout:JSON.stringify({permissions:[{type:'user',role:'owner',emailAddress:account}]})};
    if(action==='get')return {stdout:JSON.stringify({file:{id,name,mimeType:'application/pdf'}})};
    assert.deepEqual(args.slice(-3),['--',id,expected]);
    name=expected;
    renames++;
    return {stdout:'{}'};
  };
  const files=new DriveEvidenceFiles({gogExecutable:'gog',mailAccount:account},execute);
  const url='https://drive.google.com/file/d/'+id+'/view';
  assert.equal(await files.viewer(id,expected),url);
  assert.equal(name,expected);
  assert.equal(await files.viewer(id,expected),url);
  assert.equal(renames,1);
});

test('attendance queue filters stale reminders and superseded results and does not retry uncertain sends',async t=>{
  let now=Date.parse('2026-11-19T08:00:00+09:00');
  const store=new Store(':memory:',{clock:()=>now});
  const domain=new AbsenceDomain(store,{files:{},production:true});
  t.after(()=>store.close());
  const student=domain.authenticateGoogle('real-id','student@example.com');
  domain.onboard(student,{studentNumber:'202601011',name:'가상 학생',department:'경영학과',agreement:true});
  const course=domain.lectureConfig(1);
  course.weekly=course.weekly.map(d=>({...d,enabled:d.day===4,start:'09:00',end:'12:00'}));
  domain.saveLecture('instructor',1,course);
  const report=domain.report(student,{courseId:1,date:'2026-11-26',category:'other',
    reason:'비공개 처리 확인',responsibility:true,privacy:true});
  const sent=[];
  const worker=new AbsenceWorker(store,domain,{},async item=>{
    sent.push(item);
    if(sent.length===2)throw new MailError('unknown',true);
    return {id:'mail-id'};
  });
  assert.equal(await worker.once(),true);
  now=report.deadline-DAY;
  await domain.maintenance(now);
  domain.process('instructor',report.id,{state:'rejected',version:report.version,note:'비공개 메모'});
  assert.equal(await worker.once(),true);
  assert.match(sent[1].body,/처리 결과: 반려/);
  assert.doesNotMatch(sent[1].body,/비공개/);
  assert.equal(sent[1].recipient,'student@example.com');
  now+=DAY*2;
  assert.equal(await worker.once(),false);
  assert.deepEqual(store.db.prepare('SELECT state FROM absence_mail_delivery ORDER BY id').all().map(row=>row.state),
    ['sent','skipped','uncertain']);
});

test('deadline notice update refreshes queued wording and preserves delivered message bodies',t=>{
  const now=Date.parse('2026-11-19T08:00:00+09:00');
  const store=new Store(':memory:',{clock:()=>now});
  t.after(()=>store.close());
  const domain=new AbsenceDomain(store,{files:{},production:true});
  const student=domain.authenticateGoogle('google-id','student@example.test');
  domain.onboard(student,{studentNumber:'202601011',name:'가상 학생',department:'경영학과',agreement:true});
  const course=domain.lectureConfig(1);
  course.weekly=course.weekly.map(d=>({...d,enabled:d.day===4,start:'09:00',end:'12:00'}));
  domain.saveLecture('instructor',1,course);
  const report=domain.report(student,{courseId:1,date:'2026-11-26',category:'other',
    reason:'테스트 사유',responsibility:true,privacy:true});
  new AbsenceWorker(store,domain,{});
  const previous='기한까지 PDF를 제출하지 않으면 미제출로 마감되며 해당 수업은 결석 처리됩니다.';
  store.db.prepare("UPDATE proto_mail SET body=? WHERE kind='receipt'").run(previous);
  store.db.prepare("INSERT INTO absence_mail_delivery(id,state,available,updated) SELECT id,'sent',created,created FROM proto_mail WHERE kind='receipt'").run();
  domain.mail(domain.row(report.id),'reminder-daily-2026-11-20-1','이전 리마인드 본문',previous,now);

  new AbsenceWorker(store,domain,{});
  const messages=domain.mailbox(student);
  assert.match(messages.find(item=>item.kind.startsWith('reminder-daily-')).body,/학교 제출기한 이내라면 담당 교수에게 문의/);
  assert.equal(messages.find(item=>item.kind==='receipt').body,previous);
});
