import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { MAX_EVIDENCE_BYTES } from '@/features/evidence/photoLimits';

const api = 'https://www.googleapis.com/drive/v3';
function config() {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID?.trim(), secret = process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim(),
    refresh = process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim(), root = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID?.trim();
  if (!clientId || !secret || !refresh || !root) throw new Error('GOOGLE_DRIVE_NOT_CONFIGURED');
  return { clientId, secret, refresh, root };
}
let cachedToken: { key: string; value: string; expires: number } | undefined;
let tokenRequest: Promise<string> | undefined;
let tokenRequestKey: string | undefined;
let authFailure: { key: string; error: Error; until: number } | undefined;
export async function accessToken(forceRefresh = false): Promise<string> {
  const e = config(), key = `${e.clientId}:${e.secret}:${e.refresh}`;
  if (!forceRefresh && authFailure?.key === key && authFailure.until > Date.now()) throw authFailure.error;
  if (!forceRefresh && cachedToken?.key === key && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  if (tokenRequest && tokenRequestKey === key) return tokenRequest;
  tokenRequestKey = key;
  tokenRequest = (async () => {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', body: new URLSearchParams({ client_id: e.clientId, client_secret: e.secret, refresh_token: e.refresh, grant_type: 'refresh_token' }),
      cache: 'no-store', signal: AbortSignal.timeout(12_000),
    });
    const b = await r.json();
    if (!r.ok || !b.access_token) {
      cachedToken = undefined;
      // Only report a bounded error code; never relay Google response bodies or credentials.
      const known = ['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_request', 'temporarily_unavailable'];
      const reason = known.includes(b.error) ? b.error : String(r.status);
      const error = new Error(`GOOGLE_DRIVE_AUTH_FAILED:${reason}`);
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(reason)) authFailure = { key, error, until: Date.now() + 15_000 };
      throw error;
    }
    authFailure = undefined;
    cachedToken = { key, value: b.access_token, expires: Date.now() + Number(b.expires_in ?? 3600) * 1000 };
    return b.access_token as string;
  })().finally(() => { if (tokenRequestKey === key) { tokenRequest = undefined; tokenRequestKey = undefined; } });
  return tokenRequest;
}
const safe = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').replace(/[^a-zA-Z0-9_-]+/g, '-') || 'khong-xac-dinh';
const folderRequests = new Map<string, Promise<string>>();
async function folder(token: string, path: string, parent: string, name: string): Promise<string> {
  const existing = folderRequests.get(path); if (existing) return existing;
  const pending = (async () => {
    const db = createServiceRoleClient();
    const cached = await db.from('drive_folders').select('folder_id').eq('path', path).maybeSingle();
    if (cached.error) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    if (cached.data?.folder_id) return cached.data.folder_id as string;
    const r = await fetch(`${api}/files?supportsAllDrives=true&fields=id`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }), signal: AbortSignal.timeout(15_000),
    });
    const b = await r.json();
    if (!r.ok || !b.id) throw new Error(`GOOGLE_DRIVE_FOLDER_FAILED:${b.error?.errors?.[0]?.reason ?? r.status}`);
    // First writer wins. Never overwrite an established folder mapping.
    const saved = await db.from('drive_folders').upsert({ path, folder_id: b.id }, { onConflict: 'path', ignoreDuplicates: true });
    if (saved.error) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    const winner = await db.from('drive_folders').select('folder_id').eq('path', path).single();
    if (winner.error) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    return winner.data.folder_id as string;
  })();
  folderRequests.set(path, pending);
  // Cache only successful resolutions for this warm instance, bounded in size.
  pending.catch(() => folderRequests.delete(path));
  if (folderRequests.size > 300) folderRequests.delete(folderRequests.keys().next().value!);
  return pending;
}
async function destination(token: string, plateValue: string) {
  const root = await resolvedRoot(), plate = safe(plateValue), parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).formatToParts(new Date()),
    year = parts.find(p => p.type === 'year')!.value, month = parts.find(p => p.type === 'month')!.value;
  const y = await folder(token, `${root}/${year}`, root, year);
  const m = await folder(token, `${root}/${year}/${month}`, y, month);
  const id = await folder(token, `${root}/${year}/${month}/${plate}`, m, plate);
  return { id, plate, path: `${year}/${month}/${plate}` };
}
let rootCache: { key: string; value: Promise<string>; until: number } | undefined;
async function resolvedRoot(force = false) {
  const configured = config().root;
  if (!force && rootCache?.key === configured && rootCache.until > Date.now()) return rootCache.value;
  const value = (async () => {
    const { data, error } = await createServiceRoleClient().from('drive_folders').select('folder_id').eq('path', `app-root:${configured}`).maybeSingle();
    if (error) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
    return (data?.folder_id as string | undefined) ?? configured;
  })();
  rootCache = { key: configured, value, until: Date.now() + 30_000 };
  void value.catch(() => { if (rootCache?.value === value) rootCache = undefined; });
  return value;
}
export function driveErrorMessage(error: unknown) {
  const reason = error instanceof Error ? error.message : '';
  if (reason.includes('NOT_CONFIGURED')) return { code: 'DRIVE_NOT_CONFIGURED', message: 'Máy chủ thiếu cấu hình Google Drive. Admin mở mục Lưu trữ ảnh để kiểm tra.' };
  if (reason.includes('AUTH_FAILED:invalid_grant')) return { code: 'DRIVE_TOKEN_INVALID', message: 'Google từ chối refresh token (invalid_grant): token hết hạn, bị thu hồi hoặc không thuộc OAuth Client đang cấu hình. Admin cần cấp lại refresh token bằng đúng Client ID/Secret, cập nhật Vercel và redeploy.' };
  if (reason.includes('AUTH_FAILED:invalid_client') || reason.includes('AUTH_FAILED:unauthorized_client')) return { code: 'DRIVE_CLIENT_INVALID', message: 'Google từ chối OAuth Client. Admin kiểm tra GOOGLE_DRIVE_CLIENT_ID và GOOGLE_DRIVE_CLIENT_SECRET trên Vercel phải thuộc cùng một Web OAuth Client còn hoạt động, sau đó redeploy.' };
  if (reason.includes('AUTH_FAILED:temporarily_unavailable') || /AUTH_FAILED:5\d\d/.test(reason)) return { code: 'DRIVE_GOOGLE_UNAVAILABLE', message: 'Máy chủ xác thực Google tạm thời không sẵn sàng. Ảnh đã chọn được giữ, hãy thử lại sau.' };
  if (reason.includes('AUTH_FAILED')) return { code: 'DRIVE_AUTH_FAILED', message: 'Kết nối Gmail hết hiệu lực hoặc cấu hình OAuth chưa đúng. Admin cần kết nối lại Google Drive.' };
  if (reason.includes('INDEX_FAILED')) return { code: 'DRIVE_INDEX_FAILED', message: 'Không truy cập được chỉ mục thư mục Drive. Admin cần kiểm tra migration và cấu hình Supabase.' };
  if (reason.includes('storageQuotaExceeded')) return { code: 'DRIVE_FULL', message: 'Google Drive đã hết dung lượng. Admin cần giải phóng hoặc nâng cấp bộ nhớ.' };
  if (reason.includes('404') || reason.includes('notFound') || reason.includes('insufficient') || reason.includes('403')) return { code: 'DRIVE_PERMISSION_FAILED', message: 'Ứng dụng chưa có quyền ghi thư mục Google Drive. Admin mở mục Lưu trữ ảnh để kiểm tra hoặc tạo thư mục do ứng dụng quản lý.' };
  if (reason.includes('Timeout') || reason.includes('timeout') || (error instanceof Error && error.name === 'TimeoutError')) return { code: 'DRIVE_TIMEOUT', message: 'Google Drive phản hồi quá chậm. Ảnh đã chọn vẫn được giữ, hãy thử lại.' };
  return { code: 'DRIVE_UPLOAD_FAILED', message: 'Chưa tải được ảnh lên Google Drive. Ảnh đã chọn vẫn được giữ; admin có thể kiểm tra tại mục Lưu trữ ảnh.' };
}
export async function inspectDrive() {
  // An explicit admin health check must validate the refresh token now,
  // not merely reuse an access token cached before authorization was revoked.
  const token = await accessToken(true), root = await resolvedRoot(true);
  const r = await fetch(`${api}/files/${encodeURIComponent(root)}?fields=id,name,mimeType,trashed,capabilities(canAddChildren)&supportsAllDrives=true`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(12_000) });
  const b = await r.json();
  if (!r.ok) throw new Error(`GOOGLE_DRIVE_ROOT_FAILED:${b.error?.errors?.[0]?.reason ?? r.status}`);
  if (b.trashed || b.mimeType !== 'application/vnd.google-apps.folder' || !b.capabilities?.canAddChildren) throw new Error('GOOGLE_DRIVE_ROOT_FAILED:403');
  return { name: b.name as string, folderId: root, link: `https://drive.google.com/drive/folders/${encodeURIComponent(root)}` };
}
/** Admin explicitly creates an app-owned folder, accessible with drive.file. */
export async function initializeDriveRoot() {
  const token = await accessToken(), db = createServiceRoleClient(), configured = config().root;
  const r = await fetch(`${api}/files?fields=id&supportsAllDrives=true`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'DieuPhoiXe-App', mimeType: 'application/vnd.google-apps.folder', appProperties: { app: 'futa-ev-dispatch', kind: 'photo-root' } }), signal: AbortSignal.timeout(15_000) });
  const b = await r.json();
  if (!r.ok || !b.id) throw new Error(`GOOGLE_DRIVE_ROOT_FAILED:${b.error?.errors?.[0]?.reason ?? r.status}`);
  const saved = await db.from('drive_folders').upsert({ path: `app-root:${configured}`, folder_id: b.id }, { onConflict: 'path' });
  if (saved.error) throw new Error('GOOGLE_DRIVE_INDEX_FAILED');
  folderRequests.clear();
  rootCache = undefined;
  return inspectDrive();
}
export type UploadedPhoto = { id: string; size: string; mimeType: string; folderPath: string };
export async function generateDriveFileId() {
  const token = await accessToken();
  const response = await fetch(`${api}/files/generateIds?count=1&space=drive&type=files`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(12_000) });
  const body = await response.json();
  if (!response.ok || !body.ids?.[0]) throw new Error(`GOOGLE_DRIVE_UPLOAD_FAILED:${response.status}`);
  return body.ids[0] as string;
}
/** The Drive ID is reserved durably before upload, so an interrupted request can recover the same file. */
export async function uploadReservedPhoto(input: { fileId: string; uploadId: string; actorId: string; taskId: string; plate: string; status: string; photo: File; recover: boolean }): Promise<UploadedPhoto> {
  const token = await accessToken();
  const existing = async (): Promise<UploadedPhoto | null> => {
    const response = await fetch(`${api}/files/${encodeURIComponent(input.fileId)}?supportsAllDrives=true&fields=id,size,mimeType,appProperties,trashed`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    if (response.status === 404) return null;
    const data = await response.json();
    if (!response.ok || data.id !== input.fileId || data.trashed || data.appProperties?.uploadId !== input.uploadId || data.appProperties?.actorId !== input.actorId || data.appProperties?.taskId !== input.taskId || data.appProperties?.status !== input.status || !['image/jpeg', 'image/webp'].includes(data.mimeType) || !Number.isInteger(Number(data.size)) || Number(data.size) < 1 || Number(data.size) > MAX_EVIDENCE_BYTES) throw new Error(`GOOGLE_DRIVE_UPLOAD_FAILED:${response.status}`);
    return { id: data.id, size: data.size, mimeType: data.mimeType, folderPath: data.appProperties.folderPath ?? '' };
  };
  if (input.recover) { const found = await existing(); if (found) return found; }
  const dest = await destination(token, input.plate), boundary = `futa_${crypto.randomUUID()}`;
  const metadata = { id: input.fileId, name: `${Date.now()}_${dest.plate}_${safe(input.status)}_${input.uploadId}.${input.photo.type === 'image/jpeg' ? 'jpg' : 'webp'}`, parents: [dest.id],
    appProperties: { uploadId: input.uploadId, actorId: input.actorId, taskId: input.taskId, status: input.status, folderPath: dest.path } };
  const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${input.photo.type}\r\n\r\n`, input.photo, `\r\n--${boundary}--\r\n`]);
  const response = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,size,mimeType', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body, signal: AbortSignal.timeout(25_000) });
  if (response.status === 409) { const found = await existing(); if (found) return found; }
  const data = await response.json();
  if (!response.ok || data.id !== input.fileId || Number(data.size) !== input.photo.size) throw new Error(`GOOGLE_DRIVE_UPLOAD_FAILED:${data.error?.errors?.[0]?.reason ?? response.status}`);
  return { id: data.id, size: data.size, mimeType: data.mimeType, folderPath: dest.path };
}
export async function uploadTaskPhotos(input: { taskId: string; plate: string; status: string; photos: File[] }): Promise<UploadedPhoto[]> {
  const token = await accessToken(), dest = await destination(token, input.plate), result: UploadedPhoto[] = [];
  for (let i = 0; i < input.photos.length; i += 2) {
    result.push(...await Promise.all(input.photos.slice(i, i + 2).map(async photo => {
      if (photo.size > MAX_EVIDENCE_BYTES) throw new Error('PHOTO_TOO_LARGE');
      const boundary = `futa_${crypto.randomUUID()}`, extension = photo.type === 'image/webp' ? 'webp' : 'jpg';
      const metadata = { name: `${Date.now()}_${dest.plate}_${safe(input.status)}_${crypto.randomUUID()}.${extension}`, parents: [dest.id],
        appProperties: { taskId: input.taskId, plate: dest.plate, status: input.status } };
      const body = new Blob([`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${photo.type}\r\n\r\n`, photo, `\r\n--${boundary}--\r\n`]);
      const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,size,mimeType', {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': `multipart/related; boundary=${boundary}` }, body, signal: AbortSignal.timeout(25_000),
      });
      const b = await r.json();
      if (!r.ok || !b.id || Number(b.size) !== photo.size) throw new Error(`GOOGLE_DRIVE_UPLOAD_FAILED:${b.error?.errors?.[0]?.reason ?? r.status}`);
      return { id: b.id, size: b.size, mimeType: b.mimeType, folderPath: dest.path };
    })));
  }
  return result;
}
