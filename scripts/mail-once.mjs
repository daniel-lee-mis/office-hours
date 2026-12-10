import {loadConfig} from '../src/config.mjs';
import {Store} from '../src/database.mjs';
import {MailWorker} from '../src/mail.mjs';
const config=loadConfig();
if (config.mailMode!=='gog') { console.log('Mail is disabled. No messages sent.'); process.exit(0); }
const store=new Store(config.databasePath,{origin:config.origin,location:config.location});
try { const result=await new MailWorker(store,config).once(); console.log(result?'One outbox entry processed. Inspect its status.':'No eligible outbox entries.'); }
finally {store.close();}
