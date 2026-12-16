'use client';
type Item = { key: string; value: string };
let db: Promise<IDBDatabase> | undefined;
const memory = new Map<string, string>();
function open() {
  if (!db) db = new Promise((resolve, reject) => {
    const r = indexedDB.open('futa-photo-receipts', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'key' });
    r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  return db;
}
export async function readReceipt(key: string) {
  if (memory.has(key)) return memory.get(key)!;
  try {
    const database = await open();
    return await new Promise<string | undefined>((resolve, reject) => {
      const r = database.transaction('items').objectStore('items').get(key);
      r.onsuccess = () => resolve((r.result as Item | undefined)?.value); r.onerror = () => reject(r.error);
    });
  } catch { return undefined; }
}
export async function writeReceipt(key: string, value: string) {
  memory.set(key, value);
  try {
    const database = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('items', 'readwrite'); tx.objectStore('items').put({ key, value });
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  } catch { /* DB reservation and consumed-upload checks remain authoritative. */ }
}
export async function confirmationId(scope: string, ids: string[]) {
  const key = `${scope}:confirm:${[...ids].sort().join(',')}`;
  const prior = await readReceipt(key); if (prior) return prior;
  const value = crypto.randomUUID(); await writeReceipt(key, value); return value;
}
export async function forgetReceipt(key: string) {
  memory.delete(key);
  try {
    const database = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('items', 'readwrite'); tx.objectStore('items').delete(key);
      tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error);
    });
  } catch { /* Backend still rejects receipts from a stale task version. */ }
}
export async function photoKey(file: File) {
  const metadata = new TextEncoder().encode(`${file.name}:${file.lastModified}:`);
  const data = new Uint8Array(await file.arrayBuffer()), bytes = new Uint8Array(metadata.length + data.length);
  bytes.set(metadata); bytes.set(data, metadata.length);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), v => v.toString(16).padStart(2, '0')).join('');
}
