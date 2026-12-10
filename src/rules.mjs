export const SLOTS = Object.freeze([
  { rank: 1, start: '12:00', end: '12:15' },
  { rank: 2, start: '12:20', end: '12:35' },
  { rank: 3, start: '12:40', end: '12:55' },
]);
export class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
export const fail = (status, code, message) => { throw new AppError(status, code, message); };
export const kstDate = ms => new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
export const BOOKING_LEAD_MS = 24 * 60 * 60 * 1000;
export const CANCELLATION_LEAD_MS = 60 * 60 * 1000;
export const officeHoursStart = (date, start) => Date.parse(`${date}T${start}:00+09:00`);
export const cutoff = date => Date.parse(`${date}T11:00:00+09:00`);
export function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date && parsed.getUTCDay() === 4;
}
export function upcomingDates(now = Date.now(), weeks = 8) {
  const d = new Date(`${kstDate(now)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + ((4 - d.getUTCDay() + 7) % 7));
  return Array.from({ length: weeks }, (_, i) => new Date(+d + i * 7 * 86400000).toISOString().slice(0, 10));
}
export function requireOpenDate(date, now) {
  if (!validDate(date) || !upcomingDates(now).includes(date)) fail(400, 'INVALID_DATE', '예약 가능한 목요일을 선택해 주세요.');
  if (now >= officeHoursStart(date, '12:00') - BOOKING_LEAD_MS) fail(409, 'CLOSED', '예약 신청·변경은 오피스아워 시작 24시간 전까지 가능합니다.');
}
export function cleanFields(input) {
  const clean = (key, min, max) => {
    const value = typeof input[key] === 'string' ? input[key].trim() : '';
    if (value.length < min || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
      fail(400, 'INVALID_FIELDS', '학번·이름·학과·상담요청사항을 올바르게 입력해 주세요.');
    }
    return value;
  };
  const studentId = clean('studentId', 4, 20);
  if (!/^[a-zA-Z0-9-]+$/.test(studentId)) fail(400, 'INVALID_FIELDS', '학번은 영문·숫자·하이픈으로 입력해 주세요.');
  const name = clean('name', 1, 60);
  const department = clean('department', 1, 100);
  if (/[\r\n]/.test(name + department)) fail(400, 'INVALID_FIELDS', '이름과 학과는 한 줄로 입력해 주세요.');
  const contact = input.contactPhone === undefined ? {} : {contactPhone:cleanPhone(input.contactPhone)};
  return { ...contact, studentId: studentId.toUpperCase(), name, department, question: clean('question', 1, 2000),referenceLink:cleanReferenceLink(input.referenceLink) };
}
export function cleanReferenceLink(value=''){
  if(typeof value!=='string')fail(400,'INVALID_LINK','참고 링크는 http:// 또는 https:// 주소를 입력해 주세요.');
  const link=value.trim();if(!link)return '';
  try{
    const url=new URL(link);
    if(link.length>2000||/[\s\u0000-\u001f\u007f]/.test(link)||!/^https?:\/\//i.test(link)||!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error();
    return url.href;
  }catch{fail(400,'INVALID_LINK','참고 링크는 http:// 또는 https://로 시작하는 올바른 주소를 입력해 주세요.');}
}

export function cleanPhone(value, required = false) {
  const phone = typeof value === 'string' ? value.trim() : '';
  if (typeof value !== 'string' || (required && !phone) || (phone && (phone.length > 40 || !/^\+?[0-9 ()-]+$/.test(phone) || !/^\d{7,15}$/.test(phone.replace(/\D/g,''))))) {
    fail(400,'INVALID_PHONE','연락 가능한 전화번호를 입력해 주세요.');
  }
  return phone;
}
