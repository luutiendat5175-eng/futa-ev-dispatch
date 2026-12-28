'use client';
import { readApiJson } from '@/shared/http/readApiJson';
import type { TaskRouting } from '@/domain/operating-plans/routing';


import { useEffect, useRef, useState } from 'react';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { MAX_RECEIVING_NOTE_LENGTH, isReceivingStage, type VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';
import { TaskProofAction } from './TaskProofAction';
import styles from './DutyRosterBoard.module.css';

type RosterVehicle = {
  taskId: string;
  taskStatus: string;
  assignedUserId: string | null;
  receivingControl?: VehicleReceivingControl | null;
  routing?: TaskRouting;
  licensePlate: string;
  location: string;
  depotName: string;
  chargingStation: string;
};

export function RosterVehicleDialog({ row, actor, controlAvailable, onClose, onReceived, onControlChanged }: {
  row: RosterVehicle;
  actor: CurrentUserContext;
  controlAvailable: boolean;
  onClose: () => void;
  onReceived: () => void;
  onControlChanged: (control: VehicleReceivingControl) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canManage = actor.role === 'admin' || actor.role === 'dieu_phoi';
  const locked = row.receivingControl?.locked === true;
  const showDetails = !locked || canManage;
  const canReceive = actor.role === 'lai_xe' && (
    (row.taskStatus === 'chua_sac' && (!row.assignedUserId || row.assignedUserId === actor.userId))
    || (row.taskStatus === 'giao_tram_sac' || row.taskStatus === 'doi_sac')
  );
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  return <dialog ref={dialog} className={styles.vehicleDialog} aria-labelledby="roster-vehicle-title" onClose={onClose}>
    <div className={styles.dialogHeader}>
      <div><h2 id="roster-vehicle-title">{row.licensePlate}</h2>{showDetails && <p>{row.location}</p>}</div>
      <button type="button" onClick={() => dialog.current?.close()}>Đóng</button>
    </div>
    {showDetails && <p>{row.depotName} → {row.chargingStation}</p>}
    {row.routing?.transfer_station_name && <p>Chuyển tới {row.routing.transfer_station_name}</p>}
    {canManage ? controlAvailable
      ? <ReceivingControlForm key={row.taskId} row={row} onSaved={onControlChanged} />
      : <p>Cần cập nhật cơ sở dữ liệu để sử dụng khóa nhận xe và ghi chú.</p>
      : canReceive
        ? <TaskProofAction key={`${row.taskId}:${row.taskStatus}`} taskId={row.taskId} status={row.taskStatus}
          assignedUserId={row.assignedUserId} actor={actor} vehiclePlate={row.licensePlate}
          receivingControl={row.receivingControl} routing={row.routing} autoOpenCamera reviewBeforeUpload onSuccess={onReceived} />
        : <>
          {locked && <span className="visually-hidden">Xe đang khóa nhận</span>}
          {row.receivingControl?.note && <p className={styles.receivingNote}>{row.receivingControl.note}</p>}
          {!locked && <p>{isReceivingStage(row.taskStatus) && row.assignedUserId ? 'Xe đã được giao cho nhân viên khác.' : 'Xe hiện chưa ở bước nhận.'}</p>}
        </>}
  </dialog>;
}

function ReceivingControlForm({ row, onSaved }: { row: RosterVehicle; onSaved: (control: VehicleReceivingControl) => void }) {
  const [original] = useState(row.receivingControl);
  const [note, setNote] = useState(row.receivingControl?.note ?? '');
  const [locked, setLocked] = useState(row.receivingControl?.locked ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const saving = useRef(false);
  const dirty = note.trim() !== (original?.note ?? '') || locked !== Boolean(original?.locked);
  const changed = (original?.updatedAt ?? null) !== (row.receivingControl?.updatedAt ?? null);

  async function save() {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await authFetch(`/api/v1/tasks/${row.taskId}/receiving-control`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locked, note, updatedAt: original?.updatedAt ?? null }),
      });
      const data = await readApiJson(response);
      if (!response.ok) throw new Error(data.error?.message ?? 'Chưa lưu được thay đổi.');
      onSaved(data.control);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa lưu được thay đổi.');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <form className={styles.controlForm} onSubmit={event => { event.preventDefault(); void save(); }}>
    <label className={styles.lockField}>
      <input type="checkbox" checked={locked} disabled={busy} onChange={event => setLocked(event.target.checked)} />
      Khóa không cho nhận xe
    </label>
    <label htmlFor="roster-receiving-note">Ghi chú cho nhân viên</label>
    <textarea id="roster-receiving-note" rows={3} value={note} maxLength={MAX_RECEIVING_NOTE_LENGTH}
      disabled={busy} onChange={event => setNote(event.target.value)} />
    {changed ? <p role="alert">Xe vừa được cập nhật. Hãy đóng rồi mở lại để xem thay đổi.</p> : error && <p role="alert">{error}</p>}
    <button type="submit" className={styles.saveControl} disabled={busy || !dirty || changed}>{busy ? 'Đang lưu…' : 'Lưu thay đổi'}</button>
  </form>;
}
