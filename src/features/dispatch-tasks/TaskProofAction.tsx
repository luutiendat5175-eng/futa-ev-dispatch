'use client';
import { useEffect, useRef, useState } from 'react';
import type { UserRole } from '@/domain/task/taskStateMachine';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { useEvidencePreparation } from '@/features/evidence/useEvidencePreparation';
import { MAX_EVIDENCE_PHOTOS } from '@/features/evidence/photoLimits';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { usePhotoDraft } from '@/features/evidence/usePhotoDraft';
import { PhotoPreview } from '@/features/evidence/PhotoPreview';
import { useEarlyPhotoUpload } from '@/features/evidence/useEarlyPhotoUpload';
import { usePhotoOperation } from '@/features/evidence/usePhotoOperation';
const NEXT: Record<string, { status: string; label: string }> = {
  chua_sac: { status: 'nhan_xe_dau_ben', label: 'Nhận xe' }, nhan_xe_dau_ben: { status: 'giao_tram_sac', label: 'Giao trạm sạc' },
  giao_tram_sac: { status: 'nhan_tram_sac', label: 'Nhận xe trạm sạc' }, nhan_tram_sac: { status: 'hoan_thanh', label: 'Trả xe' }, giao_dau_ben: { status: 'hoan_thanh', label: 'Hoàn tất trả xe' },
};
const ROLLBACK = [['chua_sac', 'Chưa nhận xe'], ['nhan_xe_dau_ben', 'Đã nhận xe'], ['giao_tram_sac', 'Giao trạm sạc'], ['nhan_tram_sac', 'Nhận xe trạm sạc'], ['giao_dau_ben', 'Đã trả xe'], ['hoan_thanh', 'Hoàn thành']];
type Actor = { userId: string; role: UserRole; fullName: string } | null;
type Props = { taskId: string; status: string; assignedUserId: string | null; actor: Actor; vehiclePlate: string | null; startPhotoPicker?: boolean; autoOpenCamera?: boolean; claimOnSubmit?: boolean; onSuccess?: () => void | Promise<void> };
export function TaskProofAction({ taskId, status, assignedUserId, actor, vehiclePlate, startPhotoPicker = false, autoOpenCamera = false, onSuccess }: Props) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null),
    [rollback, setRollback] = useState(status);
  const { files, setFiles, ready, warning, clear } = usePhotoDraft(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}`);
  const camera = useRef<HTMLInputElement>(null), upload = useRef<HTMLInputElement>(null), lock = useRef(false);
  const next = NEXT[status], driver = actor?.role === 'lai_xe', mine = actor && assignedUserId === actor.userId;
  const canProcess = driver && next && (mine || status === 'giao_tram_sac' || (status === 'chua_sac' && !assignedUserId));
  const canRollback = actor && canPerform(actor.role, 'rollback_trang_thai');
  const operation = usePhotoOperation(driver ? actor.userId : undefined);
  const operationId = operation.operation?.taskId === taskId && operation.operation.expectedStatus === status ? operation.operation.id : null;
  const blocked = Boolean(operation.operation && !operationId);
  const autoStarted = useRef(false);
  const { getPrepared } = useEvidencePreparation(files, actor?.fullName ?? 'Nhân viên', `Xe ${vehiclePlate ?? '—'}`, false);
  const early = useEarlyPhotoUpload(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}:${operationId ?? 'inactive'}`, taskId, status, files, getPrepared, operationId);
  useEffect(() => { setRollback(status); setMessage(null); }, [status]);
  useEffect(() => {
    if (startPhotoPicker && canProcess && operation.loaded && !operation.loading && !autoStarted.current) { autoStarted.current = true; if (!operationId) void operation.open(taskId, status); }
  }, [startPhotoPicker, canProcess, operation, operationId, taskId, status]);
  useEffect(() => { if (autoOpenCamera && operationId && ready) { const t = window.setTimeout(() => camera.current?.click(), 0); return () => clearTimeout(t); } }, [autoOpenCamera, operationId, ready]);
  function add(selected: FileList | null) {
    if (!selected?.length || busy || !operationId) return;
    // FileList is live: clearing the input empties it before React may run
    // the state updater. Snapshot Files first so the picker cannot erase them.
    const incoming = Array.from(selected);
    setFiles(old => [...old, ...incoming].slice(0, MAX_EVIDENCE_PHOTOS));
    if (files.length + incoming.length > MAX_EVIDENCE_PHOTOS) setMessage('Mỗi thao tác tối đa 5 ảnh.');
    if (camera.current) camera.current.value = ''; if (upload.current) upload.current.value = '';
  }
  async function submit() {
    if (lock.current || !files.length || !next || !operationId) return;
    lock.current = true; setBusy(true); setMessage('Đang chuẩn bị và tải ảnh…');
    try {
      const uploadIds = [...new Set(await early.ensureUploaded())], requestId = await early.getRequestId(uploadIds);
      setMessage('Ảnh đã tải xong. Đang xác nhận thao tác…');
      const response = await authFetch(`/api/v1/tasks/${taskId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedStatus: status, nextStatus: next.status, uploadIds, requestId, operationId }) });
      const data = await response.json();
      if (!response.ok) {
        if (data.error?.code === 'PHOTO_NOT_READY') await early.forgetStaleReceipts();
        if (data.error?.code === 'STATE_CHANGED') window.dispatchEvent(new Event('dispatch-tasks-refresh'));
        if (data.error?.code === 'STATE_CHANGED' || data.error?.code === 'PHOTO_OPERATION_CLOSED') await operation.refresh();
        throw new Error(data.error?.message ?? 'Không thể xác nhận thao tác.');
      }
      if (!data.event?.id || data.task?.id !== taskId || data.task.status !== next.status || data.photoCount !== uploadIds.length) throw new Error('Chưa nhận được trạng thái xe và bằng chứng hợp lệ. Hãy kiểm tra lại xe này, không nhận xe khác.');
      await clear(); operation.complete(operationId, `Đã xác nhận ${next.label.toLowerCase()} xe ${vehiclePlate ?? ''} · ${data.photoCount} ảnh đã lưu.`); setMessage(`Đã xác nhận ${next.label.toLowerCase()} · ${data.photoCount} ảnh đã lưu.`);
      if (data.task) window.dispatchEvent(new CustomEvent('dispatch-task-updated', { detail: { task: data.task } }));
      void Promise.resolve(onSuccess?.()).catch(() => setMessage('Đã lưu ảnh và thao tác. Hãy tải lại danh sách để xem cập nhật.'));
    } catch (error) { setMessage(`CHƯA xác nhận giao/nhận xe. ${error instanceof Error ? error.message : 'Hãy thử lại với xe này.'}`); }
    finally { lock.current = false; setBusy(false); }
  }
  async function doRollback() {
    setBusy(true);
    try {
      const response = await authFetch(`/api/v1/tasks/${taskId}/rollback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetStatus: rollback }) });
      const data = await response.json(); setMessage(response.ok ? 'Đã rollback, giữ nguyên ảnh và lịch sử.' : data.error?.message); await onSuccess?.();
      if (response.ok) window.dispatchEvent(new Event('dispatch-tasks-refresh'));
    } finally { setBusy(false); }
  }
  if (!actor) return <span className="task-note">Đang xác minh phiên…</span>;
  return <div className="task-action" id={`task-proof-${taskId}`}>
    {canProcess && (operationId ? <div className="photo-picker">
      <strong className="proof-unconfirmed">Bước 1: Chuẩn bị ảnh — CHƯA xác nhận {next.label.toLowerCase()}</strong>
      <input ref={camera} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e => add(e.target.files)} />
      <input ref={upload} className="visually-hidden" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e => add(e.target.files)} />
      <div className="photo-actions"><button type="button" disabled={busy || !ready} onClick={() => camera.current?.click()}>Chụp ảnh</button><button type="button" disabled={busy || !ready} onClick={() => upload.current?.click()}>Chọn / tải ảnh</button></div>
      <div className="photo-list">{files.map((file, i) => <span key={`${file.name}-${i}`}><PhotoPreview file={file} /><span>{file.name}</span><button type="button" aria-label={`Bỏ ảnh ${i + 1}`} disabled={busy} onClick={() => setFiles(old => old.filter((_, n) => n !== i))}>×</button></span>)}</div>
      {warning && <span className="task-note">{warning}</span>}
      <span className="task-note" aria-live="polite">{early.notice}</span>
      {early.error && <span role="alert" className="task-note">{early.error}</span>}
      <button type="button" className="task-button task-button-primary" disabled={!files.length || busy || !ready} onClick={() => void submit()}>{busy ? 'Đang xác nhận, chưa di chuyển xe…' : `Xác nhận ${next.label.toLowerCase()} (${files.length} ảnh)`}</button>
      <button type="button" disabled={busy || operation.loading} onClick={() => void operation.cancel()}>Hủy bước chuẩn bị</button>
    </div> : <><button type="button" className="task-button task-button-primary" disabled={busy || !ready || blocked || operation.loading || !operation.loaded} onClick={() => void operation.open(taskId, status)}>Chuẩn bị {next.label.toLowerCase()}</button>{blocked && <span className="task-note">Hãy xác nhận hoặc hủy bước chuẩn bị xe {operation.operation?.vehiclePlate ?? 'đang chọn'} trước.</span>}</>)}
    {startPhotoPicker && operation.error && <span role="alert" className="task-note">{operation.error}</span>}
    {canRollback && <div className="rollback-box"><select disabled={busy} value={rollback} onChange={e => setRollback(e.target.value)}>{ROLLBACK.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="task-button" disabled={busy || rollback === status} onClick={() => void doRollback()}>Rollback</button></div>}
    {message && <span role="status" className="task-note">{message}</span>}
  </div>;
}
