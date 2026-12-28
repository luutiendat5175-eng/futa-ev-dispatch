'use client';
import { readApiJson } from '@/shared/http/readApiJson';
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
import { isReceivingStage, type VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';
import { ContinuousEvidenceCamera } from '@/features/evidence/ContinuousEvidenceCamera';
import styles from '@/features/evidence/EvidenceReview.module.css';
import type { TaskRouting } from '@/domain/operating-plans/routing';
const NEXT: Record<string, { status: string; label: string }> = {
  chua_sac: { status: 'nhan_xe_dau_ben', label: 'Nhận xe' }, nhan_xe_dau_ben: { status: 'giao_tram_sac', label: 'Giao trạm sạc' },
  giao_tram_sac: { status: 'nhan_tram_sac', label: 'Nhận xe trạm sạc' }, nhan_tram_sac: { status: 'hoan_thanh', label: 'Trả xe' }, giao_dau_ben: { status: 'hoan_thanh', label: 'Hoàn tất trả xe' },
  doi_sac: { status: 'nhan_tram_sac', label: 'Nhận xe trạm sạc' },
};
const ROLLBACK = [['chua_sac', 'Chưa nhận xe'], ['nhan_xe_dau_ben', 'Đã nhận xe'], ['giao_tram_sac', 'Giao trạm sạc'], ['nhan_tram_sac', 'Nhận xe trạm sạc'], ['giao_dau_ben', 'Đã trả xe'], ['hoan_thanh', 'Hoàn thành']];
type Actor = { userId: string; role: UserRole; fullName: string } | null;
type Props = { routing?: TaskRouting; taskId: string; status: string; assignedUserId: string | null; actor: Actor; vehiclePlate: string | null; receivingControl?: VehicleReceivingControl | null; startPhotoPicker?: boolean; autoOpenCamera?: boolean; reviewBeforeUpload?: boolean; onSuccess?: () => void | Promise<void> };
export function TaskProofAction({ routing, taskId, status, assignedUserId, actor, vehiclePlate, receivingControl, startPhotoPicker = false, autoOpenCamera = false, reviewBeforeUpload = false, onSuccess }: Props) {
  const [busy, setBusy] = useState(false), [message, setMessage] = useState<string | null>(null),
    [rollback, setRollback] = useState(status);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [reviewPhoto, setReviewPhoto] = useState<File | null>(null);
  const { files, setFiles, ready, warning, clear } = usePhotoDraft(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}`);
  const camera = useRef<HTMLInputElement>(null), upload = useRef<HTMLInputElement>(null), lock = useRef(false);
  const next = (status === 'giao_tram_sac' || status === 'doi_sac') && routing?.transfer_station_id
    ? { status: 'nhan_xe_dau_ben', label: 'Nhận xe chuyển trạm' } : NEXT[status];
  const driver = actor?.role === 'lai_xe', mine = actor && assignedUserId === actor.userId;
  const receivingLocked = receivingControl?.locked && isReceivingStage(status);
  const canProcess = driver && next && !receivingLocked && (mine || status === 'giao_tram_sac' || status === 'doi_sac' || (status === 'chua_sac' && !assignedUserId));
  const canRollback = actor && canPerform(actor.role, 'rollback_trang_thai');
  const operation = usePhotoOperation(driver ? actor.userId : undefined);
  const operationId = operation.operation?.taskId === taskId && operation.operation.expectedStatus === status ? operation.operation.id : null;
  const blocked = Boolean(operation.operation && !operationId);
  const autoStarted = useRef(false);
  const routingVersion = useRef(routing?.changed_at);
  useEffect(() => {
    if (routingVersion.current === routing?.changed_at) return;
    routingVersion.current = routing?.changed_at;
    autoStarted.current = false;
    void operation.refresh();
  }, [routing?.changed_at, operation]);
  const cameraStartedFor = useRef<string | null>(null);
  const { getPrepared, preparationNotice } = useEvidencePreparation(files, actor?.fullName ?? 'Nhân viên', `Xe ${vehiclePlate ?? '—'}`, reviewBeforeUpload && Boolean(canProcess && operationId));
  const early = useEarlyPhotoUpload(`${actor?.userId ?? 'anonymous'}:${taskId}:${status}:${operationId ?? 'inactive'}`, taskId, status, files, getPrepared, canProcess ? operationId : null, !reviewBeforeUpload);
  const openOperation = () => operation.open(taskId, status);
  useEffect(() => { setRollback(status); setMessage(null); setCameraOpen(false); setReviewPhoto(null); }, [status]);
  useEffect(() => { if (receivingLocked) setCameraOpen(false); }, [receivingLocked]);
  useEffect(() => {
    if (startPhotoPicker && canProcess && !blocked && operation.loaded && !operation.loading && !autoStarted.current) {
      autoStarted.current = true;
      if (!operationId) void operation.open(taskId, status);
    }
  }, [startPhotoPicker, canProcess, blocked, operation, operationId, taskId, status]);
  useEffect(() => {
    if (!autoOpenCamera || !operationId || !canProcess || !ready || cameraStartedFor.current === operationId) return;
    cameraStartedFor.current = operationId;
    if (!files.length) setCameraOpen(true);
  }, [autoOpenCamera, operationId, canProcess, ready, files.length]);
  function addFiles(incoming: File[]) {
    if (!incoming.length || busy || !operationId || receivingLocked) return;
    setFiles(old => [...old, ...incoming].slice(0, MAX_EVIDENCE_PHOTOS));
    if (files.length + incoming.length > MAX_EVIDENCE_PHOTOS) setMessage('Mỗi thao tác tối đa 5 ảnh.');
  }
  function add(selected: FileList | null) {
    // FileList is live: clearing the input empties it before React may run
    // the state updater. Snapshot Files first so the picker cannot erase them.
    addFiles(Array.from(selected ?? []));
    if (camera.current) camera.current.value = ''; if (upload.current) upload.current.value = '';
  }
  async function submit() {
    if (lock.current || !files.length || !next || !operationId || receivingLocked || cameraOpen) return;
    lock.current = true; setBusy(true); setMessage('Đang chuẩn bị và tải ảnh…');
    try {
      const uploadIds = [...new Set(await early.ensureUploaded())], requestId = await early.getRequestId(uploadIds);
      setMessage('Ảnh đã tải xong. Đang xác nhận thao tác…');
      const response = await authFetch(`/api/v1/tasks/${taskId}/confirm`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedStatus: status, nextStatus: next.status, uploadIds, requestId, operationId }) });
      const data = await readApiJson(response);
      if (!response.ok) {
        if (data.error?.code === 'PHOTO_NOT_READY') await early.forgetStaleReceipts();
        if (data.error?.code === 'STATE_CHANGED' || data.error?.code === 'TASK_RECEIVING_LOCKED') window.dispatchEvent(new Event('dispatch-tasks-refresh'));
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
      const data = await readApiJson(response); if (!response.ok) throw new Error(data.error?.message ?? 'Chưa sửa được trạng thái xe.'); setMessage('Đã rollback, giữ nguyên ảnh và lịch sử.'); await onSuccess?.();
      if (response.ok) window.dispatchEvent(new Event('dispatch-tasks-refresh'));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Chưa sửa được trạng thái. Hãy kiểm tra lại lịch sử xe.'); } finally { setBusy(false); }
  }
  if (!actor) return <span className="task-note">Đang xác minh phiên…</span>;
  return <div className={`task-action ${styles.action}`} id={`task-proof-${taskId}`}>
    {receivingControl?.locked && <span className="visually-hidden">Xe đang khóa nhận</span>}
    {receivingControl?.note && <span className={styles.note}>{receivingControl.note}</span>}
    {driver && receivingLocked && operationId && <button type="button" disabled={busy || operation.loading} onClick={() => void operation.cancel()}>Hủy bước chuẩn bị</button>}
    {canProcess && (operationId ? <div className={styles.picker}>
      <strong className="proof-unconfirmed">Bước 1: Chuẩn bị ảnh — CHƯA xác nhận {next.label.toLowerCase()}</strong>
      <input ref={camera} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={e => add(e.target.files)} />
      <input ref={upload} className="visually-hidden" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={e => add(e.target.files)} />
      {cameraOpen ? <ContinuousEvidenceCamera remaining={MAX_EVIDENCE_PHOTOS - files.length}
        onCapture={file => addFiles([file])} onDone={() => setCameraOpen(false)}
        onNativeCapture={() => camera.current?.click()} /> : <>
        <div className={styles.actions}>
          <button type="button" disabled={busy || !ready || files.length >= MAX_EVIDENCE_PHOTOS} onClick={() => setCameraOpen(true)}>Chụp ảnh</button>
          <button type="button" disabled={busy || !ready || files.length >= MAX_EVIDENCE_PHOTOS} onClick={() => upload.current?.click()}>Chọn ảnh</button>
          <span>{files.length}/{MAX_EVIDENCE_PHOTOS} ảnh</span>
        </div>
        {files.length > 0 && <div className={styles.review}>
          <strong>Xem lại ảnh</strong>
          <ul className={styles.reviewList}>{files.map((file, i) => <li key={`${file.name}-${i}`}>
            <button type="button" aria-label={`Xem ảnh ${i + 1}`} aria-pressed={reviewPhoto === file} onClick={() => setReviewPhoto(reviewPhoto === file ? null : file)}><PhotoPreview file={file} /></button>
            <button type="button" disabled={busy} onClick={() => {
              if (reviewPhoto === file) setReviewPhoto(null);
              setFiles(old => old.filter((_, index) => index !== i));
            }}>Bỏ ảnh {i + 1}</button>
          </li>)}</ul>
          {reviewPhoto && files.includes(reviewPhoto) && <div className={styles.expanded}><PhotoPreview file={reviewPhoto} /></div>}
        </div>}
      </>}
      {warning && <span className="task-note">{warning}</span>}
      <span className="task-note" aria-live="polite">{early.notice || preparationNotice}</span>
      {early.error && <span role="alert" className="task-note">{early.error}</span>}
      {!cameraOpen && <>
        <button type="button" className={styles.confirm} disabled={!files.length || busy || !ready} onClick={() => void submit()}>{busy ? 'Đang xác nhận…' : `Xác nhận ${next.label.toLowerCase()} (${files.length} ảnh)`}</button>
        <button type="button" disabled={busy || operation.loading} onClick={() => void operation.cancel()}>Hủy bước chuẩn bị</button>
      </>}
    </div> : <><button type="button" className={`task-button task-button-primary ${styles.confirm}`} disabled={busy || !ready || blocked || operation.loading || !operation.loaded} onClick={() => void openOperation()}>{autoOpenCamera ? 'Chụp ảnh' : `Chuẩn bị ${next.label.toLowerCase()}`}</button>{blocked && <span className="task-note">Hãy xác nhận hoặc hủy bước chuẩn bị xe {operation.operation?.vehiclePlate ?? 'đang chọn'} trước.</span>}</>)}
    {(startPhotoPicker || autoOpenCamera) && operation.error && <span role="alert" className="task-note">{operation.error}</span>}
    {canRollback && <div className="rollback-box"><select disabled={busy} value={rollback} onChange={e => setRollback(e.target.value)}>{ROLLBACK.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><button className="task-button" disabled={busy || rollback === status} onClick={() => void doRollback()}>Rollback</button></div>}
    {message && <span role="status" className="task-note">{message}</span>}
  </div>;
}
