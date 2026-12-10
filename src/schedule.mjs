import {BOOKING_LEAD_MS,CANCELLATION_LEAD_MS,fail,kstDate,officeHoursStart} from './rules.mjs';

export const WEEKDAYS=['일','월','화','수','목','금','토'];
export const DEFAULT_WEEKLY=Array.from({length:7},(_,weekday)=>({weekday,enabled:weekday===4,start:'12:00',end:'13:00',duration:15,buffer:5,maxBookings:3}));
export const FLEX_WEEKLY=DEFAULT_WEEKLY.map(rule=>({...rule,end:'13:00',buffer:0,maxBookings:4,flexible:true}));
export const CONSULTATION_DURATIONS=[15,30,45];

export function availableAppointments(rule,occupied,duration) {
  if(!CONSULTATION_DURATIONS.includes(duration))fail(400,'INVALID_DURATION','상담 필요시간은 15·30·45분 중 선택해 주세요.');
  const start=minutes(rule.start),end=minutes(rule.end);
  const blocked=occupied.map(slot=>({start:Math.max(start,minutes(slot.start)),end:Math.min(end,minutes(slot.end))}))
    .filter(slot=>slot.start<slot.end).sort((a,b)=>a.start-b.start);
  const gaps=[];let cursor=start;
  for(const slot of blocked){if(slot.start>cursor)gaps.push([cursor,slot.start]);cursor=Math.max(cursor,slot.end);}
  if(cursor<end)gaps.push([cursor,end]);
  const candidates=new Set();
  for(const [from,to] of gaps){
    const first=start+Math.ceil((from-start)/15)*15,last=start+Math.floor((to-start)/15)*15;
    if(last-first>=duration){candidates.add(first);candidates.add(last-duration);}
  }
  return [...candidates].filter(value=>(value-start)%15===0).sort((a,b)=>a-b)
    .map(value=>({rank:(value-start)/15+1,start:timeString(value),end:timeString(value+duration),duration}));
}
export function calendarDate(date) {
  if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date))return false;
  const d=new Date(date+'T00:00:00Z');
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===date;
}
export const weekdayOf=date=>new Date(date+'T00:00:00Z').getUTCDay();
export function minutes(time) {if(typeof time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))return NaN;return +time.slice(0,2)*60 + +time.slice(3);}
export const timeString=value=>`${String(Math.floor(value/60)).padStart(2,'0')}:${String(value%60).padStart(2,'0')}`;
export function makeSlots(rule) {
  const result=[];
  for(let start=minutes(rule.start);start+rule.duration<=minutes(rule.end)&&result.length<rule.maxBookings;start+=rule.duration+rule.buffer) {
    result.push({rank:result.length+1,start:timeString(start),end:timeString(start+rule.duration)});
  }
  return result;
}
export function validateWeekly(input) {
  if(!Array.isArray(input)||input.length!==7)fail(400,'INVALID_SCHEDULE','요일별 설정 7개를 확인해 주세요.');
  const seen=new Set();
  return input.map(row=>{
    if(!row||!Number.isInteger(row.weekday)||row.weekday<0||row.weekday>6||seen.has(row.weekday)||typeof row.enabled!=='boolean')fail(400,'INVALID_SCHEDULE','중복되지 않는 요일과 운영 여부를 선택해 주세요.');
    seen.add(row.weekday);
    if(!Number.isFinite(minutes(row.start))||!Number.isFinite(minutes(row.end))||minutes(row.start)>=minutes(row.end)||minutes(row.start)<60)fail(400,'INVALID_SCHEDULE','운영 시간은 01:00 이후이며 시작보다 종료가 늦어야 합니다.');
    if(row.enabled){
      if(minutes(row.start)%15!==0||minutes(row.end)%15!==0)fail(400,'INVALID_SCHEDULE','시작·종료 시각은 15분 단위(:00·:15·:30·:45)로 선택해 주세요.');
      const length=minutes(row.end)-minutes(row.start);
      if(length<60||length>120)fail(400,'INVALID_SCHEDULE','하루 오피스아워 운영 시간은 최소 1시간, 최대 2시간으로 설정해 주세요.');
    }
    for(const [key,min,max] of [['duration',1,120],['buffer',0,120],['maxBookings',1,32]])if(!Number.isInteger(row[key])||row[key]<min||row[key]>max)fail(400,'INVALID_SCHEDULE','상담 길이 1~120분, 버퍼 0~120분, 최대 인원 1~32명을 입력해 주세요.');
    const rule={weekday:row.weekday,enabled:row.enabled,start:row.start,end:row.end,duration:row.duration,buffer:row.buffer,maxBookings:row.maxBookings};
    if(row.flexible){
      if((minutes(row.end)-minutes(row.start))%15!==0)fail(400,'INVALID_SCHEDULE','운영 시간 범위는 15분 단위로 설정해 주세요.');
      Object.assign(rule,{flexible:true,duration:15,buffer:0,maxBookings:(minutes(row.end)-minutes(row.start))/15});
    }
    if(!makeSlots(rule).length)fail(400,'INVALID_SCHEDULE','운영 시간 안에 상담이 최소 1회 들어가야 합니다.');
    return rule;
  }).sort((a,b)=>a.weekday-b.weekday);
}
export function horizon(now) {
  const start=Date.parse(kstDate(now)+'T00:00:00Z');
  return Array.from({length:56},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
}
export const bookingCutoff=(date,rule)=>officeHoursStart(date,rule.start)-BOOKING_LEAD_MS;
export const scheduleCutoff=(date,rule)=>officeHoursStart(date,rule.start)-CANCELLATION_LEAD_MS;
const localCutoffLabel=timestamp=>new Date(timestamp+9*3600000).toISOString().slice(0,16).replace('T',' ');
export const bookingCutoffLabel=(date,rule)=>localCutoffLabel(bookingCutoff(date,rule));
export const cutoffLabel=(date,rule)=>localCutoffLabel(scheduleCutoff(date,rule));
