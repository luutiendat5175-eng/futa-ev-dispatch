'use client';
import { useEffect } from 'react';
import { usePhotoOperation } from '@/features/evidence/usePhotoOperation';
export function PendingPhotoOperation({ actorId }: { actorId: string }) {
  const state = usePhotoOperation(actorId);
  const { refresh: refreshOperation } = state;
  useEffect(() => {
    const refresh = () => { if (!document.hidden) void refreshOperation(); };
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('photo-operation-refresh', refresh);
    return () => { document.removeEventListener('visibilitychange', refresh); window.removeEventListener('photo-operation-refresh', refresh); };
  }, [refreshOperation]);
  const op = state.operation;
  return <>
    {state.notice && <p role="status" className="photo-operation-result">{state.notice}</p>}
    {op && <section className="pending-photo-operation" role="status"><strong>Xe {op.vehiclePlate ?? 'đang chọn'}: chưa xác nhận giao/nhận</strong><p>Ảnh tải lên chỉ là bản chuẩn bị. Chỉ di chuyển xe sau khi bấm xác nhận và hệ thống báo thành công.</p><div><button type="button" onClick={() => { window.dispatchEvent(new CustomEvent('dispatch-focus-task', { detail: { taskId: op.taskId } })); setTimeout(() => document.getElementById(`task-proof-${op.taskId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' }), 200); }}>Tiếp tục xác nhận xe này</button><button type="button" disabled={state.loading} onClick={() => void state.cancel()}>Hủy bước chuẩn bị</button></div></section>}
    {state.error && <div role="alert" className="dashboard-error">{state.error} <button type="button" disabled={state.loading} onClick={() => void state.refresh()}>Kiểm tra lại</button></div>}
  </>;
}
