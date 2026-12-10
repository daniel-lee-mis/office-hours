import {backup} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import {loadConfig} from '../src/config.mjs';
import {Store} from '../src/database.mjs';
const config=loadConfig(), store=new Store(config.databasePath);
mkdirSync('backups',{recursive:true,mode:0o700});
const target=path.resolve(`backups/office-hours-${new Date().toISOString().replaceAll(':','-')}.sqlite`);
try {await backup(store.db,target); console.log(`Backup saved: ${target}`);} finally {store.close();}
