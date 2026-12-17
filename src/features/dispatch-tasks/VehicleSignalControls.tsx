'use client';

import { useState, type FormEvent } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import styles from './DutyRosterBoard.module.css';

export type SignalPlan = { id: string; service_date: string; require_depot_handover: boolean };
type ImportResult = { matched: number; saved: number; issues: string[]; counts: { outside: number; unmatched: number; invalid: number; ignored: number } };
const localNow = () => new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 19);

export async function updateVehicleSignal(input: object | FormData) {
  const response = await authFetch('/api/v1/vehicle-signals', input instanceof FormData
    ? { method: 'POST', body: input }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? 'Chưa xử lý được dữ liệu.');
  return result;
}

export function VehicleSignalControls({ plan, reload, canChangeGate }: { plan: SignalPlan; reload: () => void; canChangeGate: boolean }) {
  const [kind, setKind] = useState('handover');
  const [file, setFile] = useState<File | null>(null);
  const [observedAt, setObservedAt] = useState('');
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent, confirm: boolean) {
    event.preventDefault();
    if (!file || busy) return;
    setBusy(true); setNotice('');
    try {
      const form = new FormData();
      form.set('file', file); form.set('kind', kind); form.set('serviceDate', plan.service_date);
      if (kind === 'charging' && observedAt) form.set('observedAt', `${observedAt}${observedAt.length === 16 ? ':00' : ''}+07:00`);
      form.set('confirm', String(confirm));
      const result: ImportResult = await updateVehicleSignal(form);
      setPreview(result);
      if (confirm) { setNotice(`Đã lưu ${result.saved} xe có dữ liệu mới.`); reload(); }
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa nhập được file.'); }
    finally { setBusy(false); }
  }

  async function changeGate() {
    const enabled = !plan.require_depot_handover;
    if (!window.confirm(enabled ? `Bật kiểm tra về bãi cho ngày ${plan.service_date}? Xe chưa được xác nhận sẽ chưa thể nhận để đi sạc.` : `Tắt kiểm tra về bãi cho ngày ${plan.service_date}?`)) return;
    setBusy(true);
    try { await updateVehicleSignal({ action: 'gate', planId: plan.id, enabled }); reload(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa đổi được quy tắc nhận xe.'); }
    finally { setBusy(false); }
  }

  return <details className={styles.signalTools}>
    <summary>Nhập báo hết ca hoặc trạng thái sạc</summary>
    <p>Ngày vận doanh {plan.service_date}</p>
    <form onSubmit={event => void submit(event, false)}>
      <label>Nguồn dữ liệu <select value={kind} onChange={e => { setKind(e.target.value); setPreview(null); setNotice(''); }}><option value="handover">Google Sheet báo hết ca</option><option value="charging">Excel phiên sạc FUTA EV</option></select></label>
      {kind === 'charging' && <label>Giờ lấy dữ liệu (giờ Việt Nam) <input type="datetime-local" step={1} max={localNow()} value={observedAt} required onChange={e => { setObservedAt(e.target.value); setPreview(null); }} /></label>}
      <input aria-label="File dữ liệu xe" type="file" accept=".xlsx,.xls,.csv" onChange={e => { setFile(e.target.files?.[0] ?? null); setPreview(null); setNotice(''); }} />
      <button type="submit" disabled={!file || busy}>Đối chiếu file</button>
      <button type="button" disabled={!preview?.matched || busy} onClick={event => void submit(event, true)}>Lưu xe khớp</button>
    </form>
    {preview && <div>
      <p>{preview.matched} xe khớp · {preview.counts.unmatched} dòng chưa khớp · {preview.counts.invalid} lỗi · {preview.counts.outside} ngoài đêm vận hành · {preview.counts.ignored} trạng thái bỏ qua.</p>
      {preview.issues.length > 0 && <ul>{preview.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {canChangeGate && <button type="button" disabled={busy} onClick={() => void changeGate()}>{plan.require_depot_handover ? 'Tắt' : 'Bật'} yêu cầu xác nhận về bãi cho ngày này</button>}
  </details>;
}
