const preferenceKey = admin => 'officehours:last-course:' + (admin ? 'instructor' : 'student');
const validId = id => Number.isSafeInteger(id) && id > 0;

export function coursePath(path, id) {
  if (!validId(id)) return path;
  return path + (path.includes('?') ? '&' : '?') + 'course=' + id;
}

export function instructorNavigation(courseId) {
  return [
    ['booking', '오피스아워 관리', coursePath('/', courseId) + '#admin'],
    ['absence', '유고결석 처리', coursePath('/absence.html', courseId)],
    ['students', '학생·강의 관리', coursePath('/absence.html?section=settings', courseId)],
  ];
}

// Both student pages share a login cookie, but each tab keeps its own forms.
// Never attach a new session to the previous account's drafts or open dialogs.
export function resetOnAccountChange(previous, next) {
  if (!previous?.user || (previous.csrf === next.csrf &&
      previous.user.email === next.user?.email && previous.user.admin === next.user?.admin)) return;
  document.body.hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const form of document.forms) form.reset();
  location.reload();
  throw new Error('로그인 상태가 바뀌어 화면을 다시 불러옵니다.');
}

export function readLastCourse(admin) {
  try {
    const id = Number(localStorage.getItem(preferenceKey(admin)));
    return validId(id) ? id : null;
  } catch {
    return null;
  }
}

export function saveLastCourse(id, admin) {
  if (!validId(id)) return;
  try { localStorage.setItem(preferenceKey(admin), String(id)); }
  catch { /* The page still works when browser storage is unavailable. */ }
}

export function applyCourseTheme(id) {
  const root = document.documentElement;
  if (!validId(id)) {
    delete root.dataset.courseTheme;
    root.style.removeProperty('--course-hue');
    return;
  }
  // Widely spaced hues keep consecutive course IDs visually distinct.
  const hue = (213 + ((id - 1) % 360) * 137) % 360;
  root.dataset.courseTheme = String(id);
  root.style.setProperty('--course-hue', String(hue));
}
