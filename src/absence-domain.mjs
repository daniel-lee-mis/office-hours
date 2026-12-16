import {randomUUID} from 'node:crypto';
import {mkdir,readFile,writeFile,unlink} from 'node:fs/promises';
import path from 'node:path';
import {fail,kstDate} from './rules.mjs';
import {inTerm} from './courses.mjs';

export const DAY=86400000;
const EVIDENCE_DAYS=7;
// The entire seventh calendar day after the selected class is available in Korea time.
const evidenceDeadlineFor=date=>Date.parse(`${date}T00:00:00+09:00`)+(EVIDENCE_DAYS+1)*DAY-1;
const formatDeadline=deadline=>`${kstDate(deadline)} 23:59 (한국 시간)`;
export const AFTER_SITE_DEADLINE='사이트 접수 마감 후에도 학교 제출기한 이내라면 담당 교수에게 문의해 주세요.';
export const EVIDENCE_CLOSING_NOTICE='기한까지 PDF를 제출하지 않으면 사이트에서 증빙 미제출로 마감됩니다. '+AFTER_SITE_DEADLINE;
const missedEvidence=production=>production?EVIDENCE_CLOSING_NOTICE:'기한 내 PDF 미제출 시 증빙 미제출로 마감되며, 출결은 교수자가 확인합니다.';
const receiptMessage=(courseTitle,date,start,end,deadline,production)=>[
  '신고가 접수되었습니다. 신고 내용은 접수 시 확정됩니다. 출결 반영 여부는 교수자가 확인합니다.',
  `수업: ${courseTitle} / ${date} ${start}~${end}`,
  `PDF 제출기한: ${formatDeadline(deadline)}까지 (해당 수업일 기준 7일)`,
  '유고결석신청서 PDF는 필수이며, 증빙자료 PDF를 함께 제출할 수 있습니다.',
  missedEvidence(production),
].join('\n');
export const TYPES={illness:'질병·상해',menstrual:'생리',family:'경조사',military:'병역',school:'학교행사',other:'기타'};
export const STATES={pending:'증빙 제출 대기',submitted:'검토 대기',supplement_requested:'보완 요청',supplement_expired:'보완 마감',processed:'반영 완료',answered:'처리 완료',rejected:'반려',expired:'미제출 마감'};
export const RESPONSIBILITY='신청내용과 첨부서류의 정확성 및 완결성을 확인할 책임은 제출자 본인에게 있습니다. 오기·오타·누락·잘못된 서류 첨부·판독 불가 여부를 제출 전에 반드시 확인해 주세요. 제출한 파일은 교체할 수 없으며, 교수자의 보완요청을 받은 경우 지정 기한까지 서류를 추가 제출할 수 있습니다. 제출 오류·누락 또는 제출기한 미준수 등 제출자의 사유로 발생하는 불이익은 제출자 본인의 책임입니다.';
export const PRODUCTION_NOTICE_VERSION='absence-2026-11-30-v2';
const supplementable=new Set(['pending','submitted','expired','supplement_requested','supplement_expired']);
const dateOK=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
const clean=(v,min,max,label)=>{if(typeof v!=='string'||v.trim().length<min||v.trim().length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v))fail(400,'FIELDS',label+'을 확인해 주세요.');return v.trim();};
function singleLineProfileField(value,min,max,label){
  const field=clean(value,min,max,label);
  if(/[\r\n]/.test(field))fail(400,'FIELDS',label+'을 한 줄로 입력해 주세요.');
  return field;
}
const minute=s=>/^([01]\d|2[0-3]):[0-5]\d$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):NaN;
function studentCourseFilter(courseId){
  if(courseId===undefined)return {where:'1=1',args:[]};
  const unassigned=courseId===null;
  const courseCondition=unassigned?'':' AND course_id=?';
  const membership=`EXISTS(SELECT 1 FROM proto_student_courses WHERE student_id=p.id${courseCondition})
    OR EXISTS(SELECT 1 FROM proto_absences WHERE student_id=p.id${courseCondition})
    OR EXISTS(SELECT 1 FROM bookings WHERE user_id=p.id${courseCondition})`;
  if(unassigned)return {where:`NOT (${membership})`,args:[]};
  return {where:`(${membership})`,args:[courseId,courseId,courseId]};
}
function filenamePart(value,maxBytes){
  const clean=value.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f]/g,'-').replace(/\s+/g,' ').trim();
  let result='', length=0;
  for(const character of clean){
    length+=Buffer.byteLength(character);
    if(length>maxBytes)break;
    result+=character;
  }
  return result.trim();
}
function evidenceFilename(stem,number){
  return stem+(number>1?'_'+String(number).padStart(2,'0'):'')+'.pdf';
}
export function validateEvidencePdf(bytes){
  if(bytes.length<50||bytes.subarray(0,5).toString()!=='%PDF-'||!bytes.subarray(-2048).toString('latin1').includes('%%EOF'))fail(400,'INVALID_PDF','PDF 형식을 확인해 주세요.');
  // The production scanner inspects OpenAction as a PDF object, including page destinations.
  if(/\/(JavaScript|JS|Launch|EmbeddedFile|AA|RichMedia|Encrypt)\b/.test(bytes.toString('latin1')))fail(400,'UNSAFE_PDF','암호 또는 실행 기능이 있는 PDF는 제출할 수 없습니다.');
}
export class PrivateFiles{
  constructor(root){this.root=path.resolve(root);}
  file(key){if(!/^[a-f0-9-]{36}\.pdf$/.test(key))throw Error('Invalid private key');return path.join(this.root,key);}
  async put(bytes){await mkdir(this.root,{recursive:true});const key=randomUUID()+'.pdf';try{await writeFile(this.file(key),bytes,{flag:'wx',mode:0o600});}catch(e){await this.remove(key);throw e;}return key;}
  async get(key){return readFile(this.file(key));}
  async remove(key){try{await unlink(this.file(key));}catch(e){if(e.code!=='ENOENT')throw e;}}
}

export class AbsenceDomain{
  constructor(base,{privateDir,files,production=false,identityOnly=false,purgeEnabled=!production,noticeVersion=PRODUCTION_NOTICE_VERSION}={}){
    this.base=base;this.db=base.db;this.files=files??(privateDir?new PrivateFiles(privateDir):null);
    this.production=production;this.purgeEnabled=purgeEnabled;this.noticeVersion=noticeVersion;
    if(production&&this.db.prepare("SELECT 1 FROM app_meta WHERE key='absence-prototype-seed-v1'").get())throw new Error('Prototype data must not be used for production absences');
    if(identityOnly)return;
    if(production&&!this.files)throw new Error('An evidence store is required for production absences');
    this.db.exec(`
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS proto_students(id TEXT PRIMARY KEY REFERENCES users(id),student_number TEXT NOT NULL UNIQUE,name TEXT NOT NULL,department TEXT NOT NULL,retired INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proto_student_courses(student_id TEXT NOT NULL REFERENCES proto_students(id) ON DELETE CASCADE,course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,PRIMARY KEY(student_id,course_id));
      CREATE INDEX IF NOT EXISTS bookings_user_course ON bookings(user_id,course_id);
      CREATE TABLE IF NOT EXISTS proto_identities(login_id TEXT PRIMARY KEY,email TEXT NOT NULL UNIQUE,student_id TEXT REFERENCES proto_students(id),disabled INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS proto_rejoin(login_id TEXT PRIMARY KEY REFERENCES proto_identities(login_id),student_id TEXT NOT NULL REFERENCES proto_students(id),state TEXT NOT NULL DEFAULT 'pending',created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proto_lectures(course_id INTEGER PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,start_date TEXT NOT NULL,end_date TEXT NOT NULL,weekly TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS proto_closed(course_id INTEGER NOT NULL,date TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(course_id,date));
      CREATE TABLE IF NOT EXISTS proto_absences(id TEXT PRIMARY KEY,student_id TEXT NOT NULL REFERENCES proto_students(id),course_id INTEGER NOT NULL REFERENCES courses(id),lecture_date TEXT NOT NULL,lecture_start TEXT NOT NULL,lecture_end TEXT NOT NULL,category TEXT NOT NULL,reason TEXT NOT NULL,state TEXT NOT NULL,created INTEGER NOT NULL,deadline INTEGER NOT NULL,submitted INTEGER,processed INTEGER,actor TEXT,note TEXT NOT NULL DEFAULT '',reply TEXT NOT NULL DEFAULT '',retention INTEGER NOT NULL,version INTEGER NOT NULL DEFAULT 1,notice_version TEXT NOT NULL,UNIQUE(student_id,course_id,lecture_date));
      CREATE TABLE IF NOT EXISTS proto_documents(id TEXT PRIMARY KEY,absence_id TEXT NOT NULL REFERENCES proto_absences(id) ON DELETE CASCADE,name TEXT NOT NULL,bytes INTEGER NOT NULL,file_key TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS proto_document_metadata(document_id TEXT PRIMARY KEY REFERENCES proto_documents(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('application','evidence')),submitted_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proto_mail(id INTEGER PRIMARY KEY,absence_id TEXT NOT NULL REFERENCES proto_absences(id) ON DELETE CASCADE,student_id TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,recipient TEXT NOT NULL DEFAULT '',UNIQUE(absence_id,kind));
      CREATE TABLE IF NOT EXISTS proto_audit(id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,entity_id TEXT NOT NULL,detail TEXT NOT NULL,created INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proto_purges(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS proto_maintenance_failures(id TEXT PRIMARY KEY,attempts INTEGER NOT NULL,last_attempt INTEGER NOT NULL);
    `);
    if(!this.db.prepare("SELECT sql FROM sqlite_master WHERE name='proto_lectures'").get().sql.includes('ON DELETE CASCADE'))this.db.exec(`
      ALTER TABLE proto_lectures RENAME TO proto_lectures_early;
      CREATE TABLE proto_lectures(course_id INTEGER PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,start_date TEXT NOT NULL,end_date TEXT NOT NULL,weekly TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
      INSERT INTO proto_lectures SELECT * FROM proto_lectures_early;
      DROP TABLE proto_lectures_early;
    `);
    this.db.exec('CREATE TRIGGER IF NOT EXISTS proto_course_cleanup AFTER DELETE ON courses BEGIN DELETE FROM proto_closed WHERE course_id=old.id; END;');
    if(!this.db.prepare('PRAGMA table_info(proto_mail)').all().some(column=>column.name==='recipient'))this.db.exec("ALTER TABLE proto_mail ADD COLUMN recipient TEXT NOT NULL DEFAULT ''");
    if(!this.db.prepare('PRAGMA table_info(proto_absences)').all().some(column=>column.name==='reply'))this.db.exec("ALTER TABLE proto_absences ADD COLUMN reply TEXT NOT NULL DEFAULT ''");
    this.base.tx(()=>{
      const columns=table=>new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(column=>column.name));
      const absences=columns('proto_absences');
      if(!absences.has('supplement_reason'))this.db.exec("ALTER TABLE proto_absences ADD COLUMN supplement_reason TEXT NOT NULL DEFAULT ''");
      if(!absences.has('supplement_deadline'))this.db.exec('ALTER TABLE proto_absences ADD COLUMN supplement_deadline INTEGER');
    });
    this.base.tx(()=>{
      const pending=this.db.prepare("SELECT id,lecture_date,lecture_start,lecture_end,course_id,deadline FROM proto_absences WHERE state='pending'").all();
      for(const row of pending){
        const deadline=evidenceDeadlineFor(row.lecture_date);
        if(row.deadline===deadline)continue;
        this.db.prepare('UPDATE proto_absences SET deadline=?,version=version+1 WHERE id=?').run(deadline,row.id);
        const message=receiptMessage(this.base.course(row.course_id).title,row.lecture_date,row.lecture_start,row.lecture_end,deadline,this.production);
        this.db.prepare("UPDATE proto_mail SET body=? WHERE absence_id=? AND kind='receipt'").run(this.previewMailBody(message),row.id);
        this.audit('scheduler','deadline_updated',row.id,{before:row.deadline,after:deadline});
      }
    });
  }
  audit(actor,action,entity,detail={}){this.db.prepare('INSERT INTO proto_audit(actor,action,entity_id,detail,created) VALUES(?,?,?,?,?)').run(actor,action,entity,JSON.stringify(detail),this.base.clock());}
  identity(loginId){return this.db.prepare('SELECT * FROM proto_identities WHERE login_id=?').get(loginId);}
  authenticateGoogle(sub,email){return this.base.tx(()=>{
    if(typeof sub!=='string'||!sub||typeof email!=='string'||!email.trim()||(this.production&&sub.startsWith('demo-')))
      fail(403,'ACCOUNT','로그인한 계정을 확인해 주세요.');
    const identity=this.identity(sub);
    if(identity?.disabled)fail(403,'ACCOUNT_RETIRED','교수자가 이용 중지한 계정입니다. 새 구글계정으로 재가입해 주세요.');
    const address=email.trim().toLowerCase();
    const linked=this.db.prepare('SELECT login_id FROM proto_identities WHERE email=? COLLATE NOCASE AND login_id<>?').get(address,sub);
    if(linked)fail(409,'ACCOUNT_EMAIL','계정을 연결할 수 없습니다. 교수자에게 문의해 주세요.');
    if(!identity)this.db.prepare('INSERT INTO proto_identities(login_id,email) VALUES(?,?)').run(sub,address);
    else if(identity.email!==address)this.db.prepare('UPDATE proto_identities SET email=? WHERE login_id=?').run(address,sub);
    const userId=identity?.student_id||sub;
    this.base.upsertIdentity(userId,address);
    return userId;
  });}
  ensureIdentity(user){
    if(!user)return null;
    const identity=this.identity(user.id);
    if(identity)return identity;
    if(!this.production||user.id.startsWith('demo-'))return null;
    const address=user.email.trim().toLowerCase();
    if(this.db.prepare('SELECT 1 FROM proto_identities WHERE email=? COLLATE NOCASE').get(address))return null;
    this.db.prepare('INSERT INTO proto_identities(login_id,email) VALUES(?,?)').run(user.id,address);
    return this.identity(user.id);
  }
  profile(userId){const p=this.db.prepare('SELECT * FROM proto_students WHERE id=?').get(userId);return p?{id:p.id,studentNumber:p.student_number,name:p.name,department:p.department,retired:!!p.retired}:null;}
  requireProfile(userId){const p=this.profile(userId);if(!p||p.retired)fail(403,'PROFILE_REQUIRED','기본정보 등록 또는 교수자의 가입 승인이 필요합니다.');return p;}
  onboard(userId,input){return this.base.tx(()=>{
    if(this.profile(userId))fail(409,'PROFILE_LOCKED','등록된 기본정보는 교수자가 정정합니다.');
    const identity=this.ensureIdentity(this.base.user(userId));
    if(!identity||identity.disabled||identity.student_id)fail(403,'ACCOUNT','로그인한 계정을 확인해 주세요.');
    if(this.rejoinStatus(userId))fail(409,'REJOIN_PENDING','재가입 승인 대기 중입니다.');
    const sid=clean(input.studentNumber,4,20,'학번');if(!/^\d{4,20}$/.test(sid))fail(400,'STUDENT_NUMBER','학번은 숫자 4~20자리로 입력해 주세요.');
    const name=singleLineProfileField(input.name,2,60,'이름'),department=singleLineProfileField(input.department,1,100,'학과');
    if(input.agreement!==true)fail(400,'AGREEMENT','계정정보 등록 안내를 확인해 주세요.');
    const existing=this.db.prepare('SELECT * FROM proto_students WHERE student_number=?').get(sid);
    if(existing){
      if(!existing.retired)fail(409,'DUPLICATE_STUDENT','이미 등록된 학번입니다. 교수자에게 문의해 주세요.');
      this.db.prepare("INSERT INTO proto_rejoin(login_id,student_id,created) VALUES(?,?,?) ON CONFLICT(login_id) DO UPDATE SET student_id=excluded.student_id,state='pending',created=excluded.created").run(userId,existing.id,this.base.clock());
      this.audit(userId,'rejoin_requested',existing.id);return {pending:true};
    }
    let course;
    if(input.courseId!==undefined){
      if(!Number.isSafeInteger(input.courseId)||input.courseId<1)fail(400,'COURSE','교과목을 선택해 주세요.');
      course=this.base.course(input.courseId);
      if(!course.active||course.archived)fail(404,'COURSE_NOT_FOUND','이용 가능한 교과목을 선택해 주세요.');
    }
    this.db.prepare('INSERT INTO proto_students(id,student_number,name,department,created) VALUES(?,?,?,?,?)').run(userId,sid,name,department,this.base.clock());
    if(course)this.db.prepare('INSERT INTO proto_student_courses(student_id,course_id) VALUES(?,?)').run(userId,course.id);
    this.db.prepare('UPDATE proto_identities SET student_id=? WHERE login_id=?').run(userId,userId);
    this.db.prepare('UPDATE users SET student_id=?,name=?,department=? WHERE id=?').run(sid,name,department,userId);
    this.audit(userId,'profile_registered',userId,{noticeVersion:this.noticeVersion});return {pending:false};
  });}
  rejoinStatus(userId){return this.db.prepare("SELECT state FROM proto_rejoin WHERE login_id=? AND state='pending'").get(userId)?.state||null;}
  students(courseId){
    const {where,args}=studentCourseFilter(courseId);
    return this.db.prepare(`SELECT p.*,u.email FROM proto_students p JOIN users u ON u.id=p.id WHERE ${where} ORDER BY p.created,p.student_number`)
      .all(...args).map(p=>({...this.profile(p.id),email:p.email}));
  }
  rejoinRequests(courseId){
    const {where,args}=studentCourseFilter(courseId);
    return this.db.prepare(`SELECT r.login_id,r.student_id,r.created,i.email,p.name,p.student_number FROM proto_rejoin r
      JOIN proto_identities i ON i.login_id=r.login_id JOIN proto_students p ON p.id=r.student_id WHERE r.state='pending' AND ${where}`).all(...args);
  }
  manageStudent(actor,id,input){return this.base.tx(()=>{
    const p=this.profile(id);if(!p)fail(404,'STUDENT','학생을 찾을 수 없습니다.');
    if(input.action==='retire'){
      if(p.retired)fail(409,'RETIRED','이미 이용 중지된 계정입니다.');
      this.db.prepare('UPDATE proto_students SET retired=1 WHERE id=?').run(id);
      this.db.prepare('UPDATE proto_identities SET disabled=1 WHERE student_id=?').run(id);
      this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      this.audit(actor,'account_retired',id);return;
    }
    if(input.action==='correct'){
      const number=clean(input.studentNumber,4,20,'학번');if(!/^\d{4,20}$/.test(number))fail(400,'STUDENT_NUMBER','학번은 숫자로 입력해 주세요.');
      const other=this.db.prepare('SELECT id FROM proto_students WHERE student_number=? AND id!=?').get(number,id);if(other)fail(409,'DUPLICATE_STUDENT','이미 등록된 학번입니다.');
      const name=singleLineProfileField(input.name,2,60,'이름'),department=singleLineProfileField(input.department,1,100,'학과'),reason=clean(input.reason,2,300,'정정 사유');
      this.db.prepare('UPDATE proto_students SET student_number=?,name=?,department=? WHERE id=?').run(number,name,department,id);
      this.db.prepare('UPDATE users SET student_id=?,name=?,department=? WHERE id=?').run(number,name,department,id);
      this.audit(actor,'profile_corrected',id,{before:p,after:{number,name,department},reason});return;
    }
    fail(400,'ACTION','처리 방식을 확인해 주세요.');
  });}
  approveRejoin(actor,loginId){return this.base.tx(()=>{
    const r=this.db.prepare("SELECT r.*,i.email FROM proto_rejoin r JOIN proto_identities i ON i.login_id=r.login_id WHERE r.login_id=? AND r.state='pending' AND i.disabled=0 AND i.student_id IS NULL").get(loginId);
    if(!r||!this.profile(r.student_id)?.retired)fail(409,'REJOIN','처리할 재가입 요청이 없습니다.');
    this.db.prepare('DELETE FROM sessions WHERE user_id IN (?,?)').run(r.student_id,loginId);
    this.db.prepare('UPDATE proto_identities SET disabled=1 WHERE student_id=?').run(r.student_id);
    this.db.prepare('UPDATE proto_identities SET student_id=?,disabled=0 WHERE login_id=?').run(r.student_id,loginId);
    this.db.prepare('UPDATE proto_students SET retired=0 WHERE id=?').run(r.student_id);
    this.db.prepare('UPDATE users SET email=? WHERE id=?').run(r.email,r.student_id);
    this.db.prepare("UPDATE proto_rejoin SET state='superseded' WHERE student_id=? AND state='pending' AND login_id<>?").run(r.student_id,loginId);
    this.db.prepare("UPDATE proto_rejoin SET state='approved' WHERE login_id=?").run(loginId);
    this.audit(actor,'rejoin_approved',r.student_id,{newLogin:loginId});
  });}
  lectureConfig(courseId){
    const c=this.base.course(courseId),saved=this.db.prepare('SELECT * FROM proto_lectures WHERE course_id=?').get(c.id);
    if(saved)return {courseId:c.id,startDate:saved.start_date,endDate:saved.end_date,weekly:JSON.parse(saved.weekly),version:saved.version};
    const [ey,em]=c.endMonth.split('-').map(Number),last=new Date(Date.UTC(ey,em,0)).toISOString().slice(0,10);
    return {courseId:c.id,startDate:`${c.year}-${String(Math.min(...c.months.filter(m=>c.term!=='winter'||m!==1))).padStart(2,'0')}-01`,endDate:last,weekly:Array.from({length:7},(_,day)=>({day,enabled:!this.production&&day===(c.id===1?4:1),start:c.id===1?'15:00':'10:00',end:c.id===1?'16:30':'11:30'})),version:0};
  }
  lectureExceptions(courseId){
    return this.db.prepare('SELECT date,reason FROM proto_closed WHERE course_id=? ORDER BY date').all(courseId);
  }
  saveLecture(actor,courseId,input,{insideTransaction=false,skipUnchanged=false,termChanged=false,exceptions}={}){
    const save=()=>{
      if(!input||typeof input!=='object'||Array.isArray(input))fail(400,'LECTURE','강의시간을 입력해 주세요.');
      const course=this.base.course(courseId),current=this.lectureConfig(courseId);
      if(!dateOK(input.startDate)||!dateOK(input.endDate)||input.startDate>input.endDate)fail(400,'LECTURE_DATES','강의 운영기간을 확인해 주세요.');
      if(!Array.isArray(input.weekly)||input.weekly.length!==7)fail(400,'LECTURE_WEEK','요일별 강의시간을 확인해 주세요.');
      const weekly=input.weekly.map((w,day)=>{
        if(!w||w.day!==day||typeof w.enabled!=='boolean'||!Number.isFinite(minute(w.start))||!Number.isFinite(minute(w.end))||minute(w.start)>=minute(w.end))fail(400,'LECTURE_TIME','강의 시작·종료 시각을 확인해 주세요.');
        return {day,enabled:w.enabled,start:w.start,end:w.end};
      });
      if(!weekly.some(w=>w.enabled))fail(400,'LECTURE_WEEK','운영 요일을 하나 이상 선택해 주세요.');
      const datesChanged=!current.version||current.startDate!==input.startDate||current.endDate!==input.endDate||termChanged;
      const scheduleChanged=datesChanged||weekly.some((row,day)=>['enabled','start','end'].some(key=>row[key]!==current.weekly[day]?.[key]));
      const changes=exceptions===undefined?null:this.validateLectureExceptions(courseId,input,exceptions);
      if(skipUnchanged&&!scheduleChanged&&!changes)return current;
      if(input.version!==current.version)fail(409,'STALE','강의 설정이 변경되었습니다. 다시 열어 주세요.');
      const term={year:course.year,term:course.term,months:course.months};
      if(datesChanged){
        if(!inTerm(input.startDate,term)||!inTerm(input.endDate,term))fail(400,'LECTURE_DATES','강의 운영기간은 선택한 학기의 개설 기간 안에 입력해 주세요.');
        const conflicts=this.db.prepare("SELECT DISTINCT date FROM bookings WHERE course_id=? AND state='active' AND date>=?").all(courseId,kstDate(this.base.clock()));
        const availability={...term,lectureStartDate:input.startDate,lectureEndDate:input.endDate};
        if(conflicts.some(({date})=>!inTerm(date,availability)))fail(409,'COURSE_BOOKINGS','운영기간 밖에 확정된 상담이 있습니다. 해당 예약을 확인한 뒤 운영기간을 변경해 주세요.');
      }
      this.db.prepare('INSERT INTO proto_lectures VALUES(?,?,?,?,1) ON CONFLICT(course_id) DO UPDATE SET start_date=excluded.start_date,end_date=excluded.end_date,weekly=excluded.weekly,version=proto_lectures.version+1').run(courseId,input.startDate,input.endDate,JSON.stringify(weekly));
      if(changes){
        const remove=this.db.prepare('DELETE FROM proto_closed WHERE course_id=? AND date=?');
        const upsert=this.db.prepare('INSERT INTO proto_closed VALUES(?,?,?) ON CONFLICT(course_id,date) DO UPDATE SET reason=excluded.reason');
        for(const date of changes.removed)remove.run(courseId,date);
        for(const [date,reason] of changes.changed)upsert.run(courseId,date,reason);
        this.audit(actor,'lecture_exceptions_saved',String(courseId));
      }
      this.audit(actor,'lecture_saved',String(courseId));
      return this.lectureConfig(courseId);
    };
    return insideTransaction?save():this.base.tx(save);
  }
  validateLectureExceptions(courseId,input,exceptions){
    if(!Array.isArray(exceptions)||exceptions.length>366)fail(400,'LECTURE_EXCEPTIONS','휴강일 목록을 확인해 주세요.');
    const previous=new Map(this.lectureExceptions(courseId).map(({date,reason})=>[date,reason]));
    const dates=new Set(),changed=[];
    for(const row of exceptions){
      const date=row?.date;
      if(!dateOK(date)||dates.has(date))fail(400,'LECTURE_EXCEPTIONS','중복되지 않는 휴강 날짜를 입력해 주세요.');
      dates.add(date);
      const reason=clean(row.reason,2,300,'휴강 사유');
      if(previous.get(date)!==reason){
        if(date<input.startDate||date>input.endDate)fail(400,'LECTURE_EXCEPTIONS','휴강일은 강의 운영기간 안에서 선택해 주세요.');
        changed.push([date,reason]);
      }
    }
    const removed=[...previous.keys()].filter(date=>!dates.has(date));
    return changed.length||removed.length?{changed,removed}:null;
  }
  closeLecture(actor,courseId,input){return this.base.tx(()=>{
    this.base.course(courseId);if(!dateOK(input.date))fail(400,'DATE','휴강 날짜를 확인해 주세요.');
    if(input.closed===true)this.db.prepare('INSERT INTO proto_closed VALUES(?,?,?) ON CONFLICT(course_id,date) DO UPDATE SET reason=excluded.reason').run(courseId,input.date,clean(input.reason,2,300,'휴강 사유'));
    else if(input.closed===false)this.db.prepare('DELETE FROM proto_closed WHERE course_id=? AND date=?').run(courseId,input.date);
    else fail(400,'CLOSED','운영 여부를 확인해 주세요.');
    this.db.prepare('UPDATE proto_lectures SET version=version+1 WHERE course_id=?').run(courseId);
    this.audit(actor,'lecture_exception',String(courseId),{date:input.date,closed:input.closed});
  });}
  sessions(courseId,{future=true}={}){
    const c=this.base.course(courseId),cfg=this.lectureConfig(courseId),now=this.base.clock(),start=Date.parse(kstDate(now)+'T00:00:00Z');
    if(!c.active||c.archived)return [];
    const rows=[];for(let n=0;n<56;n++){
      const date=new Date(start+n*DAY).toISOString().slice(0,10),w=cfg.weekly[new Date(date+'T00:00:00Z').getUTCDay()];
      if(date<cfg.startDate||date>cfg.endDate||!inTerm(date,c)||!w.enabled)continue;
      const at=Date.parse(date+'T'+w.start+':00+09:00'),endsAt=Date.parse(date+'T'+w.end+':00+09:00');
      if(future&&endsAt<=now)continue;
      const lastReportMinute=new Date(endsAt-60000+9*3600000).toISOString().slice(11,16);
      const closed=this.db.prepare('SELECT reason FROM proto_closed WHERE course_id=? AND date=?').get(courseId,date);
      rows.push({date,start:w.start,end:w.end,at,endsAt,lastReportMinute,evidenceDeadline:evidenceDeadlineFor(date),closed:!!closed,closedReason:closed?.reason||''});
    }return rows;
  }
  quota(userId,courseId){return {used:this.db.prepare("SELECT COUNT(*) n FROM proto_absences WHERE student_id=? AND course_id=? AND category='menstrual'").get(userId,courseId).n,limit:2};}
  ownRows(userId){return this.db.prepare('SELECT id FROM proto_absences WHERE student_id=? ORDER BY created DESC').all(userId).map(r=>this.studentView(r.id,userId));}
  row(id){return this.db.prepare('SELECT * FROM proto_absences WHERE id=?').get(id);}
  owned(id,userId){const r=this.row(id);if(!r||r.student_id!==userId)fail(404,'NOT_FOUND','신청 건을 찾을 수 없습니다.');return r;}
  hasApplication(id){return !!this.db.prepare("SELECT 1 FROM proto_documents d JOIN proto_document_metadata m ON m.document_id=d.id WHERE d.absence_id=? AND m.kind='application' LIMIT 1").get(id);}
  studentView(id,userId){const r=this.owned(id,userId),course=this.base.course(r.course_id);return {id:r.id,courseId:r.course_id,courseTitle:course.title,date:r.lecture_date,start:r.lecture_start,end:r.lecture_end,reportClosesAt:Date.parse(r.lecture_date+'T'+r.lecture_end+':00+09:00'),state:r.state,stateLabel:STATES[r.state],created:r.created,deadline:r.deadline,submitted:r.submitted,processed:r.processed,version:r.version,...(r.supplement_deadline?{supplementReason:r.supplement_reason,supplementDeadline:r.deadline,applicationOnFile:this.hasApplication(id)}:{}),...(['answered','processed'].includes(r.state)?{reply:r.reply}:{})};}
  documentList(id){
    return this.db.prepare(`SELECT d.id,d.name,d.bytes,coalesce(m.kind,'legacy') AS kind,m.submitted_at AS submittedAt
      FROM proto_documents d LEFT JOIN proto_document_metadata m ON m.document_id=d.id
      WHERE d.absence_id=? ORDER BY m.submitted_at DESC,d.rowid`).all(id);
  }
  adminView(id){
    const r=this.row(id);
    if(!r)fail(404,'NOT_FOUND','신청 건을 찾을 수 없습니다.');
    return {...r,courseTitle:this.base.course(r.course_id).title,student:this.profile(r.student_id),
      email:this.base.user(r.student_id).email,files:this.documentList(id),
      history:this.db.prepare('SELECT action,detail,created FROM proto_audit WHERE entity_id=? ORDER BY id').all(id)};
  }
  courseCases(courseId){
    const courseTitle=this.base.course(courseId).title;
    const rows=this.db.prepare(`
      SELECT a.id,a.course_id,a.lecture_date,a.lecture_start,a.lecture_end,a.category,a.reason,
        a.state,a.created,a.deadline,a.submitted,a.processed,a.note,a.reply,a.retention,a.version,
        a.supplement_reason,a.supplement_deadline,s.name,s.student_number,s.department,u.email
      FROM proto_absences a JOIN proto_students s ON s.id=a.student_id JOIN users u ON u.id=s.id
      WHERE a.course_id=? ORDER BY a.created DESC
    `).all(courseId);
    return rows.map(({name,student_number,department,...record})=>({
      ...record,courseTitle,student:{name,studentNumber:student_number,department},files:this.documentList(record.id),
    }));
  }
  adminRows(){return this.db.prepare('SELECT id FROM proto_absences ORDER BY created DESC').all().map(r=>this.adminView(r.id));}
  previewMailBody(body){
    const message=body+'\n\n이 메일은 발신 전용이며 회신할 수 없습니다.';
    return this.production?message:message+'\n[내부 테스트: 실제 발송하지 않음]';
  }
  mail(r,kind,subject,body,now=this.base.clock()){
    const recipient=this.production&&!this.profile(r.student_id).retired?this.base.user(r.student_id).email.toLowerCase():'';
    this.db.prepare('INSERT OR IGNORE INTO proto_mail(absence_id,student_id,kind,subject,body,created,recipient) VALUES(?,?,?,?,?,?,?)').run(r.id,r.student_id,kind,'[발신전용] '+subject,this.previewMailBody(body),now,recipient);
  }
  report(userId,input){return this.base.tx(()=>{
    this.requireProfile(userId);const c=this.base.course(Number(input.courseId));
    const meeting=this.sessions(c.id).find(s=>s.date===input.date);if(!meeting||meeting.closed)fail(409,'LECTURE_CLOSED','신고 가능한 수업 회차가 아닙니다. 유고결석 신고는 수업 종료 전까지만 접수합니다.');
    if(!Object.hasOwn(TYPES,input.category))fail(400,'CATEGORY','사유 분류를 선택해 주세요.');
    const reason=clean(input.reason,2,1500,'상세 사유');if(input.responsibility!==true||input.privacy!==true)fail(400,'AGREEMENT','제출자 책임과 민감정보 처리 안내를 각각 확인해 주세요.');
    if(this.db.prepare('SELECT 1 FROM proto_absences WHERE student_id=? AND course_id=? AND lecture_date=?').get(userId,c.id,input.date))fail(409,'DUPLICATE_CASE','이미 신고한 수업 회차입니다.');
    if(input.category==='menstrual'&&this.quota(userId,c.id).used>=2)fail(409,'QUOTA','이 과목의 학기 중 생리공결 신고 2회를 모두 사용했습니다.');
    const id=randomUUID(),now=this.base.clock();
    if(now>=meeting.endsAt)fail(409,'LECTURE_CLOSED','수업 종료 시각이 지나 신고를 접수할 수 없습니다.');
    const deadline=meeting.evidenceDeadline;
    // Keep the retention date fixed at the time of reporting.
    const expiry=new Date(this.lectureConfig(c.id).endDate+'T23:59:59+09:00');expiry.setUTCFullYear(expiry.getUTCFullYear()+5);
    this.db.prepare("INSERT INTO proto_absences(id,student_id,course_id,lecture_date,lecture_start,lecture_end,category,reason,state,created,deadline,retention,notice_version) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?,?)").run(id,userId,c.id,input.date,meeting.start,meeting.end,input.category,reason,now,deadline,+expiry,this.noticeVersion);
    this.audit(userId,'reported',id,{noticeVersion:this.noticeVersion,responsibility:true,privacy:true});
    this.mail(this.row(id),'receipt','유고결석 신고 접수',receiptMessage(c.title,meeting.date,meeting.start,meeting.end,deadline,this.production));
    return this.studentView(id,userId);
  });}
  checkSubmission(record,version){
    if(!['pending','supplement_requested'].includes(record.state)||this.base.clock()>record.deadline)fail(409,'SUBMISSION_CLOSED','제출이 완료되었거나 제출기한이 지났습니다.');
    if(version!==record.version)fail(409,'STALE','신청 상태가 변경되었습니다. 새로고침해 주세요.');
  }
  evidenceStem(record){
    const course=this.base.course(record.course_id);
    const student=this.profile(record.student_id);
    return ['유고결석신청서류',filenamePart(course.title,96),filenamePart(student.name,48),
      student.studentNumber,record.lecture_date,TYPES[record.category]??'기타'].join('_');
  }
  evidenceNames(record,count){
    const stem=this.evidenceStem(record);
    // Preserve attachment order across the original submission and supplements.
    const offset=this.db.prepare('SELECT count(*) AS total FROM proto_documents WHERE absence_id=?').get(record.id).total;
    return Array.from({length:count},(_,index)=>evidenceFilename(stem,offset+index+1));
  }
  documentName(document){
    const record=this.row(document.absence_id);
    const number=this.db.prepare(`
      SELECT count(*) AS total FROM proto_documents
      WHERE absence_id=? AND rowid<=(SELECT rowid FROM proto_documents WHERE id=?)
    `).get(record.id,document.id).total;
    return evidenceFilename(this.evidenceStem(record),number);
  }
  documentKinds(record,files){
    if(!Array.isArray(files)||files.length<1||files.length>3)fail(400,'FILE_COUNT','PDF를 1~3개 선택해 주세요.');
    // Keep the unclassified legacy prototype usable, while the production API requires explicit types.
    const legacy=!this.production&&files.every(file=>file&&file.kind===undefined);
    const kinds=files.map((file,index)=>legacy?(index===0?'application':'evidence'):file?.kind);
    if(kinds.some(kind=>kind!=='application'&&kind!=='evidence'))fail(400,'FILE_KIND','유고결석신청서와 증빙자료를 구분해 주세요. 화면을 새로고침한 후 다시 제출해 주세요.');
    const applications=kinds.filter(kind=>kind==='application').length;
    if(!applications&&(record.state==='pending'||!this.hasApplication(record.id)))fail(400,'APPLICATION_REQUIRED','유고결석신청서 PDF를 첨부해 주세요.');
    if(applications>1||kinds.length-applications>2)fail(400,'FILE_COUNT','유고결석신청서 1개와 증빙자료 최대 2개를 첨부할 수 있습니다.');
    return kinds;
  }
  async submit(userId,id,input,{authorize}={}){
    authorize?.();
    this.requireProfile(userId);const original=this.owned(id,userId);
    this.checkSubmission(original,input.version);
    const kinds=this.documentKinds(original,input.files);
    let total=0;
    const batch=input.files.map((f,index)=>{
      if(!f||typeof f!=='object'||Array.isArray(f))fail(400,'PDF_REQUIRED','PDF 파일 정보를 확인해 주세요.');
      const name=clean(f.name,1,140,'파일명');
      if(!/\.pdf$/i.test(name)||/[\\/\r\n\t]/.test(name)||typeof f.base64!=='string'||!f.base64.length||f.base64.length>14*1024*1024||!/^[A-Za-z0-9+/]*={0,2}$/.test(f.base64)||f.base64.length%4)fail(400,'PDF_REQUIRED','PDF 파일만 제출할 수 있습니다.');
      const bytes=Buffer.from(f.base64,'base64');total+=bytes.length;
      validateEvidencePdf(bytes);
      return {id:randomUUID(),name,kind:kinds[index],bytes};
    });
    if(total>10*1024*1024)fail(413,'FILE_SIZE','PDF 합계 용량은 10MB 이하여야 합니다.');
    if(this.production){
      const names=this.evidenceNames(original,batch.length);
      batch.forEach((file,index)=>{file.name=names[index];});
    }
    const staged=[];
    try{
      for(const f of batch)staged.push({...f,size:f.bytes.length,key:await this.files.put(f.bytes,f.name)});
      this.commitSubmission(userId,id,input.version,staged,authorize);
    }catch(e){await Promise.all(staged.map(f=>this.files.remove(f.key)));throw e;}
    return this.studentView(id,userId);
  }
  commitSubmission(userId,id,version,staged,authorize,onCommit){
    return this.base.tx(()=>{
      authorize?.();
      const r=this.owned(id,userId);this.requireProfile(userId);
      this.checkSubmission(r,version);
      const submittedAt=this.base.clock(), supplemental=r.state==='supplement_requested';
      const insert=this.db.prepare('INSERT INTO proto_documents(id,absence_id,name,bytes,file_key) VALUES(?,?,?,?,?)');
      const addMetadata=this.db.prepare('INSERT INTO proto_document_metadata(document_id,kind,submitted_at) VALUES(?,?,?)');
      for(const f of staged){insert.run(f.id,id,f.name,f.size,f.key);addMetadata.run(f.id,f.kind,submittedAt);}
      this.db.prepare("UPDATE proto_absences SET state='submitted',submitted=?,processed=NULL,version=version+1 WHERE id=?").run(submittedAt,id);
      this.audit(userId,supplemental?'supplement_submitted':'submitted',id,{fileCount:staged.length});
      this.mail(r,supplemental?`supplement-submitted-${r.version+1}`:'submitted',supplemental?'유고결석 보완서류 제출 완료':'유고결석 서류 제출 완료','서류가 제출되어 검토 대기 상태입니다. 처리 결과는 사이트의 내 신청에서 확인할 수 있습니다.');
      onCommit?.();
    });
  }
  process(actor,id,input){return this.base.tx(()=>{
    const r=this.row(id);if(!r)fail(404,'NOT_FOUND','신청 건을 찾을 수 없습니다.');
    if(input.version!==r.version)fail(409,'STATE','현재 상태를 새로 확인해 주세요.');
    const {state}=input;
    if(state==='supplement_requested'){
      if(!supplementable.has(r.state))fail(409,'STATE','검토 중이거나 제출이 마감된 신청만 보완요청할 수 있습니다.');
      const reason=clean(input.reason,2,1000,'보완요청 사유');
      const deadline=r.deadline;
      const now=this.base.clock();
      if(now>deadline)fail(409,'SUPPLEMENT_DEADLINE','기존 서류 제출기한이 지나 보완요청을 보낼 수 없습니다.');
      if(input.deadline!==undefined&&input.deadline!==kstDate(deadline))fail(409,'SUPPLEMENT_DEADLINE','보완서류도 기존 제출기한까지 제출해야 합니다. 화면을 새로고침해 주세요.');
      this.db.prepare("UPDATE proto_absences SET state='supplement_requested',supplement_reason=?,supplement_deadline=?,processed=NULL,actor=?,version=version+1 WHERE id=?").run(reason,deadline,actor,id);
      this.audit(actor,'supplement_requested',id,{before:r.state,deadline,reason});
      this.mail(r,`supplement-request-${r.version+1}`,'유고결석 서류 보완요청',[
        `과목: ${this.base.course(r.course_id).title}`,
        `수업일: ${r.lecture_date} ${r.lecture_start}~${r.lecture_end} (한국 시간)`,
        `보완서류 제출기한: 기존 서류 제출기한과 같은 ${formatDeadline(deadline)}까지`,
        '', '교수자 보완요청 사유', reason, '',
        '오피스아워 사이트에 로그인한 뒤 유고결석 → 내 신청에서 해당 신고의 보완서류를 제출해 주세요.',
      ].join('\n'),now);
      return this.adminView(id);
    }
    if(!['submitted','processed','answered','rejected'].includes(state))fail(400,'STATE','처리 상태를 확인해 주세요.');
    if(r.state==='answered')fail(409,'STATE','이미 처리 완료된 신고입니다.');
    const processedAt=state==='submitted'?null:this.base.clock();
    const change={before:r.state,after:state};
    const reply=['answered','processed'].includes(state)&&input.reply!==undefined
      ?clean(input.reply,0,1000,'학생에게 보낼 안내'):'';
    if(state==='answered'){
      if(!['pending','expired','supplement_requested','supplement_expired'].includes(r.state))fail(409,'STATE','제출 대기 또는 마감 상태에서 처리 완료로 닫을 수 있습니다.');
      this.db.prepare('UPDATE proto_absences SET state=?,reply=?,processed=?,actor=?,version=version+1 WHERE id=?').run(state,reply,processedAt,actor,id);
      this.audit(actor,'state_changed',id,{...change,hasReply:!!reply});
    }else{
      if(state!=='rejected'&&r.submitted===null)fail(409,'STATE','증빙이 접수된 건만 검토 대기 또는 반영 완료로 처리할 수 있습니다.');
      const note=typeof input.note==='string'?input.note.trim():'';
      if(note.length>1000)fail(400,'NOTE','처리 메모는 1,000자 이내로 입력해 주세요.');
      if((state==='rejected'||r.state!=='submitted')&&note.length<2)fail(400,'NOTE','반려 또는 상태 정정 사유를 입력해 주세요.');
      if(state===r.state)fail(409,'STATE','이미 같은 상태입니다.');
      this.db.prepare('UPDATE proto_absences SET state=?,note=?,reply=?,processed=?,actor=?,version=version+1 WHERE id=?').run(state,note,reply,processedAt,actor,id);
      this.audit(actor,'state_changed',id,{...change,note,...(state==='processed'?{hasReply:!!reply}:{})});
    }
    if(processedAt!==null){
      const resultMessage=[
        `과목: ${this.base.course(r.course_id).title}`,
        `수업일: ${r.lecture_date} ${r.lecture_start}~${r.lecture_end} (한국 시간)`,
        `처리 결과: ${STATES[state]}`,
        ...(reply?['','교수자 안내',reply,'']:[]),
        '사이트에 로그인한 뒤 유고결석 화면에서 본인의 처리 상태를 확인할 수 있습니다.',
      ].join('\n');
      this.mail(r,`result-${r.version+1}`,'유고결석 처리 결과 안내',resultMessage,processedAt);
    }
    return this.adminView(id);
  });}
  mailbox(userId,admin=false){return admin?this.db.prepare('SELECT id,subject,body,created,kind FROM proto_mail ORDER BY id DESC LIMIT 100').all():this.db.prepare('SELECT id,subject,body,created,kind FROM proto_mail WHERE student_id=? ORDER BY id DESC LIMIT 50').all(userId);}
  async maintenance(now=this.base.clock(),onlyId=null){
    let reminded=0,expired=0,purged=0,failed=0;
    const today=kstDate(now);
    const dayStart=Date.parse(`${today}T00:00:00+09:00`);
    const reminderAt=dayStart+9*60*60*1000;
    const reminderPrefix=`reminder-daily-${today}-`;
    const rows=onlyId?[this.row(onlyId)].filter(Boolean):this.db.prepare('SELECT * FROM proto_absences').all();
    for(const row of rows){
      const r=this.row(row.id);if(!r)continue;
      if(this.purgeEnabled&&now>r.retention){
        try{
          for(const f of this.db.prepare('SELECT file_key FROM proto_documents WHERE absence_id=?').all(r.id))await this.files.remove(f.file_key);
          this.base.tx(()=>{this.db.prepare('DELETE FROM proto_mail WHERE absence_id=?').run(r.id);this.db.prepare('DELETE FROM proto_documents WHERE absence_id=?').run(r.id);this.db.prepare('DELETE FROM proto_audit WHERE entity_id=?').run(r.id);this.db.prepare('DELETE FROM proto_absences WHERE id=?').run(r.id);this.db.prepare('DELETE FROM proto_maintenance_failures WHERE id=?').run(r.id);this.db.prepare('INSERT OR IGNORE INTO proto_purges VALUES(?,?)').run(r.id,now);});this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');purged++;
        }catch{this.db.prepare('INSERT INTO proto_maintenance_failures VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET attempts=attempts+1,last_attempt=excluded.last_attempt').run(r.id,now);failed++;}
        continue;
      }
      if(r.state!=='pending'&&r.state!=='supplement_requested')continue;
      this.base.tx(()=>{
        const current=this.row(r.id);
        if(!current||(current.state!=='pending'&&current.state!=='supplement_requested'))return;
        const supplemental=current.state==='supplement_requested';
        if(now>current.deadline){
          this.db.prepare('UPDATE proto_absences SET state=?,version=version+1 WHERE id=?').run(supplemental?'supplement_expired':'expired',r.id);
          this.audit('scheduler',supplemental?'supplement_expired':'deadline_expired',r.id);
          expired++;
          return;
        }
        if(now<reminderAt)return;
        const openedAt=supplemental
          ?this.db.prepare('SELECT created FROM proto_mail WHERE absence_id=? AND kind=?').get(r.id,`supplement-request-${current.version}`)?.created
          :current.created;
        if(openedAt===undefined||openedAt>=dayStart)return;
        if(this.db.prepare('SELECT 1 FROM proto_mail WHERE absence_id=? AND kind LIKE ?').get(r.id,`${reminderPrefix}%`))return;

        const documentLabel=supplemental?'보완서류':'증빙서류';
        this.mail(current,`${reminderPrefix}${current.version}`,`유고결석 ${documentLabel} 제출 안내`,[
          `과목: ${this.base.course(current.course_id).title}`,
          `수업일: ${current.lecture_date}`,
          `아직 ${documentLabel}를 제출하지 않으셨습니다.`,
          `PDF 제출기한: ${formatDeadline(current.deadline)}까지`,
          `오피스아워 사이트에 로그인한 뒤 유고결석 → 내 신청에서 ${documentLabel}를 제출해 주세요.`,
          supplemental?'기한이 지나면 사이트에서 보완 제출이 마감됩니다. '+AFTER_SITE_DEADLINE:missedEvidence(this.production),
        ].join('\n'),now);
        reminded++;
      });
    }return {reminded,expired,purged,failed};
  }
}
