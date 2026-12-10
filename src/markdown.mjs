import {WEEKDAYS,weekdayOf} from './schedule.mjs';
const inline=value=>String(value??'').replace(/[\\`*_{}\[\]<>#|]/g,'\\$&').replace(/[\r\n]+/g,' ');
const quote=value=>String(value||'미작성').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').split(/\r?\n/).map(line=>'> '+line).join('\n');
const status={scheduled:'상담 예정',completed:'상담 완료',no_show:'미참석',cancelled:'상담 취소'};
export function exportMarkdown(bookings,label,now) {
  const lines=[`# 오피스아워 상담 기록 — ${inline(label)}`,'',`- 내보낸 시각: ${new Date(now+9*3600000).toISOString().slice(0,19).replace('T',' ')} KST`,`- 기록 수: ${bookings.length}건`,'- 교수자 보관용 · 학생에게 공개되지 않는 피드백 포함',''];
  for(const b of bookings) {
    const f=b.feedback;
    lines.push(`## ${b.date} (${WEEKDAYS[weekdayOf(b.date)]}) · ${inline(b.name)} · #${b.id}`,'',
      `- 교과목: ${inline(b.courseTitle)}`,`- 학번: ${inline(b.studentId)}`,`- 학과: ${inline(b.department)}`,`- 이메일: ${inline(b.email)}`,`- 연락처: ${inline(b.contactPhone||'미등록')}`,
      `- 배정 시간: ${b.slot?`${b.slot.start}–${b.slot.end}${b.flexible?' ('+b.duration+'분)':' ('+b.rank+'번)'}`:'취소되어 배정 없음'}`,
      `- 장소: ${inline(b.location||'미지정')}`,`- 참고 링크: ${inline(b.referenceLink||'없음')}`,`- 상담 주제: ${inline(b.topic||'미지정')}`,
      `- 예약 상태: ${b.state==='active'?'예약':'취소'}`,`- 상담 상태: ${status[b.interviewStatus||f.status]}`,`- 취소 사유: ${inline(b.cancellationReason||'없음')}`,
      `- 피드백 최종 저장: ${f.updated?new Date(f.updated+9*3600000).toISOString().slice(0,19).replace('T',' ')+' KST':'미작성'}`,
      '', '### 상담요청사항', '',quote(b.question),'','### 상담 결과','',quote(f.notes),'','### 교수자 전용 메모','',quote(f.privateNotes),'','---','');
  }
  return lines.join('\n');
}
