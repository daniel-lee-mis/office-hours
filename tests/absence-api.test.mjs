import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { AbsenceDomain, PRODUCTION_NOTICE_VERSION } from '../src/absence-domain.mjs';
import { AbsenceWorker } from '../src/absence-runtime.mjs';
import { DirectEvidenceUploads } from '../src/absence-drive-uploads.mjs';
import { DirectDriveEvidence } from '../src/absence-drive-direct.mjs';
import { loadConfig } from '../src/config.mjs';
import { Store } from '../src/database.mjs';
import { createApp } from '../src/server.mjs';
import { testPDF } from '../prototype/domain.mjs';

const prefix = '/api/absence';
const chunkSize = 512 * 1024;
const date = '2026-11-26';

async function fixture(t, enabled = true, direct = null) {
  let now = Date.parse(date + 'T11:59:00+09:00');
  const store = new Store(':memory:', { clock: () => now });
  const evidence = new Map();
  const files = {
    async put(bytes) {
      const id = randomUUID();
      evidence.set(id, bytes);
      return id;
    },
    async get(id) { return evidence.get(id); },
    async remove(id) { evidence.delete(id); },
    ...(direct ? { viewer: (key, name) => direct.drive.viewer(key.replace(/^drive-direct:/, ''), name) } : {}),
  };
  const config = loadConfig({
    APP_ORIGIN: 'http://127.0.0.1',
    GOOGLE_CLIENT_ID: 'fake-google-client',
    ADMIN_EMAILS: 'professor@example.test',
    ABSENCE_ENABLED: String(enabled),
  });
  const absence = enabled ? new AbsenceDomain(store, { files, production: true }) : null;
  const directUploads = direct && new DirectEvidenceUploads(store, absence, direct.drive, direct.scan);
  const verifyIdentity = async value => JSON.parse(value);
  let server, url;
  async function start(absenceEnabled) {
    ({ server } = createApp({ ...config, absenceEnabled, absenceDirectDrive: direct?.drive.settings }, { store, absence, verifyIdentity, directUploads }));
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    url = 'http://127.0.0.1:' + server.address().port;
  }
  async function stop() {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
  await start(enabled);
  t.after(async () => {
    await stop();
    store.close();
  });
  const client = () => ({
    cookie: '', csrf: '', nonce: '',
    async call(route, body, headers = {}) {
      const response = await fetch(url + route, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Cookie: this.cookie,
          ...(body === undefined ? {} : { Origin: config.origin, 'Content-Type': 'application/json', 'X-CSRF-Token': this.csrf }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const cookie = response.headers.get('set-cookie');
      if (cookie) this.cookie = cookie.split(';')[0];
      const data = await response.json();
      if (data.csrf) this.csrf = data.csrf;
      if (data.nonce) this.nonce = data.nonce;
      return { status: response.status, data, headers: response.headers };
    },
    async login(sub, email, claims = {}) {
      await this.call('/api/bootstrap');
      const result = await this.call('/api/auth/google', {
        credential: JSON.stringify({ sub, email, email_verified: true, nonce: this.nonce, ...claims }),
      });
      if (result.status === 200) await this.call('/api/bootstrap');
      return result;
    },
  });
  return {
    client, store, absence, evidence, directUploads,
    setTime(value) { now = value; },
    async disable() {
      await stop();
      await start(false);
    },
  };
}

async function onboard(client, sub, number, courseId) {
  assert.equal((await client.login(sub, sub + '@example.test')).status, 200);
  assert.equal((await client.call(prefix + '/onboard', {
    studentNumber: number, name: '가상 학생', department: '가상 학과', agreement: true, courseId,
  })).status, 200);
}

async function openLecture(instructor) {
  assert.equal((await instructor.login('professor', 'professor@example.test')).status, 200);
  const endpoint = prefix + '/admin/lecture';
  const { config } = (await instructor.call(endpoint + '?courseId=1')).data;
  assert.equal(config.weekly.some(day => day.enabled), false);
  config.weekly[4] = { day: 4, enabled: true, start: '09:00', end: '12:00' };
  assert.equal((await instructor.call(endpoint, config)).status, 200);
}

async function report(client) {
  const response = await client.call(prefix + '/absences', {
    courseId: 1, date, category: 'other', reason: '검증용 비공개 사유',
    responsibility: true, privacy: true, noticeVersion: PRODUCTION_NOTICE_VERSION,
  });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  return response.data.case;
}

test('unified course settings save lecture, holidays and office hours together and use the lecture end for intake', async t => {
  const { client, store, absence, setTime } = await fixture(t);
  const student = client(), instructor = client();
  await onboard(student, 'course-settings-student', '2026777777');
  assert.equal((await instructor.login('professor', 'professor@example.test')).status, 200);
  const endpoint = '/api/admin/courses';
  assert.equal((await student.call(endpoint)).status, 403);
  const saved = await instructor.call(endpoint);
  const lecture = { ...absence.lectureConfig(1), startDate:'2026-11-01',endDate:'2026-12-13',
    weekly:Array.from({length:7},(_,day)=>({day,enabled:day===4,start:'09:00',end:'11:50'})) };
  const course = { title:'가상 통합 교과목', year:2026, term:'fall', active:true, poolId:0, lecture,
    lectureExceptions:[{date:'2026-12-03',reason:'가상 행사'}], officeHours:{weekly:saved.data.pools[0].officeHours.weekly,location:'가상 상담 장소'} };
  const created = await instructor.call(endpoint, course);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const first=created.data.course;
  assert.equal(first.lecture.version,1);
  assert.equal(first.officeHours.location,'가상 상담 장소');
  assert.deepEqual(first.lectureExceptions,course.lectureExceptions);
  assert.equal((await instructor.call(endpoint)).data.courses.find(c=>c.id===first.id).lecture.version,1);
  const {weekly,location,version}=first.officeHours;
  const edit={...course,id:first.id,version:first.version,poolId:first.pool_id,lecture:first.lecture,officeHours:{weekly,location,version}};
  const rename = await instructor.call(endpoint,{...edit,title:'이름만 바꾼 과목'});
  assert.equal(rename.status,200,JSON.stringify(rename.data));
  assert.equal(rename.data.course.lecture.version,1,'rename bumped lecture version');
  assert.equal(rename.data.course.officeHours.version,first.officeHours.version,'rename bumped office-hour version');
  const stale=await instructor.call(endpoint,{...edit,version:rename.data.course.version,lecture:{...first.lecture,version:0},lectureExceptions:[]});
  assert.equal(stale.data.error.code,'STALE');
  assert.equal(store.course(first.id).title,'이름만 바꾼 과목');
  assert.deepEqual(absence.lectureExceptions(first.id).map(row=>({...row})),course.lectureExceptions);
  const invalid = await instructor.call(endpoint,{...edit,version:rename.data.course.version,title:'저장되면 안 되는 이름',
    lecture:{...first.lecture,endDate:'2026-12-05'},officeHours:{...edit.officeHours,location:'x'.repeat(301)}});
  assert.equal(invalid.data.error.code,'INVALID_LOCATION');
  assert.equal(absence.lectureConfig(first.id).endDate,'2026-12-13');
  assert.equal(absence.lectureConfig(first.id).version,1);
  assert.equal(store.course(first.id).title,'이름만 바꾼 과목');
  const originalCount=store.courses(true).length, originalPools=store.pools().length;
  const brokenCreate=await instructor.call(endpoint,{...course,lecture:{...lecture,endDate:'2027-01-01'}});
  assert.equal(brokenCreate.data.error.code,'LECTURE_DATES');
  assert.equal(store.courses(true).length,originalCount);
  assert.equal(store.pools().length,originalPools);
  const changeHoliday=await instructor.call(prefix+'/admin/lecture-exception',{courseId:first.id,date:'2026-12-03',closed:true,reason:'사유 변경'});
  assert.equal(changeHoliday.status,200);
  const staleHoliday=await instructor.call(endpoint,{...edit,version:rename.data.course.version,lectureExceptions:[]});
  assert.equal(staleHoliday.data.error.code,'STALE');
  assert.equal(absence.lectureExceptions(first.id)[0].reason,'사유 변경');
  const booking = await student.call('/api/bookings',{
    courseId:first.id,date:'2026-12-10',studentId:'2026777777',name:'가상 학생',department:'가상 학과',
    contactPhone:'010-0000-0000',topic:'수업 관련',question:'범위 확인',agreement:true,
  },{'Idempotency-Key':randomUUID()});
  assert.equal(booking.status,201,JSON.stringify(booking.data));
  assert.equal((await student.call('/api/admin/overview?courseId='+first.id)).status,403);
  const overview=await instructor.call('/api/admin/overview?courseId='+first.id);
  assert.equal(overview.status,200);
  assert.deepEqual(overview.data.bookings.map(row=>row.id),[booking.data.booking.id]);
  assert.deepEqual((await instructor.call('/api/admin/overview?courseId=1')).data.bookings,[]);
  const courseSettings=(await instructor.call(endpoint)).data.courses.find(c=>c.id===first.id);
  const shortened=await instructor.call(endpoint,{...edit,version:courseSettings.version,lecture:{...courseSettings.lecture,endDate:'2026-12-06'},
    lectureExceptions:courseSettings.lectureExceptions});
  assert.equal(shortened.data.error.code,'COURSE_BOOKINGS');
  assert.equal(absence.lectureConfig(first.id).endDate,'2026-12-13');
  assert.equal(store.booking(booking.data.booking.id).state,'active');
  setTime(Date.parse(date+'T11:49:59+09:00'));
  const sessions=await student.call(prefix+'/sessions?courseId='+first.id);
  assert.equal(sessions.status,200);
  assert.equal(sessions.data.sessions.find(session=>session.date===date).lastReportMinute,'11:49');
  assert.equal(sessions.data.sessions.find(session=>session.date==='2026-12-03').closed,true);
  setTime(Date.parse(date+'T11:50:00+09:00'));
  const rejected=await student.call(prefix+'/absences',{courseId:first.id,date,category:'other',
    reason:'검증용 사유',privacy:true,responsibility:true,noticeVersion:PRODUCTION_NOTICE_VERSION});
  assert.equal(rejected.data.error.code,'LECTURE_CLOSED');
});

test('disabled rollout and demo sessions cannot reach the production absence service', async t => {
  const { client } = await fixture(t, false);
  const guest = client();
  assert.equal((await guest.call('/api/bootstrap')).data.absenceEnabled, false);
  assert.equal((await guest.call(prefix + '/bootstrap')).status, 404);
  assert.equal((await guest.login('booking-only', 'booking-only@example.test')).status, 200);
  assert.equal((await guest.call('/api/bootstrap')).data.profileRequired, false);
  assert.equal((await guest.call('/api/bookings')).status, 200);
  assert.throws(() => loadConfig({ DEMO_MODE: 'true', ABSENCE_ENABLED: 'true' }), /requires Google sign-in/);
});

test('Google sign-in requires one student profile across services while preserving legacy bookings', async t => {
  const { client, store, setTime } = await fixture(t);
  const student = client(), instructor = client();
  await openLecture(instructor);
  assert.equal((await instructor.call('/api/bootstrap')).data.profileRequired, false);
  assert.equal((await instructor.call(prefix + '/bootstrap')).data.profileRequired, false);
  const userId = 'existing-booking-user';
  store.upsertIdentity(userId, userId + '@example.test');
  setTime(Date.parse('2026-11-23T12:00:00+09:00'));
  const priorFields = {
    courseId: 1, date, studentId: '202600001', name: '가상 학생', department: '가상 학과',
    contactPhone: '010-1234-5678', question: '기존 상담 신청', duration: 15, start: '12:00',
  };
  const legacy = store.create(userId, priorFields, randomUUID());
  assert.equal((await student.login(userId, userId + '@example.test')).status, 200);
  for (const path of ['/api/bootstrap', prefix + '/bootstrap']) {
    const { data } = await student.call(path);
    assert.equal(data.profileRequired, true);
    assert.equal(data.user.profile, null);
    assert.equal(data.pendingRejoin, null);
  }
  const editOptions = '/api/booking-options?courseId=1&date=' + date + '&duration=15&bookingId=' + legacy.id;
  for (const [path, body] of [
    ['/api/bookings'],
    ['/api/bookings', priorFields],
    ['/api/bookings/' + legacy.id, { ...priorFields, version: legacy.version }],
    ['/api/bookings/' + legacy.id + '/cancel', { version: legacy.version }],
    [editOptions],
    [prefix + '/my'],
  ]) {
    const response = await student.call(path, body, { 'Idempotency-Key': randomUUID() });
    assert.equal(response.status, 403, path);
    assert.equal(response.data.error.code, 'PROFILE_REQUIRED', path);
  }
  assert.equal((await student.call('/api/schedule?courseId=1')).status, 200);

  const response = await student.call(prefix + '/onboard', {
    studentNumber: '202600001', name: ' 가상 학생 ', department: ' 가상 학과 ', agreement: true,
  });
  assert.equal(response.status, 200);
  for (const path of ['/api/bootstrap', prefix + '/bootstrap']) {
    const { data } = await student.call(path);
    assert.equal(data.profileRequired, false);
    assert.equal(data.user.profile.studentNumber, '202600001');
    assert.equal(data.user.profile.name, '가상 학생');
    assert.equal(data.user.profile.department, '가상 학과');
  }
  assert.deepEqual((await student.call('/api/bookings')).data.bookings.map(item => item.id), [legacy.id]);
  assert.equal((await student.call(editOptions)).status, 200);
  assert.equal((await student.call(prefix + '/my')).status, 200);
  const updated = await student.call('/api/bookings/' + legacy.id, {
    ...priorFields, question: '수정한 상담 내용', version: legacy.version,
  });
  assert.equal(updated.status, 200);
  const cancel = await student.call('/api/bookings/' + legacy.id + '/cancel', { version: updated.data.booking.version });
  assert.equal(cancel.status, 200);
});

test('course rosters combine registration and activity, keeping one profile across courses', async t => {
  const { client, store, setTime } = await fixture(t);
  const instructor=client(), guest=client(), shared=client(), second=client(), legacy=client();
  const course=store.saveCourse('professor',{title:'검증용 두 번째 과목',year:2026,term:'fall',active:true,poolId:1});
  await openLecture(instructor);
  await onboard(shared,'shared-profile','202600001',1);
  await onboard(second,'second-profile','202600002',course.id);
  await onboard(legacy,'legacy-profile','202600003');
  await report(shared);

  setTime(Date.parse('2026-11-23T12:00:00+09:00'));
  const booked=await shared.call('/api/bookings',{
    date,courseId:course.id,name:'가상 학생',studentId:'202600001',department:'가상 학과',
    contactPhone:'010-1234-5678',question:'가상 상담 신청',duration:15,start:'12:00',
  },{'Idempotency-Key':randomUUID()});
  assert.equal(booked.status,201);
  assert.equal((await shared.call(prefix+'/onboard',{
    studentNumber:'202600001',name:'가상 학생',department:'가상 학과',agreement:true,courseId:course.id,
  })).data.error.code,'PROFILE_LOCKED');

  const endpoint=prefix+'/admin/students';
  const roster=async id=>{
    const response=await instructor.call(endpoint+'?courseId='+id);
    assert.equal(response.status,200);
    return response.data;
  };
  const numbers=data=>data.students.map(student=>student.studentNumber);
  assert.deepEqual(numbers(await roster(1)),['202600001']);
  assert.deepEqual(numbers(await roster(course.id)),['202600001','202600002']);
  assert.deepEqual(numbers(await roster('unassigned')),['202600003']);
  assert.equal((await guest.call(endpoint+'?courseId=1')).status,401);
  assert.equal((await shared.call(endpoint+'?courseId=1')).status,403);
  assert.equal((await instructor.call(endpoint)).status,400);
  assert.equal((await instructor.call(endpoint+'?courseId=99999')).status,404);

  const corrected=await instructor.call(prefix+'/admin/student',{
    id:(await roster(1)).students[0].id,action:'correct',studentNumber:'202600001',
    name:'정정 학생',department:'가상 학과',reason:'가상 검증',
  });
  assert.equal(corrected.status,200);
  assert.equal((await roster(1)).students[0].name,'정정 학생');
  assert.equal((await roster(course.id)).students[0].name,'정정 학생');
  store.manageCourse('professor',course.id,{action:'archive',version:course.version});
  assert.deepEqual(numbers(await roster(course.id)),['202600001','202600002']);
});

test('the instructor dashboard requests only the selected course and the fields used to process cases',async t=>{
  const {client,store,absence}=await fixture(t);
  const instructor=client(),student=client();
  await openLecture(instructor);
  await onboard(student,'student','202600001');
  const first=await report(student);
  const course=store.saveCourse('professor',{title:'다른 학과 과목',year:2026,term:'fall',active:true,poolId:1});
  absence.saveLecture('professor',course.id,{...absence.lectureConfig(1),version:0});
  const second=await student.call(prefix+'/absences',{
    courseId:course.id,date,category:'other',reason:'별도 과목 사유',responsibility:true,privacy:true,
    noticeVersion:PRODUCTION_NOTICE_VERSION,
  });
  assert.equal(second.status,201);
  const path=prefix+'/admin/dashboard?courseId=';
  const result=await instructor.call(path+'1');
  assert.equal(result.status,200);
  assert.deepEqual(Object.keys(result.data),['cases']);
  assert.deepEqual(result.data.cases.map(item=>item.id),[first.id]);
  assert.doesNotMatch(JSON.stringify(result.data),/별도 과목 사유|다른 학과 과목|"history"|"actor"|"student_id"/);
  assert.equal((await instructor.call(path+course.id)).data.cases[0].reason,'별도 과목 사유');
  assert.equal((await instructor.call(path+'')).status,400);
  assert.equal((await instructor.call(path+'9999')).status,404);
  assert.equal((await student.call(path+'1')).status,403);
  assert.equal((await client().call(path+'1')).status,401);
});

test('production sessions share the locked student profile and reject student or spoofed admin access', async t => {
  const { client } = await fixture(t);
  const student = client(), guest = client(), instructor = client(), other = client();
  const anonymous = await guest.call(prefix + '/bootstrap');
  assert.equal(anonymous.data.user, null);
  assert.equal(anonymous.data.noticeVersion, PRODUCTION_NOTICE_VERSION);
  assert.equal((await guest.call(prefix + '/my')).status, 401);
  assert.equal((await guest.call(prefix + '/test-login', { role: 'admin' })).status, 401);
  assert.equal((await guest.login('professor', 'professor@example.test', { email_verified: false })).status, 401);
  await openLecture(instructor);
  await onboard(student, 'student', '202600001');
  const shared = (await student.call('/api/bootstrap')).data;
  assert.equal(shared.absenceEnabled, true);
  assert.equal(shared.user.profile.studentNumber, '202600001');
  assert.equal((await student.call('/api/bookings', { courseId: 1, studentId: '11111111' })).data.error.code, 'PROFILE_LOCKED');
  assert.equal((await instructor.call(prefix + '/onboard', {})).status, 403);
  assert.equal((await student.call(prefix + '/admin/dashboard')).status, 403);
  assert.equal((await student.call(prefix + '/absences', {}, { 'X-CSRF-Token': 'bad' })).status, 403);
  assert.equal((await student.call(prefix + '/absences', {}, { Origin: 'https://different.example' })).status, 403);
  await onboard(other, 'student2', '202600002');
  const item = await report(student);
  const quarantined = await other.call(prefix + '/absences/' + item.id);
  assert.equal(quarantined.status, 404);
  assert.equal((await other.call(prefix + '/my')).data.cases.length, 0);
  assert.equal((await instructor.call('/api/admin/courses/1/manage', { action: 'delete' })).data.error.code, 'ACADEMIC_RECORDS');
});

test('large evidence is staged atomically, checked by ownership and downloadable only by the instructor', async t => {
  const { client, evidence } = await fixture(t);
  const student = client(), other = client(), instructor = client();
  await openLecture(instructor);
  await onboard(student, 'student', '202600001');
  await onboard(other, 'student2', '202600002');
  const item = await report(student);
  const route = prefix + '/absences/' + item.id + '/documents';
  const original = testPDF();
  const eof = original.lastIndexOf('%%EOF');
  const pdf = Buffer.concat([original.subarray(0, eof), Buffer.from('%' + 'A'.repeat(chunkSize) + '\n'), original.subarray(eof)]);
  assert.equal((await other.call(route + '/start', { version: item.version, files: [{ name: 'student.pdf', bytes: pdf.length }] })).status, 404);
  assert.equal((await student.call(route + '/start', {
    version: item.version, files: [{ name: 'large.pdf', kind: 'application', bytes: 6 * 1024 * 1024 }, { name: 'large-2.pdf', kind: 'evidence', bytes: 5 * 1024 * 1024 }],
  })).status, 413);
  const { uploadId } = (await student.call(route + '/start', { version: item.version, files: [{ name: '증빙.pdf', kind: 'application', bytes: pdf.length }] })).data;
  assert.ok(uploadId);
  const sendChunk = (offset, bytes) => student.call(route + '/chunk', { uploadId, fileIndex: 0, offset, base64: bytes.toString('base64') });
  assert.equal((await sendChunk(chunkSize, pdf.subarray(chunkSize))).status, 409);
  assert.equal((await sendChunk(0, pdf.subarray(0, chunkSize))).data.received, chunkSize);
  assert.equal((await sendChunk(0, pdf.subarray(0, chunkSize))).data.received, chunkSize);
  assert.equal((await student.call(route + '/finish', { uploadId })).data.error.code, 'UPLOAD_INCOMPLETE');
  assert.equal(evidence.size, 0);
  assert.equal((await sendChunk(chunkSize, pdf.subarray(chunkSize))).data.received, pdf.length);
  assert.equal((await student.call(route + '/finish', { uploadId })).data.case.state, 'submitted');
  assert.equal((await student.call(route + '/finish', { uploadId })).status, 404);
  assert.equal(evidence.size, 1);
  assert.doesNotMatch(JSON.stringify((await student.call(prefix + '/my')).data), /증빙\.pdf|검증용 비공개 사유/);
  const dashboard = (await instructor.call(prefix + '/admin/dashboard')).data;
  assert.equal(dashboard.cases[0].reason, '검증용 비공개 사유');
  const document = dashboard.cases[0].files[0];
  assert.deepEqual(Object.keys(document).sort(), ['bytes', 'id', 'kind', 'name', 'submittedAt']);
  assert.equal(document.kind, 'application');
  const downloadPath = prefix + '/admin/files/' + document.id;
  assert.equal((await other.call(downloadPath)).status, 403);
  assert.equal((await student.call(downloadPath)).status, 403);
  assert.equal((await instructor.call(downloadPath + '?offset=1')).status, 400);
  const first = await instructor.call(downloadPath), next = await instructor.call(downloadPath + '?offset=' + chunkSize);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.equal(first.data.name,`유고결석신청서류_${item.courseTitle}_가상 학생_202600001_${date}_기타.pdf`);
  assert.equal(first.data.bytes, pdf.length);
  assert.deepEqual(Buffer.concat([Buffer.from(first.data.base64, 'base64'), Buffer.from(next.data.base64, 'base64')]), pdf);
  const processed = await instructor.call(prefix + '/admin/absences/' + item.id, { version: dashboard.cases[0].version, state: 'processed' });
  assert.equal(processed.data.state, 'processed');
  const mail = (await student.call(prefix + '/my')).data.mail[0];
  assert.match(mail.body, /반영 완료/);
  assert.doesNotMatch(mail.body, /교수자 안내|가상 학과|검증용 비공개 사유|증빙\.pdf/);
});

test('direct evidence rejects incomplete uploads and exposes a private Drive viewer only to the instructor', async t => {
  const owner = 'professor@example.test';
  const settings = { enabled: true, inbox: 'private-inbox-id', folder: 'private-evidence-id' };
  const folderType = 'application/vnd.google-apps.folder';
  const pdf = testPDF('STANDARD FIRST PAGE VIEW', {initialView:true});
  const docs = new Map();
  const issued = [];
  const scans = [];
  const drive = new DirectDriveEvidence(settings, {
    owner, origin: 'http://127.0.0.1',
    auth: { async getAccessToken() { return { token: 'test-token' }; } },
    async fetchFile(path, options) {
      const url = new URL(path);
      assert.equal(url.origin, 'https://www.googleapis.com');
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      const segments = url.pathname.split('/');
      const target = segments[4];
      if (segments.at(-1) === 'permissions') {
        return Response.json({permissions: [{type:'user',role:'owner',emailAddress:owner}]});
      }
      if (target === 'generateIds') return Response.json({ids: ['test-drive-file-' + issued.length]});
      if (options.method === 'POST') {
        const file = JSON.parse(options.body);
        assert.deepEqual(file.parents, [settings.inbox]);
        assert.equal(options.headers.Origin, 'http://127.0.0.1');
        assert.equal(options.headers['X-Upload-Content-Length'], String(pdf.length));
        issued.push(file);
        return new Response(null, {headers:{location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture'}});
      }
      if (target === settings.inbox || target === settings.folder) return Response.json({id:target,mimeType:folderType});
      if (options.method === 'DELETE') {
        return new Response(null, {status:docs.delete(target) ? 204 : 404});
      }
      const file = docs.get(target);
      if (!file) return new Response(null, {status:404});
      if (options.method === 'PATCH') {
        if (url.searchParams.has('addParents')) {
          assert.deepEqual(file.parents,[settings.inbox]);
          file.parents = [url.searchParams.get('addParents')];
        }
        file.name = JSON.parse(options.body).name;
      }
      return url.searchParams.get('alt') === 'media' ? new Response(pdf) : Response.json(file);
    },
  });
  const { client, store, directUploads } = await fixture(t, true, {
    drive, async scan(content) { scans.push(content); },
  });
  const student = client(), instructor = client(), other = client();
  await openLecture(instructor);
  await onboard(student, 'fixture-student', '202600001');
  await onboard(other, 'fixture-other', '202600002');
  store.db.prepare('UPDATE courses SET title=? WHERE id=1').run('가상과목:분석/설계');
  const item = await report(student);
  const expectedName = `유고결석신청서류_가상과목-분석-설계_가상 학생_202600001_${date}_기타.pdf`;
  const root = prefix + '/absences/' + item.id + '/documents/';
  const batch = { version:item.version,files:[{name:'가상.pdf',kind:'application',bytes:pdf.length}] };
  assert.equal((await other.call(root + 'start', batch)).status,404);
  const first = (await student.call(root + 'start', batch)).data;
  assert.equal(first.uploadUrls.length, 1);
  assert.equal((await student.call(root + 'chunk',{uploadId:first.uploadId})).data.error.code,'DIRECT_UPLOAD');
  assert.equal((await student.call(root + 'finish',{uploadId:first.uploadId})).data.error.code,'UPLOAD_INCOMPLETE');
  assert.equal(scans.length,0);
  assert.equal(store.db.prepare('SELECT count(*) AS total FROM proto_documents').get().total,0);

  const next = (await student.call(root + 'start', batch)).data;
  const driveFile = issued.at(-1);
  assert.ok(next.uploadId);
  docs.set(driveFile.id, {...driveFile,size:pdf.length});
  const finished = await student.call(root + 'finish',{uploadId:next.uploadId});
  assert.equal(finished.data.case.state,'submitted');
  assert.deepEqual(scans,[pdf]);
  assert.deepEqual(docs.get(driveFile.id).parents,[settings.folder]);
  assert.equal(docs.get(driveFile.id).name, expectedName);
  const dashboard = (await instructor.call(prefix + '/admin/dashboard')).data;
  const file = dashboard.cases[0].files[0];
  const view = prefix + '/admin/files/' + file.id;
  // Older records may still contain a student's original filename.
  docs.get(driveFile.id).name = driveFile.id + '.pdf';
  store.db.prepare('UPDATE proto_documents SET name=? WHERE id=?').run('제출전파일.pdf',file.id);
  assert.equal((await student.call(view + '?view=drive')).status,403);
  assert.equal(docs.get(driveFile.id).name, driveFile.id + '.pdf');
  assert.equal((await instructor.call(view)).status,409);
  assert.deepEqual((await instructor.call(view + '?view=drive')).data,{
    url:'https://drive.google.com/file/d/' + driveFile.id + '/view',
  });
  assert.equal(docs.get(driveFile.id).name, expectedName);
  assert.equal(store.db.prepare('SELECT name FROM proto_documents WHERE id=?').get(file.id).name,expectedName);

  const processed = await instructor.call(prefix + '/admin/absences/' + item.id,
    {version:finished.data.case.version,state:'processed'});
  assert.equal(processed.data.state,'processed');
  await directUploads.maintenance(store.clock());
  assert.ok(docs.has(driveFile.id));
});

test('attendance approval delivers optional multiline feedback only to the applicant and keeps private notes out', async t => {
  const { client, store, absence } = await fixture(t);
  const student = client(), instructor = client(), other = client();
  await openLecture(instructor);
  await onboard(student, 'feedback-student', '202600001');
  await onboard(other, 'other-student', '202600002');
  const item = await report(student);
  const submitted = await absence.submit(absence.row(item.id).student_id, item.id, {
    version: item.version,
    files: [{ name: '신청서.pdf', kind: 'application', base64: testPDF().toString('base64') }],
  });
  const decision = prefix + '/admin/absences/' + item.id;
  const note = '교수자 전용 처리 메모';
  const reply = '제출한 서류를 확인했습니다.\n출결시스템에 반영했습니다.';
  const result = { version: submitted.version, state: 'processed', reply, note };
  assert.equal((await student.call(decision, result)).status, 403);
  assert.equal((await instructor.call(decision, { ...result, reply: '가'.repeat(1001) })).status, 400);
  const processed = await instructor.call(decision, result);
  assert.equal(processed.status, 200);
  assert.equal(processed.data.note, note);
  assert.equal(processed.data.reply, reply);
  assert.equal((await instructor.call(decision, result)).status, 409);

  const mine = (await student.call(prefix + '/my')).data;
  assert.equal(mine.cases[0].stateLabel, '반영 완료');
  assert.equal(mine.cases[0].reply, reply);
  assert.doesNotMatch(JSON.stringify(mine), /교수자 전용 처리 메모|검증용 비공개 사유/);
  assert.equal((await other.call(prefix + '/absences/' + item.id)).status, 404);
  assert.deepEqual((await other.call(prefix + '/my')).data.mail, []);

  const sent = [];
  const worker = new AbsenceWorker(store, absence, {}, async message => {
    sent.push(message);
    return { id: 'approval-feedback-' + sent.length };
  });
  while (await worker.once()) {}
  const results = sent.filter(message => message.subject.includes('유고결석 처리 결과 안내'));
  assert.equal(results.length, 1);
  assert.equal(results[0].recipient, 'feedback-student@example.test');
  assert.ok(results[0].body.includes('처리 결과: 반영 완료\n\n교수자 안내\n' + reply));
  assert.doesNotMatch(results[0].body, /교수자 전용 처리 메모|검증용 비공개 사유|신청서\.pdf/);

  const reopened = await instructor.call(decision, { ...result, version: processed.data.version, state: 'submitted' });
  assert.equal(reopened.status, 200);
  assert.equal((await student.call(prefix + '/my')).data.cases[0].reply, undefined);
  const approvedWithoutFeedback = await instructor.call(decision, { version: reopened.data.version, state: 'processed', reply: '  ' });
  assert.equal(approvedWithoutFeedback.status, 200);
  const updated = (await student.call(prefix + '/my')).data;
  assert.equal(updated.cases[0].reply, '');
  assert.doesNotMatch(updated.mail[0].body, /교수자 안내|제출한 서류를 확인했습니다/);
});

test('an instructor can request missing application paperwork and the student can add a typed PDF batch', async t => {
  const { client, store, absence, evidence, setTime } = await fixture(t);
  const instructor = client(), student = client(), other = client();
  await openLecture(instructor);
  await onboard(student, 'supplement-student', '202600001');
  await onboard(other, 'supplement-other', '202600002');
  const item = await report(student);
  const decision = prefix + '/admin/absences/' + item.id;
  const documents = prefix + '/absences/' + item.id + '/documents';
  const pdf = testPDF();
  const application = { name: '유고결석신청서_202600001_가상학생_감기.pdf', kind: 'application', bytes: pdf.length };
  const proof = { name: '증빙자료.pdf', kind: 'evidence', bytes: pdf.length };

  assert.equal((await student.call(documents + '/start', { version: item.version, files: [proof] })).data.error.code, 'APPLICATION_REQUIRED');
  const oldFile = randomUUID(), oldKey = randomUUID();
  evidence.set(oldKey, pdf);
  store.db.exec(`
    DROP TABLE proto_document_metadata;
    ALTER TABLE proto_absences DROP COLUMN supplement_reason;
    ALTER TABLE proto_absences DROP COLUMN supplement_deadline;
  `);
  store.db.prepare('INSERT INTO proto_documents(id,absence_id,name,bytes,file_key) VALUES(?,?,?,?,?)')
    .run(oldFile, item.id, '기존 진료자료.pdf', pdf.length, oldKey);
  store.db.prepare("UPDATE proto_absences SET state='submitted',submitted=?,note=? WHERE id=?")
    .run(store.clock(), '기존 교수자 전용 메모', item.id);
  new AbsenceDomain(store, { files: absence.files, production: true });

  setTime(item.deadline - 3 * 86400000);
  await instructor.login('professor', 'professor@example.test');
  await student.login('supplement-student', 'supplement-student@example.test');
  await other.login('supplement-other', 'supplement-other@example.test');
  const request = { version: item.version, state: 'supplement_requested', reason: '유고결석신청서를 추가로 제출해 주세요.' };
  assert.equal((await other.call(decision, request)).status, 403);
  assert.equal((await instructor.call(decision, { ...request, deadline: '2026-12-07' })).data.error.code, 'SUPPLEMENT_DEADLINE');
  const opened = await instructor.call(decision, request);
  assert.equal(opened.data.state, 'supplement_requested');
  assert.equal(opened.data.supplement_deadline, item.deadline);
  assert.equal(opened.data.deadline, item.deadline);
  assert.equal((await instructor.call(decision, request)).status, 409);
  assert.equal((await other.call(prefix + '/absences/' + item.id)).status, 404);
  assert.equal((await other.call(documents + '/start', { files: [application], version: opened.data.version })).status, 404);
  const mine = (await student.call(prefix + '/absences/' + item.id)).data.case;
  assert.equal(mine.supplementReason, request.reason);
  assert.equal(mine.applicationOnFile, false);
  assert.doesNotMatch(JSON.stringify(mine), /교수자 전용 메모|기존 진료자료|file_key/);
  const sent = [];
  const worker = new AbsenceWorker(store, absence, {}, async message => {
    sent.push(message);
    return { id: 'supplement-test-' + sent.length };
  });
  while (await worker.once()) {};
  const messages = sent.filter(message => message.subject.includes('서류 보완요청'));
  assert.equal(messages.length, 1);
  assert.equal(messages[0].recipient, 'supplement-student@example.test');
  assert.ok(messages[0].body.includes(request.reason));
  assert.match(messages[0].body, /기존 서류 제출기한과 같은 2026-12-03 23:59/);
  assert.doesNotMatch(messages[0].body, /교수자 전용 메모|기존 진료자료/);

  const submit = async (version, files) => {
    const started = await student.call(documents + '/start', { version, files });
    assert.equal(started.status, 200, JSON.stringify(started.data));
    const { uploadId } = started.data;
    for (const fileIndex of files.keys()) {
      assert.equal((await student.call(documents + '/chunk', { uploadId, fileIndex, offset: 0, base64: pdf.toString('base64') })).status, 200);
    }
    const result = await student.call(documents + '/finish', { uploadId });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.case;
  };
  assert.equal((await student.call(documents + '/start', { version: mine.version, files: [proof] })).data.error.code, 'APPLICATION_REQUIRED');
  const supplemented = await submit(mine.version, [application, proof, { ...proof, name: '두 번째 자료.pdf' }]);
  assert.equal(supplemented.state, 'submitted');
  assert.equal(supplemented.applicationOnFile, true);
  const admin = (await instructor.call(prefix + '/admin/dashboard')).data.cases[0];
  assert.equal(admin.note, '기존 교수자 전용 메모');
  assert.deepEqual(admin.files.map(file => file.kind), ['application', 'evidence', 'evidence', 'legacy']);
  const stem = `유고결석신청서류_${item.courseTitle}_가상 학생_202600001_${date}_기타`;
  assert.deepEqual(admin.files.slice(0,3).map(file=>file.name),[2,3,4].map(number=>`${stem}_0${number}.pdf`));
  assert.equal(admin.files.at(-1).id, oldFile);
  const original = await instructor.call(prefix + '/admin/files/' + oldFile);
  assert.equal(original.status, 200);
  assert.equal(original.data.name, stem+'.pdf');

  const again = await instructor.call(decision, { ...request, version: supplemented.version, reason: '추가 증빙을 제출해 주세요.' });
  const added = await submit(again.data.version, [proof]);
  const allFiles = (await instructor.call(prefix + '/admin/dashboard')).data.cases[0].files;
  assert.ok(allFiles.some(file=>file.name===stem+'_05.pdf'));
  const finalRequest = await instructor.call(decision, { ...request, version: added.version });
  assert.equal(finalRequest.status, 200);
  store.db.prepare('UPDATE proto_absences SET supplement_deadline=? WHERE id=?').run(item.deadline + 86400000, item.id);
  setTime(item.deadline + 1);
  await instructor.login('professor', 'professor@example.test');
  await student.login('supplement-student', 'supplement-student@example.test');
  assert.equal((await student.call(documents + '/start', { version: finalRequest.data.version, files: [proof] })).status, 409);
  await absence.maintenance();
  const expired = (await student.call(prefix + '/absences/' + item.id)).data.case;
  assert.equal(expired.state, 'supplement_expired');
  assert.equal(expired.supplementDeadline, item.deadline);
  const reopened = await instructor.call(decision, { ...request, version: expired.version, deadline: '2026-12-10' });
  assert.equal(reopened.status, 409);
  assert.equal(reopened.data.error.code, 'SUPPLEMENT_DEADLINE');
  while (await worker.once()) {};
  assert.equal(sent.filter(message => message.subject.includes('서류 보완요청')).length, 1, 'superseded notices are skipped');
});

test('an instructor can close an inquiry without proof and deliver only the explicit reply once', async t => {
  const { client, store, absence, evidence, setTime } = await fixture(t);
  const instructor = client(), student = client(), other = client();
  await openLecture(instructor);
  await onboard(student, 'inquiry-student', '202600001');
  await onboard(other, 'other-student', '202600002');
  const { id, version, deadline } = await report(student);
  const decision = prefix + '/admin/absences/' + id;
  const sent = [];
  const worker = new AbsenceWorker(store, absence, {}, async item => {
    sent.push(item);
    return { id: 'synthetic-' + sent.length };
  });
  assert.equal(await worker.once(), true);
  setTime(deadline - 86400000);
  await absence.maintenance();
  store.db.prepare('UPDATE proto_absences SET note=? WHERE id=?').run('기존 교수자 전용 기록', id);
  const reply = '확인했습니다.\n다음 수업에서 안내하겠습니다.';
  assert.equal((await student.call(decision, { version, state: 'answered', reply })).status, 403);
  assert.equal((await instructor.call(decision, { version, state: 'processed' })).status, 409);
  const result = await instructor.call(decision, { version, state: 'answered', reply });
  assert.equal(result.status, 200);
  assert.equal(result.data.state, 'answered');
  assert.equal(result.data.note, '기존 교수자 전용 기록');
  assert.equal((await instructor.call(decision, { version, state: 'answered', reply })).status, 409);
  assert.equal((await other.call(prefix + '/absences/' + id)).status, 404);
  const mine = (await student.call(prefix + '/my')).data;
  assert.equal(mine.cases[0].stateLabel, '처리 완료');
  assert.equal(mine.cases[0].reply, reply);
  assert.doesNotMatch(JSON.stringify(mine), /기존 교수자 전용 기록|검증용 비공개 사유/);
  assert.equal((await student.call(prefix + '/absences/' + id + '/documents/start', { version: result.data.version })).status, 409);
  assert.equal(evidence.size, 0);
  assert.equal(await worker.once(), true);
  assert.equal(await worker.once(), false);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].recipient, 'inquiry-student@example.test');
  assert.match(sent[1].body, /처리 결과: 처리 완료/);
  assert.ok(sent[1].body.includes(reply));
  assert.doesNotMatch(sent[1].body, /기존 교수자 전용 기록|검증용 비공개 사유/);
  assert.equal(store.db.prepare("SELECT d.state FROM absence_mail_delivery d JOIN proto_mail m ON m.id=d.id WHERE m.kind LIKE 'reminder-daily-%'").get().state, 'skipped');
});

test('a session revoked during storage cannot finalize a PDF or leave the staged file behind', async t => {
  const { client, absence, evidence } = await fixture(t);
  const student = client(), instructor = client();
  await openLecture(instructor);
  await onboard(student, 'student', '202600001');
  const item = await report(student);
  const route = prefix + '/absences/' + item.id + '/documents';
  const pdf = testPDF();
  const { uploadId } = (await student.call(route + '/start', { version: item.version, files: [{ name: 'proof.pdf', kind: 'application', bytes: pdf.length }] })).data;
  assert.equal((await student.call(route + '/chunk', { uploadId, fileIndex: 0, offset: 0, base64: pdf.toString('base64') })).status, 200);
  const reached = Promise.withResolvers(), proceed = Promise.withResolvers();
  const put = absence.files.put;
  absence.files.put = async bytes => {
    reached.resolve();
    await proceed.promise;
    return put(bytes);
  };
  const finish = student.call(route + '/finish', { uploadId });
  await reached.promise;
  try {
    assert.equal((await student.call('/api/auth/logout', {})).status, 200);
  } finally {
    proceed.resolve();
  }
  assert.equal((await finish).status, 401);
  assert.equal(evidence.size, 0);
  assert.equal(absence.row(item.id).state, 'pending');
});

test('a feature rollback preserves approved Google mappings and blocks retired credentials', async t => {
  const { client, disable } = await fixture(t);
  const previous = client(), replacement = client(), instructor = client();
  await openLecture(instructor);
  await onboard(previous, 'student', '202600001');
  const profile = (await previous.call('/api/bootstrap')).data.user.profile;
  const admin = prefix + '/admin/';
  assert.equal((await instructor.call(admin + 'student', { id: profile.id, action: 'retire' })).status, 200);
  assert.equal((await replacement.login('new', 'new@example.test')).status, 200);
  assert.equal((await replacement.call(prefix + '/onboard', {
    studentNumber: profile.studentNumber, name: profile.name, department: profile.department, agreement: true,
  })).data.pending, true);
  for (const path of ['/api/bootstrap', prefix + '/bootstrap']) {
    const { data } = await replacement.call(path);
    assert.equal(data.profileRequired, true);
    assert.equal(data.pendingRejoin, 'pending');
  }
  assert.equal((await replacement.call('/api/bookings')).data.error.code, 'PROFILE_REQUIRED');
  assert.equal((await instructor.call(admin + 'rejoin', { loginId: 'new' })).status, 200);
  await disable();
  assert.equal((await previous.login('student', 'student@example.test')).status, 403);
  assert.equal((await replacement.login('new', 'new@example.test')).status, 200);
  const summary = (await replacement.call('/api/bootstrap')).data;
  assert.equal(summary.absenceEnabled, false);
  assert.equal(summary.user.profile.id, profile.id);
  assert.equal((await replacement.call(prefix + '/bootstrap')).status, 404);
});
