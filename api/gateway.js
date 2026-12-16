// Vercel Node function: same-origin API gateway to the persistent office-hours server.
const FIXED_PROBE_TIMEOUT_MS=3200;
const FALLBACK_PROBE_TIMEOUT_MS=1200;
const FIXED_ROUTE_TTL_MS=30000;
const FALLBACK_ROUTE_TTL_MS=5000;

let routes;
function httpsOrigin(value) {
  const url=new URL(value);
  if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('Invalid backend origin');
  return url.origin;
}
async function probe(origin,request,timeout,route){
  try{
    const response=await request(origin+'/healthz',{redirect:'error',signal:AbortSignal.timeout(timeout)});
    if(response.ok&&(await response.json()).ok===true)return true;
    console.warn('Backend health check failed',{route,status:response.status});
  }catch(error){
    console.warn('Backend health check failed',{route,code:error?.cause?.code??error?.name});
  }
  return false;
}
function rememberRoute(state,origin){
  const ttl=origin===state.fixed?FIXED_ROUTE_TTL_MS:FALLBACK_ROUTE_TTL_MS;
  state.cached={origin,until:Date.now()+ttl};
}
async function chooseRoute(state,request){
  if(await probe(state.fixed,request,FIXED_PROBE_TIMEOUT_MS,'fixed')){
    rememberRoute(state,state.fixed);
    return state.fixed;
  }
  if(await probe(state.fallback,request,FALLBACK_PROBE_TIMEOUT_MS,'fallback')){
    rememberRoute(state,state.fallback);
    return state.fallback;
  }
  // A slow health probe doesn't establish that the main request will fail.
  // Without a verified fallback, give the preferred route its normal budget once.
  return state.fixed;
}
async function backendRoute(env,request){
  const fallback=httpsOrigin(env.BACKEND_ORIGIN);
  const fixed=env.BACKEND_FIXED_ORIGIN?httpsOrigin(env.BACKEND_FIXED_ORIGIN):fallback;
  if(fixed===fallback)return {origin:fixed,state:null};
  if(!routes||routes.fixed!==fixed||routes.fallback!==fallback)routes={fixed,fallback,cached:null,pending:null};
  const state=routes;
  if(state.cached?.until>Date.now())return {origin:state.cached.origin,state};
  state.cached=null;
  if(!state.pending)state.pending=chooseRoute(state,request).finally(()=>{state.pending=null;});
  return {origin:await state.pending,state};
}
function invalidateRoute(selection,reason){
  if(selection.state?.cached?.origin===selection.origin)selection.state.cached=null;
  const route=selection.origin===selection.state?.fallback?'fallback':'fixed';
  console.warn('Backend API request failed',{route,reason});
}
export async function forward(req,res,env=process.env,request=fetch){
  const fail=(status,message)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify({error:{code:'GATEWAY',message}}));};
  res.setHeader('Cache-Control','no-store');
  let selection;
  try{
    if(!env.BACKEND_ORIGIN||!env.API_PROXY_SECRET||env.API_PROXY_SECRET.length<32)return fail(503,'운영 서버 연결을 준비 중입니다.');
    const incoming=new URL(req.url,'https://placeholder.invalid');
    if(!['GET','POST'].includes(req.method)||!incoming.pathname.startsWith('/api/'))return fail(405,'지원하지 않는 요청입니다.');
    let path=incoming.pathname;
    if(path==='/api/gateway'){
      const route=incoming.searchParams.get('__office_path');
      if(!route || !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(route))return fail(404,'요청 주소를 확인해 주세요.');
      path='/api/'+route;
    }
    incoming.searchParams.delete('__office_path');
    const headers={'X-Office-Proxy':env.API_PROXY_SECRET};
    for(const key of ['cookie','origin','content-type','x-csrf-token','idempotency-key'])if(req.headers[key])headers[key]=req.headers[key];
    // Vercel supplies this header; the backend trusts it only with the shared gateway key.
    if(req.headers['x-vercel-forwarded-for'])headers['X-Office-Client-IP']=String(req.headers['x-vercel-forwarded-for']).split(',')[0].trim();
    let body;
    if(req.method==='POST'){
      const limit=/^\/api\/absence\/absences\/[a-f0-9-]{36}\/documents\/chunk$/.test(path)?720000:100000;
      if(req.body!==undefined)body=typeof req.body==='string'||Buffer.isBuffer(req.body)?req.body:JSON.stringify(req.body);
      else{const chunks=[];let size=0;for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>limit)return fail(413,'입력 내용이 너무 깁니다.');chunks.push(bytes);}body=Buffer.concat(chunks,size);}
      if(Buffer.byteLength(body)>limit)return fail(413,'입력 내용이 너무 깁니다.');
    }
    selection=await backendRoute(env,request);
    const target=new URL(selection.origin);target.pathname=path;target.search=incoming.search;
    const slowEvidence=/^\/api\/absence\/(?:absences\/[a-f0-9-]{36}\/documents\/finish|admin\/files\/[a-f0-9-]{36})$/.test(path);
    const upstream=await request(target,{method:req.method,headers,body,redirect:'manual',signal:AbortSignal.timeout(slowEvidence?55000:20000)});
    if(upstream.status>=300&&upstream.status<400){
      invalidateRoute(selection,'redirect');
      return fail(502,'운영 서버 주소를 확인해 주세요.');
    }
    const type=(upstream.headers.get('content-type')||'').split(';',1)[0].trim().toLowerCase();
    const markdown=type==='text/markdown'&&path==='/api/admin/export'&&req.method==='GET'&&upstream.ok;
    if(type!=='application/json'&&!markdown){
      invalidateRoute(selection,'unexpected-content-type');
      return fail(502,'운영 서버에 일시적으로 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.');
    }
    const bytes=Buffer.from(await upstream.arrayBuffer());
    if(!markdown)JSON.parse(bytes);
    // A valid API response can confirm recovery even if both probes timed out.
    // Don't extend a fallback's lifetime while serving requests through it.
    if(selection.state&&selection.origin===selection.state.fixed&&upstream.ok&&!selection.state.cached){
      rememberRoute(selection.state,selection.origin);
    }
    res.statusCode=upstream.status;
    for(const key of ['content-type','content-disposition','x-content-type-options']){const value=upstream.headers.get(key);if(value)res.setHeader(key,value);}
    const cookies=upstream.headers.getSetCookie();if(cookies.length)res.setHeader('Set-Cookie',cookies);
    res.end(bytes);
  }catch(error){
    if(selection)invalidateRoute(selection,error?.cause?.code??error?.name);
    return fail(502,'운영 서버에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
}
export default function handler(req,res){return forward(req,res);}
