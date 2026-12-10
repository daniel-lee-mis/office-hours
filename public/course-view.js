const preferenceKey = admin => 'officehours:last-course:' + (admin ? 'instructor' : 'student');
const validId = id => Number.isSafeInteger(id) && id > 0;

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
