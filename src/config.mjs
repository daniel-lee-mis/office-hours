import path from 'node:path';
import { directDriveConfig } from './absence-drive-direct.mjs';

export function loadConfig(env = process.env) {
  const demo = env.DEMO_MODE === 'true';
  const production = env.NODE_ENV === 'production';
  const absenceEnabled = env.ABSENCE_ENABLED === 'true';
  if (absenceEnabled && (demo || env.TEST_MODE === 'true')) throw new Error('Production absence reporting requires Google sign-in.');
  const port = Number(env.PORT || 4179);
  const host = env.HOST || '127.0.0.1';
  const origin = new URL(env.APP_ORIGIN || `http://localhost:${port}`).origin;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
  const tailnetPreview = env.TAILSCALE_DEMO_ORIGIN === origin && /^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.ts\.net(?::\d+)?$/.test(origin);
  if (demo && (production || (!local && !tailnetPreview) || !['localhost', '127.0.0.1', '::1'].includes(host))) {
    throw new Error('Demo mode requires a loopback server and a local or explicitly configured tailnet origin.');
  }
  if (production && (new URL(origin).protocol !== 'https:' || !env.GOOGLE_CLIENT_ID)) {
    throw new Error('Production requires HTTPS APP_ORIGIN and GOOGLE_CLIENT_ID.');
  }
  const mailMode = env.MAIL_MODE || 'disabled';
  if (!['disabled', 'gog'].includes(mailMode)) throw new Error('Invalid MAIL_MODE');
  if (demo && mailMode !== 'disabled') throw new Error('Demo cannot send email.');
  const calendarMode=env.CALENDAR_MODE||'disabled';
  if(!['disabled','gog'].includes(calendarMode)||demo&&calendarMode!=='disabled')throw new Error('Invalid calendar mode; demo cannot modify Google Calendar.');
  if(calendarMode==='gog'&&!env.GOG_EXECUTABLE)throw new Error('GOG_EXECUTABLE required for calendar');
  if (mailMode === 'gog' && !env.GOG_EXECUTABLE) throw new Error('GOG_EXECUTABLE required');
  if(env.API_PROXY_SECRET&&env.API_PROXY_SECRET.length<32)throw new Error('API_PROXY_SECRET must have at least 32 characters');
  const mailAccount = env.MAIL_ACCOUNT || 'professor@example.test';
  const digestRecipient = (env.PROFESSOR_DIGEST_TO || 'digest@example.test').trim().toLowerCase();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(digestRecipient)) throw new Error('Invalid PROFESSOR_DIGEST_TO');
  if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(mailAccount)) throw new Error('Invalid MAIL_ACCOUNT');
  return {
    port, host, origin, demo, production, mailMode, mailAccount,digestRecipient,calendarMode,testMode:env.TEST_MODE==='true',proxySecret:env.API_PROXY_SECRET||'',
    absenceEnabled, absenceDriveFolder: env.ABSENCE_DRIVE_FOLDER || '', absenceDriveClient: env.ABSENCE_DRIVE_CLIENT || '',
    absenceScannerExecutable: env.ABSENCE_SCANNER_EXECUTABLE || '', absenceScannerDb: env.ABSENCE_SCANNER_DB || '',
    absencePurgeEnabled: env.ABSENCE_PURGE_ENABLED === 'true',
    absenceDirectDrive: absenceEnabled ? directDriveConfig(env) : null,
    calendarId:env.CALENDAR_ID||'primary',calendarAccount:env.CALENDAR_ACCOUNT||'professor@example.test',
    googleClientId: env.GOOGLE_CLIENT_ID || '',
    admins: (env.ADMIN_EMAILS || 'professor@example.test').split(',').map(v => v.trim().toLowerCase()).filter(Boolean),
    databasePath: path.resolve(env.DATABASE_PATH || (demo ? './data/demo.sqlite' : './data/office-hours.sqlite')),
    gogExecutable: env.GOG_EXECUTABLE || '',
    location: env.LOCATION || '상담 장소는 교수자 안내를 확인해 주세요.',
  };
}
