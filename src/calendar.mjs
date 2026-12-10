import {spawn} from 'node:child_process';
export class CalendarError extends Error{constructor(message,uncertain=false){super(message);this.uncertain=uncertain;}}
export function gogCalendar(config,args,spawnProcess=spawn){
  return new Promise((resolve,reject)=>{
    const child=spawnProcess(config.gogExecutable,['calendar',...args,'--account',config.calendarAccount,'--json','--no-input'],{shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let out='',err='',done=false;
    const finish=(e,value)=>{if(done)return;done=true;clearTimeout(timer);e?reject(e):resolve(value);};
    const timer=setTimeout(()=>{child.kill();finish(new CalendarError('캘린더 응답 시간 초과',true));},45000);
    child.stdout.on('data',d=>out=(out+d).slice(-100000));child.stderr.on('data',d=>err=(err+d).slice(-10000));
    child.on('error',()=>finish(new CalendarError('gog 캘린더 실행 실패')));
    child.on('close',code=>{
      if(code!==0){if(args[0]==='delete'&&/\b(404|410)\b/.test(err))return finish(null,{deleted:true});return finish(new CalendarError('캘린더 권한·연결 확인 필요',!/invalid_grant|\b(400|401|403|429)\b/i.test(err)));}
      try{finish(null,out.trim()?JSON.parse(out):{});}catch{finish(new CalendarError('캘린더 응답 확인 필요',true));}
    });
  });
}
export class CalendarWorker{
  constructor(store,config,run=args=>gogCalendar(config,args)){this.store=store;this.config=config;this.run=run;this.busy=false;}
  async once(){
    if(this.config.calendarMode!=='gog'||this.busy)return false;
    this.busy=true;const db=this.store.db,now=this.store.clock();
    try{
      const job=this.store.tx(()=>{
        db.prepare("UPDATE calendar_sync SET state='uncertain',error='작업 중단 후 캘린더 확인 필요' WHERE state='syncing' AND updated<?").run(now-120000);
        const j=db.prepare("SELECT * FROM calendar_sync WHERE state IN ('pending','retry','uncertain') AND attempts<5 AND available<=? ORDER BY updated,booking_id LIMIT 1").get(now);
        if(j)db.prepare("UPDATE calendar_sync SET state='syncing',attempts=attempts+1,updated=? WHERE booking_id=?").run(now,j.booking_id);
        return j;
      });
      if(!job)return false;
      let eventId=job.event_id;
      try{
        const b=this.store.booking(job.booking_id),slot=this.store.appointmentSlot(b);
        const marker=db.prepare("SELECT value FROM app_meta WHERE key='calendar-instance'").get().value+'-'+b.id;
        if(!eventId){
          const until=new Date(Date.parse(b.date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
          const found=await this.run(['events',this.config.calendarId,'--from',b.date+'T00:00:00+09:00','--to',until+'T00:00:00+09:00','--private-prop-filter','officeHoursBooking='+marker,'--max','10']);
          const events=Array.isArray(found)?found:found.events||found.items||[];
          if(events.length>1)throw new CalendarError('같은 예약의 캘린더 일정이 여러 개입니다. 확인 필요',true);
          eventId=events[0]?.id;
          if(!eventId&&job.state==='uncertain')throw new CalendarError('이전 생성 결과 불명: 캘린더 확인 후 수동 재시도',true);
        }
        if(b.state==='cancelled'){
          if(eventId)await this.run(['delete',this.config.calendarId,eventId,'--force','--send-updates','none']);
        }else{
          const summary=`[오피스아워] ${this.store.course(b.course_id).title} · ${b.name}`;
          const payload=['--summary',summary,'--from',`${b.date}T${slot.start}:00+09:00`,'--to',`${b.date}T${slot.end}:00+09:00`,'--location',b.location||this.store.location,'--description',`예약 #${b.id}\n${this.store.origin}/#admin`,'--visibility','private','--send-updates','none','--private-prop','officeHoursBooking='+marker];
          const result=await this.run(eventId?['update',this.config.calendarId,eventId,...payload]:['create',this.config.calendarId,...payload]);
          const id=result.id||result.event?.id||result.data?.id||eventId;
          if(!id)throw new CalendarError('캘린더 일정 ID 확인 필요',true);
          eventId=id;
        }
        const latest=db.prepare('SELECT version FROM calendar_sync WHERE booking_id=?').get(b.id);
        db.prepare('UPDATE calendar_sync SET event_id=?,state=?,attempts=0,error=NULL,updated=? WHERE booking_id=?').run(eventId||null,latest.version===job.version?'synced':'pending',this.store.clock(),b.id);
      }catch(e){
        const attempts=job.attempts+1,state=e instanceof CalendarError&&!e.uncertain?(attempts>=5?'failed':'retry'):'uncertain';
        db.prepare('UPDATE calendar_sync SET event_id=?,state=?,error=?,available=?,updated=? WHERE booking_id=?').run(eventId||null,state,e instanceof CalendarError?e.message:'캘린더 결과 확인 필요',now+60000*Math.min(attempts,10),this.store.clock(),job.booking_id);
      }
      return true;
    }finally{this.busy=false;}
  }
  start(){this.timer=setInterval(()=>this.once().catch(()=>console.error('Calendar worker failed; inspect sync status.')),5000);this.timer.unref();}
  stop(){clearInterval(this.timer);}
}
