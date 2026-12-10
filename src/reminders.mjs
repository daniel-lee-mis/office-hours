import {kstDate} from './rules.mjs';
import {bookingCutoffLabel,cutoffLabel} from './schedule.mjs';

const kind='reminder_24h';
const previousKinds=['reminder_previous_day','reminder_same_day'];

function reminderDetails(store, booking) {
  if (!booking || booking.state !== 'active' || !booking.email || store.isSample(booking) ||
      store.feedback(booking.id).status !== 'scheduled') return null;
  const slot = store.appointmentSlot(booking);
  if (!slot) return null;
  const starts = Date.parse(booking.date+'T'+slot.start+':00+09:00');
  return {slot,due:starts-86400000,expires:starts};
}

function reminderMessage(store, booking, slot) {
  const course = store.course(booking.course_id);
  const rule = store.schedule(booking.date,booking.pool_id);
  return {
    subject:`[발신전용] 오피스아워 상담 24시간 전 안내 — ${booking.date} ${slot.start}`,
    body:[`${booking.name}님, 예약하신 오피스아워 상담을 안내드립니다.`,
      `교과목: ${course.title}`,`상담 일시: ${booking.date} ${slot.start}~${slot.end} (한국 시간)`,
      `장소: ${booking.location||store.location}`,
      ...(booking.topic?['상담 주제: '+booking.topic]:[]),'','상담요청사항',booking.question,
      ...(booking.reference_link?['참고 링크: '+booking.reference_link]:[]),'',
      ...(booking.fixed_slot?[
        '교수가 지정한 시간입니다. 일정 조정이 필요하면 담당 교수에게 문의해 주세요.',
      ]:[
        `신청·변경 마감: ${bookingCutoffLabel(booking.date,rule)} 전까지 (한국 시간)`,
        `취소 마감: ${cutoffLabel(booking.date,rule)}까지 (한국 시간)`,
        `내 예약 확인·취소: ${store.origin}/#my-booking`,
      ]),
      '예약한 시간에 맞춰 방문해 주세요.','',
      '본 메일은 발신전용으로 회신이 불가합니다.'].join('\n'),
  };
}

// Called within the worker's write transaction, so concurrent workers share one claim.
export function prepareReminders(store, now, canNotify=()=>true) {
  const db = store.db, today = kstDate(now), tomorrow = kstDate(now+86400000);
  db.prepare("UPDATE outbox SET state='skipped',error='상담 24시간 전 1회 리마인드로 전환',updated=? WHERE kind IN (?,?) AND state IN ('pending','retry')").run(now,...previousKinds);
  db.prepare("INSERT OR IGNORE INTO app_meta(key,value) VALUES('reminder-24h-enabled-at',?)").run(String(now));
  const enabledAt = Number(db.prepare("SELECT value FROM app_meta WHERE key='reminder-24h-enabled-at'").get().value);
  const alreadyNotified=bookingId=>!!db.prepare("SELECT 1 FROM outbox WHERE booking_id=? AND kind IN (?,?) AND state IN ('sent','sending','uncertain','failed') LIMIT 1").get(bookingId,...previousKinds);
  const eligible=(booking,details)=>details&&canNotify(booking)&&details.due>=enabledAt&&booking.created<=details.due&&now<details.expires&&!alreadyNotified(booking.id);
  const bookings = db.prepare(`SELECT b.*,u.email FROM bookings b JOIN users u ON u.id=b.user_id
    WHERE b.state='active' AND b.date IN (?,?)`).all(today,tomorrow);
  for (const booking of bookings) {
    const details = reminderDetails(store,booking);
    if (!eligible(booking,details)||now<details.due)continue;
    const previous=db.prepare('SELECT * FROM outbox WHERE booking_id=? AND kind=? ORDER BY id DESC LIMIT 1').get(booking.id,kind);
    if(previous&&previous.state!=='skipped')continue;
    const message = reminderMessage(store,booking,details.slot);
    if(previous){
      db.prepare("UPDATE outbox SET version=?,recipient=?,subject=?,body=?,state='pending',attempts=0,available=?,updated=?,error=NULL WHERE id=?")
        .run(booking.version,booking.email,message.subject,message.body,details.due,now,previous.id);
    }else{
      db.prepare(`INSERT INTO outbox(booking_id,version,kind,recipient,subject,body,available,updated)
        VALUES(?,?,?,?,?,?,?,?)`).run(booking.id,booking.version,kind,booking.email,message.subject,message.body,details.due,now);
    }
  }
  // Refresh pending/retried reminders from the current reservation before claiming mail.
  const pending = db.prepare(`SELECT * FROM outbox WHERE kind=? AND state IN ('pending','retry')`).all(kind);
  for (const item of pending) {
    const booking = store.booking(item.booking_id), details = reminderDetails(store,booking);
    if (!eligible(booking,details)) {
      db.prepare("UPDATE outbox SET state='skipped',error=NULL,updated=? WHERE id=?").run(now,item.id);
      continue;
    }
    const message = reminderMessage(store,booking,details.slot);
    const available=item.state==='retry'?Math.max(item.available,details.due):details.due;
    db.prepare('UPDATE outbox SET version=?,recipient=?,subject=?,body=?,available=? WHERE id=?')
      .run(booking.version,booking.email,message.subject,message.body,available,item.id);
  }
}
