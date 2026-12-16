import test from 'node:test';
import assert from 'node:assert/strict';
import {forward} from '../api/gateway.js';
const env={BACKEND_ORIGIN:'https://backend.example',API_PROXY_SECRET:'test-only-placeholder-secret-32-chars'};
function res(){return {headers:{},statusCode:200,setHeader(k,v){this.headers[k]=v;},end(v){this.body=v;}};}
test('fixed backend takes priority when healthy and a failed write is never replayed through another route',async()=>{
  for(const healthy of [false,true]){
    const fixed='https://node-'+healthy+'.example:8443';
    const writes=[];
    const r=res();
    await forward({url:'/api/bookings',method:'POST',headers:{},body:{}},r,{...env,BACKEND_FIXED_ORIGIN:fixed},async(url,opts)=>{
      if(String(url)===fixed+'/healthz')return Response.json({ok:healthy});
      if(String(url)===env.BACKEND_ORIGIN+'/healthz')return Response.json({ok:true});
      writes.push(new URL(url).origin);
      throw Error('connection lost');
    });
    assert.deepEqual(writes,[healthy?fixed:env.BACKEND_ORIGIN]);
    assert.equal(r.statusCode,502);
  }
});
test('Vercel rewrites nested API requests and preserves their query parameters',async()=>{
  const r=res();
  await forward({url:'/api/gateway?__office_path=admin%2Fday&courseId=2',method:'GET',headers:{}},r,env,async url=>{
    assert.equal(url.href,env.BACKEND_ORIGIN+'/api/admin/day?courseId=2');
    return Response.json({});
  });
  assert.equal(r.statusCode,200);
});
test('gateway forwards session, origin and CSRF to fixed backend and returns cookie',async()=>{
 const r=res();let called;
 await forward({url:'/api/admin/day?date=2026-11-12&courseId=2',method:'POST',headers:{cookie:'oh_session=test',origin:'https://office.vercel.app','x-csrf-token':'csrf','content-type':'application/json','x-office-proxy':'spoofed'},body:{closed:true}},r,env,async(url,opts)=>{called={url,opts};return new Response('{"ok":true}',{headers:{'Content-Type':'application/json','Set-Cookie':'oh_session=next; Path=/; HttpOnly; Secure; SameSite=Lax'}});});
 assert.equal(called.url.origin,env.BACKEND_ORIGIN);assert.equal(called.url.pathname,'/api/admin/day');assert.equal(called.opts.headers['X-Office-Proxy'],env.API_PROXY_SECRET);assert.equal(called.opts.headers.origin,'https://office.vercel.app');assert.equal(called.opts.headers.cookie,'oh_session=test');assert.match(r.headers['Set-Cookie'][0],/Secure/);assert.equal(r.headers['Cache-Control'],'no-store');
});
test('gateway fails closed without configuration and never follows upstream redirect',async()=>{
 let calls=0;const request=async()=>{calls++;return new Response('',{status:302,headers:{location:'https://elsewhere.example'}});};const r=res();await forward({url:'/api/bootstrap',method:'GET',headers:{}},r,{},request);assert.equal(r.statusCode,503);assert.equal(calls,0);
 const r2=res();await forward({url:'/api/bootstrap',method:'GET',headers:{}},r2,env,request);assert.equal(r2.statusCode,502);assert.equal(calls,1);
});
test('gateway limits body, methods, origin configuration and error disclosure',async()=>{
 for(const [req,settings,expected] of [[{url:'/api/x',method:'DELETE',headers:{}},env,405],[{url:'/api/x',method:'POST',headers:{},body:'x'.repeat(100001)},env,413],[{url:'/api/x',method:'GET',headers:{}},{...env,BACKEND_ORIGIN:'http://backend.example'},502]]){const r=res();await forward(req,r,settings,()=>{throw Error('private upstream data');});assert.equal(r.statusCode,expected);assert.doesNotMatch(String(r.body),/private upstream data/);}
});
test('gateway returns JSON for upstream HTML errors and never replays a write',async()=>{
 for(const [status,type] of [[530,'text/html; charset=utf-8'],[200,'text/html'],[200,'application/json']]){
   const r=res();let calls=0;
   await forward({url:'/api/absence/admin/absences/test',method:'POST',headers:{},body:{}},r,env,async()=>{
     calls++;
     return new Response('<!doctype html>tunnel error',{status,headers:{'Content-Type':type,'Set-Cookie':'edge_cookie=private'}});
   });
   assert.equal(calls,1);
   assert.equal(r.statusCode,502);
   assert.match(r.headers['Content-Type'],/^application\/json\b/);
   assert.equal(r.headers['Set-Cookie'],undefined);
   assert.equal(JSON.parse(r.body).error.code,'GATEWAY');
   assert.doesNotMatch(String(r.body),/tunnel error/);
 }
});
test('gateway preserves Markdown only for the successful export route',async()=>{
 const markdown=()=>new Response('# 상담 기록',{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename="export.md"'}});
 const r=res();
 await forward({url:'/api/admin/export?courseId=1',method:'GET',headers:{}},r,env,async()=>markdown());
 assert.equal(r.statusCode,200);
 assert.equal(r.headers['content-type'],'text/markdown; charset=utf-8');
 assert.equal(r.headers['content-disposition'],'attachment; filename="export.md"');
 assert.equal(String(r.body),'# 상담 기록');
 const blocked=res();
 await forward({url:'/api/bootstrap',method:'GET',headers:{}},blocked,env,async()=>markdown());
 assert.equal(blocked.statusCode,502);
});
test('only an absence chunk route permits a 512 KiB encoded PDF slice',async()=>{
 const id='9c795b2b-3071-4c82-9340-8bb94d77d048',path='absence/absences/'+id+'/documents/chunk';
 const body={uploadId:id,fileIndex:0,offset:0,base64:Buffer.alloc(512*1024).toString('base64')};
 const ok=res();
 await forward({url:'/api/gateway?__office_path='+encodeURIComponent(path),method:'POST',headers:{},body},ok,env,async(url,options)=>{
   assert.equal(url.pathname,'/api/'+path);
   assert.equal(JSON.parse(options.body).base64,body.base64);
   return Response.json({received:512*1024});
 });
 assert.equal(ok.statusCode,200);
 for(const [target,payload] of [['/api/'+path,'a'.repeat(720001)],['/api/absence/absences/'+id+'/documents/finish',body]]){
   const blocked=res();
   await forward({url:target,method:'POST',headers:{},body:payload},blocked,env,async()=>assert.fail('oversized request forwarded'));
   assert.equal(blocked.statusCode,413);
 }
});

test('false-negative fixed health probe and an expired fallback still permit one attempt on fixed',async()=>{
  const fixed='https://fixed-recovery.example:8443';
  const fallback='https://expired-quick-tunnel.example';
  const requests=[];
  const request=async(url,options)=>{
    requests.push([String(url),options.method??'GET']);
    if(String(url)===fixed+'/healthz')throw new DOMException('probe missed its deadline','TimeoutError');
    if(String(url)===fallback+'/healthz')return new Response('<html>tunnel gone</html>',{status:503});
    assert.equal(String(url),fixed+'/api/bookings');
    return Response.json({booked:true});
  };
  const config={...env,BACKEND_ORIGIN:fallback,BACKEND_FIXED_ORIGIN:fixed};
  for(let i=0;i<2;i++){
    const r=res();
    await forward({url:'/api/bookings',method:'POST',headers:{},body:{}},r,config,request);
    assert.equal(r.statusCode,200);
    assert.deepEqual(JSON.parse(r.body),{booked:true});
  }
  assert.deepEqual(requests,[
    [fixed+'/healthz','GET'],
    [fallback+'/healthz','GET'],
    [fixed+'/api/bookings','POST'],
    [fixed+'/api/bookings','POST'],
  ]);
});

test('an unsuccessful API request invalidates a previously verified fallback route',async()=>{
  const fixed='https://fixed-recheck.example:8443';
  const fallback='https://backup-recheck.example';
  let fixedHealthy=false;
  const requests=[];
  const request=async(url,options)=>{
    requests.push([String(url),options.method??'GET']);
    if(String(url)===fixed+'/healthz')return Response.json({ok:fixedHealthy});
    if(String(url)===fallback+'/healthz')return Response.json({ok:true});
    if(String(url)===fallback+'/api/bookings')return new Response('<html>tunnel reset</html>',{status:502});
    assert.equal(String(url),fixed+'/api/bookings');
    return Response.json({booked:true});
  };
  const config={...env,BACKEND_ORIGIN:fallback,BACKEND_FIXED_ORIGIN:fixed};
  const req={url:'/api/bookings',method:'POST',headers:{},body:{}};
  const first=res();
  await forward(req,first,config,request);
  assert.equal(first.statusCode,502);
  fixedHealthy=true;
  const second=res();
  await forward(req,second,config,request);
  assert.equal(second.statusCode,200);
  assert.deepEqual(requests,[
    [fixed+'/healthz','GET'],
    [fallback+'/healthz','GET'],
    [fallback+'/api/bookings','POST'],
    [fixed+'/healthz','GET'],
    [fixed+'/api/bookings','POST'],
  ]);
});

test('fallback health is checked again after five seconds without waiting a minute',async t=>{
  t.mock.method(Date,'now',()=>now);
  let now=3_000;
  const fixed='https://fixed-quick-recheck.example:8443';
  const fallback='https://fallback-quick-recheck.example';
  const probes=[];
  const apis=[];
  const request=async url=>{
    const target=new URL(url);
    if(target.pathname==='/healthz'){
      probes.push(target.origin);
      return Response.json({ok:target.origin===fallback||now>=8_001});
    }
    apis.push(target.origin);
    return Response.json({ok:true});
  };
  const config={...env,BACKEND_ORIGIN:fallback,BACKEND_FIXED_ORIGIN:fixed};
  for(const time of [3_000,7_999,8_001]){
    now=time;
    const r=res();
    await forward({url:'/api/bootstrap',method:'GET',headers:{}},r,config,request);
    assert.equal(r.statusCode,200);
  }
  assert.deepEqual(probes,[fixed,fallback,fixed]);
  assert.deepEqual(apis,[fallback,fallback,fixed]);
});

test('equivalent fixed and fallback origins skip health checks and keep all POST data',async()=>{
  const fixed='https://same-backend.example:8443';
  const r=res();
  let calls=0;
  await forward({url:'/api/bookings',method:'POST',headers:{'idempotency-key':'client-id'},body:{courseId:3}},r,{...env,BACKEND_ORIGIN:fixed+'/',BACKEND_FIXED_ORIGIN:fixed},async(url,options)=>{
    calls++;
    assert.equal(url.href,fixed+'/api/bookings');
    assert.equal(options.method,'POST');
    assert.equal(options.headers['idempotency-key'],'client-id');
    assert.deepEqual(JSON.parse(options.body),{courseId:3});
    return Response.json({ok:true});
  });
  assert.equal(calls,1);
  assert.equal(r.statusCode,200);
});

test('concurrent requests during a cold start share the distinct-origin probes',async()=>{
  const fixed='https://fixed-concurrent.example:8443';
  const config={...env,BACKEND_FIXED_ORIGIN:fixed};
  let probes=0;
  let apiCalls=0;
  const request=async url=>{
    if(String(url)===fixed+'/healthz')probes++;
    else{
      assert.equal(String(url),fixed+'/api/bootstrap');
      apiCalls++;
    }
    return Response.json({ok:true});
  };
  const responses=[res(),res()];
  await Promise.all(responses.map(r=>forward({url:'/api/bootstrap',method:'GET',headers:{}},r,config,request)));
  assert.deepEqual(responses.map(r=>r.statusCode),[200,200]);
  assert.equal(probes,1);
  assert.equal(apiCalls,2);
});
