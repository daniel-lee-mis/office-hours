import {DEFAULT_WEEKLY} from './schedule.mjs';
import {kstDate,upcomingDates} from './rules.mjs';

// Only scripts/preview.mjs invokes this. Never seed production or overwrite existing records.
export function seedDemo(store) {
  if(!store.db.prepare("SELECT value FROM app_meta WHERE key='demo-courses-v3'").get()){
    store.saveCourse('demo-seed',{title:'MIS개론',year:Number(kstDate(store.clock()).slice(0,4)),term:'fall',active:true,poolId:1});
    store.db.prepare("INSERT INTO app_meta VALUES('demo-courses-v3','seeded')").run();
  }
  if(store.db.prepare("SELECT value FROM app_meta WHERE key='demo-samples-v2'").get())return false;
  const next=store.availability().find(d=>d.remaining>=2)?.date;
  const today=kstDate(store.clock());
  const prior=new Date(Date.parse(upcomingDates(store.clock())[0]+'T00:00:00Z')-7*86400000).toISOString().slice(0,10);
  const past=prior>=today?new Date(Date.parse(prior+'T00:00:00Z')-7*86400000).toISOString().slice(0,10):prior;
  const samples=[
    {key:'haneul',date:next,name:'김하늘 · 예시',dept:'경영학부',question:'프로젝트의 핵심 유스케이스를 어디까지 나누어야 할지 궁금합니다.'},
    {key:'seojun',date:next,name:'이서준 · 예시',dept:'컴퓨터공학부',question:'비기능 요구사항에 측정 가능한 기준을 넣는 방법을 상담하고 싶습니다.'},
    {key:'jiwoo',date:past,name:'박지우 · 예시',dept:'국제통상학과',question:'인터뷰 결과를 기능 요구사항으로 연결하는 과정이 어렵습니다.',notes:'인터뷰의 발언과 요구사항을 연결하는 근거표를 함께 검토했습니다.\n사용자 문제 → 필요한 기능 → 검증 기준의 순서로 정리하도록 안내했습니다.',nextSteps:'다음 주까지 FR 2개와 NFR 2개에 인터뷰 근거와 수용 기준을 작성하기.'},
    {key:'minseo',date:past,name:'정민서 · 예시',dept:'경영학부',question:'서비스 범위를 줄이고 MVP 기능을 정하고 싶습니다.',notes:'예약 등록·조회·취소를 핵심 흐름으로 선정했습니다. 결제와 추천은 후속 범위로 분리했습니다.',nextSteps:'핵심 흐름의 화면 3개와 예외 상황 2가지를 준비하기.'},
  ];
  store.tx(()=>{
    for(const [i,s] of samples.entries()) {
      if(!s.date)continue;
      const uid=`sample-${s.key}`,sid=`SAMPLE00${i+1}`;
      store.db.prepare('INSERT OR IGNORE INTO users(id,email,student_id,name,department) VALUES(?,?,?,?,?)').run(uid,`${s.key}@example.invalid`,sid,s.name,s.dept);
      if(s.date===past)store.db.prepare('INSERT OR IGNORE INTO pool_date_schedules VALUES(1,?,?)').run(s.date,JSON.stringify(DEFAULT_WEEKLY[4]));
      else store.freezeSchedule(s.date);
      const count=store.db.prepare("SELECT COUNT(*) n FROM bookings WHERE date=? AND state='active'").get(s.date).n;
      if(count>=store.slots(s.date).length)continue;
      const row=store.db.prepare("INSERT INTO bookings(user_id,date,student_id,name,department,question,state,rank,created,updated) VALUES(?,?,?,?,?,?,'active',?,?,?)")
        .run(uid,s.date,sid,s.name,s.dept,s.question,count+1,store.clock(),store.clock());
      if(s.notes)store.db.prepare("INSERT INTO feedback(booking_id,status,notes,next_steps,updated,actor) VALUES(?,'completed',?,?,?,'demo-seed')").run(Number(row.lastInsertRowid),s.notes,s.nextSteps,store.clock());
    }
    store.db.prepare("INSERT INTO app_meta VALUES('demo-samples-v2','seeded')").run();
  });
  return true;
}
