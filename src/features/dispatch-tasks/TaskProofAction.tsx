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
const NEXT: Record<string, { status: string; label: string }> = {
  chua_sac: { status: 'nhan_xe_dau_ben', label: 'Nhận xe' }, nhan_xe_dau_ben: { status: 'giao_tram_sac', label: 'Giao trạm sạc' },
  giao_tram_sac: { status: 'nhan_tram_sac', label: 'Nhận xe trạm sạc' }, nhan_tram_sac: { status: 'hoan_thanh', label: 'Trả xe' }, giao_dau_ben: { status: 'hoan_thanh', label: 'Hoàn tất trả xe' },
};
const ROLLBACK = [['chua_sac', 'Chưa nhận xe'], ['nhan_xe_dau_ben', 'Đã nhận xe'], ['giao_tram_sac', 'Giao trạm sạc'], ['nhan_tram_sac', 'Nhận xe trạm sạc'], ['giao_dau_ben', 'Đã trả xe'], ['hoan_thanh', 'Hoàn thành']];
type Actor = { userId: string; role: UserRole; fullName: string } | null;
type Props = { taskId: string; status: string; assignedUserId: string | null; actor: Actor; vehiclePlate: string | null; startPhotoPicker?: boolean; autoOpenCamera?: boolean; claimOnSubmit?: boolean; onSuccess?: () => void | Promise<void> };
export function TaskProofAction({ taskId, status, assignedUserId, actor, vehiclePlate, startPhotoPicker = false, autoOpenCamera = false, onSuccess }: Props) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null),
    [photos, setPhotos] = useState(startPhotoPicker), [rollback, setRollback] = useState(status);
  const { files, setFiles, ready, warning, clear } = usePhotoDraft(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}`);
  const camera = useRef<HTMLInputElement>(null), upload = useRef<HTMLInputElement>(null), lock = useRef(false);
  const next = NEXT[status], driver = actor?.role === 'lai_xe', mine = actor && assignedUserId === actor.userId;
  const canProcess = driver && next && (mine || status === 'giao_tram_sac' || (status === 'chua_sac' && !assignedUserId));
  const canRollback = actor && canPerform(actor.role, 'rollback_trang_thai');
  const { getPrepared } = useEvidencePreparation(files, actor?.fullName ?? 'Nhân viên', `Xe ${vehiclePlate ?? '—'}`, false);
  const early = useEarlyPhotoUpload(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}`, taskId, status, files, getPrepared);
  useEffect(() => { setRollback(status); setMessage(null); setPhotos(startPhotoPicker); }, [status, startPhotoPicker]);
  useEffect(() => { if (autoOpenCamera && photos && ready) { const t = window.setTimeout(() => camera.current?.click(), 0); return () => clearTimeout(t); } }, [autoOpenCamera, photos, ready]);
  function add(selected: FileList | null) {
    if (!selected?.length || busy) return;
    // FileList is live: clearing the input empties it before React may run
    // the state updater. Snapshot Files first so the picker cannot erase them.
    const incoming = Array.from(selected);
    setFiles(old => [...old, ...incoming].slice(0, MAX_EVIDENCE_PHOTOS));
    if (files.length + incoming.length > MAX_EVIDENCE_PHOTOS) setMessage('Mỗi thao tác tối đa 5 ảnh.');
    if (camera.current) camera.current.value = ''; if (upload.current) upload.current.value = '';
  }
  async function submit() {
    if (lock.current || !files.length || !next) return;
    lock.current = true; setBusy(true); setMessage('Đang chuẩn bị và tải ảnh…');
    try {
      const uploadIds = [...new Set(await early.ensureUploaded())], requestId = await early.getRequestId(uploadIds);
      setMessage('Ảnh đã tải xong. Đang xác nhận thao tác…');
      const response = await authFetch(`/api/v1/tasks/${taskId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedStatus: status, nextStatus: next.status, uploadIds, requestId }) });
      const data = await response.json();
      if (!response.ok) {
        if (data.error?.code === 'PHOTO_NOT_READY') await early.forgetStaleReceipts();
        if (data.error?.code === 'STATE_CHANGED') window.dispatchEvent(new Event('dispatch-tasks-refresh'));
        throw new Error(data.error?.message ?? 'Không thể xác nhận thao tác.');
      }
      await clear(); setPhotos(false); setMessage(`Đã ghi nhận · ${data.photoCount} ảnh đã lưu Drive.`);
      if (data.task) window.dispatchEvent(new CustomEvent('dispatch-task-updated', { detail: { task: data.task } }));
      void Promise.resolve(onSuccess?.()).catch(() => setMessage('Đã lưu ảnh và thao tác. Hãy tải lại danh sách để xem cập nhật.'));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Chưa lưu được ảnh, hãy thử lại.'); }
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
  return <div className="task-action">
    {canProcess && ((photos || files.length > 0) ? <div className="photo-picker">
      <input ref={camera} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e => add(e.target.files)} />
      <input ref={upload} className="visually-hidden" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e => add(e.target.files)} />
      <div className="photo-actions"><button type="button" disabled={busy || !ready} onClick={() => camera.current?.click()}>Chụp ảnh</button><button type="button" disabled={busy || !ready} onClick={() => upload.current?.click()}>Chọn / tải ảnh</button></div>
      <div className="photo-list">{files.map((file, i) => <span key={`${file.name}-${i}`}><PhotoPreview file={file} /><span>{file.name}</span><button type="button" aria-label={`Bỏ ảnh ${i + 1}`} disabled={busy} onClick={() => setFiles(old => old.filter((_, n) => n !== i))}>×</button></span>)}</div>
      {warning && <span className="task-note">{warning}</span>}
      <span className="task-note" aria-live="polite">{early.notice}</span>
      {early.error && <span role="alert" className="task-note">{early.error}</span>}
      <button type="button" className="task-button task-button-primary" disabled={!files.length || busy || !ready} onClick={() => void submit()}>{busy ? 'Đang lưu…' : `${next.label} (${files.length} ảnh)`}</button>
    </div> : <button type="button" className="task-button task-button-primary" disabled={busy || !ready} onClick={() => setPhotos(true)}>{next.label}</button>)}
    {canRollback && <div className="rollback-box"><select disabled={busy} value={rollback} onChange={e => setRollback(e.target.value)}>{ROLLBACK.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="task-button" disabled={busy || rollback === status} onClick={() => void doRollback()}>Rollback</button></div>}
    {message && <span role="status" className="task-note">{message}</span>}
  </div>;
}
