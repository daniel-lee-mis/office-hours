import path from 'node:path';
import { OAuth2Client } from 'google-auth-library';
import { fail } from './rules.mjs';

const driveOrigin = 'https://www.googleapis.com';
const mimeType = 'application/pdf';
const folderType = 'application/vnd.google-apps.folder';
const idPattern = /^[A-Za-z0-9_-]{10,160}$/;
const metadata = 'id,name,mimeType,size,parents,appProperties,trashed';
const storageFailure = () => fail(503, 'EVIDENCE_DRIVE', 'Drive에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.');

function id(value) {
  if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('Invalid evidence Drive ID');
  return value;
}

export function directDriveConfig(env) {
  const enabled = env.ABSENCE_DIRECT_DRIVE === 'true';
  const {
    ABSENCE_DIRECT_GOOGLE_CLIENT_ID: clientId,
    ABSENCE_DIRECT_GOOGLE_CLIENT_SECRET: clientSecret,
    ABSENCE_DIRECT_GOOGLE_REFRESH_TOKEN: refreshToken,
    ABSENCE_DIRECT_GOG_CREDENTIALS: gogCredentials,
    ABSENCE_DIRECT_DRIVE_INBOX: inbox,
    ABSENCE_DIRECT_DRIVE_FOLDER: chosenFolder,
  } = env;
  if (!enabled && !clientId && !clientSecret && !refreshToken && !gogCredentials && !inbox && !chosenFolder) return null;
  const folder = chosenFolder || env.ABSENCE_DRIVE_FOLDER;
  const ready = gogCredentials ? path.isAbsolute(gogCredentials) && !clientId && !clientSecret && !refreshToken
    : !!(clientId && clientSecret && refreshToken);
  if (!ready || !idPattern.test(inbox ?? '') ||
      !idPattern.test(folder ?? '') || inbox === folder) {
    throw new Error('Direct evidence upload requires dedicated Google OAuth and two private Drive folders');
  }
  return { enabled, clientId, clientSecret, refreshToken, gogCredentials, inbox, folder };
}

export class DirectDriveEvidence {
  constructor(settings, { owner, origin, fetchFile = fetch, auth } = {}) {
    this.settings = settings;
    this.owner = owner.toLowerCase();
    this.origin = origin;
    this.fetchFile = fetchFile;
    this.auth = auth ?? new OAuth2Client(settings.clientId, settings.clientSecret);
    if (!auth) this.auth.setCredentials({ refresh_token: settings.refreshToken });
  }

  async request(path, options = {}, allowMissing = false) {
    let response;
    try {
      const { token } = await this.auth.getAccessToken();
      if (!token) storageFailure();
      response = await this.fetchFile(driveOrigin + path, {
        ...options,
        headers: { ...options.headers, Authorization: 'Bearer ' + token },
        redirect: 'error', signal: AbortSignal.timeout(10000),
      });
    } catch {
      storageFailure();
    }
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      await response.body?.cancel();
      storageFailure();
    }
    return response;
  }

  async privateFile(fileId) {
    const data = await (await this.request('/drive/v3/files/' + id(fileId) +
      '/permissions?fields=nextPageToken,permissions(type,role,emailAddress)')).json();
    const owner = data.permissions?.[0];
    if (data.nextPageToken || data.permissions?.length !== 1 || owner.type !== 'user' ||
        owner.role !== 'owner' || owner.emailAddress?.toLowerCase() !== this.owner) storageFailure();
  }

  async checkFolder(folderId) {
    const folder = await (await this.request('/drive/v3/files/' + id(folderId) + '?fields=id,mimeType,trashed')).json();
    if (folder.trashed || folder.id !== folderId || folder.mimeType !== folderType) storageFailure();
    await this.privateFile(folderId);
  }

  async reserve(count) {
    const data = await (await this.request('/drive/v3/files/generateIds?space=drive&count=' + count)).json();
    if (!Array.isArray(data.ids) || data.ids.length !== count || new Set(data.ids).size !== count ||
        data.ids.some(value => typeof value !== 'string' || !idPattern.test(value))) storageFailure();
    return data.ids;
  }

  async issue(file, batchId) {
    const response = await this.request('/upload/drive/v3/files?uploadType=resumable&fields=id', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', 'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(file.size), Origin: this.origin,
      },
      body: JSON.stringify({
        id: id(file.driveId), name: file.driveId + '.pdf', mimeType, parents: [this.settings.inbox],
        appProperties: { officeHoursUpload: batchId },
      }),
    });
    const location = response.headers.get('location');
    if (!location) storageFailure();
    const url = new URL(location);
    if (url.origin !== driveOrigin || url.username || url.password || url.hash || url.pathname !== '/upload/drive/v3/files' ||
        !url.searchParams.get('upload_id')) storageFailure();
    return url.href;
  }

  async evidenceInfo(fileId, allowMissing = false) {
    const response = await this.request('/drive/v3/files/' + id(fileId) + '?fields=' + metadata, {}, allowMissing);
    return response && response.json();
  }

  async readStaged(file, batchId) {
    const info = await this.evidenceInfo(file.driveId, true);
    if (!info) fail(409, 'UPLOAD_INCOMPLETE', 'PDF 전송이 완료되지 않았습니다.');
    if (info.id !== file.driveId || info.mimeType !== mimeType || info.trashed ||
        Number(info.size) !== file.size || info.parents?.length !== 1 ||
        info.parents[0] !== this.settings.inbox || info.appProperties?.officeHoursUpload !== batchId) {
      fail(409, 'INVALID_UPLOAD', '신고에 지정된 PDF 전송 내용을 확인할 수 없습니다.');
    }
    await this.privateFile(file.driveId);
    const response = await this.request('/drive/v3/files/' + id(file.driveId) + '?alt=media');
    const parts = [];
    let length = 0;
    for await (const part of response.body) {
      length += part.length;
      if (length > file.size) fail(400, 'FILE_SIZE', '전송된 PDF 크기를 확인해 주세요.');
      parts.push(part);
    }
    if (length !== file.size) fail(400, 'FILE_SIZE', '전송된 PDF 크기를 확인해 주세요.');
    return Buffer.concat(parts, length);
  }

  async publish(fileId, name) {
    await this.privateFile(this.settings.folder);
    const path = '/drive/v3/files/' + id(fileId) + '?fields=name,parents&addParents=' +
      id(this.settings.folder) + '&removeParents=' + id(this.settings.inbox);
    const moved = await (await this.request(path, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    })).json();
    if (moved.parents?.length !== 1 || moved.parents[0] !== this.settings.folder ||
        (name !== undefined && moved.name !== name)) storageFailure();
    await this.privateFile(fileId);
  }

  async remove(fileId) {
    await this.request('/drive/v3/files/' + id(fileId), { method: 'DELETE' }, true);
  }

  async viewer(fileId, name) {
    const info = await this.evidenceInfo(fileId);
    if (info.id !== fileId || info.trashed || info.mimeType !== mimeType ||
        info.parents?.length !== 1 || info.parents[0] !== this.settings.folder) storageFailure();
    await this.privateFile(fileId);
    if (name && info.name !== name) {
      const renamed = await (await this.request('/drive/v3/files/' + id(fileId) + '?fields=name', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
      })).json();
      if (renamed.name !== name) storageFailure();
    }
    return 'https://drive.google.com/file/d/' + id(fileId) + '/view';
  }
}
