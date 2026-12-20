import { applyCourseTheme, readLastCourse, saveLastCourse, resetOnAccountChange, coursePath, instructorNavigation } from './course-view.js';

const $ = selector => document.querySelector(selector);
const root = $('#app');
const topbar = $('.topbar');
new ResizeObserver(() => document.documentElement.style.setProperty('--nav-height', topbar.offsetHeight + 'px')).observe(topbar);
const basePath = '/api/absence';
const chunkSize = 512 * 1024;
const filePathPattern = /^\/file\/d\/[\w-]{10,160}\/view$/;
const formatDate = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});
const weekdays = ['일', '월', '화', '수', '목', '금', '토'];
const stamp = value => value ? formatDate.format(new Date(value)) + ' (한국 시간)' : '—';
const weekday = date => weekdays[new Date(date + 'T00:00:00Z').getUTCDay()];
const dateLabel = date => date + ' (' + weekday(date) + ')';
const escape = value => String(value ?? '').replace(/[&<>"']/g, character => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]
));
const idPath = id => encodeURIComponent(id);
const pageParams = new URLSearchParams(location.search);
const chooseCourse = pageParams.get('choose') === '1';
const settingsPage = pageParams.get('section') === 'settings';
const chooserPath = '/absence.html';
const signInPath = '/?next=absence';
function requestedCourseId() {
  const id = new URLSearchParams(location.search).get('course');
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}
function signInLink(course) {
  const id = course?.id ?? requestedCourseId();
  return signInPath + (id ? '&amp;course=' + id : '');
}
const state = {
  boot: null, dashboard: null, roster: null, lecture: null, cases: [], sessions: [],
  quota: { used: 0, limit: 2 }, selectedCourse: null, filter: 'actionable', busy: false,
  draft: null, showUnassigned: false,
};
let refreshVersion = 0;

async function request(path, body) {
  const unavailable = () => new Error('서비스에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  const csrf = state.boot?.csrf;
  if (body !== undefined && !csrf) {
    throw Object.assign(new Error('구글 로그인 후 이용해 주세요.'), { status: 401 });
  }
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: body === undefined ? {} : {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrf
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  }).catch(() => { throw unavailable(); });
  const type = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
  if (response.redirected || !(type === 'application/json' || type?.endsWith('+json'))) throw unavailable();
  const data = await response.json().catch(() => null);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw unavailable();
  if (!response.ok || data.error) {
    if (typeof data.error?.message !== 'string') throw unavailable();
    const error = new Error(data.error.message);
    error.status = data.error.code === 'AUTH_REQUIRED' ? 401 : response.ok ? 502 : response.status;
    throw error;
  }
  if (path === basePath + '/bootstrap' && (!Array.isArray(data.courses) || !data.states ||
    typeof data.csrf !== 'string' || !Object.hasOwn(data, 'user'))) throw unavailable();
  if (path === basePath + '/bootstrap') resetOnAccountChange(state.boot, data);
  return data;
}
const api = (path, body) => request(basePath + path, body);

function notice(message, isError = false) {
  const element = $('#notice');
  element.hidden = !message;
  element.textContent = message;
  element.classList.toggle('error', isError);
  if (message && isError) element.focus();
}

function heading(title, description) {
  return `<div class="page-heading"><h1>${escape(title)}</h1><p>${escape(description)}</p></div>`;
}

function setPage(content) {
  root.innerHTML = content;
  root.removeAttribute('aria-busy');
}

function studentCourses(boot = state.boot) {
  return boot.courses.filter(course => course.active && !course.archived);
}

function renderCoursePicker() {
  const courses = studentCourses();
  return `${heading('유고결석 신고', courses.length ? '신고할 과목을 선택해 주세요.' : '현재 신고할 수 있는 과목이 없습니다.')}
    ${courses.length ? `<section class="absence-course-grid" aria-label="과목 선택">${courses.map(course => `
      <a class="absence-course-card" href="${chooserPath}?course=${Number(course.id)}">
        <small>${escape(course.label)}</small>
        <strong>${escape(course.title)}</strong>
        <span class="course-action">과목 선택</span>
      </a>`).join('')}</section>` : ''}`;
}

function courseContext(course) {
  return `<div class="absence-course-context">
    <div><small>${escape(course.label)}</small><strong>${escape(course.title)}</strong></div>
    <a class="button" href="${chooserPath}?choose=1" data-change-course>과목 변경</a>
  </div>`;
}

function renderLogin(course) {
  setPage(`<section class="panel sign-in">
    ${heading('Google 로그인', '로그인 후 선택한 과목의 신고를 이어서 작성할 수 있습니다.')}
    ${courseContext(course)}
    <a class="button primary" href="${signInLink(course)}">Google 계정으로 로그인</a>
  </section>`);
}

function renderFailure(error) {
  applyCourseTheme(null);
  $('#account').replaceChildren();
  $('#navigation').innerHTML = '<a href="/">오피스아워</a>';
  if (error.status === 401) {
    refreshVersion++;
    state.draft = null;
    const course = state.boot?.courses.find(item => item.active && !item.archived && item.id === state.selectedCourse);
    state.boot = null;
    if (course) renderLogin(course);
    else setPage(`<section class="panel sign-in">
      ${heading('유고결석', '로그인하면 신고 내역을 확인할 수 있습니다.')}
      <a class="button primary" href="${signInLink()}">Google 계정으로 로그인</a>
    </section>`);
  } else if (error.status === 404) {
    setPage(`<section class="panel sign-in">
      ${heading('유고결석','현재 이 사이트에서 유고결석 신고를 받고 있지 않습니다.')}
      <a class="button" href="/">오피스아워로 돌아가기</a>
    </section>`);
  } else {
    setPage(`<p class="empty">${escape(error.message)}</p><p><a class="button" href="">다시 불러오기</a></p>`);
  }
}

async function refresh() {
  const version = ++refreshVersion;
  try {
    const boot = await api('/bootstrap');
    if (version !== refreshVersion) return;
    const requestedCourse = requestedCourseId();
    const next = { boot, selectedCourse: null, dashboard: null, roster: null, lecture: null,
      cases: [], sessions: [], quota: { used: 0, limit: 2 } };
    if (boot.user?.admin) {
      const remembered = readLastCourse(true);
      const course = boot.courses.find(item => state.boot?.user?.admin && item.id === state.selectedCourse)
        || boot.courses.find(item => String(item.id) === requestedCourse)
        || boot.courses.find(item => item.id === remembered)
        || boot.courses.find(item => !item.archived)
        || boot.courses[0];
      next.selectedCourse = course?.id ?? null;
      if (settingsPage) {
        const rosterCourse = state.showUnassigned ? 'unassigned' : next.selectedCourse ?? 'unassigned';
        [next.roster, next.lecture] = await Promise.all([
          api('/admin/students?courseId=' + rosterCourse),
          next.selectedCourse ? api('/admin/lecture?courseId=' + next.selectedCourse) : null,
        ]);
      } else {
        next.dashboard = next.selectedCourse
          ? await api('/admin/dashboard?courseId=' + next.selectedCourse) : { cases: [] };
      }
    } else {
      const courses = studentCourses(boot);
      const remembered = readLastCourse(false);
      const selected = courses.find(course => String(course.id) === requestedCourse)
        || (!requestedCourse && !chooseCourse && (courses.find(course => state.boot && !state.boot.user?.admin && course.id === state.selectedCourse)
          || courses.find(course => course.id === remembered)));
      next.selectedCourse = selected?.id ?? null;
      if (boot.user && (!boot.user.profile || boot.user.profile.retired || boot.pendingRejoin)) {
        location.replace(coursePath(signInPath, next.selectedCourse));
        return false;
      }
      if (boot.user?.profile) {
        const [mine, schedule] = await Promise.all([
          api('/my'),
          next.selectedCourse ? api('/sessions?courseId=' + next.selectedCourse) : null
        ]);
        next.cases = mine.cases;
        next.sessions = schedule?.sessions || [];
        next.quota = schedule?.quota || next.quota;
      }
    }
    if (version !== refreshVersion) return;
    Object.assign(state, next);
    render();
    if (next.selectedCourse && !boot.user?.profile?.retired && !boot.pendingRejoin) {
      saveLastCourse(next.selectedCourse, Boolean(boot.user?.admin));
    }
    return true;
  } catch (error) {
    if (version === refreshVersion) throw error;
  }
}

function render() {
  const { user } = state.boot;
  const course = state.boot.courses.find(item => item.id === state.selectedCourse);
  applyCourseTheme(course?.id ?? null);
  const currentPath = !user?.admin && course ? chooserPath + '?course=' + Number(course.id) : chooserPath;
  $('#account').innerHTML = user ? `<div class="account-info"><strong>${escape(user.admin ? '교수자' : user.profile?.name || '학생 계정')}</strong>
    <small>${escape(user.email)}</small></div><button id="logout" type="button">로그아웃</button>`
    : `<a class="button" href="${signInLink(course)}">로그인</a>`;
  $('#navigation').innerHTML = user?.admin
    ? instructorNavigation(course?.id).map(([key,label,href])=>
      `<a href="${escape(href)}"${key === (settingsPage ? 'students' : 'absence') ? ' aria-current="page"' : ''}>${label}</a>`).join('')
    : `<a href="${coursePath('/', course?.id)}">오피스아워</a>
    <a href="${currentPath}" aria-current="page">유고결석</a>
    ${user?.profile && !user.profile.retired ? '<a href="#my-absences">내 신청</a>' : ''}`;
  if (user?.admin) setPage(settingsPage ? renderSettings() : renderDashboard());
  else if (user?.profile) {
    setPage(renderStudent(course));
    updateDeadlines();
  } else if (course) renderLogin(course);
  else setPage(renderCoursePicker());
}

function courseOptions() {
  const placeholder = state.selectedCourse ? '' : '<option value="" selected disabled>과목을 선택해 주세요</option>';
  return placeholder + state.boot.courses.map(course =>
    `<option value="${Number(course.id)}" ${course.id === state.selectedCourse ? 'selected' : ''}>
      ${escape(course.label + ' · ' + course.title)}${course.archived ? ' · 보존' : ''}
    </option>`).join('');
}

function badge(status) {
  return `<span class="state ${escape(status)}">${escape(state.boot.states[status] || status)}</span>`;
}

function updateDeadlines() {
  const field = $('#report-form [name=date]');
  if (!field) return;
  const meeting = state.sessions.find(session => session.date === field.value);
  $('#report-deadline').textContent = meeting
    ? `${meeting.lastReportMinute}까지 신고할 수 있습니다. ${meeting.end}부터 접수가 마감됩니다 (한국 시간).`
    : '수업 종료 시각 전까지 신고할 수 있습니다.';
  $('#upload-deadline').textContent = meeting ? 'PDF 제출기한 · ' + stamp(meeting.evidenceDeadline) : '';
}

function renderReport() {
  const draft = state.draft || {};
  const sessions = state.sessions;
  const { used, limit } = state.quota;
  const profile = state.boot.user.profile;
  return `<form id="report-form">
    <p class="account-line">${escape(profile.name)} · ${escape(profile.department)} · ${escape(profile.studentNumber)}<br>${escape(state.boot.user.email)}</p>
    <p class="quota">생리공결 잔여 횟수 <strong>${Math.max(0, limit - used)} / ${limit}회</strong><small>과목·학기별로 적용되며, 생리공결 신고 접수 시 차감됩니다.</small></p>
    <label>해당 수업 회차<select name="date" required><option value="">수업을 선택해 주세요</option>
      ${sessions.map(meeting => `<option value="${escape(meeting.date)}" ${meeting.closed ? 'disabled' : ''} ${draft.date === meeting.date ? 'selected' : ''}>
        ${escape(dateLabel(meeting.date))} · ${escape(meeting.start + '–' + meeting.end)}${meeting.closed ? ' · 휴강: ' + escape(meeting.closedReason) : ''}
      </option>`).join('')}
    </select><small id="report-deadline" role="status"></small><small id="upload-deadline" role="status"></small>
    ${sessions.some(session => !session.closed) ? '' : '<small>현재 신고 가능한 수업 회차가 없습니다.</small>'}</label>
    <label>사유 분류<select name="category" required><option value="">분류를 선택해 주세요</option>
      ${Object.entries(state.boot.types).map(([key, label]) => `<option value="${escape(key)}" ${key === draft.category ? 'selected' : ''} ${key === 'menstrual' && used >= limit ? 'disabled' : ''}>${escape(label)}</option>`).join('')}
    </select></label>
    <label>상세 사유<textarea name="reason" rows="4" required minlength="2" maxlength="1500" placeholder="어떤 사유로 해당 수업에 참여하기 어려운지 적어 주세요.">${escape(draft.reason)}</textarea>
      <small>출결 처리에 필요한 내용만 적고 주민등록번호나 상세 병력은 적지 마세요.</small>
    </label>
    <p class="responsibility">${escape(state.boot.notice)}</p>
    <label class="check"><input name="responsibility" type="checkbox" required ${draft.responsibility ? 'checked' : ''}><span>신청 및 증빙 제출에 관한 본인 책임을 확인했습니다.</span></label>
    <label class="check"><input name="privacy" type="checkbox" required ${draft.privacy ? 'checked' : ''}><span>출결 처리를 위해 신고 사유와 증빙을 교수자에게 제출하고, 학기 종료 후 5년간 보관하는 데 동의합니다.</span></label>
    <button class="primary" type="submit" ${sessions.some(session => !session.closed) ? '' : 'disabled'}>신고 접수</button>
    <p class="hint">신고 1건은 수업 1회차입니다. 접수 후에는 증빙을 제출하고 처리 상태를 확인할 수 있습니다.</p>
  </form>`;
}

function renderReply(reply, title) {
  return reply ? `<div class="case-reply"><h4>${escape(title)}</h4><p>${escape(reply)}</p></div>` : '';
}

function renderDocumentUpload(record, supplemental, deadline) {
  const applicationOnFile = supplemental && record.applicationOnFile;
  return `<form class="upload-box document-upload" data-id="${escape(record.id)}" data-version="${Number(record.version)}">
    <strong>${supplemental ? '보완' : '서류'} 제출기한 · ${stamp(deadline)}</strong>
    <p>PDF는 최대 3개, 합계 10MB까지 제출할 수 있습니다. 파일명은 제출할 때 자동으로 정해집니다.</p>
    <fieldset>
      <label>유고결석신청서 ${applicationOnFile ? '(이미 제출 · 새 신청서를 추가할 경우 선택)' : '(필수)'}
        <input type="file" accept="application/pdf,.pdf" name="application" ${applicationOnFile ? '' : 'required'}>
      </label>
      <label>증빙자료 (선택 · 최대 2개)
        <input type="file" accept="application/pdf,.pdf" name="evidence" multiple>
      </label>
      <button class="primary" type="submit">${supplemental ? '보완서류 제출' : '서류 제출'}</button>
    </fieldset>
    <p class="upload-status" role="status" tabindex="-1"></p>
  </form>`;
}

function renderStudentCase(record) {
  const supplemental = record.state === 'supplement_requested';
  const deadline = supplemental ? record.supplementDeadline : record.deadline;
  const canUpload = (record.state === 'pending' || supplemental) && deadline >= state.boot.serverTime;
  const status = canUpload ? record.state : supplemental ? 'supplement_expired' : record.state === 'pending' ? 'expired' : record.state;
  return `<article class="case-card" id="case-${escape(record.id)}" tabindex="-1">
    <div class="case-top"><div><h3>${escape(record.courseTitle)}</h3><p>${escape(dateLabel(record.date))} · ${escape(record.start + '–' + record.end)}</p></div>${badge(status)}</div>
    <div class="meta"><span>접수 ${escape(record.id.slice(0, 8))}</span><span>신고 ${stamp(record.created)}</span>
      ${record.submitted ? '<span>제출 ' + stamp(record.submitted) + '</span>' : ''}
      ${record.processed ? '<span>처리 ' + stamp(record.processed) + '</span>' : ''}
    </div>
    ${renderReply(record.supplementReason, '교수자 보완요청 사유')}
    ${canUpload ? renderDocumentUpload(record, supplemental, deadline)
      : ['expired', 'supplement_expired'].includes(status)
        ? `<p class="hint">이 사이트의 ${status === 'expired' ? '증빙' : '보완서류'} 접수가 마감됐습니다. 학교 제출기한 이내라면 담당 교수에게 문의해 주세요.</p>`
        : ''}
    ${renderReply(record.reply, status === 'processed' ? '교수자 피드백' : '교수자 답변')}
  </article>`;
}

function renderStudent(course) {
  const mine = `<section class="panel" id="my-absences">
      <div class="section-head"><h2>내 신청 <small>${state.cases.length}건</small></h2><button id="refresh-view" type="button">새로고침</button></div>
      <p class="hint">모든 과목의 신고 내역입니다. 이전 신고의 서류 제출과 결과 확인도 이곳에서 할 수 있습니다.</p>
      <div class="case-list">${state.cases.map(renderStudentCase).join('') || '<p class="empty">접수한 신고가 없습니다.</p>'}</div>
    </section>`;
  if (!course) return renderCoursePicker() + mine;
  return `${heading('유고결석 신고','해당 수업을 선택해 신고한 후 기한 내에 학교 제출용 신청서와 증빙 PDF를 올려 주세요.')}
    <div class="two-col">
      <section class="panel" aria-label="신고 접수">${courseContext(course)}${renderReport()}</section>
      <aside class="panel policy">
        <h2>신고부터 출결 반영까지</h2>
        <ol>
          <li>수업이 끝나기 전에 신고합니다.</li>
          <li>해당 수업일로부터 <strong>7일째 되는 날 23:59까지</strong> 유고결석신청서 PDF를 제출합니다. 증빙 PDF는 필요에 따라 추가합니다.</li>
          <li>보완요청을 받으면 내 신청에서 사유를 확인하고, 기존 제출기한까지 보완서류를 제출합니다.</li>
          <li>교수자가 신고를 확인한 뒤 <strong>반영 완료</strong>, <strong>반려</strong> 또는 <strong>처리 완료</strong> 결과를 등록한 이메일로 안내합니다. 답변이 있으면 내 신청에서도 볼 수 있습니다.</li>
        </ol>
        <p>서류가 미제출 상태이면 신고 접수 또는 보완요청 다음 날부터 제출기한까지 매일 오전 9시(한국 시간)에 이메일로 안내합니다. 사이트 접수 마감 후에도 학교 제출기한 이내라면 담당 교수에게 문의해 주세요.</p>
        <p>상세 사유와 PDF는 교수자만 열람합니다. 필요한 사본은 제출 전에 보관해 주세요.</p>
      </aside>
    </div>
    ${mine}`;
}

function renderSupplementRequest(record, target) {
  const states = ['pending', 'submitted', 'expired', 'supplement_requested', 'supplement_expired'];
  if (!Object.hasOwn(state.boot.states, 'supplement_requested') || !states.includes(record.state)) return '';
  if (record.deadline < state.boot.serverTime) return '<p class="hint">기존 서류 제출기한이 지나 보완요청을 보낼 수 없습니다.</p>';
  return `<details class="supplement-request">
    <summary>${record.state === 'supplement_requested' ? '보완요청 다시 보내기' : '서류 보완요청'}</summary>
    <form class="decision supplement-decision" ${target} data-deadline="${Number(record.deadline)}">
      <label>학생에게 보낼 보완요청 사유
        <textarea name="reason" rows="3" required minlength="2" maxlength="1000" placeholder="예시 · 유고결석신청서 PDF를 추가로 제출해 주세요."></textarea>
      </label>
      <p class="hint">보완서류도 기존 서류 제출기한인 <strong>${stamp(record.deadline)}</strong>까지 제출해야 합니다.</p>
      <button class="primary" type="submit">보완요청 메일 보내기</button>
    </form>
  </details>`;
}

function renderDecision(record) {
  if (record.state === 'answered') {
    return `${renderReply(record.reply, '학생에게 안내한 답변')}
      ${record.note ? `<p class="hint">교수자 전용 메모 · ${escape(record.note)}</p>` : ''}
      <p class="hint">처리 ${stamp(record.processed)}</p>`;
  }
  const canReflect = record.files.length > 0 && ['submitted', 'rejected'].includes(record.state);
  const canAnswer = Object.hasOwn(state.boot.states, 'answered') && ['pending', 'expired', 'supplement_requested', 'supplement_expired'].includes(record.state);
  if (record.state === 'rejected' && !canReflect) {
    return `<p class="hint">교수자 전용 반려 사유 · ${escape(record.note)}</p><p class="hint">처리 ${stamp(record.processed)}</p>`;
  }
  const target = `data-id="${escape(record.id)}" data-version="${Number(record.version)}"`;
  return `${renderSupplementRequest(record, target)}${canAnswer ? `<form class="decision reply-decision" ${target}>
    <label>학생에게 보낼 답변 (선택)
      <textarea name="reply" rows="3" maxlength="1000"></textarea>
      <small>답변은 학생의 이메일과 내 신청에 표시됩니다. 처리 완료 이후에는 증빙을 제출할 수 없습니다.</small>
    </label>
    <button class="primary" type="submit">처리 완료</button>
  </form>` : ''}
  ${record.state === 'processed' ? renderReply(record.reply, '학생에게 보낸 피드백') : ''}
  <form class="decision" ${target} data-state="${escape(record.state)}">
    <label>교수자 전용 메모
      <textarea name="note" rows="2" maxlength="1000" placeholder="반려하거나 처리 결과를 정정할 때는 사유를 입력해 주세요.">${escape(record.note)}</textarea>
      <small>교수자만 열람합니다.</small>
    </label>
    ${canReflect ? `<label>학생에게 보낼 피드백 (선택)
      <textarea name="reply" rows="3" maxlength="1000" placeholder="출결 반영과 함께 학생에게 전할 내용을 적어 주세요."></textarea>
      <small>출결 반영 완료 메일에 포함되며, 학생의 내 신청에도 표시됩니다.</small>
    </label>` : ''}
    <div class="actions">
      ${canReflect ? '<button class="primary" type="submit" value="processed">출결 반영 완료</button>' : ''}
      ${record.state === 'processed' ? '<button type="submit" value="submitted">검토 대기로 되돌리기</button>' : ''}
      ${record.state !== 'rejected' ? '<button class="danger" type="submit" value="rejected">반려</button>' : ''}
    </div>
    ${record.processed ? `<p class="hint">처리 ${stamp(record.processed)}</p>` : ''}
  </form>`;
}

function renderAdminCase(record) {
  return `<article class="case-card">
    <div class="case-top">
      <div><h3>${escape(record.student.name)} · ${escape(record.student.studentNumber)}</h3><p>${escape(record.courseTitle)} · ${escape(dateLabel(record.lecture_date))} · ${escape(record.lecture_start + '–' + record.lecture_end)}</p></div>
      ${badge(record.state)}
    </div>
    <p class="meta">${escape(record.student.department)} · ${escape(record.email)} · 접수 ${escape(record.id.slice(0, 8))}</p>
    <div class="case-details">
      <div><h4>상세 사유 · ${escape(state.boot.types[record.category])}</h4><p class="reason">${escape(record.reason)}</p></div>
      <div><h4>제출 서류</h4>
        ${record.files.map(file => `<button class="file-button" type="button" data-download="${escape(file.id)}">
          <span><strong>${file.kind === 'application' ? '유고결석신청서' : file.kind === 'evidence' ? '증빙자료' : '기존 첨부'}</strong><br>${escape(file.name)}</span><small>${Math.ceil(file.bytes / 1024)} KB · ${state.boot.driveViewer ? 'Drive에서 열기' : '다운로드'}${file.submittedAt ? '<br>' + stamp(file.submittedAt) : ''}</small>
        </button>`).join('') || '<p class="empty">제출된 PDF가 없습니다.</p>'}
        <p class="hint">신고 ${stamp(record.created)}<br>제출 ${stamp(record.submitted)}<br>제출기한 ${stamp(record.deadline)}</p>
      </div>
    </div>
    ${renderReply(record.supplement_reason, '학생에게 보낸 보완요청 사유')}
    ${record.supplement_deadline ? `<p class="hint">보완서류 제출기한 · ${stamp(record.deadline)}</p>` : ''}
    ${renderDecision(record)}
    <details><summary>보존기한</summary><p class="hint">삭제 예정 ${stamp(record.retention)}</p></details>
  </article>`;
}

function renderDashboard() {
  // Use the same cutoff as the professor report, even before the next maintenance tick.
  const cases = state.dashboard.cases.filter(record => record.course_id === state.selectedCourse).map(record => {
    if (record.deadline >= state.boot.serverTime) return record;
    if (record.state === 'pending') return { ...record, state: 'expired' };
    if (record.state === 'supplement_requested') return { ...record, state: 'supplement_expired' };
    return record;
  });
  const actionable = cases.filter(record => ['submitted','expired','supplement_expired'].includes(record.state));
  const visible = state.filter === 'actionable' ? actionable :
    cases.filter(record => state.filter === 'all' || record.state === state.filter);
  const statusCounts = new Map();
  for (const { state: key } of cases) statusCounts.set(key, (statusCounts.get(key) ?? 0) + 1);
  const filters = [
    ['actionable', '처리 필요 (' + actionable.length + ')'],
    ...Object.entries(state.boot.states).map(([key, label]) => [key, label + ' (' + (statusCounts.get(key) ?? 0) + ')']),
    ['all', '전체 상태 (' + cases.length + ')'],
  ];
  return `${heading('유고결석 처리','처리 필요 목록에는 검토 대기 건과 증빙·보완 제출기한이 지난 미처리 건이 표시됩니다.')}
    <section class="panel">
      <div class="section-head"><h2 id="absence-case-list-title" tabindex="-1">신청 내역 <small>${visible.length}건 / 전체 ${cases.length}건</small></h2><button type="button" id="refresh-view">새로고침</button></div>
      <div class="field-grid"><label>과목<select id="course-select">${courseOptions()}</select></label>
      <label>처리 상태<select id="case-filter">${filters.map(([key, label]) => `<option value="${escape(key)}" ${state.filter === key ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select></label></div>
      <div class="case-list">${visible.map(renderAdminCase).join('') || '<p class="empty">선택한 과목과 상태에 해당하는 신고가 없습니다.</p>'}</div>
    </section>
    <details class="panel" id="absence-report-guide"><summary>교수자 메일 발송 기준</summary>
      <p>월요일과 금요일 정오(한국 시간)에 처리할 건이 있으면 보냅니다.</p>
      <p>모든 과목의 검토 대기 건과 증빙·보완 기한이 지난 미처리 건을 과목별로 정리합니다. 처리할 건이 없으면 발송하지 않습니다.</p>
    </details>`;
}

function renderRegisteredStudent(student) {
  return `<article class="case-card">
    <div class="case-top"><h3>${escape(student.name)} · ${escape(student.studentNumber)}</h3>
      <span class="state ${student.retired ? 'expired' : 'processed'}">${student.retired ? '이용 중지' : '이용 중'}</span>
    </div>
    <p class="meta">${escape(student.department)} · ${escape(student.email)}</p>
    <details><summary>기본정보 정정</summary>
      <form class="correct-profile" data-id="${escape(student.id)}">
        <div class="field-grid">
          <label>이름<input name="name" value="${escape(student.name)}" required minlength="2" maxlength="60"></label>
          <label>학과<input name="department" value="${escape(student.department)}" required maxlength="100"></label>
          <label>학번<input name="studentNumber" value="${escape(student.studentNumber)}" required pattern="[0-9]{4,20}" inputmode="numeric" maxlength="20"></label>
          <label>정정 사유<input name="reason" required minlength="2" maxlength="300"></label>
        </div>
        <button type="submit">변경 저장</button>
      </form>
    </details>
    ${student.retired ? '' : `<div class="actions"><button class="danger" type="button" data-retire="${escape(student.id)}">계정 이용 중지</button></div>`}
  </article>`;
}

function renderLecture() {
  const lecture = state.lecture?.config;
  if (!lecture) return '<p class="empty">강의 정보를 확인할 과목을 선택해 주세요.</p>';
  const { startDate, endDate, weekly } = lecture;
  const enabled = weekly.filter(day => day.enabled);
  const link = coursePath('/?settings=course', state.selectedCourse);
  const course = state.boot.courses.find(item => item.id === state.selectedCourse);
  return `<dl class="lecture-summary">
    <div><dt>강의 기간</dt><dd>${enabled.length ? escape(startDate + ' ~ ' + endDate) : '등록 전'}</dd></div>
    <div><dt>강의 시간</dt><dd>${enabled.map(({day,start,end})=>escape(weekdays[day]+'요일 '+start+'~'+end)).join('<br>') || '등록 전'}</dd></div>
    <div><dt>휴강일</dt><dd>${state.lecture.exceptions.map(({date,reason})=>escape(date+' · '+reason)).join('<br>') || '없음'}</dd></div>
    ${course?.visibleThrough?`<div><dt>학생 공개 기한</dt><dd>${escape(course.visibleThrough)}까지</dd></div>`:''}
    </dl><a class="button" href="${escape(link)}">개설 교과목 설정</a>`;
}

function renderSettings() {
  return `${heading('학생·강의 관리','과목을 고르고 학생 정보와 강의 일정을 확인하세요.')}
    <section class="panel"><h2 id="lecture-schedule" tabindex="-1">강의 일정</h2>
      <p class="hint">유고결석 신고는 해당 수업의 종료 시각부터 마감됩니다.</p>
      <label>과목<select id="course-select">${courseOptions()}</select></label>${renderLecture()}
    </section>
    <div id="student-roster">${renderRoster()}</div>`;
}

function renderRoster() {
  const { students, rejoins } = state.roster;
  const course = state.boot.courses.find(item => item.id === state.selectedCourse);
  const showUnassigned = state.showUnassigned || !course;
  const scope = showUnassigned ? '과목 이력 없음' : course.title;
  return `<section class="panel">
      <div class="section-head">
        <h2>학생정보 <small>${students.length}명</small></h2>
        ${course ? `<button type="button" id="unassigned-students" class="${showUnassigned ? 'primary' : ''}" aria-pressed="${showUnassigned}">과목 이력 없음</button>` : ''}
      </div>
      <p class="hint"><strong>${escape(scope)}</strong> · ${showUnassigned
        ? '등록 또는 이용 이력으로 연결된 과목이 없는 학생입니다.'
        : '이 과목에서 기본정보를 등록했거나 상담 예약 또는 유고결석 신고 이력이 있는 학생입니다.'}</p>
      <div class="case-list">${students.map(renderRegisteredStudent).join('') || '<p class="empty">이 목록에 표시할 학생이 없습니다.</p>'}</div>
    </section>
    <section class="panel"><h2>새 Google 계정 재가입 승인</h2>
      <p class="hint"><strong>${escape(scope)}</strong> · 새 계정을 승인하기 전에 기존 학번과 동일한 학생인지 확인해 주세요.</p>
      <div class="case-list">${rejoins.map(row => `<article class="case-card">
        <h3>${escape(row.name)} · ${escape(row.student_number)}</h3><p class="meta">${escape(row.email)}</p>
        <div class="actions"><button type="button" data-approve="${escape(row.login_id)}">동일 학생 확인 · 가입 승인</button></div>
      </article>`).join('') || '<p class="empty">승인 대기 요청이 없습니다.</p>'}</div>
    </section>`;
}

async function toggleRosterScope(button) {
  const version = refreshVersion;
  const showUnassigned = !state.showUnassigned;
  button.disabled = true;
  state.busy = true;
  notice('');
  try {
    const roster = await api('/admin/students?courseId=' + (showUnassigned ? 'unassigned' : state.selectedCourse));
    if (version !== refreshVersion) return;
    state.roster = roster;
    state.showUnassigned = showUnassigned;
    $('#student-roster').innerHTML = renderRoster();
    $('#unassigned-students')?.focus();
  } catch (error) {
    if (version !== refreshVersion) return;
    if (error.status === 401) renderFailure(error);
    notice(error.message, true);
  } finally {
    button.disabled = false;
    state.busy = false;
  }
}

const decisionResult = $('#decision-result');
const acknowledgeDecision = $('#acknowledge-decision');

// Keep the other cases inert until the professor acknowledges this specific result.
decisionResult.addEventListener('cancel', event => event.preventDefault());
acknowledgeDecision.addEventListener('click', async () => {
  acknowledgeDecision.disabled = true;
  state.busy = true;
  state.filter = 'actionable';
  let failed = false;
  try {
    await refresh();
  } catch (error) {
    failed = true;
    renderFailure(error);
  } finally {
    decisionResult.close();
    state.busy = false;
    acknowledgeDecision.disabled = false;
    $('#decision-result-detail').textContent = '';
  }
  if (failed) return notice('처리 결과는 저장됐습니다. 목록을 다시 불러와 주세요.', true);
  const title = $('#absence-case-list-title');
  title?.focus({ preventScroll: true });
  title?.scrollIntoView({ block: 'start' });
});

function decisionContext(record) {
  return [
    record.student.name + ' · ' + record.student.studentNumber,
    record.courseTitle + ' · ' + dateLabel(record.lecture_date) + ' ' + record.lecture_start + '–' + record.lecture_end
  ].join('\n');
}

async function recordDecision(form, button, prompt, resultTitle, input) {
  if (state.busy || decisionResult.open) return;
  const version = refreshVersion;
  const record = state.dashboard?.cases.find(item => item.id === form.dataset.id);
  if (!record) {
    notice('신고 내역을 새로 불러온 후 다시 시도해 주세요.', true);
    return;
  }
  if (!confirm(decisionContext(record) + '\n\n' + prompt)) return;
  state.busy = true;
  button.disabled = true;
  notice('');
  try {
    const saved = await api('/admin/absences/' + idPath(record.id), { ...input, version: Number(form.dataset.version) });
    if (version !== refreshVersion) return;
    const title = $('#decision-result-title');
    title.textContent = resultTitle;
    $('#decision-result-detail').textContent = decisionContext(saved);
    decisionResult.showModal();
    title.focus();
  } catch (error) {
    if (version !== refreshVersion) return;
    if (error.status === 401) renderFailure(error);
    notice(error.message, true);
  } finally {
    state.busy = false;
    button.disabled = false;
  }
}

async function run(control, action, success = '', afterRefresh) {
  if (state.busy) return;
  const version = refreshVersion;
  state.busy = true;
  if (control) control.disabled = true;
  notice('');
  try {
    await action();
    if (version !== refreshVersion) return;
    try {
      if (!await refresh()) return;
    } catch (error) {
      renderFailure(error);
      if (success) notice(success + ' 화면을 다시 불러와 현재 상태를 확인해 주세요.');
      return;
    }
    if (success) notice(success);
    afterRefresh?.();
  } catch (error) {
    if (version !== refreshVersion) return;
    if (error.status === 401) renderFailure(error);
    notice(error.message, true);
  } finally {
    if (control) control.disabled = false;
    state.busy = false;
  }
}

function toBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return btoa(binary);
}

async function upload(form, button) {
  const status = form.querySelector('.upload-status');
  const showError = message => {
    status.textContent = message;
    status.focus();
  };
  const files = ['application', 'evidence'].flatMap(kind =>
    Array.from(form.elements[kind].files, file => ({file,kind}))
  );
  if (!files.length) return showError('제출할 PDF를 선택해 주세요.');
  if (form.elements.evidence.files.length > 2 || files.reduce((total, item) => total + item.file.size, 0) > 10 * 1024 * 1024) {
    return showError('신청서 1개와 증빙자료 최대 2개를 합계 10MB 이내로 선택해 주세요.');
  }
  if (files.some(({ file }) => file.size < 50 || (file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)))) {
    return showError('내용이 있는 PDF 파일을 제출해 주세요.');
  }

  const id = form.dataset.id;
  const path = '/absences/' + idPath(id) + '/documents/';
  saveDraft();
  await run(button, async () => {
    const fields = form.querySelector('fieldset');
    fields.disabled = true;
    status.textContent = '서류를 제출하고 있습니다. 완료될 때까지 이 화면을 열어 두세요.';
    let uploadId;
    try {
      const upload = await api(path + 'start', {
        version: Number(form.dataset.version),
        files: files.map(({ file, kind }) => ({
          name: kind === 'application' ? '유고결석신청서.pdf' : '증빙자료.pdf',
          kind, bytes: file.size,
        }))
      });
      ({ uploadId } = upload);
      for (const [fileIndex, { file }] of files.entries()) {
        if (upload.uploadUrls) {
          const url = new URL(upload.uploadUrls[fileIndex]);
          if (url.origin !== 'https://www.googleapis.com' || url.pathname !== '/upload/drive/v3/files' ||
              url.username || url.password || url.hash || !url.searchParams.get('upload_id')) {
            throw new Error('Drive 주소를 확인할 수 없습니다. 다시 시도해 주세요.');
          }
          const sent = await fetch(url, {
            method: 'PUT', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
            headers: { 'Content-Type': 'application/pdf' }, body: file
          }).catch(() => null);
          if (!sent?.ok) throw new Error('Drive 전송을 완료하지 못했습니다. 다시 시도해 주세요.');
          continue;
        }
        for (let offset = 0; offset < file.size; offset += chunkSize) {
          const bytes = new Uint8Array(await file.slice(offset, offset + chunkSize).arrayBuffer());
          const part = await api(path + 'chunk', { uploadId, fileIndex, offset, base64: toBase64(bytes) });
          if (part.received !== offset + bytes.length) throw new Error('PDF 일부가 저장되지 않았습니다. 파일을 다시 선택해 주세요.');
        }
      }
      await api(path + 'finish', { uploadId });
    } catch (error) {
      if (uploadId) await api(path + 'abort', { uploadId }).catch(() => {});
      status.textContent = error.message;
      throw error;
    } finally {
      fields.disabled = false;
    }
  }, 'PDF를 제출했습니다. 내 신청에서 처리 상태를 확인할 수 있습니다.', () => $('#case-' + CSS.escape(id))?.focus());
}

async function download(button) {
  if (state.busy) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const viewer = state.boot.driveViewer ? window.open('about:blank', '_blank') : null;
  if (viewer) viewer.opener = null;
  try {
    const filePath = '/admin/files/' + idPath(button.dataset.download);
    if (state.boot.driveViewer) {
      const file = await api(filePath + '?view=drive');
      const url = new URL(file.url);
      if (url.origin !== 'https://drive.google.com' || url.username || url.password ||
          !filePathPattern.test(url.pathname) || url.search || url.hash) throw new Error('Drive 열람 주소를 확인할 수 없습니다.');
      if (viewer) viewer.location.replace(url);
      else location.assign(url);
      return;
    }
    const path = filePath + '?offset=';
    const parts = [];
    let offset = 0;
    let total;
    let name;
    do {
      const file = await api(path + offset);
      total ??= file.bytes;
      name ??= file.name;
      const bytes = Uint8Array.from(atob(file.base64), character => character.charCodeAt(0));
      if (!bytes.length || file.bytes !== total || file.offset !== offset || offset + bytes.length > total ||
          !Number.isSafeInteger(total) || total > 10 * 1024 * 1024) {
        throw new Error('PDF를 끝까지 내려받지 못했습니다. 다시 시도해 주세요.');
      }
      parts.push(bytes);
      offset += bytes.length;
    } while (offset < total);
    const href = URL.createObjectURL(new Blob(parts, { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
  } catch (error) {
    viewer?.close();
    if (error.status === 401) renderFailure(error);
    notice(error.message, true);
  } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

function saveDraft() {
  const form = $('#report-form');
  if (!form) return;
  state.draft = Object.fromEntries(new FormData(form));
}

document.addEventListener('change', event => {
  const field = event.target;
  if (field.matches('#report-form [name=date]')) updateDeadlines();
  if (state.busy) {
    if (field.id === 'course-select') field.value = state.selectedCourse;
    if (field.id === 'case-filter') field.value = state.filter;
    return;
  }
  if (field.id === 'course-select') {
    state.showUnassigned = false;
    state.selectedCourse = Number(field.value);
    run(field, async () => {}, '', () => {
      const url = new URL(location.href);
      url.searchParams.set('course', state.selectedCourse);
      history.replaceState(history.state, '', url);
    });
  }
  if (field.id === 'case-filter') {
    state.filter = field.value;
    render();
    $('#case-filter')?.focus();
  }
});

document.addEventListener('click', async event => {
  if (event.target.closest('[data-change-course]')) {
    if (state.busy) {
      event.preventDefault();
      return;
    }
    const form = $('#report-form');
    if (form?.elements.reason.value.trim() && !confirm('과목을 바꾸면 작성 중인 내용이 지워집니다. 과목을 변경할까요?')) {
      event.preventDefault();
    }
    return;
  }
  const button = event.target.closest('button');
  if (!button || state.busy) return;
  if (button.id === 'logout') {
    button.disabled = true;
    try {
      await request('/api/auth/logout', {});
      refreshVersion++;
      state.boot = null;
      state.draft = null;
      root.replaceChildren();
      location.replace('/');
    } catch (error) {
      notice(error.message, true);
      button.disabled = false;
    }
  }
  if (button.id === 'refresh-view') {
    saveDraft();
    return run(button, async () => {}, '현재 상태를 확인했습니다.');
  }
  if (button.id === 'unassigned-students') return toggleRosterScope(button);
  if (button.dataset.download) return download(button);
  if (button.dataset.retire && confirm('계정 이용을 중지할까요? 이 학생이 같은 계정으로 사용하는 모든 과목에 적용됩니다. 기존 신고와 사용 횟수는 보관됩니다.')) {
    return run(button, () => api('/admin/student', { id: button.dataset.retire, action: 'retire' }), '계정 이용을 중지했습니다.');
  }
  if (button.dataset.approve && confirm('기존 학번과 동일한 학생인지 확인하셨나요? 새 Google 계정에서 같은 학사기록을 사용하게 됩니다.')) {
    return run(button, () => api('/admin/rejoin', { loginId: button.dataset.approve }), '재가입을 승인했습니다.');
  }
});

document.addEventListener('submit', event => {
  const form = event.target;
  event.preventDefault();
  if (state.busy) return;
  const button = event.submitter;
  if (form.classList.contains('document-upload')) return upload(form, button);
  const values = Object.fromEntries(new FormData(form));
  if (form.id === 'report-form') {
    if (!confirm('이 수업 회차의 유고결석을 신고할까요? 접수 후 학생이 신고 내용을 수정하거나 취소할 수 없습니다.')) return;
    return run(button, async () => {
      await api('/absences', {
        ...values, courseId: state.selectedCourse, responsibility: true, privacy: true,
        noticeVersion: state.boot.noticeVersion
      });
      state.draft = null;
    }, '신고를 접수했습니다. 내 신청에서 신청서 PDF를 제출해 주세요.', () => $('#my-absences')?.scrollIntoView());
  }
  if (form.classList.contains('supplement-decision')) {
    const reason = values.reason.trim();
    if (reason.length < 2) {
      notice('학생에게 보낼 보완요청 사유를 입력해 주세요.', true);
      form.elements.reason.focus();
      return;
    }
    const prompt = `학생에게 보완요청 메일을 보낼까요? 입력한 사유와 기존 서류 제출기한(${stamp(Number(form.dataset.deadline))})을 안내합니다.`;
    return recordDecision(form, button, prompt, '보완요청을 저장했습니다.', { state: 'supplement_requested', reason });
  }
  if (form.classList.contains('reply-decision')) {
    const reply = values.reply.trim();
    const prompt = reply
      ? '처리 완료로 기록하고 증빙 제출을 마감할까요? 입력한 답변을 학생에게 이메일로 보내고 내 신청에도 표시합니다.'
      : '처리 완료로 기록하고 증빙 제출을 마감할까요? 학생에게 처리 완료 상태를 이메일로 안내합니다.';
    return recordDecision(form, button, prompt, '답변 처리를 저장했습니다.', { state: 'answered', reply });
  }
  if (form.classList.contains('decision')) {
    const status = button?.value;
    if (!status) return;
    const note = values.note.trim();
    const reply = status === 'processed' ? (values.reply ?? '').trim() : '';
    if ((status !== 'processed' || form.dataset.state !== 'submitted') && note.length < 2) {
      notice('반려 또는 정정 사유를 입력해 주세요.', true);
      form.elements.note.focus();
      return;
    }
    const prompt = status === 'processed'
      ? `공식 출결시스템에 반영하셨나요? 학생에게 반영 완료 메일을 보냅니다.${reply ? ' 입력한 피드백도 함께 전달합니다.' : ''}`
      : status === 'rejected' ? '이 신고를 반려하고 학생에게 결과 메일을 보낼까요?' : '처리 상태를 검토 대기로 되돌릴까요?';
    const resultTitle = {
      submitted: '검토 대기로 변경했습니다.',
      rejected: '반려 처리를 저장했습니다.',
      processed: '출결 반영 완료를 저장했습니다.'
    }[status];
    return recordDecision(form, button, prompt, resultTitle, { state: status, note, ...(status === 'processed' ? { reply } : {}) });
  }
  if (form.classList.contains('correct-profile')) {
    return run(button, () => api('/admin/student', { ...values, id: form.dataset.id, action: 'correct' }), '기본정보 정정을 기록했습니다.');
  }
});

// Check for a login change without replacing the same student's selected PDFs.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && state.boot?.user) {
    api('/bootstrap').then(boot => {
      if (boot.user && !boot.user.admin && (!boot.user.profile || boot.user.profile.retired || boot.pendingRejoin)) {
        location.replace(coursePath(signInPath, state.selectedCourse));
      }
    }).catch(error => notice(error.message, true));
  }
});

window.addEventListener('pagehide', () => {
  refreshVersion++;
  decisionResult.close();
  $('#decision-result-detail').textContent = '';
  if (state.boot?.user) {
    state.boot = null;
    state.dashboard = null;
    state.roster = null;
    state.lecture = null;
    state.showUnassigned = false;
    state.cases = [];
    state.draft = null;
    root.replaceChildren();
    $('#account').replaceChildren();
    notice('');
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted) refresh().catch(renderFailure);
});

await refresh().then(() => {
  if (location.hash !== '#lecture-schedule') return;
  const heading = $('#lecture-schedule');
  heading?.focus({ preventScroll: true });
  heading?.scrollIntoView({ block: 'start' });
}).catch(renderFailure);
