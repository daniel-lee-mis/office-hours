import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../src/server.mjs';
import {loadConfig} from '../src/config.mjs';
import {Store} from '../src/database.mjs';
import http from 'node:http';
const now=Date.parse('2026-11-06T10:00:00+09:00');
test('only the professor can publish guidance and stale edits cannot overwrite it',async t=>{
  const {client}=await fixture(t), student=client(), prof=client();
  await student.login();await prof.login('prof','professor@example.invalid');
  const settings=(await prof.call('/api/bootstrap')).data.guidance;
  const changes={...settings,common:'첫 줄\n둘째 줄'};
  changes.entries['기타'].example='';
  const route='/api/admin/guidance';
  assert.equal((await student.call(route,changes)).status,403);
  assert.equal((await prof.call(route,{...changes,common:'  '})).status,400);
  assert.equal((await prof.call(route,changes)).status,200);
  assert.equal((await prof.call(route,changes)).status,409);
  const published=(await student.call('/api/bootstrap')).data.guidance;
  assert.equal(published.common,changes.common);assert.equal(published.entries['기타'].example,'');
});
async function fixture(t, clock = () => now) {
  const config={...loadConfig({GOOGLE_CLIENT_ID:'test-google-client',ADMIN_EMAILS:'professor@example.invalid'}),origin:'http://localhost'};
  const store=new Store(':memory:',{clock});
  const {server}=createApp(config,{store,verifyIdentity:async raw=>JSON.parse(raw)});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}`;
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));store.close();});
  const client=()=>({cookie:'',csrf:'',nonce:'',async call(route,body,overrides={}){
    const headers={Cookie:this.cookie,...(body===undefined?{}:{Origin:config.origin,'Content-Type':'application/json','X-CSRF-Token':this.csrf}),...overrides};
    const response=await fetch(url+route,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body)});
    const set=response.headers.get('set-cookie');if(set)this.cookie=set.split(';')[0];
    const data=await response.json();if(data.csrf){this.csrf=data.csrf;this.nonce=data.nonce;}
    return {status:response.status,data};
  },async login(id='student',email='personal@example.invalid'){
    await this.call('/api/bootstrap');const r=await this.call('/api/auth/google',{credential:JSON.stringify({sub:id,email,email_verified:true,nonce:this.nonce})});
    await this.call('/api/bootstrap');return r;
  }});
  return {client,store,url};
}
test('personal Google account accepted, session rotates, no domain restriction',async t=>{
  const {client}=await fixture(t),c=client();await c.call('/api/bootstrap');const before=c.cookie;
  assert.equal((await c.login()).status,200);assert.notEqual(c.cookie,before);
  const r=await c.call('/api/bootstrap');assert.equal(r.data.user.email,'personal@example.invalid');assert.equal(r.data.user.admin,false);
});

test('admin settings reject forged ranges without changing saved settings',async t=>{
  const {client}=await fixture(t),prof=client();await prof.login('prof','professor@example.invalid');
  const route='/api/admin/settings?courseId=1',original=(await prof.call(route)).data;
  for(const [start,end] of [['12:10','13:10'],['12:00','12:45'],['12:00','14:15']]){
    const changed=structuredClone(original);Object.assign(changed.weekly[4],{start,end});
    const response=await prof.call(route,changed);
    assert.equal(response.status,400);assert.equal(response.data.error.code,'INVALID_SCHEDULE');
    assert.deepEqual((await prof.call(route)).data,original);
  }
  const changed=structuredClone(original);changed.weekly[4].end='14:00';
  const saved=await prof.call(route,changed);assert.equal(saved.status,200);assert.equal(saved.data.weekly[4].end,'14:00');
});
test('bad nonce and unverified email rejected',async t=>{
  const {client}=await fixture(t),c=client();await c.call('/api/bootstrap');
  for(const payload of [{nonce:'wrong',email_verified:true},{nonce:c.nonce,email_verified:false}]) {
    const r=await c.call('/api/auth/google',{credential:JSON.stringify({sub:'a',email:'a@example.invalid',...payload})});assert.equal(r.status,401);
  }
});
test('anonymous, missing CSRF, foreign Origin, and non-admin requests blocked',async t=>{
  const {client}=await fixture(t),c=client();assert.equal((await c.call('/api/bookings')).status,401);await c.login();
  assert.equal((await c.call('/api/bookings',{}, {'X-CSRF-Token':''})).status,403);
  assert.equal((await c.call('/api/bookings',{}, {Origin:'https://evil.example'})).status,403);
  assert.equal((await c.call('/api/admin/day?date=2026-11-12')).status,403);
  assert.equal((await c.call('/api/demo/login',{role:'admin'})).status,404);
});
test('simultaneous requests allocate only three seats without duplicate ranks',async t=>{
  const {client,store}=await fixture(t),clients=Array.from({length:10},()=>client());
  await Promise.all(clients.map((c,i)=>c.login('student'+i,`s${i}@example.invalid`)));
  const results=await Promise.all(clients.map((c,i)=>c.call('/api/bookings',{courseId:1,date:'2026-11-12',studentId:'202600'+String(i).padStart(3,'0'),name:'학생'+i,contactPhone:'010-1234-5678',department:'경영',question:'질문'},{'Idempotency-Key':'parallel-unique-key-'+i})));
  assert.equal(results.filter(r=>r.status===201).length,3);assert.equal(results.filter(r=>r.status===409).length,7);
  assert.deepEqual(store.db.prepare("SELECT rank FROM bookings WHERE state='active' ORDER BY rank").all().map(r=>r.rank),[1,2,3]);
});
test('simultaneous long appointments cannot overlap and public options expose no student information',async t=>{
  const {client,store}=await fixture(t),{FLEX_WEEKLY}=await import('../src/schedule.mjs');
  store.saveSettings('prof',{...store.settings(),weekly:FLEX_WEEKLY});
  const clients=Array.from({length:10},()=>client());
  await Promise.all(clients.map((c,i)=>c.login('flex'+i,`flex${i}@example.invalid`)));
  const results=await Promise.all(clients.map((c,i)=>c.call('/api/bookings',{
    courseId:1,date:'2026-11-12',start:'12:00',duration:45,studentId:'FLEX000'+i,name:'학생'+i,
    contactPhone:'010-1234-5678',department:'경영',question:'상담 요청',
  },{'Idempotency-Key':'concurrent-flex-request-'+i})));
  assert.equal(results.filter(r=>r.status===201).length,1);
  assert.equal(results.filter(r=>r.status===409).length,9);
  const guest=client(),publicSchedule=(await guest.call('/api/schedule?courseId=1')).data;
  assert.doesNotMatch(JSON.stringify(publicSchedule),/010-1234|학생0|example.invalid/);
  const booking=results.find(r=>r.status===201).data.booking;
  assert.equal((await guest.call('/api/booking-options?courseId=1&date=2026-11-12&duration=15&bookingId='+booking.id)).status,404);
});
test('HTTP exposes the 24-hour intake cutoff and keeps a separate cancellation window',async t=>{
  const date='2026-11-12',cutoff=Date.parse('2026-11-11T12:00:00+09:00');
  let clock=cutoff-1;
  const {client,store}=await fixture(t,()=>clock);
  const {FLEX_WEEKLY}=await import('../src/schedule.mjs');
  store.saveSettings('prof',{...store.settings(),weekly:FLEX_WEEKLY});
  const student=client(),other=client(),guest=client();
  await student.login();
  await other.login('other','other@example.invalid');
  const optionsPath='/api/booking-options?courseId=1&duration=15&date=';
  const before=await guest.call(optionsPath+date);
  assert.equal(before.data.canBook,true);
  assert.equal(before.data.bookingDeadline,'2026-11-11 12:00');
  assert.equal(before.data.cancellationDeadline,'2026-11-12 11:00');
  assert.ok(before.data.options.length);
  const fields={courseId:1,date,start:'12:00',duration:15,studentId:'202600001',name:'테스트 학생',
    department:'경영',contactPhone:'010-1234-5678',question:'상담 요청'};
  const created=await student.call('/api/bookings',fields,{'Idempotency-Key':'intake-boundary-http'});
  assert.equal(created.status,201);
  const {id,version}=created.data.booking;
  clock=cutoff;
  const closed=await guest.call(optionsPath+date);
  assert.equal(closed.status,200);
  assert.equal(closed.data.canBook,false);
  assert.deepEqual(closed.data.options,[]);
  assert.equal((await student.call(optionsPath+'2026-11-19&bookingId='+id)).data.canBook,false);
  assert.equal((await other.call('/api/bookings',{...fields,start:'12:15'},{'Idempotency-Key':'late-intake-boundary-http'})).status,409);
  assert.equal((await student.call('/api/bookings/'+id,{...fields,version,question:'변경'})).status,409);
  const booking=(await student.call('/api/bookings')).data.bookings[0];
  assert.equal(booking.canChange,false);
  assert.equal(booking.canCancel,true);
  clock=Date.parse('2026-11-12T11:00:00+09:00');
  assert.equal((await student.call('/api/bookings/'+id+'/cancel',{version})).status,200);
});
test('only verified admin email may close a day',async t=>{
  const {client}=await fixture(t),c=client();await c.login('professor','professor@example.invalid');
  assert.equal((await c.call('/api/admin/day',{date:'2026-11-12',closed:true,reason:'휴강'})).status,200);
  const schedule=(await c.call('/api/schedule?courseId=1')).data;assert.equal(schedule.dates[0].operatingClosed,true);
});
test('static resources served with CSP; paths outside public allowlist denied',async t=>{
  const {url}=await fixture(t);const r=await fetch(url);assert.equal(r.status,200);assert.match(r.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  for(const p of ['/.env','/data/office-hours.sqlite','/src/server.mjs'])assert.equal((await fetch(url+p)).status,404);
});
test('malformed absolute request target cannot crash the server',async t=>{
  const {url}=await fixture(t);
  const status=await new Promise((resolve,reject)=>{
    const request=http.request({hostname:'127.0.0.1',port:new URL(url).port,path:'http://[',method:'GET'},res=>{res.resume();resolve(res.statusCode);});
    request.on('error',reject);request.end();
  });
  assert.equal(status,400);assert.equal((await fetch(url+'/healthz')).status,200);
});
test('student cannot read/update schedule, feedback, or export private records',async t=>{
  const {client,store}=await fixture(t),c=client();await c.login();
  const b=store.create('student',{date:'2026-11-12',studentId:'202600001',name:'학생',contactPhone:'010-1234-5678',department:'경영',question:'질문'},'private-feedback-test');
  store.saveFeedback('professor',b.id,{status:'completed',notes:'private-note-secret',nextSteps:'',version:0});
  assert.doesNotMatch(JSON.stringify((await c.call('/api/bookings')).data),/private-note-secret|feedback/);
  for(const path of ['/api/admin/settings','/api/admin/overview?courseId=1','/api/admin/export','/api/admin/export?id='+b.id])assert.equal((await c.call(path)).status,403);
  assert.equal((await c.call(`/api/admin/bookings/${b.id}/feedback`,{status:'completed',notes:'changed',nextSteps:'',version:1})).status,403);
  assert.equal((await c.call('/api/admin/settings',store.settings())).status,403);
});
test('admin export is a UTF-8 markdown attachment containing saved feedback',async t=>{
  const {client,store,url}=await fixture(t),c=client();await c.login('professor','professor@example.invalid');store.upsertIdentity('s','s@example.invalid');
  const b=store.create('s',{date:'2026-11-12',studentId:'202600001',name:'학생',contactPhone:'010-1234-5678',department:'경영',question:'질문'},'admin-export-test-key');
  assert.equal((await c.call(`/api/admin/bookings/${b.id}/feedback`,{status:'completed',notes:'상담 피드백 저장',nextSteps:'다음 단계',version:0})).status,200);
  const r=await fetch(url+'/api/admin/export?id='+b.id,{headers:{Cookie:c.cookie}});
  assert.match(r.headers.get('content-type'),/text\/markdown; charset=utf-8/);assert.match(r.headers.get('content-disposition'),/attachment/);assert.match(await r.text(),/상담 피드백 저장/);
});

test('only professors assign a slot; public and other student views contain no contact data',async t=>{
  const {client}=await fixture(t);
  const route='/api/admin/assignments?courseId=1', input={date:'2026-11-12',rank:3,name:'지정면담대상',phone:'010-1000-2222',email:'target@example.invalid'};
  const key={'Idempotency-Key':'admin-http-assignment-01'};
  const guest=client();await guest.call('/api/bootstrap');assert.equal((await guest.call(route,input,key)).status,401);
  const student=client();await student.login();assert.equal((await student.call(route,input,key)).status,403);
  const prof=client();await prof.login('prof','professor@example.invalid');assert.equal((await prof.call(route,input,key)).status,201);
  const publicDay=(await guest.call('/api/schedule?courseId=1')).data;
  assert.deepEqual(publicDay.dates[0].bookedRanks,[3]);assert.doesNotMatch(JSON.stringify(publicDay),/지정면담대상|010-1000|target@example/);
  assert.deepEqual((await student.call('/api/bookings')).data.bookings,[]);
  const races=await Promise.all(['first','second'].map(suffix=>prof.call(route,
    {date:input.date,rank:2,name:suffix},{'Idempotency-Key':'parallel-assignment-'+suffix})));
  assert.deepEqual(races.map(r=>r.status).sort(),[201,409]);
});
