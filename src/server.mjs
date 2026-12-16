import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { loadConfig } from './config.mjs';
import { Store } from './database.mjs';
import { AppError, SLOTS, fail, upcomingDates } from './rules.mjs';
import { MailWorker } from './mail.mjs';
import {CalendarWorker} from './calendar.mjs';
import {FLEX_WEEKLY} from './schedule.mjs';
import { createAbsenceApi } from './absence-api.mjs';
import { AbsenceDomain } from './absence-domain.mjs';
import { setupProductionAbsence } from './absence-runtime.mjs';

const publicDir=fileURLToPath(new URL('../public/',import.meta.url));
const google=new OAuth2Client();
async function verifyGoogle(credential,audience) {
  const ticket=await google.verifyIdToken({idToken:credential,audience});
  return ticket.getPayload();
}
async function readBody(req, limit = 100000) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415,'JSON_REQUIRED','JSON 요청이 필요합니다.');
  const parts=[];
  let size=0;
  for await (const part of req) {
    const bytes=Buffer.from(part);
    size+=bytes.length;
    if (size>limit) fail(413,'TOO_LARGE','입력 내용이 너무 깁니다.');
    parts.push(bytes);
  }
  try { const data=JSON.parse(Buffer.concat(parts,size)); if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(); return data; }
  catch { fail(400,'INVALID_JSON','요청 형식을 확인해 주세요.'); }
}
function cookie(req) { return (req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith('oh_session='))?.slice(11); }
function safeUser(user,config) {
  return user ? { email:user.email, name:user.name, studentId:user.student_id, department:user.department,
    admin:config.admins.includes(user.email.toLowerCase()) } : null;
}
export function createApp(config,{store = new Store(config.databasePath,{origin:config.origin,location:config.location,initialWeekly:FLEX_WEEKLY}),verifyIdentity = verifyGoogle, absence: injectedAbsence, directUploads: injectedDirectUploads} = {}) {
  if (config.absenceEnabled && (config.demo || config.testMode)) throw new Error('Production absence reporting requires Google sign-in.');
  const runtime = config.absenceEnabled && !injectedAbsence ? setupProductionAbsence(store,config) : null;
  const absence = config.absenceEnabled ? injectedAbsence || runtime?.domain : null;
  // A feature rollback must preserve Google account changes and retired credentials.
  const hasAbsenceIdentity = !config.demo && !config.testMode &&
    store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='proto_identities'").get();
  const absenceIdentity = absence || (hasAbsenceIdentity ? new AbsenceDomain(store,{production:true,identityOnly:true}) : null);
  const absenceApi = absence ? createAbsenceApi(absence,store,config,readBody,runtime?.directUploads ?? injectedDirectUploads) : null;
  const bookingProfile = (user,admin) => {
    if(admin)return null;
    return absence ? absence.requireProfile(user.id) : absenceIdentity?.profile(user.id);
  };
  const enforceProfile = (profile,data) => {
    if (profile && (profile.retired || data.studentId!==profile.studentNumber || data.name!==profile.name || data.department!==profile.department)) {
      fail(409,'PROFILE_LOCKED','등록된 학생정보를 사용해 주세요. 정정은 교수자에게 요청해 주세요.');
    }
  };
  const courseSettings = course => ({
    ...course,
    history:store.courseHistory(course.id),
    lecture:absence?.lectureConfig(course.id)??null,
    lectureExceptions:absence?.lectureExceptions(course.id)??[],
    officeHours:store.settings(course.pool_id),
  });
  const saveCourseSettings = (actor,input) => {
    const hasSchedule=Object.hasOwn(input,'lecture');
    const hasExceptions=Object.hasOwn(input,'lectureExceptions');
    const hasOfficeHours=Object.hasOwn(input,'officeHours');
    if((hasSchedule||hasExceptions)&&!absence)fail(400,'LECTURE_DISABLED','강의시간 설정을 사용할 수 없습니다.');
    if(hasExceptions&&!hasSchedule)fail(400,'LECTURE','휴강일을 저장하려면 현재 강의시간도 보내 주세요.');
    const previous=input.id?store.course(input.id):null;
    return store.saveCourse(actor,input,{afterSave:courseId=>{
      const course=store.course(courseId);
      if(hasSchedule){
        const termChanged=previous&&(course.year!==previous.year||course.term!==previous.term||
          course.months.length!==previous.months.length||course.months.some(month=>!previous.months.includes(month)));
        absence.saveLecture(actor,courseId,input.lecture,{insideTransaction:true,skipUnchanged:true,termChanged,
          exceptions:hasExceptions?input.lectureExceptions:undefined});
      }
      if(!hasOfficeHours)return;
      const hours=input.officeHours;
      if(!hours||typeof hours!=='object'||!Array.isArray(hours.weekly))fail(400,'INVALID_SCHEDULE','오피스아워 시간표를 입력해 주세요.');
      const current=store.settings(course.pool_id);
      const location=typeof hours.location==='string'?hours.location.trim():hours.location;
      const keys=['enabled','start','end','duration','buffer','maxBookings','flexible'];
      const sameWeekly=hours.weekly.length===current.weekly.length&&current.weekly.every(row=>{
        const next=hours.weekly.find(value=>value?.weekday===row.weekday);
        return next&&keys.every(key=>key==='flexible'?Boolean(next[key])===Boolean(row[key]):next[key]===row[key]);
      });
      if(sameWeekly&&(location===current.location||location===undefined))return;
      const version=Number(input.poolId)?hours.version:current.version;
      store.saveSettings(actor,{...hours,version},course.pool_id,{insideTransaction:true});
    }});
  };
  const limits=new Map();
  const server=http.createServer(async (req,res) => {
    let url;
    try { url=new URL(req.url,'http://localhost'); }
    catch { res.writeHead(400,{'Content-Type':'application/json'}); res.end(JSON.stringify({error:{code:'INVALID_URL',message:'요청 주소를 확인해 주세요.'}})); return; }
    const json=(data,status=200) => { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(data)); };
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' https://accounts.google.com/gsi/client; style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style; connect-src 'self' https://accounts.google.com" + (config.absenceDirectDrive?.enabled?' https://www.googleapis.com':'') + "; frame-src https://accounts.google.com; img-src 'self' data: https://*.googleusercontent.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if(config.testMode)res.setHeader('X-Robots-Tag','noindex, nofollow');
    if (config.production) res.setHeader('Strict-Transport-Security','max-age=31536000');
    const setSession=s => res.setHeader('Set-Cookie',`oh_session=${s.raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0,Math.floor((s.expires-store.clock())/1000))}${config.origin.startsWith('https:')?'; Secure':''}`);
    try {
      if (url.pathname==='/healthz' && req.method==='GET') return json({ok:true});
      if (url.pathname==='/' && req.method==='GET' && config.proxySecret) {
        res.writeHead(302,{Location:config.origin+'/'});return res.end();
      }
      if (!url.pathname.startsWith('/api/')) {
        const files={'/':'index.html','/app.js':'app.js','/course-view.js':'course-view.js','/language.js':'language.js','/styles.css':'styles.css','/favicon.svg':'favicon.svg'};
        if (absenceApi) Object.assign(files,{'/absence.html':'absence.html','/absence.js':'absence.js','/absence.css':'absence.css'});
        if (req.method!=='GET' || !files[url.pathname]) fail(404,'NOT_FOUND','페이지를 찾을 수 없습니다.');
        const file=files[url.pathname];
        const types={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',svg:'image/svg+xml'};
        res.setHeader('Content-Type',types[file.split('.').pop()]);
        return res.end(await readFile(path.join(publicDir,file)));
      }
      if(config.proxySecret&&req.headers['x-office-proxy']!==config.proxySecret)fail(403,'GATEWAY_ONLY','예약 사이트를 통해 접속해 주세요.');
      const now=store.clock(), ip=(config.proxySecret&&req.headers['x-office-client-ip'])||req.socket.remoteAddress||'unknown';
      if (limits.size>1000) for (const [k,v] of limits) if (v.until<now) limits.delete(k);
      let bucket=limits.get(ip);
      if (!bucket || bucket.until<now) { bucket={n:0,until:now+60000}; limits.set(ip,bucket); }
      if (++bucket.n>180) fail(429,'RATE_LIMIT','요청이 많습니다. 잠시 후 다시 시도해 주세요.');
      let session=store.session(cookie(req));
      if (url.pathname==='/api/bootstrap' && req.method==='GET') {
        if (!session) { session=store.createSession(); setSession(session); }
        const user=session.user_id?store.user(session.user_id):null;
        const summary=safeUser(user,config);
        if(summary&&absenceIdentity)summary.profile=absenceIdentity.profile(user.id);
        const student=summary&&!summary.admin;
        const profileRequired=Boolean(absence&&student&&(!summary.profile||summary.profile.retired));
        const pendingRejoin=absence&&student?absence.rejoinStatus(user.id):null;
        return json({csrf:session.csrf,nonce:session.nonce,user:summary,demo:config.demo,testMode:config.testMode,absenceEnabled:!!absenceApi,
          profileRequired,pendingRejoin,
          googleClientId:config.googleClientId,loginConfigured:!!config.googleClientId,guidance:store.guidance(),
          location:config.location,courses:store.courses(!!user&&config.admins.includes(user.email.toLowerCase())),dates:[],weekly:[],serverTime:now,
          ...(config.demo ? {mailDisabled:true} : {})});
      }
      if(url.pathname==='/api/schedule'&&req.method==='GET'){
        const courseId=Number(url.searchParams.get('courseId')),course=store.course(courseId);
        const isAdmin=!!session?.user_id&&config.admins.includes(store.user(session.user_id).email.toLowerCase());
        if((!course.active||course.archived)&&!isAdmin)fail(404,'COURSE_NOT_FOUND','현재 개설되지 않은 교과목입니다.');
        return json({course,location:store.settings(course.pool_id).location,dates:store.availability(courseId),weekly:store.settings(course.pool_id).weekly,...(isAdmin?{adminDates:store.adminDates(courseId),adminDateUsage:store.adminDateUsage(courseId)}:{})});
      }
      if(url.pathname==='/api/booking-options'&&req.method==='GET'){
        const courseId=Number(url.searchParams.get('courseId')),course=store.course(courseId);
        if(!course.active||course.archived)fail(404,'COURSE_NOT_FOUND','현재 개설되지 않은 교과목입니다.');
        const date=url.searchParams.get('date'),duration=Number(url.searchParams.get('duration'));
        const id=Number(url.searchParams.get('bookingId'))||-1;
        let editing;
        if(id!==-1){
          editing=store.booking(id);
          if(!session?.user_id||editing?.user_id!==session.user_id||editing.course_id!==courseId||editing.state!=='active')fail(404,'NOT_FOUND','예약을 찾을 수 없습니다.');
          const owner=store.user(session.user_id);
          bookingProfile(owner,config.admins.includes(owner.email.toLowerCase()));
        }
        const intake=store.bookingIntake(date,courseId);
        const canBook=intake.canBook&&(!editing||store.view(editing).canChange);
        return json({...intake,canBook,options:canBook?store.bookingOptions(date,duration,course.pool_id,id):[]});
      }
      if (req.method!=='GET') {
        if (req.headers.origin!==config.origin) fail(403,'ORIGIN','올바른 예약 페이지에서 다시 시도해 주세요.');
        if (!session || req.headers['x-csrf-token']!==session.csrf) fail(403,'CSRF','로그인 상태를 확인해 주세요. 화면을 새로고침하면 복구됩니다.');
      }
      if (url.pathname.startsWith('/api/absence/')) {
        if (!absenceApi) fail(404,'NOT_FOUND','요청을 찾을 수 없습니다.');
        if (url.pathname==='/api/absence/bootstrap' && req.method==='GET' && !session) {
          session=store.createSession();setSession(session);
        }
        const user=session?.user_id?store.user(session.user_id):null;
        const authorize=()=>{
          const current=store.session(cookie(req));
          if(!user || current?.user_id!==user.id || current.id!==session.id || store.user(user.id)?.email!==user.email) {
            fail(401,'AUTH_REQUIRED','로그인 상태를 확인하고 다시 시도해 주세요.');
          }
        };
        return await absenceApi.dispatch({req,url,user,admin:!!user&&config.admins.includes(user.email.toLowerCase()),session,send:json,authorize});
      }
      if (url.pathname==='/api/auth/google' && req.method==='POST') {
        if (!config.googleClientId) fail(503,'LOGIN_SETUP','구글 로그인 연결을 준비 중입니다.');
        const data=await readBody(req);
        if (typeof data.credential!=='string' || data.credential.length>10000) fail(400,'LOGIN_FAILED','구글 로그인 정보를 확인해 주세요.');
        let identity;
        try { identity=await verifyIdentity(data.credential,config.googleClientId); }
        catch { fail(401,'LOGIN_FAILED','구글 로그인 확인에 실패했습니다. 다시 시도해 주세요.'); }
        if (!identity?.sub || identity.email_verified!==true || !identity.email || identity.nonce!==session.nonce || !store.session(cookie(req))) fail(401,'LOGIN_FAILED','구글 로그인 정보를 확인할 수 없습니다.');
        // Google sub identifies the person; do not restrict hosted domain (personal accounts allowed).
        const email=identity.email.toLowerCase(), userId=absenceIdentity ? absenceIdentity.authenticateGoogle(identity.sub,email) : identity.sub;
        if(!absenceIdentity)store.upsertIdentity(userId,email);
        store.deleteSession(session.id); setSession(store.createSession(userId));
        return json({ok:true});
      }
      if (url.pathname==='/api/demo/login' && req.method==='POST' && config.demo) {
        const data=await readBody(req);
        const names={student:'체험 학생',student2:'두 번째 학생',admin:'교수자 체험'};
        if (!names[data.role]) fail(400,'ROLE','체험 계정을 선택해 주세요.');
        const id=`demo-${data.role}`, email=data.role==='admin'?config.admins[0]:`${data.role}@example.invalid`;
        store.upsertIdentity(id,email);
        store.db.prepare('UPDATE users SET name=?,student_id=?,department=? WHERE id=?').run(names[data.role],data.role==='student2'?'202600002':'202600001','경영학부',id);
        store.deleteSession(session.id); setSession(store.createSession(id));
        return json({ok:true});
      }
      const user=session?.user_id?store.user(session.user_id):null;
      if (!user) fail(401,'AUTH_REQUIRED','구글 로그인 후 이용해 주세요.');
      const admin=config.admins.includes(user.email.toLowerCase());
      if (url.pathname==='/api/auth/logout' && req.method==='POST') {
        store.deleteSession(session.id); const fresh=store.createSession(); setSession(fresh); return json({ok:true});
      }
      if (url.pathname==='/api/bookings' && req.method==='GET') {
        bookingProfile(user,admin);
        return json({bookings:store.mine(user.id)});
      }
      if (url.pathname==='/api/bookings' && req.method==='POST') {
        const data=await readBody(req);
        enforceProfile(bookingProfile(user,admin),data);
        if(!Number.isInteger(data.courseId))fail(400,'COURSE_REQUIRED','먼저 과목을 선택해 주세요.');
        return json({booking:store.create(user.id,data,req.headers['idempotency-key'])},201);
      }
      const match=url.pathname.match(/^\/api\/bookings\/(\d+)(\/cancel)?$/);
      if (match && req.method==='POST') {
        const data=await readBody(req);
        const profile=bookingProfile(user,admin);
        if(!match[2])enforceProfile(profile,data);
        return json({booking:match[2]?store.cancel(user.id,Number(match[1]),data.version):store.update(user.id,Number(match[1]),data)});
      }
      if (url.pathname.startsWith('/api/admin/')) {
        if (!admin) fail(403,'FORBIDDEN','교수자만 접근할 수 있습니다.');
        if(url.pathname==='/api/admin/courses'&&req.method==='GET'){
          return json({courses:store.courses(true).map(courseSettings),pools:store.pools().map(pool=>({
            ...pool,officeHours:store.settings(pool.id),
          }))});
        }
        if(url.pathname==='/api/admin/courses'&&req.method==='POST')return json({course:courseSettings(saveCourseSettings(user.id,await readBody(req)))});
        const manage=url.pathname.match(/^\/api\/admin\/courses\/(\d+)\/manage$/);
        if(manage&&req.method==='POST'){
          const courseId=Number(manage[1]),data=await readBody(req);
          if(absenceIdentity&&data.action==='delete'&&store.db.prepare('SELECT 1 FROM proto_absences WHERE course_id=?').get(courseId)) {
            fail(409,'ACADEMIC_RECORDS','유고결석 기록이 있는 과목은 삭제 대신 보존해 주세요.');
          }
          return json(store.manageCourse(user.id,courseId,data,config));
        }
        const courseId=Number(url.searchParams.get('courseId')||1);
        if (url.pathname==='/api/admin/overview' && req.method==='GET') {
          return json({...store.adminOverview(courseId),mailMode:config.mailMode,calendarMode:config.calendarMode});
        }
        if (url.pathname === '/api/admin/assignments' && req.method === 'POST') {
          const booking = store.assignSlot(user.id, courseId, await readBody(req), req.headers['idempotency-key']);
          return json({booking},201);
        }
        if (url.pathname==='/api/admin/settings' && req.method==='GET') return json(store.settings(store.course(courseId).pool_id));
        if (url.pathname==='/api/admin/guidance' && req.method==='POST') return json(store.saveGuidance(user.id,await readBody(req)));
        if (url.pathname==='/api/admin/settings' && req.method==='POST') return json(store.saveSettings(user.id,await readBody(req),store.course(courseId).pool_id));
        if(url.pathname==='/api/admin/exceptions'&&req.method==='GET')return json({exceptions:store.exceptions(courseId)});
        if(url.pathname==='/api/admin/exceptions'&&req.method==='POST'){const data=await readBody(req);return json(store.setDay(user.id,data.date,data.closed,data.reason,courseId));}
        const cancelMatch=url.pathname.match(/^\/api\/admin\/bookings\/(\d+)\/cancel$/);
        if(cancelMatch&&req.method==='POST'){const data=await readBody(req);return json({booking:store.adminCancel(user.id,Number(cancelMatch[1]),data.version,data.reason)});}
        if(url.pathname==='/api/admin/calendar/retry'&&req.method==='POST'){
          const data=await readBody(req),row=store.db.prepare('SELECT state FROM calendar_sync WHERE booking_id=?').get(Number(data.id));
          if(!row||!['failed','uncertain'].includes(row.state))fail(409,'CALENDAR_STATE','캘린더 동기화 상태를 다시 확인해 주세요.');
          store.db.prepare("UPDATE calendar_sync SET state='pending',attempts=0,available=? WHERE booking_id=?").run(now,Number(data.id));return json({ok:true});
        }
        const feedbackMatch=url.pathname.match(/^\/api\/admin\/bookings\/(\d+)\/feedback$/);
        if(feedbackMatch&&req.method==='POST')return json({feedback:store.saveFeedback(user.id,Number(feedbackMatch[1]),await readBody(req))});
        if(url.pathname==='/api/admin/export'&&req.method==='GET'){
          const date=url.searchParams.get('date')||undefined,id=url.searchParams.has('id')?Number(url.searchParams.get('id')):undefined;
          const markdown=store.markdown({date,id,courseId:url.searchParams.has('courseId')?courseId:undefined});
          res.writeHead(200,{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="office-hours-${id?'booking-'+id:date||'all'}.md"`});
          return res.end(markdown);
        }
        if (url.pathname==='/api/admin/day' && req.method==='GET') return json({...store.adminData(url.searchParams.get('date'),courseId),mailMode:config.mailMode,calendarMode:config.calendarMode});
        if (url.pathname==='/api/admin/day' && req.method==='POST') {
          const data=await readBody(req); return json(store.setDay(user.id,data.date,data.closed,data.reason,courseId));
        }
        if (url.pathname==='/api/admin/mail/resolve' && req.method==='POST') {
          const data=await readBody(req);
          if (!['retry','sent','skipped'].includes(data.action)) fail(400,'ACTION','처리 방법을 확인해 주세요.');
          const item=store.db.prepare('SELECT * FROM outbox WHERE id=?').get(Number(data.id));
          if (!item || !['failed','uncertain'].includes(item.state)) fail(409,'MAIL_STATE','처리할 발송 기록을 다시 확인해 주세요.');
          store.tx(()=>{
            store.db.prepare('UPDATE outbox SET state=?,attempts=0,available=?,updated=?,error=NULL WHERE id=?').run(data.action==='retry'?'pending':data.action,now,now,item.id);
            store.log(user.id,`mail_${data.action}`,{id:item.booking_id});
          });
          return json({ok:true});
        }
      }
      fail(404,'NOT_FOUND','요청을 찾을 수 없습니다.');
    } catch (error) {
      if (!(error instanceof AppError)) console.error('Request failed:',error.code || error.name);
      json({error:{code:error instanceof AppError?error.code:'SERVER_ERROR',message:error instanceof AppError?error.message:'처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'}},error instanceof AppError?error.status:500);
    }
  });
  server.requestTimeout=15000;
  server.headersTimeout=10000;
  if(absenceApi)server.once('close',absenceApi.close);
  return {server,store,absence,absenceWorker:runtime?.worker};
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const config=loadConfig(), app=createApp(config), worker=new MailWorker(app.store,config),calendarWorker=new CalendarWorker(app.store,config);
  app.server.listen(config.port,config.host,()=>{
    console.log(`Office Hours: ${config.origin} (${config.demo?'local demo':'Google sign-in'}, mail=${config.mailMode})`);
    worker.start();calendarWorker.start();app.absenceWorker?.start();
  });
  const stop=()=>{ worker.stop();calendarWorker.stop();app.absenceWorker?.stop();app.server.close(()=>{app.store.close();process.exit(0);}); };
  process.on('SIGINT',stop); process.on('SIGTERM',stop);
}
