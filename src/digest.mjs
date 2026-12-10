import { kstDate } from './rules.mjs';
import {inTerm} from './courses.mjs';
import {bookingCutoff} from './schedule.mjs';

const bookingKinds = new Set(['booked','assigned','updated','rescheduled','moved','cancelled','day_cancelled']);

export const digestSchema = `
  CREATE TABLE IF NOT EXISTS booking_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    series_id INTEGER NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL,
    day TEXT NOT NULL, course TEXT NOT NULL, name TEXT NOT NULL, date TEXT NOT NULL,
    slot TEXT NOT NULL, previous_slot TEXT NOT NULL, summarized INTEGER NOT NULL DEFAULT 0,
    UNIQUE(booking_id,version,kind)
  );
  CREATE INDEX IF NOT EXISTS booking_events_due ON booking_events(day) WHERE summarized=0;
  CREATE TABLE IF NOT EXISTS daily_rosters (
    day TEXT NOT NULL, course_id INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    date TEXT NOT NULL, course TEXT NOT NULL, entries TEXT NOT NULL,
    PRIMARY KEY(day,course_id,date)
  );
  CREATE TABLE IF NOT EXISTS professor_digest (
    id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, recipient TEXT NOT NULL,
    subject TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL, updated INTEGER NOT NULL,
    error TEXT, receipt TEXT, UNIQUE(day,recipient)
  );
  CREATE TABLE IF NOT EXISTS professor_weekly_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT, week TEXT NOT NULL, recipient TEXT NOT NULL,
    session_start INTEGER NOT NULL, due INTEGER NOT NULL, expires INTEGER NOT NULL,
    subject TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL, updated INTEGER NOT NULL,
    error TEXT, receipt TEXT, UNIQUE(week,recipient)
  );
  CREATE TABLE IF NOT EXISTS professor_absence_reports (
    id INTEGER PRIMARY KEY, day TEXT NOT NULL, recipient TEXT NOT NULL,
    subject TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0, available INTEGER NOT NULL, updated INTEGER NOT NULL,
    error TEXT, receipt TEXT, UNIQUE(day,recipient)
  );`;

export function recordBookingEvent(store, booking, kind, slot, previous, predecessor) {
  if (!bookingKinds.has(kind)) return;
  const db = store.db, now = store.clock();
  const id = predecessor?.id ?? booking.id;
  const series = db.prepare('SELECT series_id FROM booking_events WHERE booking_id=? LIMIT 1').get(id)?.series_id ?? id;
  const interval = s => s ? s.start + '~' + s.end : '';
  db.prepare(`INSERT INTO booking_events
    (booking_id,series_id,version,kind,created,day,course,name,date,slot,previous_slot)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(booking.id,series,booking.version,kind,now,kstDate(now),
      store.course(booking.course_id).title,booking.name,booking.date,interval(slot),
      previous ? (predecessor?.date ?? booking.date) + ' ' + interval(previous) : '');
  // Capture the entire affected course/date while the reservation transaction is open.
  // The last snapshot of each day therefore also includes students whose booking did not change.
  const dates = new Set([booking.date, predecessor?.date ?? booking.date]);
  for (const date of dates) {
    const bookings = db.prepare(`SELECT b.user_id,b.name,b.rank,b.pool_id,b.student_id,b.department,u.email,
      b.contact_phone,b.location,b.topic,b.question,b.reference_link,b.start_time,b.duration_minutes FROM bookings b JOIN users u ON u.id=b.user_id
      WHERE b.course_id=? AND b.date=? AND b.state='active' ORDER BY b.rank`).all(booking.course_id,date);
    const entries = bookings.filter(b=>!store.isSample(b)).map(b=>({
      flexible:!!store.schedule(date,b.pool_id).flexible,rank:b.rank, time:interval(store.appointmentSlot({...b,date})), name:b.name,
      studentId:b.student_id, department:b.department, email:b.email, phone:b.contact_phone,
      location:b.location||store.location, topic:b.topic, question:b.question, referenceLink:b.reference_link,
    }));
    db.prepare(`INSERT INTO daily_rosters(day,course_id,date,course,entries) VALUES(?,?,?,?,?)
      ON CONFLICT(day,course_id,date) DO UPDATE SET course=excluded.course,entries=excluded.entries`)
      .run(kstDate(now),booking.course_id,date,store.course(booking.course_id).title,JSON.stringify(entries));
  }
}

const DAY=86400000;
const dateAfter=(date,days)=>new Date(Date.parse(date+'T00:00:00Z')+days*DAY).toISOString().slice(0,10);
function weekOf(date){const day=new Date(date+'T00:00:00Z').getUTCDay();return dateAfter(date,-((day+6)%7));}
const kstTimestamp=time=>new Date(time+9*3600000).toISOString().slice(0,16).replace('T',' ');

function weekSessions(store,week){
  const db=store.db,courses=store.courses(true),sessions=[];
  for(let offset=0;offset<7;offset++){
    const date=dateAfter(week,offset),groups=new Map();
    for(const course of courses){
      const hasBooking=db.prepare("SELECT 1 FROM bookings WHERE course_id=? AND date=? AND state='active' AND user_id NOT LIKE 'sample-october-2026-%' LIMIT 1").get(course.id,date);
      if(!(course.active&&!course.archived&&inTerm(date,course))&&!hasBooking)continue;
      const rule=store.schedule(date,course.pool_id);
      if(!rule.enabled||db.prepare('SELECT closed FROM pool_days WHERE pool_id=? AND date=?').get(course.pool_id,date)?.closed)continue;
      if(!groups.has(course.pool_id))groups.set(course.pool_id,{date,poolId:course.pool_id,rule,courses:[],starts:Date.parse(date+'T'+rule.start+':00+09:00')});
      groups.get(course.pool_id).courses.push(course);
    }
    sessions.push(...groups.values());
  }
  return sessions.sort((a,b)=>a.starts-b.starts||a.poolId-b.poolId);
}

function weeklyBody(store,week,sessions,now){
  const lines=[kstTimestamp(now)+' 기준 신청현황 · 한국시간','대상 주간: '+week+' ~ '+dateAfter(week,6),''];
  for(const session of sessions){
    lines.push(session.date+' '+session.rule.start+'~'+session.rule.end+'  '+session.courses.map(course=>course.title).join(' · '));
    const courseIds=new Set(session.courses.map(course=>course.id));
    const bookings=store.db.prepare("SELECT b.*,u.email FROM bookings b JOIN users u ON u.id=b.user_id WHERE b.pool_id=? AND b.date=? AND b.state='active' ORDER BY b.rank,b.id")
      .all(session.poolId,session.date).filter(booking=>courseIds.has(booking.course_id)&&!store.isSample(booking));
    if(!bookings.length)lines.push('현재 신청 없음','');
    for(const booking of bookings){
      const slot=store.appointmentSlot(booking);
      lines.push(slot.start+'~'+slot.end+'  '+booking.name,'교과목: '+store.course(booking.course_id).title);
      for(const [label,value] of [['학번',booking.student_id],['학과',booking.department],['이메일',booking.email],['연락처',booking.contact_phone],['장소',booking.location||store.location],['상담 주제',booking.topic]])if(value)lines.push(label+': '+value);
      if(booking.question)lines.push('상담요청사항',booking.question);
      if(booking.reference_link)lines.push('참고 링크: '+booking.reference_link);
      lines.push('');
    }
  }
  return [...lines,
    '발송 시점에 접수되어 있는 예약 기준입니다. 예약 취소는 각 오피스아워 시작 1시간 전까지 가능합니다.',
    '본 메일은 발신전용으로 회신이 불가합니다.',
  ].join('\n');
}

// Called in the mail claim transaction. One report per office-hours week/recipient,
// including shared courses and any additional sessions that week.
export function prepareDigest(store, recipient, now) {
  if (!recipient) return;
  const db=store.db;
  db.prepare("UPDATE professor_digest SET state='skipped',error='주 1회 사전 보고로 전환',updated=? WHERE state IN ('pending','retry')").run(now);
  db.prepare("INSERT OR IGNORE INTO app_meta(key,value) VALUES('professor-weekly-report-enabled-at',?)").run(String(now));
  const enabledAt=Number(db.prepare("SELECT value FROM app_meta WHERE key='professor-weekly-report-enabled-at'").get().value);
  const currentWeek=weekOf(kstDate(now));
  const weeks=new Set([currentWeek,dateAfter(currentWeek,7),...db.prepare("SELECT week FROM professor_weekly_reports WHERE recipient=? AND state IN ('pending','retry')").all(recipient).map(row=>row.week)]);
  for(const week of weeks){
    const previous=db.prepare('SELECT * FROM professor_weekly_reports WHERE week=? AND recipient=?').get(week,recipient);
    if(previous&&!['pending','retry'].includes(previous.state))continue;
    const sessions=weekSessions(store,week),first=sessions[0];
    const due=first?bookingCutoff(first.date,first.rule):0;
    if(!first||now>=first.starts||due<enabledAt){
      if(previous)db.prepare("UPDATE professor_weekly_reports SET state='skipped',error=NULL,updated=? WHERE id=?").run(now,previous.id);
      continue;
    }
    if(now<due){
      if(previous)db.prepare('UPDATE professor_weekly_reports SET session_start=?,due=?,expires=?,available=MAX(available,?),updated=? WHERE id=?')
        .run(first.starts,due,first.starts,due,now,previous.id);
      continue;
    }
    const subject='[발신전용] 오피스아워 신청현황 — '+first.date;
    const body=weeklyBody(store,week,sessions,now);
    if(previous)db.prepare('UPDATE professor_weekly_reports SET session_start=?,due=?,expires=?,subject=?,body=?,updated=? WHERE id=?')
      .run(first.starts,due,first.starts,subject,body,now,previous.id);
    else db.prepare('INSERT OR IGNORE INTO professor_weekly_reports(week,recipient,session_start,due,expires,subject,body,available,updated) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(week,recipient,first.starts,due,first.starts,subject,body,now,now);
  }
}

const absenceActions = {
  submitted: '검토 대기',
  expired: '증빙 미제출 마감',
  supplement_expired: '보완 미제출 마감',
};

// Called in the mail claim transaction. Recheck current work before sending a retry.
export function prepareAbsenceReport(store, recipient, now) {
  if (!recipient) return;
  const db=store.db, day=kstDate(now);
  const weekday=new Date(day+'T00:00:00Z').getUTCDay();
  if (![1,5].includes(weekday) || now<Date.parse(day+'T12:00:00+09:00')) return;

  db.prepare(`UPDATE professor_absence_reports SET state='skipped',error=NULL,updated=?
    WHERE day<? AND state IN ('pending','retry')`).run(now,day);
  const previous=db.prepare('SELECT * FROM professor_absence_reports WHERE day=? AND recipient=?').get(day,recipient);
  if (previous && (!['pending','retry'].includes(previous.state) || previous.available>now)) return;

  const actions=db.prepare(`
    SELECT c.title, a.lecture_date,
      CASE a.state WHEN 'pending' THEN 'expired'
        WHEN 'supplement_requested' THEN 'supplement_expired' ELSE a.state END AS action,
      count(*) AS count
    FROM proto_absences a JOIN courses c ON c.id=a.course_id
    WHERE a.state IN ('submitted','expired','supplement_expired')
      OR (a.state IN ('pending','supplement_requested') AND a.deadline<?)
    GROUP BY c.id,c.title,a.lecture_date,action
    ORDER BY a.lecture_date,c.title,action
  `).all(now);
  const total=actions.reduce((count,row)=>count+row.count,0);
  const state=total ? (previous?.state ?? 'pending') : 'skipped';
  const subject=total ? `[발신전용] 유고결석 처리 필요 ${total}건 — ${day}` : '';
  const body=total ? [
    `${kstTimestamp(now)} (한국 시간) 기준 유고결석 처리 필요 ${total}건`, '',
    ...actions.map(row=>`- ${row.title} · ${row.lecture_date} 수업 · ${absenceActions[row.action]} ${row.count}건`),
    '', '교수자 계정으로 로그인해 유고결석 처리 화면에서 신청 내용과 서류를 확인해 주세요.',
    new URL('/absence.html',store.origin).href, '',
    '본 메일은 발신전용으로 회신이 불가합니다.',
  ].join('\n') : '';
  const row=previous
    ? db.prepare(`UPDATE professor_absence_reports SET subject=?,body=?,state=?,updated=? WHERE id=? RETURNING *`)
      .get(subject,body,state,now,previous.id)
    : db.prepare(`INSERT INTO professor_absence_reports(day,recipient,subject,body,state,available,updated)
      VALUES(?,?,?,?,?,?,?) RETURNING *`).get(day,recipient,subject,body,state,now,now);
  if (total) return row;
}
