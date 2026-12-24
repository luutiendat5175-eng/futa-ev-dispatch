'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { downloadWorkbook } from '@/shared/spreadsheets/downloadWorkbook';
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import styles from './PlanManagement.module.css';

type Config = { id: string; name: string; version: number; status: string; effective_from: string };
type Change = { routeCode: string; routeEnd: string; fromStation: string; toStation: string; vehicles: number };
type Preview = { token: string; planName: string; changes: Change[]; newShift: boolean };

async function readPlans() {
  const response = await authFetch('/api/v1/operating-plans');
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? 'Không tải được phương án.');
  return data;
}

export function PlanManagement({ onManual }: { onManual?: () => void }) {
  const [configs, setConfigs] = useState<Config[]>([]);
  const [canApply, setCanApply] = useState(false);
  const [selected, setSelected] = useState('');
  const [serviceDate, setServiceDate] = useState(currentOperatingDate);
  const [current, setCurrent] = useState<{ service_date: string; operating_config_id: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  async function refresh() {
    const data = await readPlans();
    setConfigs(data.configs ?? []);
    setCurrent(data.plan);
    setCanApply(data.canApply);
    return data;
  }
  useEffect(() => {
    let active = true;
    void readPlans().then(data => {
      if (!active) return;
      setConfigs(data.configs ?? []); setCurrent(data.plan); setCanApply(data.canApply);
      if (data.plan) { setServiceDate(data.plan.service_date); setSelected(data.plan.operating_config_id ?? ''); }
    }).catch(error => { if (active) setNotice(error.message); });
    const updated = () => { void refresh().catch(error => setNotice(error.message)); };
    window.addEventListener('operating-plans-refresh', updated);
    return () => { active = false; window.removeEventListener('operating-plans-refresh', updated); };
  }, []);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true); setNotice(''); setPreview(null);
    try {
      const response = await authFetch('/api/v1/import/routes', { method: 'POST', body: new FormData(form) });
      const data = await response.json();
      if (!response.ok) throw new Error([data.error?.message, ...(data.error?.details ?? [])].filter(Boolean).join(' '));
      setNotice(data.message);
      await refresh();
      setSelected(data.id);
      form.reset();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Không import được PA.'); }
    finally { setBusy(false); }
  }

  async function act(action: 'preview' | 'apply' | 'default') {
    if (busy || !selected) return;
    setBusy(true); setNotice('');
    try {
      const response = await authFetch('/api/v1/operating-plans', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, configId: selected, serviceDate, token: preview?.token }),
      });
      const data = await response.json();
      if (!response.ok) { setPreview(null); throw new Error([data.error?.message, ...(data.error?.details ?? [])].filter(Boolean).join(' ')); }
      if (action === 'preview') setPreview(data);
      else {
        setPreview(null);
        setNotice(action === 'default' ? 'Đã đặt phương án mặc định cho ca mới.' : `Đã áp dụng “${data.planName}” cho ngày ${serviceDate}.`);
        await refresh();
        window.dispatchEvent(new Event('dispatch-tasks-refresh'));
      }
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Không áp dụng được PA.'); }
    finally { setBusy(false); }
  }

  async function download(path: string, filename: string) {
    try { await downloadWorkbook(path, filename); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Không tải được Excel.'); }
  }

  return <section className={styles.panel}>
    <div className={styles.heading}>
      <h2>Phương án đậu đêm</h2>
      <div className={styles.actions}>
        {onManual && <button type="button" onClick={onManual}>+ Thêm thủ công</button>}
        <button type="button" onClick={() => void download('/api/v1/import/routes/template', 'mau-phuong-an.xlsx')}>Tải mẫu Excel</button>
      </div>
    </div>
    <form className={styles.form} onSubmit={event => void upload(event)}>
      <label>Tên phương án<input name="name" required maxLength={120} placeholder="Ví dụ: PA2 – APD mất điện" /></label>
      <label>Hiệu lực từ<input name="effectiveFrom" type="date" defaultValue={currentOperatingDate()} required /></label>
      <label>File phương án<input name="file" type="file" accept=".xlsx,.xls,.csv" required /></label>
      <button disabled={busy} type="submit">Lưu phương án</button>
    </form>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    <div className={styles.list} role="region" aria-label="Phương án đã lưu">
      <table><thead><tr><th>Phương án</th><th>Phiên bản</th><th>Hiệu lực</th><th /></tr></thead>
        <tbody>{configs.map(config => <tr key={config.id}>
          <td>{config.name}{config.status === 'active' && <small>Mặc định ca mới</small>}
            {current?.operating_config_id === config.id && <small>Đang áp dụng · {current.service_date}</small>}</td>
          <td>{config.version}</td><td>{config.effective_from}</td>
          <td><button type="button" onClick={() => void download(`/api/v1/export/overnight-plan?configId=${config.id}`, `phuong-an-v${config.version}.xlsx`)}>Tải Excel</button></td>
        </tr>)}</tbody>
      </table>
      {!configs.length && <p>Chưa có phương án.</p>}
    </div>
    {canApply && <div className={styles.apply}>
      <label>Phương án<select aria-label="Phương án" disabled={busy} value={selected} onChange={event => { setSelected(event.target.value); setPreview(null); }}>
        <option value="">Chọn phương án</option>{configs.map(config => <option key={config.id} value={config.id}>{config.name} · v{config.version}</option>)}
      </select></label>
      <label>Ngày vận doanh<input aria-label="Ngày vận doanh" disabled={busy} type="date" value={serviceDate} required onChange={event => { setServiceDate(event.target.value); setPreview(null); }} /></label>
      <button type="button" disabled={busy || !selected || !serviceDate} onClick={() => void act('preview')}>Đối chiếu trước khi áp dụng</button>
      <button type="button" disabled={busy || !selected} onClick={() => void act('default')}>Đặt mặc định cho ca mới</button>
    </div>}
    {preview && <div className={styles.preview}>
      <h3>{preview.planName} · {serviceDate}</h3>
      {preview.newShift ? <p>Tạo ca mới từ phương án này để import Bảng tài.</p> : <p>{preview.changes.length} đầu bến có thay đổi.</p>}
      {preview.changes.map((change, index) => <p key={index}>Tuyến {change.routeCode} · {change.routeEnd}<br />{change.fromStation} → {change.toStation} · {change.vehicles} xe</p>)}
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => setPreview(null)}>Hủy</button>
        <button type="button" disabled={busy} onClick={() => void act('apply')}>{busy ? 'Đang áp dụng…' : 'Xác nhận áp dụng'}</button>
      </div>
    </div>}
  </section>;
}
