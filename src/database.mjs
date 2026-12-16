import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { cleanFields, cleanPhone, fail, kstDate } from './rules.mjs';
import { DEFAULT_WEEKLY, FLEX_WEEKLY, CONSULTATION_DURATIONS, availableAppointments, minutes, timeString, WEEKDAYS, calendarDate, weekdayOf, makeSlots, validateWeekly, horizon, bookingCutoff, bookingCutoffLabel, scheduleCutoff, cutoffLabel } from './schedule.mjs';
import {exportMarkdown} from './markdown.mjs';
import {topics,defaultGuidance,validateGuidance} from './guidance.mjs';
import {validateCourse,inTerm,courseLabel,lastCourseMonth,courseCalendar} from './courses.mjs';
import {digestSchema,recordBookingEvent} from './digest.mjs';

export const token = () => randomBytes(32).toString('base64url');
export const hash = value => createHash('sha256').update(value).digest('hex');

// Older records stored student-facing follow-up instructions in a second column.
function consultationResult(notes, followUp = '') {
  return [notes.trim(), followUp.trim()].filter(Boolean).join('\n\n');
}

export class Store {
  constructor(filename = ':memory:', { clock = Date.now, location = '', origin = 'http://localhost:4179', initialWeekly = DEFAULT_WEEKLY } = {}) {
    if (filename !== ':memory:') mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.clock = clock; this.location = location; this.origin = origin;
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, student_id TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), csrf TEXT NOT NULL,
        nonce TEXT NOT NULL, expires INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS days (date TEXT PRIMARY KEY, closed INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS bookings (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id),
        date TEXT NOT NULL, student_id TEXT NOT NULL, name TEXT NOT NULL, department TEXT NOT NULL,
        question TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('active','cancelled')),
        rank INTEGER, created INTEGER NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS requests (
        user_id TEXT NOT NULL, request_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
        response TEXT NOT NULL, PRIMARY KEY(user_id,request_key)
      );
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id),
        version INTEGER NOT NULL, kind TEXT NOT NULL, recipient TEXT NOT NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        available INTEGER NOT NULL, updated INTEGER NOT NULL, receipt TEXT, error TEXT,
        UNIQUE(booking_id,version,kind)
      );
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL,
        booking_id INTEGER, date TEXT, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS schedule_settings (id INTEGER PRIMARY KEY CHECK(id=1), weekly TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS date_schedules (date TEXT PRIMARY KEY, rule TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS feedback (
        booking_id INTEGER PRIMARY KEY REFERENCES bookings(id), status TEXT NOT NULL DEFAULT 'scheduled',
        notes TEXT NOT NULL DEFAULT '', next_steps TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
        updated INTEGER NOT NULL, actor TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      ${digestSchema}
    `);
    this.db.prepare('INSERT OR IGNORE INTO schedule_settings(id,weekly) VALUES(1,?)').run(JSON.stringify(initialWeekly));
    // Migrate once, preserving existing reservations and previously private feedback.
    const columns=this.db.prepare('PRAGMA table_info(bookings)').all().map(c=>c.name);
    for(const [name,type] of [['course_id','INTEGER NOT NULL DEFAULT 1'],['pool_id','INTEGER NOT NULL DEFAULT 1'],['cancellation_reason',"TEXT NOT NULL DEFAULT ''"],['cancelled_by',"TEXT NOT NULL DEFAULT ''"]])if(!columns.includes(name))this.db.exec(`ALTER TABLE bookings ADD COLUMN ${name} ${type}`);
    if (!columns.includes('fixed_slot')) this.db.exec("ALTER TABLE bookings ADD COLUMN fixed_slot INTEGER NOT NULL DEFAULT 0");
    if (!columns.includes('start_time')) this.db.exec("ALTER TABLE bookings ADD COLUMN start_time TEXT NOT NULL DEFAULT ''");
    if (!columns.includes('duration_minutes')) this.db.exec("ALTER TABLE bookings ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 0");
    if (!columns.includes('contact_phone')) this.db.exec("ALTER TABLE bookings ADD COLUMN contact_phone TEXT NOT NULL DEFAULT ''");
    if(!columns.includes('reference_link'))this.db.exec("ALTER TABLE bookings ADD COLUMN reference_link TEXT NOT NULL DEFAULT ''");
    if(!columns.includes('topic'))this.db.exec("ALTER TABLE bookings ADD COLUMN topic TEXT NOT NULL DEFAULT ''");
    if(!columns.includes('location')){this.db.exec("ALTER TABLE bookings ADD COLUMN location TEXT NOT NULL DEFAULT ''");this.db.prepare('UPDATE bookings SET location=?').run(this.location);}
    const feedbackColumns=this.db.prepare('PRAGMA table_info(feedback)').all().map(c=>c.name);
    if(!feedbackColumns.includes('private_notes'))this.db.exec("ALTER TABLE feedback ADD COLUMN private_notes TEXT NOT NULL DEFAULT ''");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS office_pools(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,weekly TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS courses(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,year INTEGER NOT NULL,term TEXT NOT NULL,months TEXT NOT NULL,active INTEGER NOT NULL,pool_id INTEGER NOT NULL REFERENCES office_pools(id),version INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS pool_days(pool_id INTEGER NOT NULL,date TEXT NOT NULL,closed INTEGER NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(pool_id,date));
      CREATE TABLE IF NOT EXISTS pool_date_schedules(pool_id INTEGER NOT NULL,date TEXT NOT NULL,rule TEXT NOT NULL,PRIMARY KEY(pool_id,date));
      CREATE TABLE IF NOT EXISTS calendar_sync(booking_id INTEGER PRIMARY KEY REFERENCES bookings(id),version INTEGER NOT NULL,event_id TEXT,state TEXT NOT NULL DEFAULT 'pending',attempts INTEGER NOT NULL DEFAULT 0,available INTEGER NOT NULL,updated INTEGER NOT NULL,error TEXT);
      DROP INDEX IF EXISTS one_user_per_day; DROP INDEX IF EXISTS one_student_per_day;
      CREATE UNIQUE INDEX IF NOT EXISTS one_user_per_course_day ON bookings(course_id,date,user_id) WHERE state='active';
      CREATE UNIQUE INDEX IF NOT EXISTS known_student_per_course_day ON bookings(course_id,date,student_id) WHERE state='active' AND student_id!='';
      DROP INDEX IF EXISTS one_student_per_course_day;
      CREATE UNIQUE INDEX IF NOT EXISTS occupied_pool_slot ON bookings(pool_id,date,rank) WHERE state='active';
    `);
    if(!this.db.prepare('PRAGMA table_info(office_pools)').all().some(c=>c.name==='location'))this.db.exec("ALTER TABLE office_pools ADD COLUMN location TEXT NOT NULL DEFAULT ''");
    if(!this.db.prepare('PRAGMA table_info(courses)').all().some(c=>c.name==='archived'))this.db.exec("ALTER TABLE courses ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
    this.tx(()=>{
      this.db.prepare('INSERT OR IGNORE INTO office_pools(id,name,weekly) VALUES(1,?,?)').run('목요일 공통 오피스아워',this.db.prepare('SELECT weekly FROM schedule_settings WHERE id=1').get().weekly);
      const year=Number(new Date(this.clock()+9*3600000).toISOString().slice(0,4));
      if(!this.db.prepare("SELECT value FROM app_meta WHERE key='multicourse-v3'").get()){
        this.db.prepare("INSERT OR IGNORE INTO courses(id,title,year,term,months,active,pool_id) VALUES(1,?,?, 'fall','[9,10,11,12]',1,1)").run('비즈니스시스템분석및설계',year);
        for(const {date} of this.db.prepare('SELECT DISTINCT date FROM bookings').all()){
          // Reservations without a snapshot predate the three-seat timetable.
          const rule=this.db.prepare('SELECT rule FROM date_schedules WHERE date=?').get(date)?.rule||JSON.stringify({...DEFAULT_WEEKLY[4],end:'12:55',duration:10,maxBookings:4});
          this.db.prepare('INSERT OR IGNORE INTO pool_date_schedules VALUES(1,?,?)').run(date,rule);
        }
        this.db.exec("INSERT OR IGNORE INTO pool_days SELECT 1,date,closed,reason FROM days");
        this.db.exec("UPDATE feedback SET private_notes=notes || CASE WHEN next_steps!='' THEN char(10)||'후속 할 일: '||next_steps ELSE '' END,notes='',next_steps=''");
        this.db.prepare("INSERT INTO app_meta VALUES('multicourse-v3','done')").run();
      }
      this.db.prepare("INSERT OR IGNORE INTO app_meta VALUES('calendar-instance',?)").run(token());
      this.db.prepare("INSERT OR IGNORE INTO app_meta VALUES('reminders-enabled-at',?)").run(String(this.clock()));
    });
  }
  close() { this.db.close(); }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createSession(userId = null) {
    const raw = token(), csrf = token(), nonce = token();
    const expires = this.clock() + (userId ? 7 * 86400000 : 20 * 60000);
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(this.clock());
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)').run(hash(raw), userId, csrf, nonce, expires);
    return { raw, id: hash(raw), user_id: userId, csrf, nonce, expires };
  }
  session(raw) { return raw && this.db.prepare('SELECT * FROM sessions WHERE id=? AND expires>=?').get(hash(raw), this.clock()); }
  deleteSession(id) { this.db.prepare('DELETE FROM sessions WHERE id=?').run(id); }
  user(id) { return this.db.prepare('SELECT * FROM users WHERE id=?').get(id); }
  upsertIdentity(id, email) {
    this.db.prepare('INSERT INTO users(id,email) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET email=excluded.email').run(id, email);
    return this.user(id);
  }
  course(id=1) {
    const row=this.db.prepare('SELECT * FROM courses WHERE id=?').get(Number(id));
    if(!row)fail(404,'COURSE_NOT_FOUND','교과목을 선택해 주세요.');
    const course={...row,active:!!row.active,months:JSON.parse(row.months),label:courseLabel(row)};
    const exists=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    const lecture=exists.get('proto_lectures')
      ?this.db.prepare('SELECT start_date,end_date FROM proto_lectures WHERE course_id=?').get(row.id)
      :null;
    const calendar=courseCalendar(course,lecture);
    const expired=kstDate(this.clock())>calendar.visibleThrough;
    return {...course,...calendar,endMonth:lastCourseMonth(course),expired,archived:expired||!!row.archived};
  }
  courses(admin=false) {return this.db.prepare('SELECT id FROM courses'+(admin?'':' WHERE active=1')+' ORDER BY year DESC,id').all().map(r=>this.course(r.id)).filter(c=>admin||!c.archived);}
  courseHistory(id) {
    const history=this.db.prepare("SELECT COUNT(*) AS total,COUNT(CASE WHEN state='active' AND date>=? THEN 1 END) AS upcoming FROM bookings WHERE course_id=?").get(kstDate(this.clock()),id);
    // The absence and roster tables are optional in booking-only installations.
    const tableExists=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?");
    const hasAbsences=!!(tableExists.get('proto_absences')&&this.db.prepare('SELECT 1 FROM proto_absences WHERE course_id=? LIMIT 1').get(id));
    const termLocked=!!(history.total||hasAbsences||(tableExists.get('proto_student_courses')&&this.db.prepare('SELECT 1 FROM proto_student_courses WHERE course_id=? LIMIT 1').get(id)));
    return {...history,hasAbsences,termLocked};
  }
  manageCourse(actor,id,input,config={}) {
    return this.tx(()=>{
      const c=this.course(id);
      if(input.version!==c.version)fail(409,'STALE_COURSE','과목 설정이 변경되었습니다. 다시 열어 확인해 주세요.');
      if(input.action==='archive'||input.action==='restore'){
        if(input.action==='restore'&&c.expired)fail(409,'TERM_ENDED','개설기간이 끝났습니다. 다시 운영하려면 새 학기로 개설해 주세요.');
        this.db.prepare('UPDATE courses SET archived=?,version=version+1 WHERE id=?').run(input.action==='archive'?1:0,id);
      } else if(input.action==='delete'){
        const history=this.courseHistory(id);
        if(history.upcoming)fail(409,'COURSE_IN_USE','예정된 예약을 먼저 취소한 뒤 삭제해 주세요.');
        if(history.total!==input.historyCount)fail(409,'STALE_COURSE','예약 건수가 바뀌었습니다. 과목 설정을 다시 열어 주세요.');
        const linked='booking_id IN (SELECT id FROM bookings WHERE course_id=?)';
        const waiting=(table,condition)=>this.db.prepare(`SELECT 1 FROM ${table} WHERE ${linked} AND ${condition} LIMIT 1`).get(id);
        if((config.mailMode==='gog'&&waiting('outbox',"state NOT IN ('sent','skipped')"))||
           (config.calendarMode==='gog'&&waiting('calendar_sync',"state!='synced'")))
          fail(409,'COURSE_SYNC','메일·캘린더 처리 중이거나 확인이 필요한 기록이 있습니다. 처리 후 삭제해 주세요.');
        this.db.prepare('DELETE FROM requests WHERE json_extract(response,\'$.id\') IN (SELECT id FROM bookings WHERE course_id=?)').run(id);
        for(const table of ['feedback','calendar_sync','outbox','audit'])this.db.prepare(`DELETE FROM ${table} WHERE ${linked}`).run(id);
        this.db.prepare('DELETE FROM bookings WHERE course_id=?').run(id);
        this.db.prepare('DELETE FROM courses WHERE id=?').run(id);
      } else fail(400,'INVALID_ACTION','과목 관리 작업을 확인해 주세요.');
      this.log(actor,`course_${input.action}:${id}`);return {ok:true};
    });
  }
  pools(){return this.db.prepare('SELECT id,name,version FROM office_pools ORDER BY id').all();}
  saveCourse(actor,input,{afterSave}={}){
    const c=validateCourse(input);
    return this.tx(()=>{
      let old=input.id?this.course(input.id):null;
      if(old&&old.version!==input.version)fail(409,'STALE_COURSE','과목 설정이 변경되었습니다. 다시 확인해 주세요.');
      if(old&&(old.year!==c.year||old.term!==c.term)){
        if(this.courseHistory(old.id).termLocked)fail(409,'COURSE_TERM_LOCKED','예약·유고결석 이력이나 등록 학생이 있는 과목은 개설 연도와 학기를 바꿀 수 없습니다. 다른 학기는 새 과목으로 개설해 주세요.');
      }
      let poolId=Number(input.poolId);
      if(!poolId){const base=old?this.settings(old.pool_id).weekly:FLEX_WEEKLY;poolId=Number(this.db.prepare('INSERT INTO office_pools(name,weekly) VALUES(?,?)').run(c.title+' 시간표',JSON.stringify(base)).lastInsertRowid);}
      if(!this.db.prepare('SELECT id FROM office_pools WHERE id=?').get(poolId))fail(400,'INVALID_POOL','시간표 그룹을 선택해 주세요.');
      if(old&&old.pool_id!==poolId&&this.db.prepare('SELECT id FROM bookings WHERE course_id=? LIMIT 1').get(old.id))fail(409,'POOL_LOCKED','예약 이력이 있는 과목의 시간표 그룹은 바꿀 수 없습니다. 새 학기 과목으로 등록해 주세요.');
      let id=old?.id;
      if(old)this.db.prepare('UPDATE courses SET title=?,year=?,term=?,months=?,active=?,pool_id=?,version=version+1 WHERE id=?').run(c.title,c.year,c.term,JSON.stringify(c.months),c.active?1:0,poolId,id);
      else id=Number(this.db.prepare('INSERT INTO courses(title,year,term,months,active,pool_id) VALUES(?,?,?,?,?,?)').run(c.title,c.year,c.term,JSON.stringify(c.months),c.active?1:0,poolId).lastInsertRowid);
      afterSave?.(id);
      this.log(actor,'course_saved');return this.course(id);
    });
  }
  settings(poolId=1) {const row=this.db.prepare('SELECT * FROM office_pools WHERE id=?').get(poolId);if(!row)fail(404,'INVALID_POOL','시간표 그룹이 없습니다.');return {poolId:row.id,name:row.name,weekly:JSON.parse(row.weekly),location:row.location||this.location,version:row.version};}
  saveSettings(actor,input,poolId=1,{insideTransaction=false}={}) {
    const weekly=validateWeekly(input.weekly);
    const save=()=>{
      const current=this.settings(poolId);
      if(input.version!==current.version)fail(409,'STALE_SETTINGS','다른 창에서 설정이 변경되었습니다. 새로고침 후 다시 저장해 주세요.');
      const location=input.location===undefined?current.location:input.location;
      if(typeof location!=='string'||location.trim().length>300||/[\u0000-\u001f\u007f]/.test(location))fail(400,'INVALID_LOCATION','장소는 300자 이내의 한 줄로 입력해 주세요.');
      this.db.prepare('UPDATE office_pools SET weekly=?,location=?,version=version+1 WHERE id=?').run(JSON.stringify(weekly),location.trim(),poolId);
      this.log(actor,'schedule_updated');return this.settings(poolId);
    };
    return insideTransaction?save():this.tx(save);
  }
  schedule(date,poolId=1) {
    const saved=this.db.prepare('SELECT rule FROM pool_date_schedules WHERE pool_id=? AND date=?').get(poolId,date);
    return saved?JSON.parse(saved.rule):this.settings(poolId).weekly[weekdayOf(date)];
  }
  freezeSchedule(date,poolId=1) {this.db.prepare('INSERT OR IGNORE INTO pool_date_schedules VALUES(?,?,?)').run(poolId,date,JSON.stringify(this.schedule(date,poolId)));}
  appointmentSlot(row) {
    if(!row?.rank)return null;
    if(row.start_time&&row.duration_minutes)return {rank:row.rank,start:row.start_time,end:timeString(minutes(row.start_time)+row.duration_minutes),duration:row.duration_minutes};
    return this.slots(row.date,row.pool_id)[row.rank-1]||null;
  }
  occupiedAppointments(date,excluding=-1) {
    return this.db.prepare("SELECT * FROM bookings WHERE date=? AND state='active' AND id!=?").all(date,excluding)
      .map(row=>this.appointmentSlot(row)).filter(Boolean);
  }
  bookingOptions(date,duration,poolId=1,excluding=-1) {
    return availableAppointments(this.schedule(date,poolId),this.occupiedAppointments(date,excluding),duration);
  }
  chooseAppointment(input,date,userId,studentId,excluding=-1,courseId=1,existing=null,assigned=false) {
    const free=this.assertAvailable(date,userId,studentId,excluding,courseId,assigned);
    const poolId=this.course(courseId).pool_id,rule=this.schedule(date,poolId);
    if(!rule.flexible)return {...free[0],startTime:'',duration:0};
    const duration=Number(input.duration??(existing?.duration_minutes||15));
    if(!CONSULTATION_DURATIONS.includes(duration))fail(400,'INVALID_DURATION','상담 필요시간은 15·30·45분 중 선택해 주세요.');
    const start=input.start??(existing?.date===date?this.appointmentSlot(existing)?.start:undefined);
    const slot=free.find(slot=>slot.start===start);
    if(!slot)fail(409,'SLOT_UNAVAILABLE','선택한 시간은 예약할 수 없습니다. 가능한 시간을 다시 확인해 주세요.');
    const end=timeString(minutes(start)+duration);
    const overlaps=this.occupiedAppointments(date,excluding).some(other=>start<other.end&&end>other.start);
    const unchanged=existing?.date===date&&this.appointmentSlot(existing)?.start===start&&this.appointmentSlot(existing)?.end===end;
    if(end>rule.end||overlaps||(!assigned&&!unchanged&&!this.bookingOptions(date,duration,poolId,excluding).some(option=>option.start===start)))
      fail(409,'SLOT_UNAVAILABLE','예약 가능한 시간이 변경되었습니다. 제안된 시간을 다시 선택해 주세요.');
    return {...slot,end,duration,startTime:start};
  }
  slots(date,poolId=1) {const rule=this.schedule(date,poolId);return rule?makeSlots(rule):[];}
  deadline(date,poolId=1) {return scheduleCutoff(date,this.schedule(date,poolId));}
  dates(courseId=1) {
    const course=this.course(courseId);
    if(!course.active||course.archived)return [];
    return horizon(this.clock()).filter(date=>inTerm(date,course)&&this.schedule(date,course.pool_id)?.enabled);
  }
  requireBookingDate(date,courseId,existing=false) {
    if(!calendarDate(date)||(!existing&&!this.dates(courseId).includes(date)))fail(400,'INVALID_DATE','해당 과목의 개설 기간과 운영 날짜를 선택해 주세요.');
  }
  requireOpen(date,courseId=1,poolId=this.course(courseId).pool_id,existing=false) {
    this.requireBookingDate(date,courseId,existing);
    if(this.clock()>this.deadline(date,poolId))fail(409,'CLOSED','오피스아워 시작 1시간 전까지 가능합니다.');
  }
  requireBeforeBookingCutoff(date,poolId,now) {
    if(now>=bookingCutoff(date,this.schedule(date,poolId)))fail(409,'CLOSED','예약 신청·변경은 오피스아워 시작 24시간 전까지 가능합니다.');
  }
  bookingWindow(date,rule,now,operatingClosed) {
    const cancellationDeadline=cutoffLabel(date,rule);
    return {canBook:!operatingClosed&&now<bookingCutoff(date,rule),deadline:cancellationDeadline,bookingDeadline:bookingCutoffLabel(date,rule),cancellationDeadline};
  }
  bookingIntake(date,courseId=1) {
    this.requireBookingDate(date,courseId);
    const poolId=this.course(courseId).pool_id;
    const operatingClosed=!!this.db.prepare('SELECT closed FROM pool_days WHERE pool_id=? AND date=?').get(poolId,date)?.closed;
    return this.bookingWindow(date,this.schedule(date,poolId),this.clock(),operatingClosed);
  }
  adminDates(courseId=1) {return [...new Set([...this.dates(courseId),...this.exceptions(courseId).filter(d=>d.closed).map(d=>d.date),...this.db.prepare("SELECT DISTINCT date FROM bookings WHERE course_id=? AND (state='active' OR cancelled_by!='')").all(courseId).map(r=>r.date)])].sort();}
  adminDateUsage(courseId=1) {
    const pool=this.course(courseId).pool_id;
    const rows=this.db.prepare("SELECT date, COUNT(*) AS n, SUM(course_id=?) AS courseCount FROM bookings WHERE pool_id=? AND state='active' GROUP BY date").all(courseId,pool);
    const counts=new Map(rows.map(r=>[r.date,r]));
    const closed=new Set(this.exceptions(courseId).filter(d=>d.closed).map(d=>d.date));
    return this.adminDates(courseId).map(date=>{
      const slots=this.slots(date,pool),flexible=!!this.schedule(date,pool).flexible;
      const busy=flexible?this.occupiedAppointments(date):[];
      const count=flexible?slots.filter(slot=>busy.some(other=>slot.start<other.end&&slot.end>other.start)).length:counts.get(date)?.n||0;
      return {date,count,courseCount:counts.get(date)?.courseCount||0,capacity:slots.length,closed:closed.has(date),...(flexible?{flexible:true}:{})};
    });
  }
  exceptions(courseId=1){return this.db.prepare('SELECT date,closed,reason FROM pool_days WHERE pool_id=? ORDER BY date DESC').all(this.course(courseId).pool_id);}
  isSample(b){return b.user_id.startsWith('sample-october-2026-');}
  queueCalendar(b){if(this.isSample(b))return;this.db.prepare(`INSERT INTO calendar_sync(booking_id,version,available,updated) VALUES(?,?,?,?) ON CONFLICT(booking_id) DO UPDATE SET version=excluded.version,state=CASE WHEN calendar_sync.state IN ('syncing','uncertain') THEN calendar_sync.state ELSE 'pending' END,attempts=0,available=excluded.available,updated=excluded.updated`).run(b.id,b.version,this.clock(),this.clock());}
  booking(id) { return this.db.prepare('SELECT b.*,u.email FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.id=?').get(id); }
  view(row) {
    if (!row) return null;
    const course=this.course(row.course_id),rule=this.schedule(row.date,row.pool_id),now=this.clock();
    const courseOpen=course.active&&!course.archived;
    const canManage=!row.fixed_slot&&row.state==='active';
    const cancellationDeadline=cutoffLabel(row.date,rule);
    return { id: row.id, date: row.date, studentId: row.student_id, name: row.name, department: row.department, contactPhone:row.contact_phone||'',
      topic:row.topic,question: row.question,referenceLink:row.reference_link||'',location:row.location||this.location, state: row.state, rank: row.rank, slot: this.appointmentSlot(row), duration:row.duration_minutes||rule.duration,
      flexible:!!rule.flexible,courseId:row.course_id,courseTitle:course.title,courseOpen,poolId:row.pool_id,cancellationReason:row.cancellation_reason,interviewStatus:row.state==='cancelled'?'cancelled':this.feedback(row.id).status,
      version:row.version,fixedSlot:!!row.fixed_slot,deadline:cancellationDeadline,bookingDeadline:bookingCutoffLabel(row.date,rule),cancellationDeadline,
      canChange:canManage&&courseOpen&&now<bookingCutoff(row.date,rule),canCancel:canManage&&now<=scheduleCutoff(row.date,rule) };
  }
  mine(userId) { return this.db.prepare('SELECT * FROM bookings WHERE user_id=? ORDER BY date DESC,id DESC LIMIT 100').all(userId).map(b => this.view(b)); }
  availability(courseId=1) {
    const course=this.course(courseId),poolId=course.pool_id,now=this.clock();
    return this.dates(courseId).map(date => {
      const day = this.db.prepare('SELECT * FROM pool_days WHERE pool_id=? AND date=?').get(poolId,date);
      const count = this.db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE pool_id=? AND date=? AND state='active'").get(poolId,date).n;
      const slots=this.slots(date,poolId),rule=this.schedule(date,poolId);
      const operatingClosed=!!day?.closed,window=this.bookingWindow(date,rule,now,operatingClosed);
      const closed=!window.canBook;
      const busy=this.occupiedAppointments(date);
      const bookedRanks=rule.flexible?slots.filter(slot=>busy.some(other=>slot.start<other.end&&slot.end>other.start)).map(slot=>slot.rank)
        :this.db.prepare("SELECT rank FROM bookings WHERE pool_id=? AND date=? AND state='active'").all(poolId,date).map(b=>b.rank);
      const options=rule.flexible?Object.fromEntries(CONSULTATION_DURATIONS.map(duration=>[duration,closed?[]:this.bookingOptions(date,duration,poolId)])):null;
      return { date, count, bookedRanks, closed, operatingClosed, reason: day?.reason || '', remaining: closed ? 0 : slots.length - bookedRanks.length,
        capacity:slots.length,slots,rule,options,...window,locked:!!this.db.prepare('SELECT date FROM pool_date_schedules WHERE pool_id=? AND date=?').get(poolId,date),
        nextSlot: closed ? null : slots.find(slot => !bookedRanks.includes(slot.rank)) || null };
    });
  }
  assertAvailable(date, userId, studentId, excluding = -1, courseId=1, assigned=false) {
    const poolId=this.course(courseId).pool_id;
    this.requireBookingDate(date,courseId);
    if(assigned){
      if(this.clock()>this.deadline(date,poolId))fail(409,'CLOSED','교수자 배정은 오피스아워 시작 1시간 전까지 가능합니다.');
    }else this.requireBeforeBookingCutoff(date,poolId,this.clock());
    if (this.db.prepare('SELECT closed FROM pool_days WHERE pool_id=? AND date=?').get(poolId,date)?.closed) fail(409, 'DAY_CLOSED', '해당 날짜는 오피스아워를 운영하지 않습니다.');
    const email = this.user(userId)?.email || '';
    const duplicate = this.db.prepare(`SELECT b.id FROM bookings b JOIN users u ON u.id=b.user_id
      WHERE b.course_id=? AND b.date=? AND b.state='active' AND b.id!=?
      AND (b.user_id=? OR (?!='' AND b.student_id=?) OR (?!='' AND lower(u.email)=?))`)
      .get(courseId,date,excluding,userId,studentId,studentId,email,email.toLowerCase());
    if (duplicate) fail(409, 'DUPLICATE', '해당 학생은 이 날짜에 이미 예약되어 있습니다.');
    const occupied = this.db.prepare("SELECT rank FROM bookings WHERE pool_id=? AND date=? AND state='active' AND id!=?").all(poolId,date,excluding);
    const ranks = new Set(occupied.map(row => row.rank));
    const rule=this.schedule(date,poolId),busy=rule.flexible?this.occupiedAppointments(date,excluding):[];
    const freeSlots = this.slots(date,poolId).filter(slot => rule.flexible
      ?!busy.some(other=>slot.start<other.end&&slot.end>other.start):!ranks.has(slot.rank));
    if (!freeSlots.length) fail(409, 'FULL', '해당 날짜는 모두 예약되었습니다.');
    if(!rule.flexible)this.checkConflicts(date,poolId,excluding);
    return freeSlots;
  }
  checkConflicts(date,poolId,excluding=-1){
    const others=this.db.prepare("SELECT * FROM bookings WHERE date=? AND pool_id!=? AND state='active' AND id!=?").all(date,poolId,excluding);
    const ownSlots=this.slots(date,poolId);
    for(const b of others){const slot=this.appointmentSlot(b);if(slot&&ownSlots.some(s=>s.start<slot.end&&s.end>slot.start))fail(409,'TIME_CONFLICT','다른 과목의 상담과 시간이 겹칩니다. 교수자가 같은 시간표 그룹으로 묶거나 시간을 조정해야 합니다.');}
  }
  rememberProfile(userId, f) {
    this.db.prepare('UPDATE users SET student_id=?,name=?,department=? WHERE id=?').run(f.studentId,f.name,f.department,userId);
  }
  log(actor, action, b) { this.db.prepare('INSERT INTO audit(actor,action,booking_id,date,created) VALUES(?,?,?,?,?)').run(actor,action,b?.id || null,b?.date || null,this.clock()); }
  enqueue(b, kind, oldSlot = null, extra = '', predecessor = null) {
    if(this.isSample(b))return;
    const slot = this.appointmentSlot(b);
    const before = predecessor?.rank ? this.appointmentSlot(predecessor) : oldSlot;
    recordBookingEvent(this,b,kind==='updated' && predecessor ? 'rescheduled' : kind,slot,before,predecessor);
    if(!b.email)return;
    const rule=this.schedule(b.date,b.pool_id);
    const showDeadlines=!!slot&&!b.fixed_slot&&['booked','updated','moved'].includes(kind);
    const labels = { assigned: '교수자 지정 면담 안내', booked: '예약 접수 완료', updated: '예약 내용 변경', moved: '상담 시간 변경', cancelled: '예약 취소 완료', day_cancelled: '오피스아워 운영 취소', feedback: '상담 피드백 안내' };
    const subject = `[발신전용] 오피스아워 ${labels[kind]} — ${b.date}${kind === 'moved' ? ` ${oldSlot.start} → ${slot.start}` : slot ? ` ${slot.start}` : ''}`;
    const body = [
      `${b.name}님, 오피스아워 ${labels[kind]} 안내입니다.`, `과목: ${this.course(b.course_id).title}`, '',
      `상담 날짜: ${b.date} (${WEEKDAYS[weekdayOf(b.date)]}요일, 한국 시간)`,
      slot ? `상담 시간: ${slot.start}~${slot.end}${b.duration_minutes?' ('+b.duration_minutes+'분)':' / '+b.rank+'번'}` : '예약 상태: 취소',
      oldSlot && slot ? `변경 전 ${oldSlot.start}~${oldSlot.end} → 변경 후 ${slot.start}~${slot.end}` : '',
      extra, `장소: ${b.location||this.location}`,b.reference_link?`참고 링크: ${b.reference_link}`:'', '',
      ...(kind === 'booked' ? [...(b.topic ? ['상담 주제: '+b.topic] : []),'상담요청사항', b.question, ''] : []),
      ...(showDeadlines ? [
        `신청·변경 마감: ${bookingCutoffLabel(b.date,rule)} 전까지 (한국 시간)`,
        `취소 마감: ${cutoffLabel(b.date,rule)}까지 (한국 시간)`,
      ] : []),
      b.fixed_slot ? '교수가 지정한 시간입니다. 일정 조정이 필요하면 담당 교수에게 문의해 주세요.' : slot ? rule.flexible?'다른 예약이 취소되어도 예약한 시작 시각은 유지됩니다.':'앞 순번의 취소에 따라 상담 시간이 앞당겨질 수 있으며 변경 시 메일로 안내합니다.' : '',
      '', b.fixed_slot ? '' : `내 예약 확인·변경·취소: ${this.origin}/#my-booking`, '',
      '본 메일은 발신전용으로 회신이 불가합니다.',
      b.fixed_slot ? '' : '회신으로는 예약 변경·취소가 처리되지 않습니다. 예약 관리는 위 링크를 이용해 주세요.',
    ].filter(x => x !== null).join('\n');
    this.db.prepare('INSERT INTO outbox(booking_id,version,kind,recipient,subject,body,available,updated) VALUES(?,?,?,?,?,?,?,?)')
      .run(b.id,b.version,kind,b.email,subject,body,this.clock(),this.clock());
  }
  resequence(date,poolId=1) {
    if(this.schedule(date,poolId).flexible)return;
    const rows = this.db.prepare("SELECT id,rank,fixed_slot FROM bookings WHERE pool_id=? AND date=? AND state='active' ORDER BY id").all(poolId,date);
    const reserved = new Set(rows.filter(row => row.fixed_slot).map(row => row.rank));
    let rank = 0;
    for (const row of rows) {
      if (row.fixed_slot) continue;
      do { rank++; } while (reserved.has(rank));
      if (row.rank === rank) continue;
      this.db.prepare('UPDATE bookings SET rank=?,version=version+1,updated=? WHERE id=?').run(rank,this.clock(),row.id);
      this.enqueue(this.booking(row.id), 'moved', this.slots(date,poolId)[row.rank - 1]);
      this.queueCalendar(this.booking(row.id));
    }
  }
  guidance() {
    const row=this.db.prepare("SELECT value FROM app_meta WHERE key='question-guidance'").get();
    return row ? JSON.parse(row.value) : structuredClone(defaultGuidance);
  }
  saveGuidance(actor,input) {
    const fields=validateGuidance(input);
    return this.tx(()=>{
      const current=this.guidance();
      if(input.version!==current.version) fail(409,'STALE_GUIDANCE','다른 화면에서 안내문을 수정했습니다. 최신 안내문을 불러온 뒤 다시 저장해 주세요.');
      const updated={...fields,version:current.version+1};
      this.db.prepare("INSERT OR REPLACE INTO app_meta VALUES('question-guidance',?)").run(JSON.stringify(updated));
      this.log(actor,'guidance_updated');
      return updated;
    });
  }
  create(userId, input, requestKey) {
    const f = cleanFields(input),course=this.course(input.courseId||1);
    if (input.topic !== undefined && input.topic !== '') {
      if (!topics.includes(input.topic)) fail(400,'INVALID_TOPIC','상담 주제를 선택해 주세요.');
      f.topic=input.topic;
    }
    if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey)) fail(400,'REQUEST_KEY','신청 화면을 새로고침해 주세요.');
    const fingerprint = hash(JSON.stringify({ date: input.date,courseId:course.id, ...f,...(input.start!==undefined?{start:input.start,duration:input.duration}:{}) }));
    return this.tx(() => {
      const prior = this.db.prepare('SELECT * FROM requests WHERE user_id=? AND request_key=?').get(userId,requestKey);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail(409,'REQUEST_CONFLICT','이전 신청과 내용이 다릅니다. 다시 확인해 주세요.');
        return JSON.parse(prior.response);
      }
      f.contactPhone=cleanPhone(f.contactPhone ?? '',true);
      const chosen=this.chooseAppointment(input,input.date,userId,f.studentId,-1,course.id);
      const rank=chosen.rank;
      const now = this.clock();
      this.requireBeforeBookingCutoff(input.date,course.pool_id,now);
      this.freezeSchedule(input.date,course.pool_id);
      this.rememberProfile(userId,f);
      const result = this.db.prepare("INSERT INTO bookings(user_id,date,student_id,name,department,question,state,rank,created,updated,course_id,pool_id,reference_link,location,topic,contact_phone,start_time,duration_minutes) VALUES(?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?)")
        .run(userId,input.date,f.studentId,f.name,f.department,f.question,rank,now,now,course.id,course.pool_id,f.referenceLink,this.settings(course.pool_id).location,f.topic||'',f.contactPhone,chosen.startTime,chosen.duration);
      const b = this.booking(Number(result.lastInsertRowid));
      this.enqueue(b,'booked');this.queueCalendar(b); this.log(userId,'booked',b);
      const response = this.view(b);
      this.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(userId,requestKey,fingerprint,JSON.stringify(response));
      return response;
    });
  }
  assignSlot(actor, courseId, input, requestKey) {
    if (typeof requestKey !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestKey)) {
      fail(400, 'REQUEST_KEY', '배정 창을 다시 열어 주세요.');
    }
    const oneLine = (key, limit) => {
      const value = input[key] ?? '';
      if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) {
        fail(400, 'INVALID_FIELDS', '입력한 학생 정보와 장소를 확인해 주세요.');
      }
      return value.trim();
    };
    const name = oneLine('name',60), email = oneLine('email',254).toLowerCase();
    const phone = oneLine('phone',40), studentId = oneLine('studentId',20).toUpperCase();
    const location = oneLine('location',300), department = oneLine('department',100);
    if (!name || !Number.isInteger(input.rank) || input.rank < 1) fail(400,'INVALID_FIELDS','학생 이름과 배정할 시간을 확인해 주세요.');
    if (email && !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) fail(400,'INVALID_EMAIL','이메일 주소를 확인하거나 비워 주세요.');
    cleanPhone(phone);
    if (studentId && !/^[A-Z0-9-]{4,20}$/.test(studentId)) fail(400,'INVALID_FIELDS','학번은 영문·숫자·하이픈 4~20자로 입력해 주세요.');
    const {date,rank} = input;
    const fingerprint = hash(JSON.stringify(['assign',courseId,date,rank,name,studentId,department,email,phone,location,...(input.duration!==undefined?[input.duration]:[])]));
    return this.tx(() => {
      const prior = this.db.prepare('SELECT fingerprint,response FROM requests WHERE user_id=? AND request_key=?').get(actor,requestKey);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail(409,'REQUEST_CONFLICT','입력 내용이 변경되었습니다. 배정 창을 다시 열어 주세요.');
        return JSON.parse(prior.response);
      }
      const course = this.course(courseId);
      // A contact entry is scoped to this booking. It does not create a Google login or session.
      const contactId = 'assignment-' + token();
      this.db.prepare('INSERT INTO users(id,email) VALUES(?,?)').run(contactId,email);
      const free = this.assertAvailable(date,contactId,studentId,-1,courseId,true);
      if (!free.some(slot => slot.rank === rank)) fail(409,'SLOT_UNAVAILABLE','선택한 시간은 배정할 수 없습니다. 다른 시간을 선택해 주세요.');
      const base=this.slots(date,course.pool_id).find(slot=>slot.rank===rank);
      const chosen=this.schedule(date,course.pool_id).flexible
        ?this.chooseAppointment({...input,start:base.start},date,contactId,studentId,-1,courseId,null,true)
        :{startTime:'',duration:0};
      this.freezeSchedule(date,course.pool_id);
      const now = this.clock();
      const result = this.db.prepare(`INSERT INTO bookings
        (user_id,date,student_id,name,department,question,state,rank,created,updated,course_id,pool_id,location,fixed_slot,contact_phone,start_time,duration_minutes)
        VALUES(?,?,?,?,?,'교수자 지정 면담','active',?,?,?,?,?,?,1,?,?,?)`)
        .run(contactId,date,studentId,name,department,rank,now,now,courseId,course.pool_id,location || this.settings(course.pool_id).location,phone,chosen.startTime,chosen.duration);
      const booking = this.booking(Number(result.lastInsertRowid));
      this.enqueue(booking,'assigned');
      this.queueCalendar(booking);
      this.log(actor,'slot_assigned',booking);
      const response = this.view(booking);
      this.db.prepare('INSERT INTO requests VALUES(?,?,?,?)').run(actor,requestKey,fingerprint,JSON.stringify(response));
      return response;
    });
  }
  own(userId,id,version) {
    const b = this.booking(id);
    if (!b || b.user_id !== userId) fail(404,'NOT_FOUND','예약을 찾을 수 없습니다.');
    if (b.version !== version) fail(409,'STALE','예약이 변경되었습니다. 최신 내용을 확인하고 다시 진행해 주세요.');
    if (b.state !== 'active') fail(409,'CANCELLED','이미 취소된 예약입니다.');
    return b;
  }
  cancel(userId,id,version) {
    return this.tx(() => {
      const b = this.own(userId,id,version);
      const now=this.clock();
      if(now>this.deadline(b.date,b.pool_id))fail(409,'CLOSED','예약 취소는 오피스아워 시작 1시간 전까지 가능합니다.');
      this.db.prepare("UPDATE bookings SET state='cancelled',rank=NULL,version=version+1,updated=? WHERE id=?").run(now,id);
      const cancelled = this.booking(id);
      this.enqueue(cancelled,'cancelled',null,'',b);this.queueCalendar(cancelled); this.resequence(b.date,b.pool_id); this.log(userId,'cancelled',b);
      return this.view(cancelled);
    });
  }
  update(userId,id,input) {
    const f = cleanFields(input);
    return this.tx(() => {
      const b = this.own(userId,id,input.version);
      this.requireBeforeBookingCutoff(b.date,b.pool_id,this.clock());
      f.contactPhone=cleanPhone(f.contactPhone ?? b.contact_phone,!!b.contact_phone);
      const available=this.chooseAppointment(input,input.date,userId,f.studentId,id,b.course_id,b);
      const topic=input.topic===undefined ? b.topic : input.topic;
      if (topic!==b.topic && !topics.includes(topic)) fail(400,'INVALID_TOPIC','상담 주제를 선택해 주세요.');
      const now=this.clock();
      this.requireBeforeBookingCutoff(b.date,b.pool_id,now);
      if(input.date!==b.date)this.requireBeforeBookingCutoff(input.date,b.pool_id,now);
      this.freezeSchedule(input.date,b.pool_id);
      this.rememberProfile(userId,f);
      if (input.date === b.date) {
        if (b.student_id === f.studentId && b.name === f.name && b.department === f.department && b.question === f.question && (b.reference_link||'')===f.referenceLink && topic===b.topic && f.contactPhone===b.contact_phone && (b.start_time||'')===available.startTime && (b.duration_minutes||0)===available.duration) return this.view(b);
        this.db.prepare('UPDATE bookings SET student_id=?,name=?,department=?,question=?,reference_link=?,topic=?,contact_phone=?,start_time=?,duration_minutes=?,rank=?,version=version+1,updated=? WHERE id=?')
          .run(f.studentId,f.name,f.department,f.question,f.referenceLink,topic,f.contactPhone,available.startTime,available.duration,this.schedule(b.date,b.pool_id).flexible?available.rank:b.rank,now,id);
        const updated = this.booking(id); this.enqueue(updated,'updated');this.queueCalendar(updated); this.log(userId,'updated',updated);
        return this.view(updated);
      }
      // Check the destination before changing the original. Both changes commit together.
      this.db.prepare("UPDATE bookings SET state='cancelled',rank=NULL,version=version+1,updated=? WHERE id=?").run(now,id);
      const result = this.db.prepare("INSERT INTO bookings(user_id,date,student_id,name,department,question,state,rank,created,updated,course_id,pool_id,reference_link,location,topic,contact_phone,start_time,duration_minutes) VALUES(?,?,?,?,?,?,'active',?,?,?,?,?,?,?,?,?,?,?)")
        .run(userId,input.date,f.studentId,f.name,f.department,f.question,available.rank,now,now,b.course_id,b.pool_id,f.referenceLink,this.settings(b.pool_id).location,topic,f.contactPhone,available.startTime,available.duration);
      const moved = this.booking(Number(result.lastInsertRowid));
      this.enqueue(moved,'updated',null,`기존 ${b.date} 예약은 취소되고 위 날짜로 변경되었습니다.`,b);
      this.queueCalendar(this.booking(id));this.queueCalendar(moved);this.resequence(b.date,b.pool_id); this.log(userId,'date_changed',moved);
      return this.view(moved);
    });
  }
  adminBookingView(booking) {
    return {...this.view(booking),isSample:this.isSample(booking),email:booking.email,
      feedback:this.feedback(booking.id),calendar:this.db.prepare('SELECT state,error,event_id FROM calendar_sync WHERE booking_id=?').get(booking.id)||null};
  }
  adminOverview(courseId) {
    this.course(courseId);
    const bookings=this.db.prepare(`SELECT b.*,u.email FROM bookings b JOIN users u ON b.user_id=u.id
      WHERE b.course_id=? AND (b.state='active' OR b.cancelled_by!='')
      ORDER BY b.date,b.state,b.rank,b.id`).all(courseId);
    return {bookings:bookings.map(booking=>this.adminBookingView(booking))};
  }
  adminData(date,courseId=1) {
    if (!calendarDate(date)) fail(400,'INVALID_DATE','올바른 날짜를 선택해 주세요.');
    const poolId=this.course(courseId).pool_id;
    const bookings=this.db.prepare("SELECT b.*,u.email FROM bookings b JOIN users u ON b.user_id=u.id WHERE b.date=? AND b.course_id=? AND (b.state='active' OR b.cancelled_by!='') ORDER BY b.state,b.rank,b.id").all(date,courseId);
    const mail=this.db.prepare("SELECT o.id,o.booking_id,o.kind,o.state,o.attempts,o.updated,o.error,o.receipt FROM outbox o JOIN bookings b ON b.id=o.booking_id WHERE b.date=? AND b.course_id=? AND (b.state='active' OR b.cancelled_by!='') ORDER BY o.id DESC LIMIT 100").all(date,courseId);
    const day=this.db.prepare('SELECT closed,reason FROM pool_days WHERE pool_id=? AND date=?').get(poolId,date);
    const operatingClosed=!!day?.closed,canReopen=this.clock()<=this.deadline(date,poolId);
    return {bookings:bookings.map(booking=>this.adminBookingView(booking)),mail,
      closureReason:operatingClosed?day.reason:'',
      operatingClosed,canAssign:!operatingClosed&&canReopen&&this.dates(courseId).includes(date),
      canSetDay:!this.course(courseId).archived&&horizon(this.clock()).includes(date),canReopen};
  }
  feedback(id) {
    const row=this.db.prepare('SELECT * FROM feedback WHERE booking_id=?').get(id);
    return row?{status:row.status,notes:consultationResult(row.notes,row.next_steps),nextSteps:'',privateNotes:row.private_notes,version:row.version,updated:row.updated}:{status:'scheduled',notes:'',nextSteps:'',privateNotes:'',version:0,updated:null};
  }
  saveFeedback(actor,id,input) {
    const followUp = input.nextSteps ?? ''; // Accept submissions from previously opened forms.
    const privateNotes = input.privateNotes ?? '';
    if (typeof input.notes !== 'string' || typeof followUp !== 'string' || followUp.length > 5000 ||
        typeof privateNotes !== 'string' || privateNotes.length > 10000) {
      fail(400, 'INVALID_FEEDBACK', '상담 결과와 메모의 입력 내용을 확인해 주세요.');
    }
    const notes = consultationResult(input.notes, followUp);
    if (notes.length > 16000) fail(400, 'INVALID_FEEDBACK', '상담 결과는 16,000자 이내로 입력해 주세요.');
    return this.tx(()=>{
      const b=this.booking(id);if(!b)fail(404,'NOT_FOUND','상담 기록을 찾을 수 없습니다.');
      if(b.state==='cancelled')fail(409,'CANCELLED','취소된 상담에는 학생 발송 피드백을 저장할 수 없습니다.');
      const current=this.feedback(id);if(input.version!==current.version)fail(409,'STALE_FEEDBACK','피드백이 다른 창에서 수정되었습니다. 다시 확인해 주세요.');
      const priv = privateNotes.trim();
      const status = notes ? 'completed' : 'scheduled';
      const sharedChanged = notes !== current.notes;
      if(!sharedChanged&&priv===current.privateNotes)return current;
      this.db.prepare(`INSERT INTO feedback(booking_id,status,notes,next_steps,private_notes,updated,actor) VALUES(?,?,?,?,?,?,?) ON CONFLICT(booking_id) DO UPDATE SET status=excluded.status,notes=excluded.notes,next_steps=excluded.next_steps,private_notes=excluded.private_notes,version=feedback.version+1,updated=excluded.updated,actor=excluded.actor`).run(id,status,notes,'',priv,this.clock(),actor);
      if(sharedChanged){
        this.db.prepare('UPDATE bookings SET version=version+1,updated=? WHERE id=?').run(this.clock(),id);
        const changed=this.booking(id);
        this.enqueue(changed,'feedback',null,`상담 결과:\n${notes||'(내용 없음)'}`);
        this.queueCalendar(changed);
      }
      this.log(actor,'feedback_saved',b);return this.feedback(id);
    });
  }
  adminCancel(actor,id,version,reason){
    if(typeof reason!=='string'||!reason.trim()||reason.trim().length>1000)fail(400,'REASON_REQUIRED','취소 사유를 입력해 주세요.');
    return this.tx(()=>{
      const b=this.booking(id);if(!b)fail(404,'NOT_FOUND','예약이 없습니다.');
      if(b.version!==version)fail(409,'STALE','예약이 변경되었습니다. 다시 확인해 주세요.');
      if(b.state!=='active')fail(409,'CANCELLED','이미 취소된 예약입니다.');
      this.db.prepare("UPDATE bookings SET state='cancelled',rank=NULL,cancellation_reason=?,cancelled_by=?,version=version+1,updated=? WHERE id=?").run(reason.trim(),actor,this.clock(),id);
      const cancelled=this.booking(id);this.enqueue(cancelled,'cancelled',null,'교수자 취소 사유: '+reason.trim(),b);this.queueCalendar(cancelled);
      // After the deadline, other students keep their already confirmed times.
      if(this.clock()<=this.deadline(b.date,b.pool_id))this.resequence(b.date,b.pool_id);
      this.log(actor,'admin_cancelled',b);return this.view(cancelled);
    });
  }
  markdown({date,id,courseId}={}) {
    if(date&&!calendarDate(date))fail(400,'INVALID_DATE','올바른 날짜를 선택해 주세요.');
    if(id!==undefined&&(!Number.isInteger(id)||id<1))fail(400,'INVALID_ID','상담 기록을 확인해 주세요.');
    let rows;
    if(id!==undefined){const row=this.booking(id);if(!row)fail(404,'NOT_FOUND','상담 기록을 찾을 수 없습니다.');rows=[row];}
    else {const clauses=[],args=[];if(date){clauses.push('b.date=?');args.push(date);}if(courseId){this.course(courseId);clauses.push('b.course_id=?');args.push(courseId);}rows=this.db.prepare('SELECT b.*,u.email FROM bookings b JOIN users u ON u.id=b.user_id'+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY b.date,b.id').all(...args);}
    return exportMarkdown(rows.map(b=>({...this.view(b),email:b.email,feedback:this.feedback(b.id)})),id?`개별 상담 #${id}`:date||'전체',this.clock());
  }
  setDay(actor,date,closed,reason = '',courseId=1) {
    const course=this.course(courseId),poolId=course.pool_id;
    if(course.archived)fail(409,'COURSE_ARCHIVED','보존 과목의 운영 일정을 변경할 수 없습니다.');
    if (!calendarDate(date) || date<kstDate(this.clock()) || !inTerm(date,course) || !this.schedule(date,poolId)?.enabled) fail(400,'INVALID_DATE','예약 가능한 운영 날짜를 선택해 주세요.');
    if (typeof closed !== 'boolean' || typeof reason !== 'string' || reason.trim().length > 300) fail(400,'INVALID_FIELDS','운영 상태와 사유를 확인해 주세요.');
    if (!closed) this.requireOpen(date,courseId,poolId,true);
    return this.tx(() => {
      this.db.prepare('INSERT INTO pool_days VALUES(?,?,?,?) ON CONFLICT(pool_id,date) DO UPDATE SET closed=excluded.closed,reason=excluded.reason').run(poolId,date,closed?1:0,closed?reason.trim():'');
      if (closed) {
        const active = this.db.prepare("SELECT id,date,pool_id,rank,start_time,duration_minutes FROM bookings WHERE pool_id=? AND date=? AND state='active'").all(poolId,date);
        for (const b of active) {
          this.db.prepare("UPDATE bookings SET state='cancelled',rank=NULL,version=version+1,updated=? WHERE id=?").run(this.clock(),b.id);
          this.db.prepare('UPDATE bookings SET cancellation_reason=?,cancelled_by=? WHERE id=?').run(reason.trim()||'특정일 미운영',actor,b.id);
          this.enqueue(this.booking(b.id),'day_cancelled',null,reason.trim() ? `운영 취소 사유: ${reason.trim()}` : '교수자 사정으로 해당 날짜의 오피스아워 운영이 취소되었습니다.',b);this.queueCalendar(this.booking(b.id));
        }
      }
      this.log(actor,closed?'day_closed':'day_opened',{date});
      return { date, closed };
    });
  }
}
