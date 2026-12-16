'use client';
import { useCallback, useEffect, useRef, useState, type SetStateAction } from 'react';
type Stored = { key: string; files: File[]; savedAt: number };
const EMPTY_FILES: File[] = [];
let database: Promise<IDBDatabase> | undefined;
function open() {
  if (!database) database = new Promise((resolve, reject) => {
    const request = indexedDB.open('futa-evidence-drafts', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('photos', { keyPath: 'key' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}
async function read(key: string): Promise<File[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('photos').objectStore('photos').get(key);
    request.onsuccess = () => resolve((request.result as Stored | undefined)?.files ?? []);
    request.onerror = () => reject(request.error);
  });
}
async function write(key: string, files: File[]) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('photos', 'readwrite');
    if (files.length) tx.objectStore('photos').put({ key, files, savedAt: Date.now() });
    else tx.objectStore('photos').delete(key);
    tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
  });
}
/** A draft belongs to one actor/task/status; survives a card remount or page reload. */
export function usePhotoDraft(key: string) {
  const [draft, setDraft] = useState<{ key: string; files: File[] } | null>(null), [warning, setWarning] = useState('');
  const writes = useRef(Promise.resolve());
  const files = draft?.key === key ? draft.files : EMPTY_FILES, ready = draft?.key === key;
  const setFiles = useCallback((action: SetStateAction<File[]>) => setDraft(old => ({ key, files: typeof action === 'function' ? action(old?.key === key ? old.files : EMPTY_FILES) : action })), [key]);
  useEffect(() => {
    let active = true;
    void read(key).then(restored => {
      if (active) setFiles(restored);
    }).catch(() => { if (active) { setFiles([]); setWarning('Trình duyệt không lưu được bản nháp. Hãy giữ trang mở tới khi gửi thành công.'); } });
    return () => { active = false; };
  }, [key, setFiles]);
  useEffect(() => {
    if (!ready) return;
    writes.current = writes.current.then(() => write(key, files)).catch(() => setWarning('Không lưu được bản nháp ảnh trên thiết bị.'));
  }, [files, ready, key]);
  async function clear() {
    setFiles([]);
    writes.current = writes.current.then(() => write(key, []));
    try { await writes.current; } catch { setWarning('Không xóa được bản nháp đã gửi.'); }
  }
  // Never expose the previous task/status draft while the new key is loading.
  return { files, setFiles, ready, warning, clear };
}
