'use client';
import { readApiJson } from '@/shared/http/readApiJson';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
export type PhotoOperation = { id: string; taskId: string; expectedStatus: string; vehiclePlate: string | null };
type Snapshot = { operation: PhotoOperation | null; loading: boolean; loaded: boolean; error: string; notice: string };
const empty: Snapshot = { operation: null, loading: false, loaded: false, error: '', notice: '' };
const snapshots = new Map<string, Snapshot>(), listeners = new Set<() => void>(), requests = new Map<string, Promise<void>>();
const revisions = new Map<string, number>();
function get(actor: string) { return snapshots.get(actor) ?? empty; }
function publish(actor: string, patch: Partial<Snapshot>) { snapshots.set(actor, { ...get(actor), ...patch }); listeners.forEach(fn => fn()); }
function changed(actor: string, patch: Partial<Snapshot>) { revisions.set(actor, (revisions.get(actor) ?? 0) + 1); publish(actor, patch); }
async function load(actor: string) {
  if (requests.has(actor)) return requests.get(actor);
  const revision = revisions.get(actor) ?? 0;
  publish(actor, { loading: true });
  const request = (async () => {
    try {
      const response = await authFetch('/api/v1/photo-operation', { cache: 'no-store' }), data = await readApiJson(response);
      if (!response.ok) throw new Error(data.error?.message ?? 'Chưa kiểm tra được bước chuẩn bị.');
      if ((revisions.get(actor) ?? 0) === revision) publish(actor, { operation: data.operation, loading: false, loaded: true, error: '' });
    } catch (error) { if ((revisions.get(actor) ?? 0) === revision) publish(actor, { loading: false, loaded: true, error: error instanceof Error ? error.message : 'Mất kết nối kiểm tra thao tác.' }); }
  })();
  requests.set(actor, request);
  try { await request; } finally { requests.delete(actor); }
}
export function usePhotoOperation(actorId: string | undefined) {
  const key = actorId ?? '';
  const subscribe = useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []);
  const snapshot = useSyncExternalStore(subscribe, useCallback(() => get(key), [key]), () => empty);
  useEffect(() => { if (key && !get(key).loaded) void load(key); }, [key]);
  const refresh = useCallback(() => load(key), [key]);
  async function open(taskId: string, expectedStatus: string) {
    if (!key || get(key).loading) return false;
    publish(key, { loading: true, error: '', notice: '' });
    try {
      const response = await authFetch('/api/v1/photo-operation', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskId, expectedStatus }) }), data = await readApiJson(response);
      if (!response.ok) {
        if (data.error?.code === 'STATE_CHANGED' || data.error?.code === 'TASK_RECEIVING_LOCKED') {
          window.dispatchEvent(new Event('dispatch-tasks-refresh'));
        }
        throw new Error(data.error?.message ?? 'Không mở được bước chuẩn bị.');
      }
      changed(key, { operation: data.operation, loading: false, loaded: true, error: '' }); return true;
    } catch (error) {
      await load(key);
      publish(key, { error: error instanceof Error ? error.message : 'Không mở được bước chuẩn bị.' }); return false;
    }
  }
  async function cancel() {
    const op = get(key).operation; if (!op || get(key).loading) return;
    publish(key, { loading: true, error: '' });
    try {
      const response = await authFetch('/api/v1/photo-operation', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId: op.id }) }), data = await readApiJson(response);
      if (!response.ok) throw new Error(data.error?.message ?? 'Chưa hủy được bước chuẩn bị.');
      changed(key, { operation: null, loading: false, notice: data.state === 'confirmed' ? 'Xe đã được xác nhận trước yêu cầu hủy. Đang đồng bộ trạng thái; không nhận xe khác khi còn trong chuyến.' : 'Đã hủy bước chuẩn bị. Trạng thái xe giữ nguyên; ảnh đã tải được giữ để đối soát.' });
      window.dispatchEvent(new Event('dispatch-tasks-refresh'));
      return data.state as string;
    } catch (error) { publish(key, { loading: false, error: error instanceof Error ? error.message : 'Chưa hủy được bước chuẩn bị.' }); }
  }
  function complete(id: string, notice: string) { if (get(key).operation?.id === id) changed(key, { operation: null, loading: false, error: '', notice }); }
  return { ...snapshot, open, cancel, complete, refresh };
}
