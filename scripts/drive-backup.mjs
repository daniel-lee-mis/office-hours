import {execFile} from 'node:child_process';
import {constants,createCipheriv,createDecipheriv,createHash,createPrivateKey,createPublicKey,privateDecrypt,publicEncrypt,randomBytes} from 'node:crypto';
import {constants as fsConstants} from 'node:fs';
import {copyFile,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {backup,DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {loadConfig} from '../src/config.mjs';
import {DriveEvidenceFiles} from '../src/absence-runtime.mjs';

const run=promisify(execFile);
const folderName='Office Hours - Encrypted DB Backups';
const folderType='application/vnd.google-apps.folder';
const driveId=/^[\w-]{10,160}$/;
const snapshotName=/^office-hours-db-(\d{4}-\d{2}-\d{2})\.ohdb$/;
const magic=Buffer.from('OHDB1');
const padding={padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'};
const day=24*60*60*1000;
const backupDates=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Seoul',dateStyle:'short'});

async function scratch(root,operation){
  const directory=await mkdtemp(join(root,'office-hours-backup-'));
  try{return await operation(directory);}
  finally{await rm(directory,{recursive:true,force:true});}
}

function verifyDatabase(file){
  const database=new DatabaseSync(file,{readOnly:true});
  try{
    if(database.prepare('PRAGMA quick_check').get().quick_check!=='ok')throw Error('SQLite integrity check failed');
    const tables=database.prepare("SELECT COUNT(*) AS total FROM sqlite_master WHERE type='table' AND name IN ('courses','bookings','proto_absences')").get();
    if(tables.total!==3)throw Error('The backup does not contain the expected database tables');
  }finally{database.close();}
}

function seal(bytes,key){
  const secret=randomBytes(32);
  const nonce=randomBytes(12);
  try{
    const wrapped=publicEncrypt({key,...padding},secret);
    const size=Buffer.alloc(2);
    size.writeUInt16BE(wrapped.length);
    const header=Buffer.concat([magic,size,wrapped,nonce]);
    const cipher=createCipheriv('aes-256-gcm',secret,nonce);
    cipher.setAAD(header);
    const body=Buffer.concat([cipher.update(bytes),cipher.final()]);
    return Buffer.concat([header,cipher.getAuthTag(),body]);
  }finally{secret.fill(0);}
}

function inspectEnvelope(bytes){
  if(bytes.length<magic.length+2||!bytes.subarray(0,magic.length).equals(magic))throw Error('Unknown backup format');
  const keyStart=magic.length+2;
  const keyEnd=keyStart+bytes.readUInt16BE(magic.length);
  const headerEnd=keyEnd+12;
  if(keyEnd===keyStart||bytes.length<=headerEnd+16)throw Error('Incomplete backup');
  return {keyStart,keyEnd,headerEnd};
}

function openEnvelope(bytes,key){
  const {keyStart,keyEnd,headerEnd}=inspectEnvelope(bytes);
  const secret=privateDecrypt({key,...padding},bytes.subarray(keyStart,keyEnd));
  try{
    const cipher=createDecipheriv('aes-256-gcm',secret,bytes.subarray(keyEnd,headerEnd));
    cipher.setAAD(bytes.subarray(0,headerEnd));
    cipher.setAuthTag(bytes.subarray(headerEnd,headerEnd+16));
    return Buffer.concat([cipher.update(bytes.subarray(headerEnd+16)),cipher.final()]);
  }finally{secret.fill(0);}
}

export async function readBackupPrivateKey(){
  const chunks=[];
  for await(const chunk of process.stdin)chunks.push(chunk);
  const encoded=Buffer.concat(chunks);
  const privateBytes=Buffer.from(encoded.toString().trim(),'base64');
  encoded.fill(0);
  try{return createPrivateKey({key:privateBytes,format:'der',type:'pkcs8'});}
  finally{privateBytes.fill(0);for(const chunk of chunks)chunk.fill(0);}
}

async function restore(file,root,destination){
  const key=await readBackupPrivateKey();
  const bytes=openEnvelope(await readFile(file),key);
  try{
    await scratch(root,async directory=>{
      const db=join(directory,'restored.sqlite');
      await writeFile(db,bytes,{flag:'wx',mode:0o600});
      verifyDatabase(db);
      if(destination)await copyFile(db,destination,fsConstants.COPYFILE_EXCL);
    });
  }finally{bytes.fill(0);}
  console.log('Decrypted backup restored to an isolated SQLite database; integrity and table checks passed.');
}

async function list(drive,parent,query='trashed = false'){
  const files=[];
  let token;
  do{
    const page=await drive.drive(['ls','--parent='+parent,'--query='+query,'--max=100',...(token?['--page='+token]:[])]);
    if(!Array.isArray(page.files))throw Error('Unrecognized Drive file listing');
    files.push(...page.files);
    token=page.nextPageToken;
  }while(token);
  return files;
}

async function checkFolder(drive,id,evidenceFolder,expectedName=folderName){
  if(!driveId.test(id)||id===evidenceFolder)throw Error('Backup folder must be separate from evidence storage');
  const {file}=await drive.drive(['get',id]);
  if(file?.id!==id||file.name!==expectedName||file.mimeType!==folderType||file.trashed)throw Error('Invalid Drive backup folder');
  await drive.requirePrivate(id);
}

async function backupFile(drive,folder,id,namePattern=snapshotName){
  if(!driveId.test(id))throw Error('Invalid Drive backup file ID');
  const {file}=await drive.drive(['get',id]);
  if(file?.id!==id||!namePattern.test(file.name)||file.trashed||file.parents?.length!==1||file.parents[0]!==folder){
    throw Error('File does not belong to the dedicated backup folder');
  }
  await drive.requirePrivate(id);
  return file;
}

async function download(drive,folder,id,path,namePattern=snapshotName){
  const file=await backupFile(drive,folder,id,namePattern);
  await drive.drive(['download',id,'--out='+path]);
  const bytes=await readFile(path);
  inspectEnvelope(bytes);
  return {file,bytes};
}

async function initialize(drive,config,settingsFile,keyFile){
  const key=await readFile(keyFile);
  if(createPublicKey({key,format:'der',type:'spki'}).asymmetricKeyType!=='rsa')throw Error('Expected an RSA recovery public key');
  const folders=await list(drive,'root',`trashed = false and name = '${folderName}' and mimeType = '${folderType}'`);
  if(folders.length>1)throw Error('More than one matching backup folder exists');
  const result=folders[0]??await drive.drive(['mkdir',folderName]);
  const id=result.folder?.id??result.file?.id??result.id;
  await checkFolder(drive,id,config.absenceDriveFolder);
  await writeFile(settingsFile,JSON.stringify({folderId:id,publicKey:key.toString('base64')})+'\n',{flag:'wx',mode:0o600});
  console.log(JSON.stringify({backupFolderId:id,private:true}));
}

export async function pruneExpiredBackups(drive,folder,files,now=Date.now(),namePattern=snapshotName){
  let deleted=0;
  const cutoff=now-30*day;
  const cutoffDate=backupDates.format(cutoff);
  for(const entry of files){
    // The list operation omits createdTime. Use the snapshot date to shortlist,
    // then require the file's exact parent, owner, and creation time before deleting.
    const match=namePattern.exec(entry.name);
    if(!match||match[1]>cutoffDate)continue;
    const file=await backupFile(drive,folder,entry.id,namePattern);
    const created=Date.parse(file.createdTime);
    if(!Number.isFinite(created))throw Error('Drive did not return a valid backup creation time');
    if(file.name!==entry.name||created>=cutoff)continue;
    await drive.drive(['delete',file.id,'--permanent','--force']);
    deleted++;
  }
  return deleted;
}

async function save(drive,config,settings,files){
  const folder=settings.folderId;
  const date=backupDates.format();
  const name=`office-hours-db-${date}.ohdb`;
  const matches=files.filter(file=>file.name===name);
  if(matches.length>1)throw Error('More than one snapshot exists for this date');
  await scratch(process.env.RUNTIME_DIRECTORY||tmpdir(),async directory=>{
    const copied=join(directory,'downloaded.ohdb');
    if(matches.length){
      await download(drive,folder,matches[0].id,copied);
    }else{
      const snapshot=join(directory,'snapshot.sqlite');
      const database=new DatabaseSync(config.databasePath,{readOnly:true});
      try{await backup(database,snapshot);}finally{database.close();}
      verifyDatabase(snapshot);
      const key=createPublicKey({key:Buffer.from(settings.publicKey,'base64'),format:'der',type:'spki'});
      const plain=await readFile(snapshot);
      let sealed;
      try{sealed=seal(plain,key);}finally{plain.fill(0);}
      const encrypted=join(directory,name);
      await writeFile(encrypted,sealed,{flag:'wx',mode:0o600});
      const created=await drive.drive(['upload',encrypted,'--parent='+folder,'--name='+name,'--mime-type=application/octet-stream']);
      const {file,bytes}=await download(drive,folder,created.file?.id,copied);
      if(!createHash('sha256').update(bytes).digest().equals(createHash('sha256').update(sealed).digest())||file.name!==name){
        throw Error('Uploaded backup did not match the encrypted snapshot');
      }
    }
  });
  const deleted=await pruneExpiredBackups(drive,folder,files);
  console.log(JSON.stringify({snapshot:name,downloadVerified:true,expiredBackupsDeleted:deleted}));
}

async function main(){
  const [action,file,extra,destination]=process.argv.slice(2);
  if(!file||!['initialize','run','fetch','restore'].includes(action))throw Error('Expected initialize, run, fetch, or restore and a path');
  if(action==='restore'){await restore(file,extra,destination);return;}
  const config=loadConfig();
  if(!config.gogExecutable||!config.absenceDriveClient)throw Error('Authorized Google Drive client is required');
  const drive=new DriveEvidenceFiles(config,(command,args,options)=>run(command,args,{...options,timeout:90_000,maxBuffer:1024*1024}));
  if(action==='initialize'){await initialize(drive,config,file,extra);return;}
  const settings=JSON.parse(await readFile(file,'utf8'));
  await checkFolder(drive,settings.folderId,config.absenceDriveFolder);
  const files=await list(drive,settings.folderId);
  if(action==='run'){await save(drive,config,settings,files);return;}
  const latest=files.filter(file=>snapshotName.test(file.name)).sort((a,b)=>b.name.localeCompare(a.name))[0];
  if(!latest)throw Error('No backup files were found');
  const {file:downloaded}=await download(drive,settings.folderId,latest.id,extra);
  console.log(JSON.stringify({snapshot:downloaded.name,private:true}));
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{console.error(`Office Hours backup failed: ${error.message}`);process.exitCode=1;});
}

export {backupDates,checkFolder,download,list,openEnvelope,scratch,seal};
