import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { MAX_EVIDENCE_BYTES } from '@/features/evidence/photoLimits';

const api = 'https://www.googleapis.com/drive/v3';
function config() {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID, secret = process.env.GOOGLE_DRIVE_CLIENT_SECRET,
    refresh = process.env.GOOGLE_DRIVE_REFRESH_TOKEN, root = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
  if (!clientId || !secret || !refresh || !root) throw new Error('GOOGLE_DRIVE_NOT_CONFIGURED');
  return { clientId, secret, refresh, root };
}
let cachedToken: { key: string; value: string; expires: number } | undefined;
let tokenRequest: Promise<string> | undefined;
export async function accessToken(): Promise<string> {
  const e = config(), key = `${e.clientId}:${e.refresh}`;
  if (cachedToken?.key === key && cachedToken.expires > Date.now() + 60_000) return cachedToken.value;
  if (tokenRequest) return tokenRequest;
  tokenRequest = (async () => {
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', body: new URLSearchParams({ client_id: e.clientId, client_secret: e.secret, refresh_token: e.refresh, grant_type: 'refresh_token' }),
      cache: 'no-store', signal: AbortSignal.timeout(12_000),
    });
    const b = await r.json();
    if (!r.ok || !b.access_token) throw new Error(`GOOGLE_DRIVE_AUTH_FAILED:${b.error ?? r.status}`);
    cachedToken = { key, value: b.access_token, expires: Date.now() + Number(b.expires_in ?? 3600) * 1000 };
    return b.access_token as string;
  })().finally(() => { tokenRequest = undefined; });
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
  const root = config().root, plate = safe(plateValue), parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).formatToParts(new Date()),
    year = parts.find(p => p.type === 'year')!.value, month = parts.find(p => p.type === 'month')!.value;
  const y = await folder(token, `${root}/${year}`, root, year);
  const m = await folder(token, `${root}/${year}/${month}`, y, month);
  const id = await folder(token, `${root}/${year}/${month}/${plate}`, m, plate);
  return { id, plate, path: `${year}/${month}/${plate}` };
}
export type UploadedPhoto = { id: string; size: string; mimeType: string; folderPath: string };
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
