import assert from 'node:assert/strict';
import test from 'node:test';
import {pruneExpiredBackups} from '../scripts/drive-backup.mjs';

const folder='backupFolderId';
const now=Date.parse('2026-11-27T03:30:00+09:00');

test('retention uses verified Drive creation times even when absent from listings',async()=>{
  const expired={id:'expiredFileId',name:'office-hours-db-2026-10-27.ohdb'};
  const fresh={id:'recentFileId',name:'office-hours-db-2026-10-28.ohdb'};
  const deleted=[];
  const privateChecks=[];
  const drive={
    requirePrivate:async id=>privateChecks.push(id),
    async drive([action,id,...options]){
      if(action==='delete'){
        assert.deepEqual(options,['--permanent','--force']);
        deleted.push(id);
        return {};
      }
      assert.equal(action,'get');
      const original=id===expired.id?expired:fresh;
      return {file:{...original,parents:[folder],createdTime:id===expired.id?'2026-10-27T03:30:00+09:00':'2026-10-28T10:00:00+09:00'}};
    }
  };
  const list=[expired,fresh,{id:'otherFileId',name:'evidence.pdf'}];
  assert.equal(await pruneExpiredBackups(drive,folder,list,now),1);
  assert.deepEqual(deleted,[expired.id]);
  assert.deepEqual(privateChecks,[expired.id,fresh.id]);
});

test('retention refuses a matching file outside the dedicated folder',async()=>{
  const item={id:'foreignFileId',name:'office-hours-db-2026-10-10.ohdb'};
  const drive={
    requirePrivate:()=>assert.fail('Foreign file should not pass the parent check'),
    async drive([action]){
      assert.equal(action,'get');
      return {file:{...item,parents:['differentFolderId'],createdTime:'2026-10-10T03:30:00+09:00'}};
    }
  };
  await assert.rejects(pruneExpiredBackups(drive,folder,[item],now),/dedicated backup folder/);
});
