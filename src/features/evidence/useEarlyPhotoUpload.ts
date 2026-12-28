'use client';
import { readApiJson } from '@/shared/http/readApiJson';
import { useCallback, useEffect, useRef, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { confirmationId, forgetReceipt, photoKey, readReceipt, writeReceipt } from './earlyPhotoStorage';
type Prepared = { prepared: File[]; position: GeolocationPosition | null };
// Shared concurrency limit across all cards in this browser, not two per card.
let active = 0;
const waiting: (() => void)[] = [];
async function limited<T>(run: () => Promise<T>): Promise<T> {
  await new Promise<void>(resolve => { if (active < 2) { active++; resolve(); } else waiting.push(resolve); });
  try { return await run(); } finally { const next = waiting.shift(); if (next) next(); else active--; }
}
export function useEarlyPhotoUpload(scope: string, taskId: string, status: string, files: File[], getPrepared: () => Promise<Prepared>, operationId: string | null, autoUpload = true) {
  const jobs = useRef(new WeakMap<File, Promise<string>>()), contextKey = useRef(scope), mounted = useRef(true);
  const selection = useRef(files);
  const [notice, setNotice] = useState(''), [error, setError] = useState(''), [readyCount, setReadyCount] = useState(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    selection.current = files;
    if (contextKey.current !== scope) { jobs.current = new WeakMap(); contextKey.current = scope; }
  }, [scope, files]);
  const ensureUploaded = useCallback(async () => {
    if (!operationId) throw new Error('Hãy mở bước chuẩn bị của xe này trước.');
    let done = 0;
    if (mounted.current) { setError(''); setReadyCount(0); setNotice('Đang chuẩn bị ảnh…'); }
    const promises = files.map((file, index) => {
      let pending = jobs.current.get(file);
      if (!pending) {
        pending = (async () => {
          const key = await photoKey(file), receiptKey = `${scope}:photo:${key}`;
          const receipt = await readReceipt(receiptKey);
          if (receipt) return receipt;
          const { prepared, position } = await getPrepared();
          return limited(async () => {
            if (!selection.current.includes(file) || contextKey.current !== scope) throw new Error('Bước chuẩn bị hoặc ảnh đã thay đổi.');
            const body = new FormData(); body.set('photo', prepared[index], prepared[index].name); body.set('photoKey', key); body.set('expectedStatus', status); body.set('operationId', operationId);
            if (position) { body.set('latitude', String(position.coords.latitude)); body.set('longitude', String(position.coords.longitude)); body.set('accuracy', String(position.coords.accuracy)); }
            // A lease held by an interrupted request is polled, not replaced.
            let pollId: string | undefined;
            for (let attempt = 0; attempt < 50; attempt++) {
              const response = pollId
                ? await authFetch(`/api/v1/tasks/${taskId}/photos?uploadId=${encodeURIComponent(pollId)}`, { cache: 'no-store' })
                : await authFetch(`/api/v1/tasks/${taskId}/photos`, { method: 'POST', body });
              const data = await readApiJson(response);
              if (!response.ok) throw new Error(data.error?.message ?? 'Chưa tải được ảnh. Hãy thử lại.');
              if (data.ready && data.uploadId) { await writeReceipt(receiptKey, data.uploadId); return data.uploadId as string; }
              pollId = data.retry ? undefined : data.uploadId;
              await new Promise(resolve => setTimeout(resolve, 2000));
            }
            throw new Error('Ảnh vẫn đang được xử lý. Hãy thử lại, không cần chụp lại.');
          });
        })();
        jobs.current.set(file, pending);
        const failed = pending;
        void pending.catch(() => { if (jobs.current.get(file) === failed) jobs.current.delete(file); });
      }
      return pending.then(id => {
        done++; if (mounted.current && contextKey.current === scope && selection.current === files) { setReadyCount(done); setNotice(`Đã tải ${done}/${files.length} ảnh lên Drive · CHƯA xác nhận giao/nhận xe`); }
        return id;
      });
    });
    const settled = await Promise.allSettled(promises);
    const rejected = settled.find((row): row is PromiseRejectedResult => row.status === 'rejected');
    if (rejected) { if (mounted.current && selection.current === files) setError(rejected.reason instanceof Error ? rejected.reason.message : 'Ảnh chưa tải xong.'); throw rejected.reason; }
    return settled.map(row => (row as PromiseFulfilledResult<string>).value);
  }, [scope, taskId, status, files, getPrepared, operationId]);
  useEffect(() => {
    if (!autoUpload || !files.length || !operationId) return;
    void ensureUploaded().catch(() => undefined);
  }, [ensureUploaded, files.length, operationId, autoUpload]);
  async function forgetStaleReceipts() {
    jobs.current = new WeakMap();
    await Promise.all(files.map(async file => forgetReceipt(`${scope}:photo:${await photoKey(file)}`)));
    if (mounted.current) { setReadyCount(0); setNotice('Trạng thái bằng chứng đã thay đổi. Hãy bấm lại để tải ảnh hợp lệ.'); }
  }
  return { ensureUploaded, notice: files.length ? notice : '', error: files.length ? error : '', readyCount: files.length ? readyCount : 0, forgetStaleReceipts, getRequestId: (ids: string[]) => confirmationId(scope, ids) };
}
