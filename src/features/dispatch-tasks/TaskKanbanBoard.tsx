'use client';

import { useEffect, useState } from 'react';
import { groupTasksIntoKanbanColumns, isTaskOverdue, type KanbanTask } from '@/domain/task/groupTasksIntoKanbanColumns';
import { TaskProofAction } from './TaskProofAction';
import type { UserRole } from '@/domain/task/taskStateMachine';
import { PendingPhotoOperation } from './PendingPhotoOperation';
import { isReceivingStage } from '@/domain/task/vehicleReceivingControl';

const time = (value?: string | null) => value ? new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' }).format(new Date(value)) : '—';

export function TaskKanbanBoard({ tasks, scope, actor, focusOnTrip = false, onTaskChanged }: { tasks: KanbanTask[]; scope: 'di_chuyen' | 'auxiliary'; actor: { userId: string; role: UserRole; fullName: string } | null; focusOnTrip?: boolean; onTaskChanged?: () => void | Promise<void> }) {
  const [now, setNow] = useState(() => new Date());
  const [movementMode, setMovementMode] = useState<'di_doi' | 'dau_tram'>('di_doi');
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(id); }, []);
  useEffect(() => {
    const focus = (event: Event) => { const mode = (event as CustomEvent).detail?.mode; if (mode === 'di_doi' || mode === 'dau_tram') setMovementMode(mode); };
    window.addEventListener('dispatch-focus-mode', focus);
    return () => window.removeEventListener('dispatch-focus-mode', focus);
  }, []);
  const visibleTasks = scope === 'di_chuyen' && !focusOnTrip ? tasks.filter((task) => (task.movementMode ?? 'di_doi') === movementMode) : tasks;
  const columns = groupTasksIntoKanbanColumns(visibleTasks, scope).map((column, index) => ({ ...column, index }))
    .filter((column) => !focusOnTrip || column.tasks.length > 0);
  return <>
    {actor?.role === 'lai_xe' && <PendingPhotoOperation actorId={actor.userId} />}
    {scope === 'di_chuyen' && !focusOnTrip && <div className="task-mode-switch" role="group" aria-label="Chế độ hiển thị task">
      <button type="button" className={movementMode === 'di_doi' ? 'active' : ''} onClick={() => setMovementMode('di_doi')}>Di dời ({tasks.filter((task) => (task.movementMode ?? 'di_doi') === 'di_doi').length})</button>
      <button type="button" className={movementMode === 'dau_tram' ? 'active' : ''} onClick={() => setMovementMode('dau_tram')}>Đậu trạm sạc ({tasks.filter((task) => task.movementMode === 'dau_tram').length})</button>
    </div>}
    <div className="kanban-scroll" key={focusOnTrip ? 'current-trip' : 'all-trips'}>{columns.map((column) => {
      const accent = ['#64748b', '#2563eb', '#0d9488', '#ea580c'][column.index];
      return <section key={column.status} className="kanban-column"><header><span className="kanban-dot" style={{ background: accent }} />{column.label}<span className="kanban-count" style={{ background: accent }}>{column.tasks.length}</span></header><div className="kanban-cards">{column.tasks.map((task) => {
        const locked = task.receivingControl?.locked && isReceivingStage(task.trangThai);
        const overdue = !locked && isTaskOverdue(task, now);
        return <article key={task.id} className={`task-card${overdue ? ' overdue' : ''}${locked ? ' task-card-locked' : ''}`}>
          <strong className="task-plate">{task.vehiclePlate ?? 'Chưa có biển số'}</strong>
          {task.previousShiftDate && <span className="task-note">Chuyến ca {task.previousShiftDate.split('-').reverse().join('/')} chưa kết thúc</span>}
          {task.routing?.station_name && <span className="task-destination">Trạm: {task.routing.station_name}</span>}
          {task.routing?.transfer_station_name && <strong className="task-destination">Chuyển tới {task.routing.transfer_station_name}</strong>}
          {task.trangThai === 'nhan_xe_dau_ben' && task.routing?.previous_station_name && <span className="task-note">Đổi đích: {task.routing.previous_station_name} → {task.routing.station_name}</span>}
          <div className="task-details"><span>Tuyến {task.routeCode ?? '—'}</span><span>Giờ XB: {time(task.departureAt)}</span><b className="task-roster-order">Thứ tự tài: {task.sequence ?? '—'}</b></div>
          {overdue && <p className="task-overdue">Quá ETA</p>}
          <TaskProofAction taskId={task.id} status={task.trangThai} assignedUserId={task.assignedUserId} actor={actor}
            vehiclePlate={task.vehiclePlate ?? null} receivingControl={task.receivingControl} routing={task.routing} onSuccess={onTaskChanged} />
        </article>;
      })}{!column.tasks.length && <p className="task-empty">Chưa có xe</p>}</div></section>;
    })}</div>
  </>;
}
