'use client';

import { useState } from 'react';
import { QrScanner } from '@/components/qr/QrScanner';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { TaskProofAction } from './TaskProofAction';
import type { UserRole } from '@/domain/task/taskStateMachine';
import type { TaskRouting } from '@/domain/operating-plans/routing';
import { isReceivingStage, type VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';

type Task = { routing?: TaskRouting; id: string; status: string; assignedUserId: string | null; licensePlate: string; routeCode: string; routeEndName: string; sequence: number | null; priority: number | null; departureAt: string | null; receivingControl?: VehicleReceivingControl | null };
const time = (value: string | null) => value ? new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';

export function QrReceiveFlow({ actor }: { actor: { userId: string; role: UserRole; fullName: string } | null }) {
  const [open, setOpen] = useState(false); const [task, setTask] = useState<Task | null>(null); const [message, setMessage] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const scan = async (payload: { vehicleId: string }) => { setOpen(false); setMessage('Đang kiểm tra task…'); const response = await authFetch(`/api/v1/qr/vehicle-task?vehicleId=${encodeURIComponent(payload.vehicleId)}`); const data = await response.json(); if (!response.ok) { setTask(null); setMessage(data.error?.message ?? 'Không tìm thấy task.'); return; } setTask(data.task); setConfirmed(false); setMessage(''); };
  const scanAgain = () => { setTask(null); setConfirmed(false); setOpen(true); };
  const locked = task?.receivingControl?.locked && isReceivingStage(task.status);
  return <div className="qr-flow">
    <button className="qr-scan-button" onClick={() => { setTask(null); setConfirmed(false); setMessage(''); setOpen(true); }}>Quét QR nhận xe</button>
    {open && <QrScanner onScan={scan} onClose={() => setOpen(false)} />}
    {message && <span>{message}</span>}
    {task && <div className="qr-task-modal"><div>
      <button className="qr-close" onClick={() => setTask(null)}>×</button>
      {!locked && <p className="workspace-eyebrow">KIỂM TRA ĐÚNG XE</p>}
      <div className="qr-plate-line"><h2>{task.licensePlate}</h2>{!locked && <b className="qr-priority">Ưu tiên {task.priority ?? '—'}</b>}</div>
      {!locked && <>
        <p>Tuyến {task.routeCode} · {task.routeEndName}</p>
        <p>STT bảng tài: <b>{task.sequence ?? '—'}</b> · Giờ xuất bến: <b>{time(task.departureAt)}</b></p>
      </>}
      {locked ?
        <TaskProofAction taskId={task.id} status={task.status} assignedUserId={task.assignedUserId} actor={actor} vehiclePlate={task.licensePlate} receivingControl={task.receivingControl} routing={task.routing} /> :
        (task.status === 'chua_sac' && (!task.assignedUserId || task.assignedUserId === actor?.userId)) || ['giao_tram_sac', 'doi_sac'].includes(task.status) ? (confirmed ?
        <TaskProofAction taskId={task.id} status={task.status} assignedUserId={task.assignedUserId} actor={actor} vehiclePlate={task.licensePlate} receivingControl={task.receivingControl} routing={task.routing} startPhotoPicker autoOpenCamera onSuccess={() => { setTask(null); setMessage('Đã nhận xe và lưu ảnh.'); }} /> :
        <div className="qr-confirm-actions"><button className="qr-scan-button" onClick={() => setConfirmed(true)}>Đúng xe, chuẩn bị ảnh</button><button onClick={scanAgain}>Hủy / quét lại</button></div>) :
        task.assignedUserId === actor?.userId ? <TaskProofAction taskId={task.id} status={task.status} assignedUserId={task.assignedUserId} actor={actor} vehiclePlate={task.licensePlate} receivingControl={task.receivingControl} routing={task.routing} startPhotoPicker /> : <p>Task đã được nhận bởi nhân viên khác.</p>}
    </div></div>}
  </div>;
}
