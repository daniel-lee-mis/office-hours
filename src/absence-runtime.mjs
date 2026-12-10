import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {OAuth2Client} from 'google-auth-library';
import {AbsenceDomain,EVIDENCE_CLOSING_NOTICE,AFTER_SITE_DEADLINE} from './absence-domain.mjs';
import {MailError,sendGog} from './mail.mjs';
import {fail,kstDate} from './rules.mjs';
import {DirectDriveEvidence} from './absence-drive-direct.mjs';
import {DirectEvidenceUploads} from './absence-drive-uploads.mjs';

const run=promisify(execFile);
const pdfType='application/pdf';
const driveId=/^[a-zA-Z0-9_-]{10,160}$/;
const maxBytes=10*1024*1024;
const ownerFolderType='application/vnd.google-apps.folder';
const commandOptions={windowsHide:true,maxBuffer:65536,timeout:9000};
const driveFileScope='https://www.googleapis.com/auth/drive.file';
const identityScopes=new Set(['email','openid','profile','https://www.googleapis.com/auth/userinfo.email','https://www.googleapis.com/auth/userinfo.profile']);

function localDriveAuth(config,execute) {
  let client;
  async function loadClient() {
    if(!config.absenceDriveClient)throw new Error('A dedicated gog Drive client is required');
    const dir=await mkdtemp(path.join(tmpdir(),'hufs-drive-auth-'));
    const tokenFile=path.join(dir,'token.json');
    try {
      await execute(config.gogExecutable,
        ['auth','tokens','export',config.mailAccount,'--client',config.absenceDriveClient,'--out',tokenFile,'--no-input'],commandOptions);
      const token=JSON.parse(await readFile(tokenFile,'utf8'));
      const credentials=JSON.parse(await readFile(config.absenceDirectDrive.gogCredentials,'utf8'));
      const clientSettings=credentials.installed ?? credentials.web ?? credentials;
      if(token.client!==config.absenceDriveClient||token.email?.toLowerCase()!==config.mailAccount.toLowerCase()||
         !Array.isArray(token.scopes)||!token.scopes.includes(driveFileScope)||
         token.scopes.some(scope=>scope!==driveFileScope&&!identityScopes.has(scope))||
         !token.refresh_token||!clientSettings.client_id||!clientSettings.client_secret) {
        throw new Error('Direct uploads require the existing file-only Drive permission');
      }
      const oauth=new OAuth2Client(clientSettings.client_id,clientSettings.client_secret);
      oauth.setCredentials({refresh_token:token.refresh_token});
      return oauth;
    } finally { await rm(dir,{recursive:true,force:true}); }
  }
  return {
    async getAccessToken() {
      client ??= loadClient().catch(error=>{client=undefined;throw error;});
      return (await client).getAccessToken();
    },
  };
}

export class DriveEvidenceFiles {
  constructor(config,execute=run) {
    this.config=config;
    this.execute=execute;
    this.activeScans=0;
    if(config.absenceDirectDrive) {
      const auth=config.absenceDirectDrive.gogCredentials?localDriveAuth(config,execute):undefined;
      this.direct=new DirectDriveEvidence(config.absenceDirectDrive,{owner:config.mailAccount,origin:config.origin,auth});
    }
  }

  async drive(args, literalArguments = []) {
    try {
      const client=this.config.absenceDriveClient?['--client',this.config.absenceDriveClient]:[];
      const positional=literalArguments.length?['--',...literalArguments]:[];
      const {stdout}=await this.execute(this.config.gogExecutable,
        ['drive',...args,...client,'--account',this.config.mailAccount,'--json','--no-input',...positional],commandOptions);
      return stdout.trim()?JSON.parse(stdout):{};
    } catch (error) {
      // Do not surface Drive command output, including path, account, or file metadata.
      if (/Google API error \(404[ )]|googleapi: Error 404|\b404\s+(?:Not Found|File not found)/i.test(error.stderr??'')) {
        const missing=new Error('Evidence file was not found');
        missing.notFound=true;
        throw missing;
      }
      throw new Error('Evidence Drive request failed');
    }
  }

  async requirePrivate(id) {
    if(!driveId.test(id))throw new Error('Invalid evidence storage ID');
    const {permissions,nextPageToken}=await this.drive(['permissions',id]);
    const owner=permissions?.[0];
    if(nextPageToken||permissions?.length!==1||owner?.role!=='owner'||owner?.type!=='user'||
       owner.emailAddress?.toLowerCase()!==this.config.mailAccount.toLowerCase()) {
      throw new Error('Evidence Drive sharing is restricted to its configured owner');
    }
  }

  async checkFolder() {
    const id=this.config.absenceDriveFolder;
    const data=await this.drive(['get',id]);
    if(data.file?.id!==id||data.file?.mimeType!==ownerFolderType)throw new Error('Invalid evidence folder');
    await this.requirePrivate(id);
  }

  async scan(file) {
    if(this.activeScans>=2)fail(503,'EVIDENCE_BUSY','다른 PDF를 검사하고 있습니다. 잠시 후 다시 시도해 주세요.');
    this.activeScans++;
    try {
      await this.execute(this.config.absenceScannerExecutable,[file],{...commandOptions,timeout:14000});
    } catch (error) {
      if(error.code===1)fail(400,'UNSAFE_PDF','안전 검사에서 차단된 PDF입니다. 다른 PDF로 제출해 주세요.');
      if(error.code===3)fail(400,'INVALID_PDF','문서 구조가 올바르지 않거나 비밀번호로 잠긴 PDF입니다.');
      fail(503,'EVIDENCE_SCAN','PDF 안전 검사를 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.');
    } finally { this.activeScans--; }
  }

  async inScratch(callback) {
    const dir=await mkdtemp(path.join(tmpdir(),'hufs-evidence-'));
    try { return await callback(path.join(dir,'document.pdf')); }
    finally { await rm(dir,{recursive:true,force:true}); }
  }

  async scanBytes(bytes) {
    await this.inScratch(async file=>{
      await writeFile(file,bytes,{flag:'wx',mode:0o600});
      await this.scan(file);
    });
  }

  async put(bytes, name=randomUUID()+'.pdf') {
    return this.inScratch(async file=>{
      await writeFile(file,bytes,{flag:'wx',mode:0o600});
      await this.scan(file);
      const parent=this.config.absenceDriveFolder;
      await this.requirePrivate(parent);
      const response=await this.drive(['upload',file,'--parent='+parent,'--name='+name]);
      const id=response.file?.id;
      if(typeof id!=='string'||!driveId.test(id))throw new Error('Missing evidence upload receipt');
      try {
        await this.requirePrivate(id);
      } catch (error) {
        await this.remove(id);
        throw error;
      }
      return id;
    });
  }

  async get(id) {
    await this.requirePrivate(id);
    return this.inScratch(async file=>{
      const data=await this.drive(['get',id]);
      if(data.file?.mimeType!==pdfType)throw new Error('Invalid evidence type');
      await this.drive(['download',id,'--out='+file]);
      if((await stat(file)).size>maxBytes)throw new Error('Invalid evidence size');
      return readFile(file);
    });
  }

  async viewer(key, name) {
    if(key.startsWith('drive-direct:')) {
      if(!this.direct)throw new Error('Direct evidence Drive is not configured');
      return this.direct.viewer(key.slice('drive-direct:'.length),name);
    }
    await this.requirePrivate(key);
    const data=await this.drive(['get',key]);
    if(data.file?.id!==key||data.file?.trashed||data.file?.mimeType!==pdfType)throw new Error('Invalid evidence type');
    if(name&&data.file.name!==name)await this.drive(['rename'],[key,name]);
    return 'https://drive.google.com/file/d/'+key+'/view';
  }

  async remove(id) {
    if(id.startsWith('drive-direct:')) {
      if(!this.direct)throw new Error('Direct evidence Drive is not configured');
      return this.direct.remove(id.slice('drive-direct:'.length));
    }
    if(!driveId.test(id))throw new Error('Invalid evidence storage ID');
    try { await this.drive(['delete',id,'--permanent','--force']); }
    catch (error) { if(!error.notFound)throw error; }
  }
}

const emailOK=value=>typeof value==='string'&&/^[^\s@,<>"\\]+@[^\s@,<>"\\]+\.[^\s@,<>"\\]+$/.test(value)&&!value.endsWith('.invalid');

export class AbsenceWorker {
  constructor(store,domain,config,send=item=>sendGog(config,item),directUploads=null) {
    this.store=store;
    this.domain=domain;
    this.send=send;
    this.busy=false;
    this.maintenanceAt=null;
    this.directUploads=directUploads;
    store.db.exec(`
      CREATE TABLE IF NOT EXISTS absence_mail_delivery (
        id INTEGER PRIMARY KEY REFERENCES proto_mail(id) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'pending',
        attempts INTEGER NOT NULL DEFAULT 0,
        available INTEGER NOT NULL,
        updated INTEGER NOT NULL,
        receipt TEXT
      );
    `);
    // Preserve the text of delivered or potentially delivered messages.
    const updateNotice=store.db.prepare(`
      UPDATE proto_mail AS m SET body=replace(body,?,?)
      WHERE instr(m.body,?)>0
        AND (m.kind='receipt' OR m.kind LIKE 'reminder-daily-%')
        AND NOT EXISTS (
          SELECT 1 FROM absence_mail_delivery d
          WHERE d.id=m.id AND d.state NOT IN ('pending','retry')
        )
    `);
    const oldEvidence='기한까지 PDF를 제출하지 않으면 미제출로 마감되며 해당 수업은 결석 처리됩니다.';
    const oldSupplement='기한이 지나면 보완 제출이 마감됩니다.';
    updateNotice.run(oldEvidence,EVIDENCE_CLOSING_NOTICE,oldEvidence);
    updateNotice.run(oldSupplement,'기한이 지나면 사이트에서 보완 제출이 마감됩니다. '+AFTER_SITE_DEADLINE,oldSupplement);
  }

  claim(now) {
    const {db}=this.store;
    const today=kstDate(now);
    const dayStart=Date.parse(`${today}T00:00:00+09:00`);
    return this.store.tx(()=>{
      db.prepare("UPDATE absence_mail_delivery SET state='uncertain',updated=? WHERE state='sending' AND updated<?").run(now,now-120000);
      db.prepare("INSERT OR IGNORE INTO absence_mail_delivery(id,available,updated) SELECT id,created,created FROM proto_mail WHERE recipient<>''").run();
      db.prepare(`
        UPDATE absence_mail_delivery AS d SET state='skipped',updated=?
        WHERE d.state IN ('pending','retry') AND EXISTS (
          SELECT 1 FROM proto_mail m JOIN proto_absences a ON a.id=m.absence_id
          JOIN proto_students s ON s.id=m.student_id
          WHERE m.id=d.id AND (
            s.retired=1 OR NOT EXISTS (
              SELECT 1 FROM proto_identities i
              WHERE i.student_id=m.student_id AND i.disabled=0 AND i.email=m.recipient
            ) OR m.kind IN ('reminder-7','reminder-1')
            OR (m.kind LIKE 'reminder-daily-%' AND (
              a.state NOT IN ('pending','supplement_requested') OR a.deadline<?
              OR m.kind<>('reminder-daily-'||?||'-'||a.version)
              OR EXISTS (
                SELECT 1 FROM proto_mail previous JOIN absence_mail_delivery pd ON pd.id=previous.id
                WHERE previous.absence_id=m.absence_id AND previous.kind IN ('reminder-7','reminder-1')
                  AND pd.state IN ('sent','sending','uncertain') AND pd.updated>=?
              )
            ))
            OR (m.kind LIKE 'result-%' AND m.kind<>('result-'||a.version))
            OR (m.kind LIKE 'supplement-request-%' AND (a.state<>'supplement_requested'
              OR m.kind<>('supplement-request-'||a.version) OR a.supplement_deadline IS NOT a.deadline OR a.deadline<?))
          )
        )
      `).run(now,now,today,dayStart,now);
      const item=db.prepare(`
        SELECT m.id,m.recipient,m.subject,m.body,d.attempts FROM absence_mail_delivery d
        JOIN proto_mail m ON m.id=d.id
        WHERE d.state IN ('pending','retry') AND d.available<=? ORDER BY m.id LIMIT 1
      `).get(now);
      if(item)db.prepare("UPDATE absence_mail_delivery SET state='sending',attempts=attempts+1,updated=? WHERE id=?").run(now,item.id);
      return item;
    });
  }

  async once() {
    if(this.busy)return false;
    this.busy=true;
    const now=this.store.clock();
    try {
      if(this.maintenanceAt===null||now>=this.maintenanceAt) {
        await this.domain.maintenance(now);
        this.maintenanceAt=now+60000;
        // Quarantine cleanup should not hold up exam/attendance email delivery.
        this.directUploads?.maintenance(now).catch(()=>console.error('Direct evidence maintenance failed.'));
      }
      const item=this.claim(now);
      if(!item)return false;
      let state='skipped',receipt=null;
      if(emailOK(item.recipient)) {
        try {
          const result=await this.send(item);
          if(!result?.id)throw new MailError('Missing absence mail receipt',true);
          state='sent';
          receipt=result.id;
        } catch (error) {
          state=!(error instanceof MailError)||error.uncertain?'uncertain':item.attempts>=4?'failed':'retry';
        }
      }
      const retryAt=now+Math.min(3600000,60000*2**item.attempts);
      this.store.db.prepare('UPDATE absence_mail_delivery SET state=?,available=?,updated=?,receipt=? WHERE id=?')
        .run(state,retryAt,this.store.clock(),receipt,item.id);
      return true;
    } finally { this.busy=false; }
  }

  start() {
    const tick=()=>this.once().catch(()=>console.error('Absence worker tick failed.'));
    this.timer=setInterval(tick,5000);
    this.timer.unref();
    tick();
  }

  stop() { clearInterval(this.timer); }
}

export function setupProductionAbsence(store,config) {
  if(!driveId.test(config.absenceDriveFolder??'')||!path.isAbsolute(config.absenceScannerExecutable??'')||
     config.mailMode!=='gog'||!emailOK(config.mailAccount)||!config.gogExecutable) {
    throw new Error('Absence Drive, PDF scanner, and Gmail require explicit configuration');
  }
  const files=new DriveEvidenceFiles(config);
  const domain=new AbsenceDomain(store,{files,production:true,purgeEnabled:config.absencePurgeEnabled});
  const directUploads=files.direct?new DirectEvidenceUploads(store,domain,files.direct,bytes=>files.scanBytes(bytes)):null;
  return {domain,directUploads,worker:new AbsenceWorker(store,domain,config,undefined,directUploads)};
}
