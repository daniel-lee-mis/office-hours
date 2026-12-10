import {AbsenceDomain} from '../src/absence-domain.mjs';
import {fail} from '../src/rules.mjs';
export {DAY,TYPES,STATES,RESPONSIBILITY,PrivateFiles} from '../src/absence-domain.mjs';
export const NOTICE_VERSION='prototype-2026-11-23-v2';
export const PERSONAS={
  student:{label:'학생 A · 김하늘',email:'student-a@example.invalid',id:'demo-student'},
  student2:{label:'학생 B · 이서준',email:'student-b@example.invalid',id:'demo-student2'},
  newcomer:{label:'신규 가입 · 새 구글계정',email:'new-account@example.invalid',id:'demo-new-account'},
  replacement:{label:'재가입용 새 구글계정',email:'replacement@example.invalid',id:'demo-replacement'},
  admin:{label:'교수자',email:'professor@example.test',id:'demo-admin'},
};
export function testPDF(label='INTERNAL TEST DOCUMENT',{initialView=false}={}){
  const stream=`BT /F1 16 Tf 45 770 Td (${label.replace(/[^a-zA-Z0-9 .-]/g,'')}) Tj 0 -28 Td (Fictional evidence - not an official document.) Tj ET`;
  const catalog='<< /Type /Catalog /Pages 2 0 R'+(initialView?' /OpenAction [3 0 R /Fit]':'')+' >>';
  const objects=[catalog,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`];
  let out='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(out));out+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
  const x=Buffer.byteLength(out);out+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;return Buffer.from(out);
}

export class PrototypeDomain extends AbsenceDomain{
  constructor(base,options={}){
    super(base,{...options,production:false,noticeVersion:NOTICE_VERSION});
    for(const persona of Object.values(PERSONAS)){
      this.db.prepare('INSERT OR IGNORE INTO proto_identities(login_id,email) VALUES(?,?)').run(persona.id,persona.email);
    }
  }
  login(role){
    const persona=PERSONAS[role];
    if(!persona)fail(400,'ROLE','테스트 계정을 선택해 주세요.');
    return this.authenticateGoogle(persona.id,persona.email);
  }
}

export async function seedPrototype(domain){
  if(domain.db.prepare("SELECT 1 FROM app_meta WHERE key='absence-prototype-seed-v1'").get())return;
  for(const [key,number,name,department] of [['student','202600001','김하늘','경영학부'],['student2','202600002','이서준','컴퓨터공학부']]){
    const uid=domain.login(key);if(!domain.profile(uid))domain.onboard(uid,{studentNumber:number,name,department,agreement:true});
  }
  const course=domain.base.courses()[0];if(course){
    const meeting=domain.sessions(course.id).find(m=>!m.closed);
    if(meeting){
      const b=domain.report(PERSONAS.student2.id,{courseId:course.id,date:meeting.date,category:'other',reason:'[가상 데이터] 학교 행사 참여로 해당 수업의 출석 인정을 신청합니다.',responsibility:true,privacy:true});
      await domain.submit(PERSONAS.student2.id,b.id,{version:b.version,files:[{name:'가상_학교제출서류.pdf',base64:testPDF().toString('base64')}]});
    }
  }
  domain.db.prepare("INSERT INTO app_meta VALUES('absence-prototype-seed-v1','done')").run();
}
