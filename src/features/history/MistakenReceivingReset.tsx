'use client';
import { readApiJson } from '@/shared/http/readApiJson';
import { useMemo, useState, type FormEvent } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';

type Task = { id: string; plate: string; status: string; updatedAt: string; serviceDate: string };
export function MistakenReceivingReset({ tasks, onSaved }: { tasks: Task[]; onSaved: () => void }) {
  const available = useMemo(() => [...new Map(tasks.filter(task => task.status === 'nhan_xe_dau_ben').map(task => [task.id, task])).values()], [tasks]);
  const [id, setId] = useState(''), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [notice, setNotice] = useState('');
  const selected = available.find(task => task.id === id);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !note.trim() || busy) return;
    setBusy(true); setNotice('');
    try {
      const response = await authFetch(`/api/v1/tasks/${selected.id}/rollback`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'cancel_mistaken', targetStatus: 'chua_sac', updatedAt: selected.updatedAt, note: note.trim() }) });
      const data = await readApiJson(response);
      if (!response.ok) throw new Error(data.error?.message ?? 'Chưa hủy được lượt nhận.');
      setId(''); setNote(''); setNotice('Đã hủy lượt nhận nhầm, không cộng chuyến. Ảnh và lịch sử vẫn được giữ.');
      onSaved();
    } catch (caught) { setNotice(caught instanceof Error ? caught.message : 'Chưa kết nối được máy chủ.'); }
    finally { setBusy(false); }
  }
  if (!available.length && !notice) return null;
  return <details className="import-card"><summary>Xử lý lượt nhận nhầm</summary>
    <p>Chỉ dùng khi xe chưa thực hiện chuyến, kể cả dữ liệu thử của ca cũ. Chuyến đã chạy thật cần lái xe xác nhận giao xe để ghi công.</p>
    <form onSubmit={event => void submit(event)}>
      <label>Xe cần xử lý<select aria-label="Xe nhận nhầm" value={id} disabled={busy} onChange={event => { setId(event.target.value); setNotice(''); }} required>
        <option value="">Chọn xe từ kết quả lịch sử</option>{available.map(task => <option key={task.id} value={task.id}>{task.plate} · ca {task.serviceDate.split('-').reverse().join('/')}</option>)}
      </select></label>
      <label>Lý do hủy lượt nhận<textarea aria-label="Lý do hủy lượt nhận" value={note} maxLength={450} rows={2} disabled={busy} onChange={event => setNote(event.target.value)} required /></label>
      <button type="submit" disabled={busy || !selected || !note.trim()}>{busy ? 'Đang xử lý…' : 'Xác nhận hủy lượt nhận nhầm'}</button>
    </form>
    {notice && <p role="status">{notice}</p>}
  </details>;
}
