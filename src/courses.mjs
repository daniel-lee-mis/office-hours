import {fail} from './rules.mjs';
export const TERMS={spring:{label:'1학기',months:[3,4,5,6]},summer:{label:'여름계절',months:[6,7]},fall:{label:'2학기',months:[9,10,11,12]},winter:{label:'겨울계절',months:[12,1]},custom:{label:'기타',months:[]}};
export function validateCourse(input){
  const title=typeof input.title==='string'?input.title.trim():'';
  if(!title||title.length>120||/[\r\n]/.test(title)||!Number.isInteger(input.year)||input.year<2020||input.year>2100||!TERMS[input.term]||typeof input.active!=='boolean')fail(400,'INVALID_COURSE','과목명·개설 연도·학기·운영 여부를 확인해 주세요.');
  const months=input.term==='custom'?input.months:TERMS[input.term].months;
  if(!Array.isArray(months)||!months.length||months.some(m=>!Number.isInteger(m)||m<1||m>12)||new Set(months).size!==months.length)fail(400,'INVALID_MONTHS','기타 기간은 1~12월 중 하나 이상을 선택해 주세요.');
  return {title,year:input.year,term:input.term,months:[...months],active:input.active};
}
export function inTerm(date,course){const y=Number(date.slice(0,4)),m=Number(date.slice(5,7));return course.months.includes(m)&&y===course.year+(course.term==='winter'&&m===1?1:0);}
export const courseLabel=c=>`${c.year} ${TERMS[c.term].label}`;
export function lastCourseMonth(course) {
  if(course.term==='winter')return `${course.year+1}-01`;
  return `${course.year}-${String(Math.max(...course.months)).padStart(2,'0')}`;
}
