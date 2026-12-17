import {language,setLanguage,choose,t,translateInterface,studentError} from './language.js';
import {readLastCourse,saveLastCourse,applyCourseTheme,resetOnAccountChange,coursePath,instructorNavigation} from './course-view.js';
const $=selector=>document.querySelector(selector);
const header=$('.header');
function measureHeader(){
  document.documentElement.style.setProperty('--header-height',header.getBoundingClientRect().height+'px');
}
new ResizeObserver(measureHeader).observe(header);
measureHeader();
function revealFocusedField(){
  const field=document.activeElement;
  if(!field?.matches('input,textarea,select')||field.closest('dialog'))return;
  const overlap=header.getBoundingClientRect().bottom+12-field.getBoundingClientRect().top;
  if(overlap>0)window.scrollBy({top:-overlap,behavior:'instant'});
}
document.addEventListener('focusin',()=>requestAnimationFrame(revealFocusedField));
window.visualViewport?.addEventListener('resize',()=>requestAnimationFrame(revealFocusedField));
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function referenceMarkup(value){try{const url=new URL(value);if(!['https:','http:'].includes(url.protocol))return '';return `<p class="reference-link"><strong>${t('참고 링크')}</strong> <a href="${esc(url.href)}" target="_blank" rel="noopener noreferrer">${esc(url.href)} ↗</a></p>`;}catch{return '';}}
let consultationDuration=null, selectedStart=null, scheduleRequest=0, wizardStep=1, selectionNotice='', locationDirty=false, bookingFinished=false;
let state, selected, bookings=[], editing, requestKey=crypto.randomUUID(), confirmAction, weeklySettings, settingsDirty=false, adminData, feedbackEditing, courseId=null, courseEditing=null, courseCatalog;
let courseViewAdmin=null;
const weekdays=['일','월','화','수','목','금','토'];
const weekday=date=>weekdays[new Date(date+'T00:00:00Z').getUTCDay()];
const dayPart=(date,options)=>new Intl.DateTimeFormat(language,{...options,timeZone:'UTC'}).format(new Date(date+'T00:00:00Z'));
const dateLabel=date=>date?(language==='ko'?`${Number(date.slice(5,7))}월 ${Number(date.slice(8,10))}일 (${weekday(date)})`:dayPart(date,{month:'short',day:'numeric',weekday:'short'})):'—';
function flash(message,error=false) { const el=$('#global-message');el.hidden=false;el.textContent=t(message);el.classList.toggle('error',error); }
async function api(url,body,headers={},checkSession=true) {
  const unavailable=()=>new Error(choose('서비스에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.','Could not connect to the service. Please try again shortly.','暂时无法连接服务，请稍后重试。'));
  if(body!==undefined&&!state?.csrf)throw new Error(studentError({code:'AUTH_REQUIRED',message:'구글 로그인 후 이용해 주세요.'}));
  const response=await fetch(url,{method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',headers:body===undefined?{}:{'Content-Type':'application/json','X-CSRF-Token':state.csrf,...headers},body:body===undefined?undefined:JSON.stringify(body)}).catch(()=>{throw unavailable();});
  const type=response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if(response.redirected||!(type==='application/json'||type?.endsWith('+json')))throw unavailable();
  const data=await response.json().catch(()=>null);
  if(!data||typeof data!=='object'||Array.isArray(data))throw unavailable();
  if (!response.ok || data.error) {
    if(typeof data.error?.message!=='string')throw unavailable();
    if(checkSession && state?.user && ['AUTH_REQUIRED','CSRF'].includes(data.error?.code) && url!=='/api/bootstrap'){
      await api('/api/bootstrap');
      if(body===undefined)return api(url,undefined,headers,false);
    }
    const error = new Error(state?.user?.admin?data.error.message:studentError(data.error,url.endsWith('/cancel')));
    error.code = data.error?.code;
    throw error;
  }
  if(url==='/api/bootstrap'&&(!Array.isArray(data.courses)||!Array.isArray(data.dates)||!Array.isArray(data.weekly)||typeof data.csrf!=='string'||!Object.hasOwn(data,'user')))throw unavailable();
  if(url==='/api/bootstrap')resetOnAccountChange(state,data);
  return data;
}
// A mobile Google sign-in can bring the tab back to the foreground while its session cookie is rotating.
let sessionWork=Promise.resolve();
function inSessionOrder(action){
  const next=sessionWork.then(action);
  sessionWork=next.catch(()=>{});
  return next;
}
const refresh=()=>inSessionOrder(refreshView);
const entryParams=new URLSearchParams(location.search);
const signInForAbsence=entryParams.get('next')==='absence';
function entryCourse(courses){
  const requested=entryParams.get('course');
  return courses.find(course=>String(course.id)===requested);
}
function needsRegistration(boot){
  return !!(boot?.user&&!boot.user.admin&&(boot.profileRequired===true||
    (boot.absenceEnabled&&!boot.demo&&(!boot.user.profile||boot.user.profile.retired))));
}
function continueToAbsence(){
  if(!signInForAbsence||!state.absenceEnabled||state.demo)return false;
  if(!state.user){openLogin();return false;}
  if(needsRegistration(state))return false;
  const selectedCourse=entryCourse(state.courses.filter(course=>state.user.admin||(course.active&&!course.archived)));
  location.replace(coursePath('/absence.html',selectedCourse?.id));
  return true;
}
async function changeLogin(path,body){
  return inSessionOrder(async()=>{
    await api(path,body);
    await refreshView();
  });
}
async function refreshView(requestedCourseId, requestingAdmin) {
  const nextState=await api('/api/bootstrap');
  const admin=!!nextState.user?.admin;
  const explicit=requestedCourseId!==undefined&&admin===requestingAdmin;
  const restoring=courseViewAdmin!==admin;
  const courses=nextState.courses.filter(course=>admin||(course.active&&!course.archived));
  const preferred=explicit?requestedCourseId:restoring?(entryCourse(courses)?.id??readLastCourse(admin)):courseId;
  const course=courses.find(item=>item.id===preferred)
    ||(admin?(courses.find(item=>!item.archived)||courses[0]):null);
  const nextCourseId=course?.id??null;
  if(courseViewAdmin===true&&!admin){
    $('#admin').hidden=true;
    $('#admin-content').replaceChildren();
  }
  if(nextCourseId&&!needsRegistration(nextState))Object.assign(nextState,await api('/api/schedule?courseId='+nextCourseId));
  const changed=nextCourseId!==courseId||(courseViewAdmin!==null&&restoring);
  if(changed){
    scheduleRequest++;adminDate='';adminData=null;adminView=course?.archived?'history':'upcoming';consultationDuration=null;selected=null;selectedStart=null;
    selectionNotice='';$('#consultation-duration').value='';wizardStep=1;
  }
  if(changed||state?.course?.pool_id!==nextState.course?.pool_id){
    weeklySettings=null;settingsDirty=false;locationDirty=false;
    $('#weekly-settings').replaceChildren();$('#exception-list').replaceChildren();
    $('#office-location').value='';$('#settings-status').textContent='';
    $('#exception-form').reset();
  }
  if(explicit||changed){
    if(!admin)wizardStep=1;
    settingsDirty=false;locationDirty=false;bookingFinished=false;
    $('#location-status').textContent='';requestKey=crypto.randomUUID();
  }
  state=nextState;
  courseId=nextCourseId;
  courseViewAdmin=admin;
  render();
  if(explicit&&courseId&&requestedCourseId===courseId)saveLastCourse(courseId,admin);
  if(needsRegistration(state)){bookings=[];$('#my-list').replaceChildren();return;}
  if(continueToAbsence())return;
  renderGuidance();
  if(state.user&&!state.user.admin)await refreshMyBookings();
  else{bookings=[];renderMine();}
  if(state.user?.admin&&courseId){
    await loadAdmin();
    if(!state.course.archived){
      if(state.demo)await loadSettings();
      await loadExceptions();
    }
  }
}
function chooseCourse(id){
  const admin=!!state?.user?.admin;
  return inSessionOrder(()=>refreshView(id,admin));
}
function termLabel(course) {
  const names={spring:['Spring','春季学期'],summer:['Summer','夏季学期'],fall:['Fall','秋季学期'],winter:['Winter','冬季学期'],custom:['Custom term','自定义学期']};
  const term=names[course.term];
  return term?choose(course.label,course.year+' '+term[0],course.year+' '+term[1]):course.label;
}
function dayCanBook(day) {
  return !day.operatingClosed&&(day.canBook??!day.closed);
}
const flexibleDurations=[15,30,45];
function durationFits(day) {
  return day.rule.flexible?flexibleDurations.includes(consultationDuration):day.rule.duration===consultationDuration;
}
function chosenSlot(day){
  if(!day||!dayCanBook(day)||!durationFits(day))return null;
  return day.rule.flexible?day.options?.[consultationDuration]?.find(option=>option.start===selectedStart):day.nextSlot;
}
function sequentialPolicy(){
  return choose('신청 순서에 따라 시간이 배정됩니다. 앞 순번이 취소되면 시간이 앞당겨질 수 있으며, 변경 시 이메일로 알려드립니다.',
    'Times are assigned in booking order. We will email you if an earlier cancellation moves your appointment forward.',
    '按预约顺序分配时间。如因前一位取消而提前，系统会发送邮件通知你。');
}
function renderDurations(){
  // A booked date keeps its own timetable even after the weekly settings change.
  const rules=state.dates.length?state.dates.map(day=>day.rule):state.weekly.filter(rule=>rule.enabled);
  const durations=new Set(rules.flatMap(rule=>rule.flexible?flexibleDurations:[rule.duration]));
  if(!durations.size)for(const duration of flexibleDurations)durations.add(duration);
  if(consultationDuration&&!durations.has(consultationDuration)){
    consultationDuration=null;
    $('#consultation-duration').value='';
  }
  const container=$('.duration-options'),select=$('#consultation-duration');
  for(const custom of document.querySelectorAll('[data-custom-duration]'))custom.remove();
  for(const button of container.querySelectorAll('[data-duration]'))button.hidden=!durations.has(Number(button.dataset.duration));
  for(const duration of durations){
    if(flexibleDurations.includes(duration))continue;
    const label=duration+choose('분',' min','分钟');
    const option=new Option(label,String(duration));
    option.dataset.customDuration='';
    select.add(option);
    const button=document.createElement('button');
    button.type='button';
    button.dataset.duration=String(duration);
    button.dataset.customDuration='';
    button.innerHTML='<strong>'+esc(label)+'</strong><span>'+choose('순차 배정','Assigned in order','按顺序分配')+'</span>';
    container.append(button);
  }
  select.value=consultationDuration||'';
  $('#duration-choice .wizard-help').textContent=rules.some(rule=>!rule.flexible)
    ?choose('날짜마다 가능한 상담 길이가 다를 수 있습니다. 순차 배정일에는 신청 순서에 따라 시간이 정해집니다.',
      'Available durations vary by date. On sequential days, times are assigned in booking order.',
      '可预约的时长因日期而异。顺序分配日将按预约顺序安排时间。')
    :t('상담할 내용의 범위를 고려해 15·30·45분 중 선택해 주세요.');
}
function deadlineText(label,value) {
  return value?t(label)+' · '+value+choose(' (한국 시간)',' KST','（韩国时间）'):'';
}
function sessionDeadlines(day) {
  return [
    deadlineText('신청·변경 마감',day.bookingDeadline),
    deadlineText('취소 마감',day.cancellationDeadline??day.deadline)
  ].filter(Boolean).join('\n');
}
function availableCount(day) {
  if(!dayCanBook(day)||!durationFits(day))return 0;
  if(!day.rule.flexible)return day.remaining;
  if(!consultationDuration||!day.options?.[consultationDuration]?.length)return 0;
  const occupied=new Set(day.bookedRanks),units=consultationDuration/15;
  let count=0,run=0;
  for(const slot of day.slots){
    if(occupied.has(slot.rank)){count+=Math.floor(run/units);run=0;}else run++;
  }
  return count+Math.floor(run/units);
}
function dateStatus(day) {
  if(day.operatingClosed)return t('⊘ 미운영');
  if(!dayCanBook(day))return t('신청 마감');
  if(!durationFits(day))return day.rule.flexible?choose('다른 길이 선택','Other durations','其他时长'):day.rule.duration+choose('분만 가능',' min only','分钟限定');
  const count=availableCount(day);
  return count?count+' '+t('Available'):t('Booked');
}
function wizardLabels(){
  return [choose('과목','Course','课程'),choose('필요시간','Duration','时长'),choose('날짜','Date','日期'),choose('시간','Time','时段'),choose('신청정보','Details','申请信息')];
}
function availableWizardStep(){return !courseId?1:!consultationDuration?2:!selected?3:chosenSlot(state.dates.find(day=>day.date===selected))?5:4;}
function renderProgress(){
  const admin=!!state?.user?.admin,labels=wizardLabels(),allowed=availableWizardStep();
  if(wizardStep>allowed)wizardStep=allowed;
  $('.booking-progress').hidden=admin;$('#wizard-actions').hidden=admin;
  for(const panel of document.querySelectorAll('[data-wizard-panel]'))panel.hidden=admin||Number(panel.dataset.wizardPanel)!==wizardStep;
  for(const button of document.querySelectorAll('[data-step]')){
    const step=Number(button.dataset.step),item=button.parentElement;
    button.disabled=step>allowed;button.setAttribute('aria-label',step+' / 5 · '+labels[step-1]);button.querySelector('.step-label').textContent=labels[step-1];
    item.classList.toggle('is-current',step===wizardStep);item.classList.toggle('is-complete',step<allowed&&step!==wizardStep);
    if(step===wizardStep)button.setAttribute('aria-current','step');else button.removeAttribute('aria-current');
  }
  $('#wizard-step-status').textContent=wizardStep+' / 5 · '+labels[wizardStep-1];
  for(const button of document.querySelectorAll('[data-duration]'))button.setAttribute('aria-pressed',String(Number(button.dataset.duration)===consultationDuration));
  $('#wizard-prev').hidden=wizardStep===1;
  $('#wizard-next').hidden=wizardStep===5;
  $('#wizard-next').disabled=allowed<=wizardStep;
  $('#wizard-next').textContent=choose('다음 · ','Next · ','下一步 · ')+(wizardStep===4?choose('신청정보 작성','Complete details','填写申请信息'):labels[wizardStep]||'');
  $('.wizard-navigation').classList.toggle('is-docked',!admin&&wizardStep<5&&!bookingFinished);
  document.body.classList.toggle('booking-navigation-docked',!admin&&wizardStep<5&&!bookingFinished);
  $('.booking-details .wizard-panel-title').textContent=state?.user?choose('신청정보를 작성해 주세요','Complete your details','请填写申请信息'):t('로그인하고 신청정보를 작성해 주세요');
  const day=state?.dates.find(day=>day.date===selected),chosen=chosenSlot(day);
  $('#date-duration-hint').textContent=consultationDuration+choose('분 상담 기준으로 예약 가능한 인원입니다.','-minute appointments: remaining capacity.','分钟面谈的剩余预约名额。');
  $('#wizard-note').textContent=day?sessionDeadlines(day):t('신청·변경은 오피스아워 시작 24시간 전에 마감됩니다. 취소는 시작 1시간 전까지 가능합니다. 모든 시각은 한국 시간입니다.');
  const summary=$('#wizard-summary');
  summary.hidden=admin||wizardStep===1||!courseId;
  if(!summary.hidden){
    const panel=document.querySelector('[data-wizard-panel="'+wizardStep+'"]'),title=panel.querySelector('.wizard-panel-title');
    const heading=title.closest('.form-top,.board-date')||title;heading.after(summary);
    $('#summary-course').textContent=t(state.course?.title||'');
    $('#summary-context').textContent=[consultationDuration?consultationDuration+choose('분 상담','-minute consultation','分钟面谈'):'',selected?dateLabel(selected):'',wizardStep===5&&chosen?chosen.start+'–'+chosen.end:'',selected?choose('한국 시간','KST','韩国时间'):''].filter(Boolean).join(' · ');
    const values=[t(state.course?.title||''),consultationDuration?consultationDuration+choose('분',' minutes','分钟'):'',selected?dateLabel(selected):'',chosen?chosen.start+'–'+chosen.end:''];
    $('#summary-choices').innerHTML=values.map((value,index)=>value?`<div><span>${esc(labels[index])}</span><strong>${esc(value)}</strong><button type="button" class="text-button" data-goto-step="${index+1}">${choose('변경','Change','更改')}</button></div>`:'').join('');
    $('#summary-choices').innerHTML+=`<div><span>${choose('장소','Location','地点')}</span><strong>${esc(t(state.location||'상담 장소는 교수자 안내를 확인해 주세요.'))}</strong></div>`;
    for(const button of $('#summary-choices').querySelectorAll('[data-goto-step]'))button.onclick=()=>showWizardStep(Number(button.dataset.gotoStep));
  }
  const notice=$('#wizard-change-notice');
  notice.hidden=admin||!(['duration','date-unavailable'].includes(selectionNotice)&&wizardStep===3||selectionNotice==='date'&&day?.rule.flexible&&wizardStep===4);
  if(!notice.hidden){
    notice.textContent=selectionNotice==='date-unavailable'
      ?t('선택한 날짜의 예약 가능 여부가 바뀌었습니다. 날짜를 다시 선택해 주세요. 작성한 신청정보는 유지됩니다.')
      :selectionNotice==='duration'
      ?choose('상담 필요시간이 바뀌어 날짜와 시간을 다시 선택해 주세요. 작성한 신청정보는 유지됩니다.','The duration changed. Choose your date and time again. Your entered details are preserved.','面谈时长已更改，请重新选择日期和时段。已填写的信息会保留。')
      :choose('날짜가 바뀌어 시작 시간을 다시 선택해 주세요. 작성한 신청정보는 유지됩니다.','The date changed. Choose a start time again. Your entered details are preserved.','日期已更改，请重新选择开始时间。已填写的信息会保留。');
    summary.after(notice);
  }
  const review=$('#booking-review');review.hidden=admin||!chosen;
  if(chosen){
    const values=[[choose('과목','Course','课程'),t(state.course?.title||'')],[choose('상담 일시','Appointment','面谈时间'),dateLabel(selected)+' · '+chosen.start+'–'+chosen.end+' (KST)'],[choose('필요시간','Duration','时长'),consultationDuration+choose('분',' minutes','分钟')],[choose('장소','Location','地点'),t(state.location||'상담 장소는 교수자 안내를 확인해 주세요.')]];
    $('#booking-review-content').innerHTML=values.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`).join('');
  }
  if(state?.user&&$('#login-dialog').open)$('#login-dialog').close();
}
function showWizardStep(step){
  if(step<1||step>availableWizardStep())return;
  wizardStep=step;bookingFinished=false;$('#wizard-summary').open=false;$('#wizard-status').textContent='';render();
  requestAnimationFrame(()=>{
    const title=document.querySelector('[data-wizard-panel="'+wizardStep+'"] .wizard-panel-title');
    $('.booking-progress').scrollIntoView({block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    title?.focus({preventScroll:true});
  });
}
function openLogin(){
  if(state?.user||$('#login-dialog').open)return;
  $('#login-dialog-content').append($('#login-panel'));$('#login-dialog').showModal();
}
const profileForm=$('#student-profile-form');
function renderRegistration(required){
  const section=$('#student-registration');
  const wasHidden=section.hidden;
  section.hidden=!required;
  if(!required)return;
  const {user,pendingRejoin}=state;
  const retired=!!user.profile?.retired;
  $('#registration-title').textContent=retired
    ?choose('이용 중지된 계정','Account suspended','账号已停用')
    :pendingRejoin?choose('재가입 승인 대기','Account approval pending','等待账户审批')
      :choose('학생 기본정보 등록','Register your student details','登记学生基本信息');
  $('#registration-intro').textContent=retired
    ?choose('교수자 확인 후 새 Google 계정으로 다시 가입해 주세요.','Contact your instructor before registering with a new Google account.','请联系老师确认，再用新的 Google 账号登记。')
    :pendingRejoin?choose('교수자가 계정 연결을 확인 중입니다. 승인 후 새 Google 계정으로 다시 로그인해 주세요.','Your instructor is checking your account. Sign in again with the new Google account after approval.','老师正在确认账号关联。获批后，请用新的 Google 账号重新登录。')
      :choose('한 번 등록하면 상담 예약과 유고결석 신고에 같은 정보를 사용합니다.','Register once to book office hours and report an excused absence.','只需登记一次，即可预约答疑和提交请假申请。');
  $('#registration-account').textContent=user.email;
  profileForm.hidden=retired||!!pendingRejoin;
  $('#registration-refresh').hidden=!pendingRejoin;
  if(wasHidden){
    profileForm.reset();
    profileForm.elements.name.value=user.name??'';
    profileForm.elements.department.value=user.department??'';
    if(/^[0-9]{4,20}$/.test(user.studentId??''))profileForm.elements.studentNumber.value=user.studentId;
    $('#registration-status').textContent='';
    $('#global-message').hidden=true;
    $('#registration-title').focus({preventScroll:true});
    section.scrollIntoView({block:'start',behavior:'instant'});
  }
  $('#registration-name').textContent=choose('이름','Name','姓名');
  $('#registration-department').textContent=choose('학과','Department','院系');
  $('#registration-number').textContent=choose('학번','Student ID','学号');
  $('#registration-number-help').textContent=choose('숫자 4~20자리를 입력해 주세요. 등록 후 정정은 교수자에게 요청해 주세요.','Enter 4–20 digits. Ask your instructor to correct your details after registration.','请输入 4～20 位数字。登记后如需更正，请联系老师。');
  $('#registration-consent').textContent=choose('수업 운영을 위해 이름·학과·학번과 Google 계정 정보를 등록하는 데 동의합니다.','I agree to register my name, department, student ID and Google account details for course administration.','我同意登记姓名、院系、学号和 Google 账号信息，用于课程管理。');
  $('#registration-submit').textContent=choose('등록하고 계속','Register and continue','登记并继续');
  $('#registration-refresh').textContent=choose('승인 상태 새로 확인','Check approval status','刷新审批状态');
}
profileForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=$('#registration-submit');
  if(button.disabled||!needsRegistration(state)||state.pendingRejoin||state.user.profile?.retired)return;
  const fields=profileForm.elements;
  const details={name:fields.name.value,department:fields.department.value,studentNumber:fields.studentNumber.value,agreement:fields.agreement.checked};
  button.disabled=true;
  $('#registration-status').textContent='';
  try {
    await inSessionOrder(async()=>{
      try {await api('/api/absence/onboard',details);}
      catch(error){if(error.code!=='PROFILE_LOCKED'&&error.code!=='REJOIN_PENDING')throw error;}
      await refreshView();
    });
    if(!needsRegistration(state)&&!signInForAbsence){
      flash(choose('학생 기본정보를 등록했습니다. 상담 예약을 이어서 진행해 주세요.','Your student details are registered. You can continue booking.','学生基本信息已登记，可以继续预约。'));
      document.querySelector('[data-wizard-panel]:not([hidden]) .wizard-panel-title')?.focus();
    }
  } catch(error) {
    $('#registration-status').textContent=error.message;
  } finally {button.disabled=false;}
});
$('#registration-refresh').onclick=()=>refresh().catch(error=>{$('#registration-status').textContent=error.message;});
$('#login-dialog').addEventListener('close',()=>{if(!$('#login-dialog').open)$('#login-home').append($('#login-panel'));});
$('#wizard-prev').onclick=()=>showWizardStep(wizardStep-1);
$('#wizard-next').onclick=()=>showWizardStep(wizardStep+1);
$('#review-edit').onclick=()=>{showWizardStep(4);$('#wizard-summary').open=true;};
for(const button of document.querySelectorAll('[data-step]'))button.onclick=()=>showWizardStep(Number(button.dataset.step));
$('.duration-options').addEventListener('click',event=>{
  const button=event.target.closest('[data-duration]');
  if(!button)return;
  $('#consultation-duration').value=button.dataset.duration;$('#consultation-duration').dispatchEvent(new Event('change',{bubbles:true}));
});
document.querySelector('a[href="#booking"]').addEventListener('click',event=>{if(!state?.user?.admin){event.preventDefault();showWizardStep(wizardStep);}});
function render() {
  const admin=!!state.user?.admin;
  const registrationNeeded=needsRegistration(state);
  $('#refresh-button').hidden=admin||registrationNeeded||!state.user;
  applyCourseTheme(courseId);
  $('#language-picker').hidden=admin;
  document.documentElement.lang=admin?'ko':language;
  document.querySelectorAll('.student-only,.student-nav').forEach(el=>el.hidden=admin||registrationNeeded);
  $('#absence-link').hidden=!state.absenceEnabled||state.demo||registrationNeeded;
  $('#absence-link').href=coursePath('/absence.html',courseId);
  $('#absence-link').textContent=admin?'유고결석 처리':choose('유고결석','Absence reports','缺席申报');
  const studentAdminLink=$('#student-admin-link');
  studentAdminLink.hidden=!admin||!state.absenceEnabled;
  if(admin) {
    const nav=[ $('#admin-link'), $('#absence-link'), studentAdminLink ];
    instructorNavigation(courseId).forEach(([,name,href],i)=>{nav[i].textContent=name;nav[i].href=href;});
    nav[0].setAttribute('aria-current','page');
  }else $('#admin-link').removeAttribute('aria-current');
  $('#booking').hidden=admin||registrationNeeded||!courseId;
  $('.hero').hidden=admin||registrationNeeded||!!courseId;
  $('#demo-banner').hidden=!(state.demo||state.testMode);$('#demo-banner').textContent=state.demo?'미리보기 · 체험 계정과 별도 데이터로 동작하며 이메일·캘린더에 실제 전송하지 않습니다.':'테스트 버전 · Google 계정으로 로그인합니다. 신청·변경·취소·피드백 알림이 실제 이메일로 발송됩니다.';
  $('#account').innerHTML=state.user?`<span class="account-name">${esc(state.user.name||state.user.email)}</span><button id="logout">${t('로그아웃')}</button>`:`<button id="login-link" class="secondary">${t('로그인')}</button>`;
  $('#login-link')?.addEventListener('click',openLogin);
  $('#logout')?.addEventListener('click',()=>inSessionOrder(async()=>{
    await api('/api/auth/logout',{});
    resetOnAccountChange(state,{user:null});
  }).catch(error=>flash(error.message,true)));
  renderRegistration(registrationNeeded);
  if(registrationNeeded){
    $('#admin').hidden=true;$('#admin-link').hidden=true;
    $('#wizard-summary').hidden=true;$('#wizard-change-notice').hidden=true;
    document.body.classList.remove('booking-navigation-docked');
    if($('#login-dialog').open)$('#login-dialog').close();
    return;
  }
  $('#course-options').innerHTML=state.courses.filter(c=>c.active&&!c.archived).map(c=>`<button class="course-option" data-course="${c.id}" aria-pressed="${courseId===c.id}"><small>${esc(termLabel(c))}</small><strong>${esc(t(c.title))}</strong><span>${courseId===c.id?choose('선택됨','Selected','已选'):choose('이 과목 선택','Select course','选择课程')}</span></button>`).join('')||`<p>${t('현재 개설된 교과목이 없습니다.')}</p>`;
  $('#course-options').querySelectorAll('[data-course]').forEach(b=>b.onclick=()=>chooseCourse(Number(b.dataset.course)).catch(e=>flash(e.message,true)));
  if(!admin)renderDurations();
  if(selected&&!state.dates.some(day=>day.date===selected&&availableCount(day)>0)){
    selected=null;selectedStart=null;selectionNotice='date-unavailable';
  }
  $('#dates').hidden=!consultationDuration;
  $('#dates').innerHTML=state.dates.map(day=>`<button type="button" class="date-button ${day.operatingClosed?'is-closed':''}" aria-pressed="${day.date===selected}" data-date="${day.date}" ${availableCount(day)===0?'disabled':''} aria-label="${esc(dateLabel(day.date))}, ${consultationDuration||day.rule.duration}${choose('분',' minutes','分钟')}, ${esc(dateStatus(day))}"><span class="date-top">${dayPart(day.date,{month:'short'})} <span>${dayPart(day.date,{weekday:'short'})}</span></span><strong>${Number(day.date.slice(8,10))}</strong><span class="remaining">${esc(dateStatus(day))}</span>${day.operatingClosed?`<span class="date-reason">${choose('사유','Reason','原因')} · ${esc(day.reason||'—')}</span>`:''}</button>`).join('')||`<p class="hint">${t('현재 열린 일정이 없습니다. 과목의 개설 기간을 확인해 주세요.')}</p>`;
  for(const button of $('#dates').querySelectorAll('button'))button.onclick=()=>{
    if(selected!==button.dataset.date){selectionNotice=selected?'date':'';selectedStart=null;requestKey=crypto.randomUUID();}
    selected=button.dataset.date;render();
  };
  renderProgress();
  for (const field of document.querySelectorAll('[data-booker-email]')) {
    field.value = state.user?.email || '';
  }
  $('#login-panel').hidden=!!state.user;$('#booking-form').hidden=!state.user;
  $('#demo-logins').hidden=!state.demo;$('#admin').hidden=!admin;$('#admin-link').hidden=!admin;
  applyBookingProfile($('#booking-form'));
  if(!state.user&&!state.demo)setupGoogle();
  if(admin){
    $('#admin-course').innerHTML=[false,true].map(archived=>{
      const courses=state.courses.filter(c=>c.archived===archived);
      if(!courses.length)return '';
      return `<optgroup label="${archived?'보존 과목':'개설 과목'}">${courses.map(c=>`<option value="${c.id}">${esc(c.label)} · ${esc(c.title)}${archived?' · 보존':c.active?'':' · 비공개'}</option>`).join('')}</optgroup>`;
    }).join('');
    $('#admin-course').value=courseId||'';
    $('#edit-course').disabled=!courseId;
    $('#exception-settings').hidden=!courseId||state.course.archived;
    for(const id of ['schedule-settings','location-settings'])$('#'+id).hidden=!state.demo||!courseId||state.course.archived;
    const pendingSettings=!weeklySettings||weeklySettings.poolId!==state.course?.pool_id;
    $('#location-form [type=submit]').disabled=pendingSettings;
    $('#schedule-form [type=submit]').disabled=pendingSettings;
    $('#admin-requests').hidden=!courseId;
    $('#admin-exports').hidden=!courseId;
    if(!courseId){$('#course-summary').textContent='개설된 과목이 없습니다. 교과목 개설에서 새 과목을 등록하세요.';renderSelection();return;}
    const group=state.courses.filter(c=>c.pool_id===state.course?.pool_id).map(c=>c.title);
    $('#course-summary').textContent=[
      state.course.archived?'보존된 과목입니다. 상담 내역을 조회하고 내보낼 수 있습니다.':'',
      group.length>1?`${group.join(', ')} 과목이 상담 자리와 정원을 공유합니다.`:'',
      '선택한 과목의 신청만 표시합니다.'
    ].filter(Boolean).join(' ');
    $('#export-course').href='/api/admin/export?courseId='+courseId;
    const dates=state.adminDates||[],today=new Date(state.serverTime+9*3600000).toISOString().slice(0,10);
    if(!dates.includes(adminDate)){
      const nextBooking=state.adminDateUsage?.find(d=>d.date>=today && (d.courseCount??d.count)>0);
      adminDate=nextBooking?.date||dates.find(d=>d>=today)||dates.at(-1)||'';
    }
    $('#admin-dates').innerHTML=(state.adminDateUsage||[]).map(d=>`<button type="button" class="secondary" data-admin-date="${d.date}" aria-pressed="${d.date===adminDate}"><strong>${dateLabel(d.date)}</strong><span>${d.count}/${d.capacity}${d.flexible?' · 15분칸':''}${d.closed?' · 미운영':d.date<today?' · 지난 상담':''}</span></button>`).join('')||'<p class="hint">조회할 날짜가 없습니다.</p>';
    renderAdminViewControls();
  }
  renderSelection();
}
function renderSelection() {
  const location=state.location;
  $('#student-location').hidden=!location||location==='상담 장소는 교수자 안내를 확인해 주세요.';
  $('#student-location').textContent=location&&location!=='상담 장소는 교수자 안내를 확인해 주세요.'?choose('상담 장소: ','Location: ','地点：')+t(location):t('상담 장소는 교수자 안내를 확인해 주세요.');
  const day=state.dates.find(d=>d.date===selected);
  const enabled=state.weekly.filter(d=>d.enabled).map(d=>dayPart('2026-11-'+String(8+d.weekday).padStart(2,'0'),{weekday:'short'}));
  $('#hero-days').textContent=enabled.length?choose('매주 '+enabled.join('·')+'요일','Weekly · '+enabled.join(', '),'每周 · '+enabled.join('、')):t('과목을 먼저 선택해 주세요');
  $('#slots').hidden=!!day?.rule.flexible||!day;
  if(!day){
    selectedStart=null;$('#appointment-options').hidden=true;$('#appointment-starts').replaceChildren();
    $('#booking-deadline').textContent='';$('#board-date').textContent='';
    $('#schedule-title').textContent=choose('상담 시작 시간을 선택해 주세요','Choose your appointment start time','请选择面谈开始时间');
    const prompt=!consultationDuration?choose('먼저 상담 필요시간을 선택해 주세요.','Choose a consultation duration first.','请先选择面谈时长。'):choose('가능 날짜를 선택해 주세요.','Choose an available date.','请选择可预约日期。');
    $('#selected-summary').textContent=prompt;$('#book-button').disabled=true;$('#slots').replaceChildren();
    const rule=state.weekly.find(rule=>rule.enabled);
    $('#hero-time').textContent=rule?rule.start+'–'+rule.end:'—';
    $('#hero-duration').textContent=consultationDuration?consultationDuration+choose('분 상담','-minute consultation','分钟面谈'):'';
    $('#hero-capacity').textContent='';$('#schedule-intro').textContent=prompt;$('#schedule-selection-hint').textContent=prompt;
    renderProgress();return;
  }
  const flexible=!!day.rule.flexible;
  const canBook=dayCanBook(day);
  const choices=canBook?day.options?.[consultationDuration]||[]:[];
  const slot=chosenSlot(day);
  if(!flexible||!slot)selectedStart=null;
  $('#booking-policy').textContent=flexible?t('상담 필요시간을 먼저 고른 뒤 예약 가능한 시간 중 선택해 주세요. 예약한 시작 시각은 다른 예약의 취소로 변경되지 않습니다.'):sequentialPolicy();
  $('#appointment-options').hidden=!flexible;
  $('#booking-form').elements.duration.value=consultationDuration||'';
  $('#appointment-starts').innerHTML=choices.map(option=>`<label class="appointment-option"><input type="radio" form="booking-form" name="start" value="${option.start}" required ${option.start===selectedStart?'checked':''}><span>${option.start}–${option.end}</span></label>`).join('')||
    `<p class="hint">${consultationDuration?choose('이 날짜에는 선택한 길이로 예약할 수 있는 시간이 없습니다. 다른 날짜나 상담 길이를 선택해 주세요.','No time fits this duration. Choose another date or duration.','这一天没有符合所选时长的空档，请选择其他日期或时长。'):choose('먼저 상담 필요시간을 선택해 주세요.','Choose a consultation duration first.','请先选择面谈时长。')}</p>`;
  for(const radio of $('#appointment-starts').querySelectorAll('input')){
    radio.onchange=()=>{selectedStart=radio.value;selectionNotice='';requestKey=crypto.randomUUID();$('#book-button').disabled=false;$('#wizard-status').textContent='';renderProgress();};
    radio.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();if(selectedStart)showWizardStep(5);}};
  }
  $('#board-date').textContent=day.date.slice(5).replace('-','.');
  $('#hero-time').innerHTML=`${day.rule.start}<span>—</span>${day.rule.end}`;
  $('#hero-duration').textContent=choose(`1인 ${day.rule.duration}분`,`${day.rule.duration} min per visit`,`每人 ${day.rule.duration} 分钟`);$('#hero-capacity').textContent=choose(`선착순 ${day.capacity}명`,`${day.capacity} slots`,`共 ${day.capacity} 个时段`);
  $('#schedule-title').textContent=choose('배정 예정 시간','Estimated appointment time','预计面谈时间')+(slot?' · '+slot.start+'–'+slot.end:'');
  $('#time-choice .wizard-time-note').textContent=flexible?t('신청정보 작성 후 예약 신청을 완료해 주세요.'):sequentialPolicy();
  $('#schedule-intro').textContent=choose(`${day.rule.duration}분 상담, ${day.rule.buffer}분 휴식. 선착순으로 아래 순서에 배정됩니다.`,`${day.rule.duration}-minute visits with ${day.rule.buffer}-minute breaks, assigned in booking order.`,`每次面谈 ${day.rule.duration} 分钟，间隔 ${day.rule.buffer} 分钟。按预约顺序分配时段。`);
  $('#booking-deadline').textContent=sessionDeadlines(day);
  $('#selected-summary').classList.toggle('is-closed',day.operatingClosed);
  $('.schedule-card').classList.toggle('is-closed',day.operatingClosed);
  $('#selected-summary').innerHTML=`<span>${dateLabel(selected)} · ${day.operatingClosed?choose('미운영 사유 · ','Reason · ','原因 · ')+esc(day.reason||'—'):!canBook?t('신청 마감'):`${day.rule.flexible?day.count+choose('건 예약 · ',' booked · ','个预约 · ')+day.remaining*15+choose('분 남음',' min free','分钟空闲'):day.count+' / '+day.capacity+' '+choose('명 신청','booked','已预约')}`}</span><strong>${t(day.operatingClosed?'⊘ 운영 취소 · 미운영':!canBook?'현재 신청할 수 없습니다':day.remaining>0?'Available':'Booked')}</strong>`;
  $('#book-button').disabled=!slot;
  if(flexible){
    $('#schedule-title').textContent=choose('상담 시작 시간을 선택해 주세요','Choose your appointment start time','请选择面谈开始时间');
    $('#hero-duration').textContent=consultationDuration+choose('분 상담','-minute consultation','分钟面谈');
    $('#hero-capacity').textContent=dateStatus(day);
    $('#schedule-intro').textContent=choose('제안된 시간을 선택해 주세요.','Choose a suggested time.','请选择推荐时段。');
    $('#schedule-selection-hint').textContent=choose('선택한 상담 시간은 다른 예약의 취소로 변경되지 않습니다.','Your chosen time stays fixed when other bookings are cancelled.','其他预约取消不会改变你选择的时段。');
  }
  renderProgress();
  $('#slots').innerHTML=day.slots.map(s=>`<li data-buffer="${day.rule.flexible?'':day.rule.buffer+choose('분 휴식',' min break',' 分钟休息')}" class="slot${day.bookedRanks.includes(s.rank)||!canBook?' occupied':''}"><span class="slot-number">${String(s.rank).padStart(2,'0')}</span><div><div class="slot-time">${s.start} — ${s.end}</div><div class="slot-status">${t(day.bookedRanks.includes(s.rank)?'Booked':!canBook?'Closed':'Available')}</div></div></li>`).join('');
}
let googleInitialized=false;
function setupGoogle() {
  if (!state.googleClientId) {$('#login-status').textContent=t('구글 로그인 연결을 준비 중입니다.');return;}
  const initialize=()=>{
    if (googleInitialized===state.nonce || state.user) return;
    googleInitialized=state.nonce;
    window.google.accounts.id.initialize({client_id:state.googleClientId,nonce:state.nonce,auto_select:false,callback:async({credential})=>{
      try { await changeLogin('/api/auth/google',{credential});if(state.user&&!needsRegistration(state)&&!signInForAbsence)flash(state.user.admin?'교수자로 로그인되었습니다.':selectedStart?'로그인되었습니다. 신청정보를 작성해 주세요.':'로그인되었습니다. 상담 일정을 선택해 주세요.'); }
      catch(e) {flash(e.message,true);}
    }});
    window.google.accounts.id.renderButton($('#google-button'),{theme:'filled_black',size:'large',text:'continue_with',shape:'rectangular',locale:language,width:240});
    $('#login-status').textContent='';
  };
  if (window.google?.accounts) initialize();
  else if (!$('#gsi-script')) {
    const s=document.createElement('script');s.id='gsi-script';s.src='https://accounts.google.com/gsi/client';s.async=true;s.onload=initialize;s.onerror=()=>{$('#login-status').textContent=t('구글 로그인 서비스를 불러오지 못했습니다. 연결을 확인하고 새로고침해 주세요.');};document.head.append(s);
  }
}
let guidanceDirty=false, guidanceVersion=null;
const guidanceForm=$('#guidance-form');
const studentForms=[$('#booking-form'),$('#edit-form')];
function applyBookingProfile(form){
  const profile=state.user?.profile;
  const profileHint=choose('학생 기본정보입니다. 정정은 교수자에게 요청해 주세요.','From your student profile. Ask your instructor to correct it.','来自学生账户。如需更正，请联系教员。');
  for(const key of ['name','studentId','department']){
    const field=form.elements[key];
    field.readOnly=!!profile;
    field.title=profile?profileHint:'';
    if(profile)field.value=profile[key==='studentId'?'studentNumber':key];
    else if(!field.value&&form.id==='booking-form')field.value=state.user?.[key]||'';
  }
}

function showTopicGuide(form) {
  const guide=form.querySelector('.question-guide');
  const entry=state.guidance.entries[form.elements.topic.value];
  guide.replaceChildren();
  function line(text) {
    const p=document.createElement('p');
    p.textContent=text;
    guide.append(p);
  }
  line(t(state.guidance.common));
  if (entry) {
    line(t(entry.guide));
    if (entry.example) {
      const details=document.createElement('details');details.className='guide-examples';
      const summary=document.createElement('summary');summary.textContent=choose('작성 예시 펼쳐보기','View writing examples','展开填写示例');
      const example=document.createElement('p');example.textContent=t(entry.example);
      details.append(summary,example);guide.append(details);
    }
  }
}
for (const form of studentForms) form.elements.topic.addEventListener('change',()=>showTopicGuide(form));

function fillGuidanceEditor() {
  const {common,entries,version}=state.guidance;
  guidanceForm.elements.common.value=common;
  $('#topic-guides').innerHTML=Object.entries(entries).map(([topic,entry])=>
    `<fieldset><legend>${esc(topic)}</legend><label>작성 안내<textarea name="${esc(topic)}-guide" required maxlength="2000" rows="4">${esc(entry.guide)}</textarea></label><label>예시 (선택)<textarea name="${esc(topic)}-example" maxlength="2000" rows="4">${esc(entry.example)}</textarea></label></fieldset>`).join('');
  guidanceVersion=version;
  guidanceDirty=false;
  $('#reload-guidance').hidden=true;
}
function renderGuidance() {
  for (const form of studentForms) {
    const select=form.elements.topic;
    if (select.options.length===1) {
      for (const topic of Object.keys(state.guidance.entries)) select.add(new Option(topic,topic));
    }
    for(const option of select.options)option.textContent=t(option.value||'주제를 선택해 주세요');
    showTopicGuide(form);
  }
  if (!state.user?.admin) {
    guidanceVersion=null;
    guidanceDirty=false;
  } else if (!guidanceDirty && guidanceVersion!==state.guidance.version) fillGuidanceEditor();
}
guidanceForm.addEventListener('input',()=>{
  guidanceDirty=true;
  $('#guidance-status').textContent='저장 전 변경사항이 있습니다.';
});
guidanceForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if (guidanceForm.inert) return;
  guidanceForm.inert=true;
  const entries={};
  for (const topic of Object.keys(state.guidance.entries)) {
    entries[topic]={guide:guidanceForm.elements[topic+'-guide'].value,example:guidanceForm.elements[topic+'-example'].value};
  }
  try {
    state.guidance=await api('/api/admin/guidance',{version:guidanceVersion,common:guidanceForm.elements.common.value,entries});
    fillGuidanceEditor();
    renderGuidance();
    $('#guidance-status').textContent='저장했습니다. 모든 과목의 신청·수정 화면에 적용됩니다.';
  } catch(error) {
    $('#guidance-status').textContent=error.message;
    $('#reload-guidance').hidden=error.code!=='STALE_GUIDANCE';
  } finally {guidanceForm.inert=false;}
});
$('#reload-guidance').addEventListener('click',async()=>{
  try {
    const latest=await api('/api/bootstrap');
    state.guidance=latest.guidance;
    fillGuidanceEditor();
    $('#guidance-status').textContent='최신 안내문을 불러왔습니다.';
  } catch(error) {$('#guidance-status').textContent=error.message;}
});

let bookingReceipt=null;
function showBookingReceipt(receipt, refreshFailed=false) {
  if(!receipt||bookingReceipt!==receipt)return;
  const status=$('#booking-change-status');
  status.textContent=t(receipt.message)+(refreshFailed?' '+choose(
    '예약 목록을 새로 불러오지 못했습니다. 같은 요청을 다시 보내지 말고 내 예약에서 새로고침해 주세요.',
    'Could not refresh your appointment list. Do not submit again; choose Refresh under My Appointments.',
    '未能刷新预约列表。请勿重复提交，请在「我的预约」中选择刷新。'
  ):'');
  status.hidden=false;
}
async function refreshAfterBookingChange(message) {
  const receipt={message};
  bookingReceipt=receipt;
  showBookingListStatus(false);
  showBookingReceipt(receipt);
  try{await refresh();}
  catch{showBookingReceipt(receipt,true);}
}
function reservationMarkup(booking) {
  const active=booking.state==='active';
  const canEdit=booking.canChange&&booking.courseOpen;
  const canCancel=booking.canCancel??booking.canChange;
  const label=!active?t('취소됨'):booking.flexible
    ?choose(`${booking.duration}분 · 예약 완료`,`${booking.duration} min · Booked`,`${booking.duration}分钟 · 已预约`)
    :choose(`${booking.rank}번 · 예약 완료`,`Slot ${booking.rank} · Booked`,`第 ${booking.rank} 位 · 已预约`);
  const deadlines=active?[
    deadlineText('변경 마감',booking.bookingDeadline),
    deadlineText('취소 마감',booking.cancellationDeadline??booking.deadline)
  ].filter(Boolean).map(value=>`<small>${esc(value)}</small>`).join(''):'';
  const status=active&&!booking.fixedSlot&&!canEdit
    ?t(canCancel?'변경 기간이 끝났습니다. 취소는 아래 마감 시각까지 가능합니다.':'변경과 취소 기간이 끝났습니다.'):'';
  return `<article class="reservation ${active?'':'cancelled'}">
    <div class="reservation-date">${dateLabel(booking.date)}
      <p class="reservation-time">${booking.slot?booking.slot.start+'–'+booking.slot.end:t('취소됨')}</p>
    </div>
    <div class="reservation-info">
      <span class="badge ${active?'':'grey'}">${label}</span>
      <strong>${esc(t(booking.courseTitle))}</strong><small>${esc(booking.name)} · ${esc(booking.department)}</small>
      <small>${t('상담 주제')} · ${esc(t(booking.topic||'미지정'))}</small><p class="question-preview">${esc(booking.question)}</p>
      ${referenceMarkup(booking.referenceLink)}<small>${choose('장소: ','Location: ','地点：')}${esc(t(booking.location))}</small>
      ${status||deadlines?`<div class="reservation-deadlines">${status?`<small>${status}</small>`:''}${deadlines}</div>`:''}
    </div>
    <div class="reservation-actions">
      ${canEdit?`<button class="secondary" data-edit="${booking.id}">${t('변경')}</button>`:''}
      ${canCancel?`<button class="text-button" data-cancel="${booking.id}">${t('취소')}</button>`:''}
    </div>
  </article>`;
}
function renderMine() {
  if (!state.user) {$('#my-list').innerHTML=`<div class="empty-state"><strong>${t('내 상담 예약을 확인하세요')}</strong>${t('로그인하면 예약 확인·변경·취소를 할 수 있습니다.')}</div>`;return;}
  if (!bookings.length) {$('#my-list').innerHTML=`<div class="empty-state"><strong>${t('아직 예약이 없어요.')}</strong>${t('날짜를 고르고 상담요청사항을 남겨주세요.')}</div>`;return;}
  $('#my-list').innerHTML=bookings.map(reservationMarkup).join('');
  for (const button of $('#my-list').querySelectorAll('[data-edit]')) button.addEventListener('click',()=>openEdit(Number(button.dataset.edit)).catch(error=>flash(error.message,true)));
  for (const button of $('#my-list').querySelectorAll('[data-cancel]')) button.addEventListener('click',()=>{
    const b=bookings.find(v=>v.id===Number(button.dataset.cancel));
    const when=`${dateLabel(b.date)} ${b.slot.start}–${b.slot.end}`;
    confirm(t('예약을 취소할까요?'),[when,deadlineText('취소 마감',b.cancellationDeadline??b.deadline)].filter(Boolean).join('\n'),t('예약 취소'),async()=>{
      try{await api(`/api/bookings/${b.id}/cancel`,{version:b.version});}
      catch(error){
        if(['CLOSED','STALE'].includes(error.code)){
          try{await refresh();}catch{/* Keep the server's cancellation error. */}
        }
        throw error;
      }
      void refreshAfterBookingChange('예약이 취소되었습니다.');
    });
  });
}
async function refreshMyBookings() {
  const {bookings:next}=await api('/api/bookings');
  if(!Array.isArray(next))throw new Error(bookingListError());
  bookings=next;
  renderMine();
  showBookingListStatus(false);
}
function bookingListError() {
  return choose(
    '예약 목록을 새로 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.',
    'Could not refresh your appointments. Please try again shortly.',
    '未能刷新预约列表，请稍后重试。'
  );
}
function showBookingListStatus(failed) {
  const status=$('#booking-list-status');
  status.textContent=failed?bookingListError():'';
  status.hidden=!failed;
}
let editableDates=[];
function populateEditDates(dates) {
  const form=$('#edit-form');
  editableDates=dates.filter(day=>dayCanBook(day)&&(day.remaining>0||day.date===editing.date));
  form.elements.date.innerHTML=editableDates.map(day=>`<option value="${day.date}">${dateLabel(day.date)}${day.date===editing.date?choose(' · 현재 예약',' · current',' · 当前预约'):''}</option>`).join('');
}
function updateEditDeadline() {
  const day=editableDates.find(day=>day.date===$('#edit-form').elements.date.value);
  $('#edit-deadline').textContent=day?sessionDeadlines(day):'';
}
async function openEdit(id) {
  editing=bookings.find(b=>b.id===id);
  if(!editing?.canChange||!editing.courseOpen)return;
  const form=$('#edit-form'),schedule=await api('/api/schedule?courseId='+editing.courseId);
  populateEditDates(schedule.dates);
  if(!editableDates.some(day=>day.date===editing.date)){
    await refresh();
    flash('예약 변경 마감 시간이 지났습니다.',true);
    return;
  }
  for(const key of ['date','name','studentId','department','contactPhone','topic','question','referenceLink']) form.elements[key].value=editing[key]||'';
  applyBookingProfile(form);
  form.elements.contactPhone.required=!!editing.contactPhone;
  showTopicGuide(form);
  form.elements.duration.value=flexibleDurations.includes(editing.duration)?editing.duration:15;
  await refreshEditOptions(editing.slot.start);
  $('#edit-dialog').showModal();
}
let editOptionsRequest=0;
async function refreshEditOptions(keepStart=''){
  const form=$('#edit-form'),request=++editOptionsRequest;
  const submit=form.querySelector('[type=submit]');
  submit.disabled=true;
  $('#edit-status').textContent='';
  form.elements.start.replaceChildren();
  updateEditDeadline();
  const day=editableDates.find(item=>item.date===form.elements.date.value);
  if(!day)return;
  const flexible=!!day.rule.flexible;
  for(const name of ['duration','start']){
    const field=form.elements[name];
    field.disabled=!flexible;
    field.required=flexible;
    field.parentElement.hidden=!flexible;
  }
  form.querySelector('.hint').hidden=!flexible;
  if(!flexible){
    const slot=day.date===editing.date?editing.slot:day.nextSlot;
    if(slot){
      $('#edit-deadline').textContent+='\n'+slot.start+'–'+slot.end+' · '+day.rule.duration+choose('분',' min','分钟')+'\n'+sequentialPolicy();
      submit.disabled=false;
    }
    return;
  }
  try{
    const params=new URLSearchParams({courseId:editing.courseId,date:form.elements.date.value,duration:form.elements.duration.value,bookingId:editing.id});
    const {options,canBook}=await api('/api/booking-options?'+params);
    if(request!==editOptionsRequest)return;
    if(!canBook){$('#edit-status').textContent=t('예약 변경 마감 시간이 지났습니다.');return;}
    if(keepStart&&editing.date===form.elements.date.value&&editing.duration===Number(form.elements.duration.value)&&!options.some(option=>option.start===keepStart))options.push(editing.slot);
    options.sort((a,b)=>a.start.localeCompare(b.start));
    form.elements.start.innerHTML='<option value="">'+choose('상담 시간을 선택해 주세요','Choose a time','请选择时段')+'</option>'+options.map(option=>`<option value="${option.start}">${option.start}–${option.end}</option>`).join('');
    form.elements.start.value=keepStart;
    submit.disabled=!options.length;
    $('#edit-status').textContent=options.length?'':choose('선택한 길이로 예약 가능한 시간이 없습니다.','No time fits this duration.','没有符合所选时长的空档。');
  }catch(error){if(request===editOptionsRequest)$('#edit-status').textContent=error.message;}
}
for(const name of ['duration','date'])$('#edit-form').elements[name].addEventListener('change',()=>refreshEditOptions());
$('#consultation-duration').addEventListener('change',async event=>{
  const duration=Number(event.target.value)||null;
  if(duration===consultationDuration)return;
  selectionNotice=consultationDuration?'duration':'';
  consultationDuration=duration;selected=null;selectedStart=null;wizardStep=Math.min(wizardStep,2);requestKey=crypto.randomUUID();render();
  const request=++scheduleRequest,requestedCourse=courseId;
  if(!requestedCourse)return;
  try{
    const schedule=await api('/api/schedule?courseId='+requestedCourse);
    if(request!==scheduleRequest||requestedCourse!==courseId)return;
    Object.assign(state,schedule);render();
  }catch(error){if(request===scheduleRequest)flash(error.message,true);}
});
function confirm(title,copy,label,action,reason=false) {
  $('#confirm-title').textContent=title;$('#confirm-copy').textContent=copy;$('#confirm-action').textContent=label;$('#confirm-status').textContent='';$('#close-reason').value='';$('#reason-label').hidden=!reason;confirmAction=action;$('#confirm-dialog').showModal();
}
async function loadExceptions(){
  const {exceptions}=await api('/api/admin/exceptions?courseId='+courseId);
  $('#exception-list').innerHTML=exceptions.filter(x=>x.closed).map(x=>`<div class="exception-row"><strong>${esc(x.date)}</strong><span>${esc(x.reason)}</span><button class="text-button" data-reopen="${x.date}">다시 운영</button></div>`).join('')||'<p class="hint">등록된 미운영일이 없습니다.</p>';
  $('#exception-list').querySelectorAll('[data-reopen]').forEach(b=>b.onclick=()=>confirm('이 날짜를 다시 운영할까요?','공유 시간표의 운영을 재개합니다. 학생 신청·변경 마감은 유지되며 이전에 취소한 예약은 복원되지 않습니다.','다시 운영',async()=>{await api('/api/admin/exceptions?courseId='+courseId,{date:b.dataset.reopen,closed:false,reason:''});await refresh();}));
}
let assignment;
function assignmentSlots(date,canAssign) {
  const day = state.dates.find(d => d.date === date);
  if (!day || !(canAssign??!day.closed)) return '';
  const buttons = day.slots.map(slot => {
    const occupied = day.bookedRanks.includes(slot.rank);
    const attributes = occupied ? 'disabled' : `data-assign-rank="${slot.rank}"`;
    return `<button type="button" class="secondary" ${attributes}>${slot.start}–${slot.end} · ${occupied ? 'Booked' : '학생 배정'}</button>`;
  });
  return `<section class="assignment-slots"><h3>학생 면담 직접 배정</h3><p>배정할 시간을 선택하세요. 학생 화면에는 Booked로 표시됩니다.</p><div>${buttons.join('')}</div></section>`;
}
function openAssignment(date,rank) {
  const day = state.dates.find(day => day.date === date);
  const slot = day?.slots.find(slot => slot.rank === rank);
  if (!slot || day.bookedRanks.includes(rank)) return;
  const nextBusy = day.slots.find(other => other.rank > rank && day.bookedRanks.includes(other.rank));
  const available = clockMinutes(nextBusy?.start ?? day.rule.end) - clockMinutes(slot.start);
  const durations = day.rule.flexible ? flexibleDurations.filter(minutes => minutes <= available) : [day.rule.duration];
  if (!durations.length) return;
  assignment = {courseId,date,rank,key:crypto.randomUUID()};
  const form = $('#assignment-form');
  form.reset();
  form.elements.location.value = state.location || '';
  const duration = form.elements.duration;
  duration.replaceChildren(...durations.map(value => new Option(value+'분',value)));
  duration.disabled = !day.rule.flexible;
  duration.onchange = () => {
    const end = clockValue(clockMinutes(slot.start) + Number(duration.value));
    $('#assignment-when').textContent = `${state.course.title} · ${dateLabel(date)} · ${slot.start}–${end}`;
  };
  duration.onchange();
  $('#assignment-status').textContent = '';
  $('#assignment-dialog').showModal();
}
$('#assignment-form').addEventListener('submit',async event => {
  event.preventDefault();
  const form = event.target, button = form.querySelector('[type=submit]');
  if (button.disabled) return;
  button.disabled = true;
  const fields = Object.fromEntries(new FormData(form));
  const target = assignment;
  try {
    await api('/api/admin/assignments?courseId='+target.courseId,
      {...fields,date:target.date,rank:target.rank},{'Idempotency-Key':target.key});
    $('#assignment-dialog').close();
    await refresh();
    flash(!fields.email.trim() ? '배정했습니다. 이메일이 없어 별도 안내가 필요합니다.'
      : state.demo ? '배정했습니다. 체험 모드에서는 메일이 발송되지 않습니다.' : '배정했습니다. 학생 안내 메일이 발송 대기 중입니다.');
  } catch(error) {
    if (['SLOT_UNAVAILABLE','FULL','DAY_CLOSED','CLOSED','INVALID_DATE'].includes(error.code)) {
      $('#assignment-dialog').close();
      flash(error.message,true);
      await refresh();
    } else {
      $('#assignment-status').textContent = error.message;
    }
  } finally { button.disabled = false; }
});
const adminStatuses={scheduled:'상담 예정',completed:'상담 완료',cancelled:'취소',no_show:'미참석'};
const calendarStatuses={pending:'대기',syncing:'동기화 중',synced:'등록 완료',retry:'재시도 대기',failed:'실패',uncertain:'확인 필요'};
const mailStatuses={pending:'발송 대기',sending:'발송 중',retry:'재시도 대기',sent:'발송 접수',failed:'실패',uncertain:'확인 필요',skipped:'발송 생략'};
const mailKinds={assigned:'지정 면담',booked:'접수',updated:'내용 변경',moved:'시간 변경',cancelled:'취소',day_cancelled:'운영 취소',feedback:'피드백',reminder_24h:'상담 24시간 전 알림',reminder_previous_day:'전날 정오 알림',reminder_same_day:'당일 오전 8시 알림'};

function adminToday(){
  return new Date(state.serverTime+9*3600000).toISOString().slice(0,10);
}
function renderAdminViewControls(){
  for(const button of document.querySelectorAll('[data-admin-view]')){
    button.setAttribute('aria-pressed',String(button.dataset.adminView===adminView));
  }
  $('#admin-day-controls').hidden=adminView!=='day';
  const link=$('#export-date');
  link.hidden=adminView!=='day'||!adminDate;
  if(!link.hidden)link.href='/api/admin/export?date='+adminDate+'&courseId='+courseId;
}
function consultationCard(booking,calendarMode){
  const bookingStatus=adminStatuses[booking.interviewStatus]||'상담 예정';
  const time=booking.slot?booking.slot.start+'–'+booking.slot.end+' ('+booking.duration+'분)':'예약 취소';
  const identity=[booking.studentId,booking.department].filter(Boolean).map(esc).join(' · ');
  const contact=[booking.email,booking.contactPhone].filter(Boolean).map(esc).join(' · ');
  const calendar=booking.isSample?'더미 기록':calendarMode==='disabled'?'체험 모드':calendarStatuses[booking.calendar?.state]||'동기화 기록 없음';
  const retryCalendar=calendarMode!=='disabled'&&['failed','uncertain'].includes(booking.calendar?.state);
  const details=booking.feedback.notes||booking.feedback.privateNotes;
  return `<article class="consultation admin-request ${booking.state==='cancelled'?'cancelled':''}">
    <div class="consultation-head">
      <div class="request-person">
        <h3>${esc(booking.name)}</h3>
        ${identity?`<p>${identity}</p>`:''}
        ${contact?`<p>${contact}</p>`:booking.fixedSlot?'<p>등록된 연락처 없음</p>':''}
      </div>
      <div class="request-time">
        <strong>${esc(time)}</strong><span class="badge ${booking.interviewStatus==='completed'?'':'grey'}">${bookingStatus}</span>
        ${booking.fixedSlot?'<span class="badge">교수자 지정</span>':''}${booking.isSample?'<span class="badge sample-badge">더미 기록</span>':''}
      </div>
    </div>
    <div class="request-body">
      <h4>${esc(booking.topic||'상담요청사항')}</h4>
      <p class="record-text">${esc(booking.question)}</p>
      ${referenceMarkup(booking.referenceLink)}
      ${booking.location?`<p class="record-location">장소 · ${esc(booking.location)}</p>`:''}
    </div>
    ${details?`<details class="request-record"><summary>상담 후 기록</summary>
      ${booking.feedback.notes?`<p class="record-text">${esc(booking.feedback.notes)}</p>`:''}
      ${booking.feedback.privateNotes?`<div><h4>교수자 전용 메모</h4><p class="record-text">${esc(booking.feedback.privateNotes)}</p></div>`:''}
    </details>`:''}
    ${booking.cancellationReason?`<p class="cancellation-note">취소 사유 · ${esc(booking.cancellationReason)}</p>`:''}
    <div class="request-actions">
      <div class="reservation-actions">
        ${booking.state==='active'?`<button type="button" class="primary" data-feedback="${booking.id}">${booking.feedback.version?'상담기록 수정':'상담기록 작성'}</button><button type="button" class="text-button" data-admin-cancel="${booking.id}">예약 취소</button>`:''}
        <a class="text-button" href="/api/admin/export?id=${booking.id}" download>이 기록 .md</a>
      </div>
      <details class="request-delivery"${retryCalendar?' open':''}>
        <summary>캘린더 · ${esc(calendar)}</summary>
        ${booking.calendar?.error?`<p>${esc(booking.calendar.error)}</p>`:''}
        ${retryCalendar?`<button type="button" class="secondary" data-calendar="${booking.id}">캘린더 확인 후 재시도</button>`:''}
      </details>
    </div>
  </article>`;
}
function overviewMarkup(data,view){
  const today=adminToday();
  const groups=new Map();
  for(const booking of data.bookings){
    const upcoming=booking.state==='active'&&booking.date>=today;
    if((view==='upcoming')!==upcoming)continue;
    if(!groups.has(booking.date))groups.set(booking.date,[]);
    groups.get(booking.date).push(booking);
  }
  const dates=[...groups.keys()].sort();
  if(view==='history')dates.reverse();
  if(!dates.length){
    return `<div class="empty-state admin-no-requests"><strong>${view==='upcoming'?'예정된 상담이 없습니다.':'지난 상담과 교수자 취소 기록이 없습니다.'}</strong>
      ${view==='upcoming'?'<p>학생이 예약하면 여기에 표시됩니다.</p>':''}
    </div>`;
  }
  return dates.map(date=>`<section class="request-date-group" aria-label="${esc(dateLabel(date))}">
    <div class="request-date-heading"><h3>${date===today?'오늘 · ':''}${esc(dateLabel(date))}</h3><span>${groups.get(date).length}건</span></div>
    ${groups.get(date).map(booking=>consultationCard(booking,data.calendarMode)).join('')}
  </section>`).join('');
}
function dayMarkup(data,date){
  const closed=data.operatingClosed;
  const mail=data.mail.map(m=>`<div class="mail-row"><span class="mail-state ${esc(m.state)}">${esc(mailStatuses[m.state]||m.state)}</span><span>예약 #${m.booking_id} · ${esc(mailKinds[m.kind]||m.kind)}</span><span>${m.attempts}회 시도</span>${m.error?`<span>${esc(m.error)}</span>`:''}${['failed','uncertain'].includes(m.state)?`<button type="button" class="secondary" data-mail="${m.id}" data-action="retry">다시 발송</button><button type="button" class="secondary" data-mail="${m.id}" data-action="sent">발송 확인됨</button>`:''}</div>`).join('');
  return `<section class="day-status ${closed?'is-closed':''}">
    <strong>${esc(dateLabel(date))} · ${closed?'미운영':date<adminToday()?'지난 상담':'상담 운영'}</strong>
    ${closed?`<p class="closure-reason">${esc(data.closureReason||'별도 사유가 입력되지 않았습니다.')}</p>`:''}
  </section>
  <div class="consultations">${data.bookings.map(booking=>consultationCard(booking,data.calendarMode)).join('')||
    '<div class="empty-state">이 날짜에 신청 내역이 없습니다.</div>'}</div>
  <section class="admin-day-options">
    ${data.canSetDay?`<button type="button" id="toggle-day" class="secondary" ${closed&&!data.canReopen?'disabled':''}>${closed?'예약 다시 열기':'해당 날짜 운영 취소'}</button>`:''}
    ${assignmentSlots(date,data.canAssign)}
  </section>
  <details class="admin-mail-log">
    <summary>학생 이메일 발송 기록 (${data.mail.length}건)</summary>
    <p class="hint">‘발송 접수’는 Gmail에 요청이 접수된 상태입니다. 수신이나 열람은 확인할 수 없습니다.</p>
    ${mail||'<p class="hint">발송 기록이 없습니다.</p>'}
  </details>`;
}
async function loadAdmin() {
  const date=adminDate,view=adminView,requestedCourse=courseId;
  const request=++adminRequest;
  const content=$('#admin-content');
  const current=()=>request===adminRequest&&requestedCourse===courseId&&view===adminView&&state.user?.admin;
  renderAdminViewControls();
  adminData=null;
  if(!requestedCourse||view==='day'&&!date){
    content.innerHTML='<p class="empty-state">조회할 상담 날짜가 없습니다.</p>';
    content.removeAttribute('aria-busy');
    return;
  }
  content.setAttribute('aria-busy','true');
  content.innerHTML='<p class="admin-load-message" role="status">상담 신청 내역을 불러오는 중입니다.</p>';
  try{
    const query=view==='day'?'/api/admin/day?date='+date+'&courseId='+requestedCourse:'/api/admin/overview?courseId='+requestedCourse;
    const data=await api(query);
    if(!current())return;
    adminData=data;
    content.classList.toggle('day-closed',view==='day'&&data.operatingClosed);
    content.innerHTML=view==='day'?dayMarkup(data,date):overviewMarkup(data,view);
    bindAdminRequestActions(content,data,date);
  }catch(error){
    if(!current())return;
    content.innerHTML=`<div class="empty-state"><p>${esc(error.message)}</p><button type="button" class="secondary">다시 불러오기</button></div>`;
    content.querySelector('button').onclick=()=>loadAdmin().catch(e=>flash(e.message,true));
    throw error;
  }finally{
    if(current())content.removeAttribute('aria-busy');
  }
}
function bindAdminRequestActions(content,data,date){
  const closed=data.operatingClosed;
  for(const button of content.querySelectorAll('[data-assign-rank]')){
    button.onclick=()=>openAssignment(date,Number(button.dataset.assignRank));
  }
  $('#toggle-day')?.addEventListener('click',()=>confirm(closed?'예약을 다시 열까요?':'이 날짜의 운영을 취소할까요?',closed?'해당 날짜의 운영을 재개합니다. 학생 신청·변경 마감은 유지되며 취소된 예약은 복원되지 않습니다.':'입력한 사유가 학생 날짜 목록에 표시됩니다. 시간표를 공유하는 과목의 해당 날짜 예약을 취소하고 예약 학생에게 이메일로 안내합니다.',closed?'예약 다시 열기':'운영 취소',async()=>{await api('/api/admin/day?courseId='+courseId,{date,closed:!closed,reason:$('#close-reason').value});await refresh();flash('운영 상태가 변경되었습니다.');},!closed));
  content.querySelectorAll('[data-feedback]').forEach(button=>button.onclick=()=>openFeedback(Number(button.dataset.feedback)));
  content.querySelectorAll('[data-admin-cancel]').forEach(button=>button.onclick=()=>{
    const booking=data.bookings.find(item=>item.id===Number(button.dataset.adminCancel));
    confirm('상담 예약을 취소할까요?',`${booking.name} · ${dateLabel(booking.date)} ${booking.slot?.start||''}\n이메일이 등록된 학생에게 취소 사유를 안내합니다.`,'사유와 함께 취소',async()=>{await api(`/api/admin/bookings/${booking.id}/cancel`,{version:booking.version,reason:$('#close-reason').value});await refresh();flash('예약이 취소되었습니다.');},true);
  });
  content.querySelectorAll('[data-mail]').forEach(button=>button.onclick=()=>confirm('발송 기록 확인','Gmail 보낸편지함을 먼저 확인해 주세요. 재발송하면 중복 안내가 될 수 있습니다.',button.dataset.action==='retry'?'확인 후 재발송':'발송 확인됨',async()=>{await api('/api/admin/mail/resolve',{id:Number(button.dataset.mail),action:button.dataset.action});await loadAdmin();}));
  content.querySelectorAll('[data-calendar]').forEach(button=>button.onclick=()=>confirm('캘린더 등록 결과를 확인했나요?','기본 Google 캘린더에서 기존 일정과 중복 여부를 확인한 뒤 재시도하세요.','확인 후 재시도',async()=>{await api('/api/admin/calendar/retry',{id:Number(button.dataset.calendar)});await loadAdmin();}));
}
const clockMinutes=value=>/^([01]\d|2[0-3]):[0-5]\d$/.test(value)?Number(value.slice(0,2))*60+Number(value.slice(3)):NaN;
const clockValue=value=>String(Math.floor(value/60)).padStart(2,'0')+':'+String(value%60).padStart(2,'0');
function quarterHourOptions(values,selected){return '<option value="">시각 선택</option>'+values.map(value=>`<option value="${clockValue(value)}" ${clockValue(value)===selected?'selected':''}>${clockValue(value)}</option>`).join('');}
async function loadSettings(){
  if(settingsDirty)return;
  const requestedCourse=courseId;
  const settings=await api('/api/admin/settings?courseId='+requestedCourse);
  if(requestedCourse!==courseId||settings.poolId!==state.course?.pool_id||settingsDirty)return;
  weeklySettings=settings;
  $('#location-form [type=submit]').disabled=false;
  $('#schedule-form [type=submit]').disabled=false;
  if(!locationDirty)$('#office-location').value=weeklySettings.location==='상담 장소는 교수자 안내를 확인해 주세요.'?'':weeklySettings.location||'';
  $('#weekly-settings').innerHTML=[1,2,3,4,5,6,0].map(day=>{
    const r=weeklySettings.weekly.find(v=>v.weekday===day);
    return `<div class="weekly-row" data-weekday="${day}"><label class="weekday-toggle"><input type="checkbox" name="enabled" ${r.enabled?'checked':''}>${weekdays[day]}요일</label><label>시작<select name="start" required aria-label="${weekdays[day]}요일 시작 시각">${quarterHourOptions(Array.from({length:88},(_,i)=>60+i*15),r.start)}</select></label><label>종료<select name="end" required aria-label="${weekdays[day]}요일 종료 시각"><option value="${r.end}">${r.end}</option></select></label><label>시간 선택 예약<input type="checkbox" name="flexible" ${r.flexible?'checked':''}></label><label>기본 단위(분)<input type="number" name="duration" value="${r.duration}" min="1" max="120" required></label><label>버퍼(분)<input type="number" name="buffer" value="${r.buffer}" min="0" max="120" required></label><label>최대 인원<input type="number" name="maxBookings" value="${r.maxBookings}" min="1" max="32" required></label><p class="weekly-preview" aria-live="polite"></p></div>`;
  }).join('');
  updateWeeklyPreview();
}
function collectWeekly(){return [...document.querySelectorAll('.weekly-row')].map(row=>({weekday:Number(row.dataset.weekday),enabled:row.querySelector('[name=enabled]').checked,flexible:row.querySelector('[name=flexible]').checked,...Object.fromEntries(['start','end','duration','buffer','maxBookings'].map(k=>[k,['start','end'].includes(k)?row.querySelector(`[name=${k}]`).value:Number(row.querySelector(`[name=${k}]`).value)]))}));}
function updateWeeklyPreview(){
  for(const r of collectWeekly()){
    const row=document.querySelector(`.weekly-row[data-weekday="${r.weekday}"]`),start=clockMinutes(r.start);
    const endSelect=row.querySelector('[name=end]');
    const ends=Number.isFinite(start)?Array.from({length:5},(_,i)=>start+60+i*15).filter(value=>value<=23*60+45):[];
    if(!r.enabled&&ends.length&&!ends.some(value=>clockValue(value)===r.end))r.end=clockValue(ends[0]);
    endSelect.innerHTML=quarterHourOptions(ends,r.end);r.end=endSelect.value;
    const end=clockMinutes(r.end),valid=Number.isFinite(start)&&Number.isFinite(end)&&start%15===0&&end%15===0&&end-start>=60&&end-start<=120;
    endSelect.setCustomValidity(r.enabled&&!valid?'종료 시각은 시작 후 1시간~2시간 범위에서 15분 단위로 선택해 주세요.':'');
    if(r.flexible&&valid){r.duration=15;r.buffer=0;r.maxBookings=(end-start)/15;}
    row.classList.toggle('weekday-off',!r.enabled);
    for(const input of row.querySelectorAll('input:not([type=checkbox]), select'))input.disabled=!r.enabled;
    if(r.flexible)for(const name of ['duration','buffer','maxBookings']){const input=row.querySelector('[name='+name+']');input.value=r[name];input.disabled=true;}
    const count=r.duration>0&&r.buffer>=0?Math.max(0,Math.min(r.maxBookings,Math.floor((end-start+r.buffer)/(r.duration+r.buffer)))):0;
    row.querySelector('.weekly-preview').textContent=!r.enabled?'휴무':!valid?'종료 시각을 선택해 주세요 · 운영 시간은 1~2시간, 15분 간격':r.flexible?`총 ${end-start}분 · 15·30·45분 선택 · 버퍼 없음 · 남는 구간 양끝 제안`:count?`총 ${end-start}분 · ${count}개 슬롯 · ${r.duration}분 상담 / ${r.buffer}분 휴식`:'상담이 들어갈 수 있는 시간 범위를 입력해 주세요.';
  }
}
$('#schedule-form').addEventListener('input',()=>{settingsDirty=true;updateWeeklyPreview();});
$('#location-form').addEventListener('input',()=>{locationDirty=true;$('#location-status').textContent='저장 전 변경사항이 있습니다.';});
$('#location-form').addEventListener('submit',async event=>{
  event.preventDefault();
  if(!weeklySettings||weeklySettings.poolId!==state.course?.pool_id){$('#location-status').textContent='장소 설정을 불러오는 중입니다. 잠시 후 다시 저장해 주세요.';return;}
  const button=event.target.querySelector('[type=submit]');button.disabled=true;$('#location-status').textContent='';
  try{
    const saved=await api('/api/admin/settings?courseId='+courseId,{weekly:weeklySettings.weekly,location:$('#office-location').value,version:weeklySettings.version});
    weeklySettings=saved;locationDirty=false;await refresh();
    $('#location-status').textContent='장소를 저장했습니다. 새 예약과 다른 날짜로 변경하는 예약부터 반영됩니다.';
  }catch(error){$('#location-status').textContent=error.message;}finally{button.disabled=false;}
});
$('#schedule-form').addEventListener('submit',async e=>{
  e.preventDefault();
  if(!weeklySettings||weeklySettings.poolId!==state.course?.pool_id){$('#settings-status').textContent='시간표를 불러오는 중입니다. 잠시 후 다시 저장해 주세요.';return;}
  const button=e.target.querySelector('[type=submit]');button.disabled=true;$('#settings-status').textContent='';
  try{await api('/api/admin/settings?courseId='+courseId,{weekly:collectWeekly(),location:weeklySettings.location,version:weeklySettings.version});settingsDirty=false;await refresh();$('#settings-status').textContent='시간표를 저장했습니다. 예약 이력이 없는 날짜부터 반영됩니다.';}
  catch(error){$('#settings-status').textContent=error.message;}finally{button.disabled=false;}
});
function openFeedback(id){
  feedbackEditing=adminData.bookings.find(b=>b.id===id);const f=feedbackEditing.feedback,form=$('#feedback-form');
  $('#feedback-student').textContent=`${feedbackEditing.name} · ${feedbackEditing.studentId} · ${dateLabel(feedbackEditing.date)}`;
  $('#feedback-delivery-hint').textContent=!feedbackEditing.email?'학생 이메일이 없어 상담 결과는 기록으로만 저장됩니다.':feedbackEditing.isSample?'더미 상담 기록입니다. 저장해도 이메일 발송이나 캘린더 등록이 발생하지 않습니다.':'상담 결과에 안내 사항과 다음에 할 일을 함께 적어주세요. 결과를 저장하면 상담 완료로 전환되고 학생에게 이메일로 전달됩니다.';
  $('#feedback-form [type=submit]').textContent=!feedbackEditing.email?'상담 결과 저장':feedbackEditing.isSample?'더미 피드백 저장':'피드백 저장·메일 발송';
  $('#feedback-topic').textContent='상담 주제 · '+(feedbackEditing.topic||'미지정');
  $('#feedback-question').textContent=feedbackEditing.question;
  $('#feedback-reference').innerHTML=referenceMarkup(feedbackEditing.referenceLink);
  for(const k of ['notes','privateNotes'])form.elements[k].value=f[k];
  $('#feedback-updated').textContent=f.updated?'마지막 저장: '+new Date(f.updated).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}):'아직 저장된 피드백이 없습니다.';
  updateFeedbackState();$('#feedback-status').textContent='';$('#export-booking').href='/api/admin/export?id='+id;$('#feedback-dialog').showModal();
}
$('#feedback-form').addEventListener('submit',async e=>{
  e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;
  try{await api(`/api/admin/bookings/${feedbackEditing.id}/feedback`,{...Object.fromEntries(new FormData(e.target)),version:feedbackEditing.feedback.version});await loadAdmin();$('#feedback-dialog').close();flash(!feedbackEditing.email?'상담 결과를 저장했습니다. 학생 이메일이 없어 메일을 생략했습니다.':feedbackEditing.isSample?'더미 기록을 저장했습니다. 메일·캘린더 전송은 없습니다.':state.demo?'기록을 저장했습니다. 체험 모드에서는 메일이 발송되지 않습니다.':'기록을 저장했습니다. 변경된 학생 피드백은 발송 대기열에 등록됩니다.');}
  catch(error){$('#feedback-status').textContent=error.message;}finally{button.disabled=false;}
});
$('#booking-form').addEventListener('input',()=>{requestKey=crypto.randomUUID();});
$('#booking-form').addEventListener('submit',async e=>{
  e.preventDefault();const button=$('#book-button');button.disabled=true;$('#form-status').textContent='';
  let booking;
  try {
    const input=Object.fromEntries(new FormData(e.target));
    if(!state.dates.find(day=>day.date===selected)?.rule.flexible){delete input.duration;delete input.start;}
    ({booking}=await api('/api/bookings',{...input,date:selected,courseId},{'Idempotency-Key':requestKey}));
  }catch(error){
    $('#form-status').textContent=error.message;button.disabled=false;
    if(['PROFILE_REQUIRED','PROFILE_LOCKED'].includes(error.code)){
      try {await refresh();}
      catch(refreshError){flash(refreshError.message,true);}
      return;
    }
    if(['SLOT_UNAVAILABLE','FULL','DAY_CLOSED','CLOSED','INVALID_DATE'].includes(error.code)){
      selectedStart=null;
      if(error.code!=='SLOT_UNAVAILABLE')selected=null;
      wizardStep=selected?4:3;
      try{Object.assign(state,await api('/api/schedule?courseId='+courseId));render();showWizardStep(wizardStep);}
      catch(refreshError){flash(refreshError.message,true);}
      $('#wizard-status').textContent=error.message;
    }
    return;
  }
  e.target.elements.topic.value='';e.target.elements.question.value='';e.target.elements.referenceLink.value='';e.target.elements.agreement.checked=false;requestKey=crypto.randomUUID();
  selected=null;selectedStart=null;consultationDuration=null;selectionNotice='';bookingFinished=true;wizardStep=1;$('#consultation-duration').value='';
  const receipt=refreshAfterBookingChange(dateLabel(booking.date)+' '+booking.slot.start+'–'+booking.slot.end+' · '+choose('예약 완료','Booked','预约成功'));
  $('#my-booking').scrollIntoView({behavior:'smooth'});
  await receipt;
});
$('#edit-form').addEventListener('submit',async e=>{
  e.preventDefault();const button=e.target.querySelector('[type=submit]');button.disabled=true;
  try{await api(`/api/bookings/${editing.id}`,{...Object.fromEntries(new FormData(e.target)),version:editing.version});}
  catch(error){
    $('#edit-status').textContent=error.message;
    if(['PROFILE_REQUIRED','PROFILE_LOCKED'].includes(error.code)){
      try {
        await refresh();
        if(needsRegistration(state))$('#edit-dialog').close();
        else applyBookingProfile(e.target);
      }catch(refreshError){$('#edit-status').textContent=refreshError.message;}
    }
    if(['CLOSED','STALE','DAY_CLOSED','INVALID_DATE','SLOT_UNAVAILABLE','FULL'].includes(error.code)){
      try{
        await refresh();
        const current=bookings.find(booking=>booking.id===editing.id);
        if(!current?.canChange||!current.courseOpen||error.code==='STALE'){
          $('#edit-dialog').close();
          flash(error.message,true);
        }else{
          const schedule=await api('/api/schedule?courseId='+editing.courseId);
          const requested=e.target.elements.date.value;
          populateEditDates(schedule.dates);
          e.target.elements.date.value=editableDates.some(day=>day.date===requested)?requested:editing.date;
          await refreshEditOptions();
          $('#edit-status').textContent=error.message;
        }
      }catch(refreshError){$('#edit-status').textContent=refreshError.message;}
    }
    return;
  }finally{button.disabled=!e.target.elements.start.disabled&&e.target.elements.start.options.length<=1;}
  $('#edit-dialog').close();
  await refreshAfterBookingChange('예약 내용이 변경되었습니다.');
});
$('#confirm-action').addEventListener('click',async()=>{
  const button=$('#confirm-action');button.disabled=true;
  try{await confirmAction();$('#confirm-dialog').close();}catch(error){$('#confirm-status').textContent=error.message;}finally{button.disabled=false;}
});
for(const button of document.querySelectorAll('[data-close]'))button.addEventListener('click',()=>$('#'+button.dataset.close).close());
for(const button of document.querySelectorAll('[data-role]'))button.addEventListener('click',async()=>{
  try{$('#booking-form').reset();await changeLogin('/api/demo/login',{role:button.dataset.role});}catch(error){flash(error.message,true);}
});
$('#refresh-button').addEventListener('click',async()=>{
  const button=$('#refresh-button');
  if(button.disabled||!state?.user||state.user.admin||needsRegistration(state))return;
  const receipt=bookingReceipt;
  button.disabled=true;button.setAttribute('aria-busy','true');
  showBookingListStatus(false);
  try{
    const refreshed=await inSessionOrder(async()=>{
      if(!state?.user||state.user.admin||needsRegistration(state))return false;
      await refreshMyBookings();
      return true;
    });
    if(refreshed)showBookingReceipt(receipt);
  }catch{
    if(receipt&&bookingReceipt===receipt)showBookingReceipt(receipt,true);
    else showBookingListStatus(true);
  }finally{button.disabled=false;button.removeAttribute('aria-busy');}
});
let adminDate='',adminView='upcoming',adminRequest=0;
$('#admin-view-switch').addEventListener('click',event=>{
  const button=event.target.closest('[data-admin-view]');
  if(!button||adminView===button.dataset.adminView)return;
  adminView=button.dataset.adminView;
  loadAdmin().catch(e=>flash(e.message,true));
});
$('#admin-dates').addEventListener('click',event=>{
  const button=event.target.closest('[data-admin-date]');
  if(!button)return;
  adminDate=button.dataset.adminDate;
  for(const b of $('#admin-dates').children)b.setAttribute('aria-pressed',String(b===button));
  loadAdmin().catch(e=>flash(e.message,true));
});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&state?.user)refresh().catch(e=>flash(e.message,true));});
window.addEventListener('pagehide',event=>{if(event.persisted&&state?.user)document.body.hidden=true;});
window.addEventListener('pageshow',event=>{if(event.persisted&&state?.user)location.reload();});
document.querySelector('.brand').addEventListener('click',event=>{
  if(!state||state.user?.admin||!courseId)return;
  event.preventDefault();chooseCourse(null).then(()=>window.scrollTo(0,0)).catch(e=>flash(e.message,true));
});
translateInterface();
$('#language-picker').addEventListener('click',event=>{
  const button=event.target.closest('[data-lang]');if(!button)return;
  setLanguage(button.dataset.lang);translateInterface();
  if(!$('#booking-list-status').hidden)showBookingListStatus(true);
  if(state){render();renderGuidance();renderMine();if(!state.user&&window.google?.accounts){$('#google-button').replaceChildren();window.google.accounts.id.renderButton($('#google-button'),{theme:'filled_black',size:'large',text:'continue_with',locale:language,width:240});}}
});
refresh().then(()=>{
  const settings=entryParams.get('settings');
  if(state.user?.admin&&settings==='course'&&courseId) return openCourse(courseId);
}).catch(e=>flash(e.message,true));

function updateFeedbackState(){const f=$('#feedback-form');$('#feedback-auto-state').textContent=f.elements.notes.value.trim()?'상담 완료 · 자동 전환':'상담 예정';}
$('#feedback-form').addEventListener('input',updateFeedbackState);
$('#admin-course').addEventListener('change',e=>chooseCourse(Number(e.target.value)).catch(e=>flash(e.message,true)));
$('#exception-form').addEventListener('submit',e=>{e.preventDefault();const values=Object.fromEntries(new FormData(e.target));confirm('미운영일로 등록할까요?',`${values.date} · ${values.reason}\n시간표를 공유하는 과목의 기존 예약도 취소됩니다.`,'미운영일 등록',async()=>{await api('/api/admin/exceptions?courseId='+courseId,{...values,closed:true});e.target.reset();await refresh();flash('미운영일을 등록했습니다.');});});
const courseForm=$('#course-form');
const lectureWeek=$('#course-lecture-weekly');
const officeWeek=$('#course-office-weekly');
const lectureExceptions=$('#course-lecture-exceptions');
let lectureConfig, officeConfig, initialExceptions=[], officeEditable=false;
const defaultOfficeWeek=()=>weekdays.map((_,weekday)=>({
  weekday,enabled:weekday===4,start:'12:00',end:'13:00',flexible:true,duration:15,buffer:0,maxBookings:4
}));
function setCourseLectureDates(){
  const {year,term,lectureStart,lectureEnd}=courseForm.elements;
  if(courseEditing?.lecture?.version||!year.validity.valid||!year.value)return;
  const termMonths={spring:[3,6],fall:[9,12],summer:[6,7],winter:[12,1]};
  const selectedMonths=[...courseForm.querySelectorAll('[name=months]:checked')].map(item=>Number(item.value));
  const months=termMonths[term.value]??[selectedMonths[0],selectedMonths.at(-1)];
  if(!months[0]){lectureStart.value=lectureEnd.value='';return;}
  const firstYear=Number(year.value),lastYear=firstYear+Number(term.value==='winter');
  lectureStart.value=`${firstYear}-${String(months[0]).padStart(2,'0')}-01`;
  lectureEnd.value=new Date(Date.UTC(lastYear,months[1],0)).toISOString().slice(0,10);
}
function courseWeekMarkup(weekly, kind) {
  return [1,2,3,4,5,6,0].map(day=>{
    const isOffice=kind==='office';
    const row=weekly.find(item=>(isOffice?item.weekday:item.day)===day);
    return `<div class="course-week-row" data-day="${day}">
      <label class="check-label course-week-day"><input type="checkbox" data-field="enabled" ${row.enabled?'checked':''}><span>${weekdays[day]}요일</span></label>
      <label>시작<input type="time" data-field="start" aria-label="${weekdays[day]}요일 시작" value="${esc(row.start)}" ${isOffice?'min="01:00" step="900"':''}></label>
      <label>종료<input type="time" data-field="end" aria-label="${weekdays[day]}요일 종료" value="${esc(row.end)}" ${isOffice?'min="01:00" step="900"':''}></label>
      ${isOffice?`<label>배정 방식<select data-field="mode"><option value="flexible" ${row.flexible?'selected':''}>시간 선택</option><option value="sequential" ${!row.flexible?'selected':''}>순차 배정</option></select></label>
      <div class="course-sequential" ${row.flexible?'hidden':''}>
        ${[['duration','상담 분',1,120],['buffer','버퍼 분',0,120],['maxBookings','최대 인원',1,32]].map(([key,label,min,max])=>`<label>${label}<input type="number" data-field="${key}" min="${min}" max="${max}" value="${Number(row[key])}"></label>`).join('')}
      </div>`:''}
    </div>`;
  }).join('');
}
function updateCourseWeek(editor, editable=true){
  for(const row of editor.querySelectorAll('[data-day]')){
    const enable=row.querySelector('[data-field=enabled]');
    enable.disabled=!editable;
    const sequential=row.querySelector('[data-field=mode]')?.value==='sequential';
    const extra=row.querySelector('.course-sequential');
    if(extra)extra.hidden=!sequential||!enable.checked;
    row.classList.toggle('course-week-off',!enable.checked);
    for(const field of row.querySelectorAll('[data-field]:not([data-field=enabled])')){
      field.disabled=!editable||!enable.checked||!!field.closest('.course-sequential[hidden]');
      field.required=!field.disabled;
    }
  }
}
function readCourseWeek(editor,isOffice){
  return [...editor.querySelectorAll('[data-day]')].map(row=>{
    const field=key=>row.querySelector('[data-field='+key+']');
    const day=Number(row.dataset.day);
    const base={enabled:field('enabled').checked,start:field('start').value,end:field('end').value};
    if(!isOffice)return {day,...base};
    const flexible=field('mode').value==='flexible';
    return {weekday:day,...base,flexible,
      duration:flexible?15:Number(field('duration').value),
      buffer:flexible?0:Number(field('buffer').value),
      maxBookings:flexible?Math.max(1,(clockMinutes(base.end)-clockMinutes(base.start))/15):Number(field('maxBookings').value)};
  }).sort((a,b)=>(a.day??a.weekday)-(b.day??b.weekday));
}
function addCourseHoliday({date='',reason=''}={}){
  const row=document.createElement('div');
  row.className='course-holiday';
  row.innerHTML=`<label>휴강일<input type="date" data-holiday="date" value="${esc(date)}" required></label>
    <label>사유<input data-holiday="reason" value="${esc(reason)}" required minlength="2" maxlength="300"></label>
    <button type="button" class="secondary">휴강일 삭제</button>`;
  row.querySelector('button').onclick=()=>row.remove();
  lectureExceptions.append(row);
  return row;
}
function selectOfficeGroup() {
  const group=Number(courseForm.elements.poolId.value);
  const shared=courseCatalog.courses.filter(course=>course.pool_id===group&&course.id!==courseEditing?.id);
  officeConfig=courseCatalog.pools.find(pool=>pool.id===group)?.officeHours
    ??courseCatalog.courses.find(course=>course.pool_id===group)?.officeHours
    ??{weekly:courseEditing?.officeHours?.weekly??defaultOfficeWeek(),location:courseEditing?.officeHours?.location??''};
  officeEditable=!group||group===courseEditing?.pool_id;
  const hint=$('#course-office-sharing');
  hint.hidden=!shared.length&&officeEditable;
  hint.textContent=officeEditable
    ?'이 시간표를 바꾸면 다음 과목에도 적용됩니다. '+shared.map(course=>course.title).join(', ')
    :'선택한 그룹의 기존 시간표와 장소를 사용합니다. 과목 저장 후 함께 사용하는 그룹의 운영 설정을 변경할 수 있습니다.';
  courseForm.elements.officeLocation.value=officeConfig.location;
  courseForm.elements.officeLocation.readOnly=!officeEditable;
  officeWeek.innerHTML=courseWeekMarkup(officeConfig.weekly,'office');
  updateCourseWeek(officeWeek,officeEditable);
}
lectureWeek.addEventListener('change',()=>updateCourseWeek(lectureWeek));
officeWeek.addEventListener('change',()=>updateCourseWeek(officeWeek,officeEditable));
courseForm.elements.poolId.addEventListener('change',selectOfficeGroup);
$('#course-add-exception').onclick=()=>addCourseHoliday().querySelector('input').focus();
async function openCourse(id){
  courseCatalog=await api('/api/admin/courses');courseEditing=id?courseCatalog.courses.find(c=>c.id===id):null;
  const f=courseForm,c=courseEditing||{title:'',year:new Date(state.serverTime+9*3600000).getUTCFullYear(),term:'fall',months:[],active:true,pool_id:0};
  for(const k of ['title','year','term'])f.elements[k].value=c[k];f.elements.active.checked=c.active;
  f.elements.year.disabled=f.elements.term.disabled=!!c.history?.termLocked;
  f.elements.poolId.disabled=!!c.history?.total;
  f.elements.poolId.innerHTML='<option value="0">새 별도 시간표 만들기</option>'+courseCatalog.pools.map(p=>`<option value="${p.id}">${esc(p.name)} · ${courseCatalog.courses.filter(c=>c.pool_id===p.id).map(c=>esc(c.title)).join(', ')}</option>`).join('');f.elements.poolId.value=c.pool_id;
  $('#month-options').innerHTML=Array.from({length:12},(_,i)=>`<label class="check-label"><input type="checkbox" name="months" value="${i+1}" ${c.months.includes(i+1)?'checked':''}>${i+1}월</label>`).join('');
  $('#course-management').hidden=!courseEditing;
  $('#course-management').open=false;
  const lectureEnabled=state.absenceEnabled&&!state.demo;
  $('#course-lecture-settings').hidden=!lectureEnabled;
  f.elements.lectureStart.required=f.elements.lectureEnd.required=lectureEnabled;
  lectureConfig=c.lecture??{version:0,startDate:'',endDate:'',weekly:weekdays.map((_,day)=>({day,enabled:false,start:'09:00',end:'11:50'}))};
  f.elements.lectureStart.value=lectureConfig.startDate;
  f.elements.lectureEnd.value=lectureConfig.endDate;
  if(!lectureConfig.startDate)setCourseLectureDates();
  lectureWeek.innerHTML=courseWeekMarkup(lectureConfig.weekly,'lecture');
  updateCourseWeek(lectureWeek,lectureEnabled);
  lectureExceptions.replaceChildren();
  initialExceptions=c.lectureExceptions??[];
  for(const item of initialExceptions)addCourseHoliday(item);
  $('#course-holidays').open=false;
  selectOfficeGroup();
  if(courseEditing){
    $('#archive-course').hidden=c.expired;
    $('#archive-course').textContent=c.archived?'보존 해제':'과목 보존';
    const history=c.history;
    $('#delete-course').disabled=!!history.upcoming||history.hasAbsences;
    const deletion=history.hasAbsences?'유고결석 기록이 있어 삭제할 수 없습니다. 과목 보존을 이용하세요.'
      :history.upcoming?`오늘 이후 예약 ${history.upcoming}건을 먼저 취소해야 삭제할 수 있습니다.`:'과목을 삭제하면 이 과목의 예약·상담기록도 함께 삭제됩니다.';
    $('#course-management-info').textContent=[
      `학생 공개 기한 ${c.visibleThrough??c.endMonth} · 예약 이력 ${history.total}건.`,
      history.termLocked?'등록 학생이나 신청 이력이 있어 다른 학기는 새 과목으로 개설해 주세요.':'',
      history.total?'예약 이력이 있는 과목은 시간표 그룹을 변경할 수 없습니다.':'',deletion
    ].filter(Boolean).join(' ');
  }
  $('#custom-months').hidden=c.term!=='custom';$('#course-status').textContent='';$('#course-dialog').showModal();
}
function confirmCourseAction(action) {
  const c=courseEditing;
  if(!c)return;
  const label={archive:'과목 보존',restore:'보존 해제',delete:'과목 삭제'}[action];
  const detail=action==='delete'?`이 과목과 예약·상담 이력 ${c.history.total}건을 영구 삭제합니다.`:action==='archive'?'학생의 신규 신청을 닫고 기존 예약과 상담기록을 보존합니다.':'과목을 개설 목록으로 되돌립니다. 학생 공개 여부는 과목 설정을 따릅니다.';
  confirm(label,`${c.label} · ${c.title}\n${detail}`,label,async()=>{
    await api(`/api/admin/courses/${c.id}/manage`,{action,version:c.version,historyCount:c.history.total});
    $('#course-dialog').close();await chooseCourse(action==='delete'?null:c.id);
    flash(label+' 처리를 완료했습니다.');
  });
}
$('#archive-course').onclick=()=>confirmCourseAction(courseEditing.archived?'restore':'archive');
$('#delete-course').onclick=()=>confirmCourseAction('delete');
$('#new-course').onclick=()=>openCourse().catch(e=>flash(e.message,true));$('#edit-course').onclick=()=>openCourse(courseId).catch(e=>flash(e.message,true));
courseForm.elements.term.onchange=event=>{
  $('#custom-months').hidden=event.target.value!=='custom';
  setCourseLectureDates();
};
courseForm.elements.year.onchange=setCourseLectureDates;
$('#month-options').addEventListener('change',setCourseLectureDates);
courseForm.onsubmit=async event=>{
  event.preventDefault();
  const f=courseForm,button=f.querySelector('[type=submit]'),status=$('#course-status');
  if(button.disabled)return;
  const {title,year,term,active,poolId,lectureStart,lectureEnd,officeLocation}=f.elements;
  const payload={
    id:courseEditing?.id,version:courseEditing?.version,title:title.value,year:Number(year.value),term:term.value,
    months:[...f.querySelectorAll('[name=months]:checked')].map(item=>Number(item.value)),active:active.checked,poolId:Number(poolId.value)
  };
  status.textContent='';
  if(!$('#course-lecture-settings').hidden){
    const weekly=readCourseWeek(lectureWeek,false);
    const exceptions=[...lectureExceptions.querySelectorAll('.course-holiday')].map(row=>({
      date:row.querySelector('[data-holiday=date]').value,reason:row.querySelector('[data-holiday=reason]').value
    }));
    if(lectureStart.value>lectureEnd.value){status.textContent='강의 시작일과 종료일을 확인해 주세요.';return;}
    if(!weekly.some(row=>row.enabled)){
      if(!courseEditing||lectureConfig.version||exceptions.length){status.textContent='강의 요일을 하나 이상 선택해 주세요.';return;}
    }else{
      payload.lecture={version:lectureConfig.version,startDate:lectureStart.value,endDate:lectureEnd.value,weekly};
      if(JSON.stringify(exceptions)!==JSON.stringify(initialExceptions))payload.lectureExceptions=exceptions;
    }
  }
  if(officeEditable)payload.officeHours={version:officeConfig.version,location:officeLocation.value,weekly:readCourseWeek(officeWeek,true)};
  button.disabled=true;
  try{
    const {course}=await api('/api/admin/courses',payload);
    $('#course-dialog').close();
    await chooseCourse(course.id);
    flash('개설 교과목 설정을 저장했습니다.');
  }catch(error){status.textContent=error.message;}
  finally{button.disabled=false;}
};
