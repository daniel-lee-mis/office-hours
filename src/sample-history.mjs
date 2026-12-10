import {DEFAULT_WEEKLY} from './schedule.mjs';

// Explicitly invoked for the test site only. Never enqueue external deliveries.
export function seedOctoberHistory(store,courseId=1){
  const course=store.course(courseId),key=`sample-october-2026-course-${course.id}`;
  if(store.db.prepare('SELECT value FROM app_meta WHERE key=?').get(key))return 0;
  const samples=[
    ['2026-10-08','김하늘','경영학부','도서관 좌석 예약 서비스의 유스케이스를 작성 중입니다. 예약 등록과 변경을 분리했는데, 변경을 독립 유스케이스로 볼 기준이 궁금합니다.','사용자 목표와 시작 조건을 비교했습니다. 예약 변경은 기존 예약이 있어야 시작하고 별도 성공 결과가 있으므로 독립 흐름으로 정리하도록 안내했습니다.','예약 변경의 기본 흐름과 좌석이 마감된 예외 흐름을 각각 작성하기.','다음 상담에서 행위자와 시스템 경계를 다시 확인.'],
    ['2026-10-08','이서준','컴퓨터공학부','비기능 요구사항에 “빠르게 응답한다”고 적었습니다. 수업 예시를 참고해 2초로 바꿨지만, 동시 사용자 수와 측정 조건도 필요한지 궁금합니다.','응답시간만 쓰면 검증 조건이 불분명합니다. 대상 요청, 동시 사용자 수, 측정 구간을 함께 명시하는 방법을 설명했습니다.','조회 요청 1개를 골라 측정 가능한 성능 요구사항과 검증 방법 작성하기.','수치 자체보다 근거와 측정 조건을 확인할 것.'],
    ['2026-10-15','박지우','국제통상학과','사용자 인터뷰에서 “신청 상황을 몰라 답답하다”는 답변을 받았습니다. 알림 기능으로 정리했는데, 상태 조회도 필요한지 판단하고 싶습니다.','발언에서 문제와 해결책을 분리했습니다. 현재 상태 조회와 상태 변경 알림의 역할을 구분하고 각각의 근거를 연결했습니다.','인터뷰 발언 → 사용자 문제 → 요구사항 → 수용 기준 표를 3행 작성하기.','인터뷰 근거를 임의로 확대하지 않도록 지도.'],
    ['2026-10-22','정민서','경영학부','팀 프로젝트에 예약, 결제, 추천 기능을 넣었습니다. 화면 초안을 그려보니 범위가 너무 넓습니다. MVP에 어떤 기능을 남겨야 할까요?','핵심 사용자 목표인 예약 완료를 기준으로 범위를 검토했습니다. 등록·조회·취소를 먼저 구현하고 결제와 추천은 후속 범위로 분리했습니다.','핵심 기능 3개의 우선순위와 제외 기능의 이유 정리하기.','팀원 간 범위 합의 여부를 다음번에 확인.'],
    ['2026-10-22','최유진','경영학부','주문과 결제를 ERD에서 1:1로 연결했습니다. 부분 취소를 생각하니 결제를 여러 건으로 나눠야 하는지 헷갈립니다.','정상 결제와 취소 이력을 구분하고, 업무 규칙을 먼저 적은 뒤 관계의 수를 결정하도록 안내했습니다.','정상 결제·부분 취소·재결제 사례별 데이터 예시를 작성해 관계 검증하기.','구현 편의보다 업무 규칙을 우선해 모델링.'],
    ['2026-10-29','한도윤','컴퓨터공학부','챗봇을 고객 문의 프로세스에 넣고 싶습니다. 자주 묻는 질문은 처리할 수 있는데, 답변이 불확실할 때 직원에게 넘기는 기준을 어떻게 정해야 할까요?','자동 응답 가능한 질문의 범위를 먼저 한정했습니다. 근거 부족, 개인정보 확인 필요, 반복 실패 상황에서는 담당자에게 전달하도록 예외 흐름을 정리했습니다.','자동 처리 3가지와 담당자 전달 3가지 사례를 정의하고 프로세스에 표시하기.','다음 발표에서 성공률 측정 기준과 실패 사례 검토.'],
  ];
  return store.tx(()=>{
    for(const [i,[date,name,department,question,notes,nextSteps,privateNotes]] of samples.entries()){
      if(store.db.prepare('SELECT closed FROM pool_days WHERE pool_id=? AND date=?').get(course.pool_id,date)?.closed)throw new Error(`Cannot seed closed date: ${date}`);
      const uid=`sample-october-2026-${course.id}-${i+1}`,sid=`DUMMY26${String(i+1).padStart(3,'0')}`;
      const created=Date.parse(date+'T09:00:00+09:00'),updated=Date.parse(date+'T13:00:00+09:00');
      store.db.prepare('INSERT OR IGNORE INTO pool_date_schedules VALUES(?,?,?)').run(course.pool_id,date,JSON.stringify(DEFAULT_WEEKLY[4]));
      const rank=store.db.prepare("SELECT COALESCE(MAX(rank),0)+1 n FROM bookings WHERE pool_id=? AND date=? AND state='active'").get(course.pool_id,date).n;
      if(rank>store.slots(date,course.pool_id).length)throw new Error(`No sample capacity: ${date}`);
      store.db.prepare('INSERT INTO users(id,email,student_id,name,department) VALUES(?,?,?,?,?)').run(uid,`${uid}@example.invalid`,sid,name+' · 더미',department);
      const row=store.db.prepare("INSERT INTO bookings(user_id,date,student_id,name,department,question,state,rank,created,updated,course_id,pool_id) VALUES(?,?,?,?,?,?,'active',?,?,?,?,?)").run(uid,date,sid,name+' · 더미',department,question,rank,created,updated,course.id,course.pool_id);
      store.db.prepare("INSERT INTO feedback(booking_id,status,notes,next_steps,private_notes,updated,actor) VALUES(?,'completed',?,?,?,?, 'sample-history')").run(Number(row.lastInsertRowid),notes,nextSteps,privateNotes,updated);
    }
    store.db.prepare('INSERT INTO app_meta VALUES(?,?)').run(key,String(samples.length));
    return samples.length;
  });
}
