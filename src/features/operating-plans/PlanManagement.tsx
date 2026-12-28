'use client';

import { readApiJson } from '@/shared/http/readApiJson';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { downloadWorkbook } from '@/shared/spreadsheets/downloadWorkbook';
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import { scenarioLabel, type Scenario } from '@/domain/operating-plans/scenarioLibrary';
import styles from './PlanManagement.module.css';
import { ChargeDispatchPanel } from './ChargeDispatchPanel';
import { flowLabel, type RoadPair, type StationVehicle } from '@/domain/operating-plans/chargeDispatch';

type Change = { routeCode: string; routeEnd: string; fromStation: string; toStation: string; fromDepot?: string; toDepot?: string; vehicles: number; outboundKm?: number | null; returnKm?: number | null };
type Preview = { token: string; planName: string; changes: Change[]; newShift: boolean; baseline?: boolean; retainedTasks?: { taskId: string; plate: string; routeCode: string; depot: string }[]; canApply?: boolean; stationDecisions?: StationVehicle[]; missingPairs?: RoadPair[]; unknownCount?: number };
type ImportPreview = { token: string; number: number; unchanged: boolean; rowCount: number; missingKm: number; added: number; changed: number; removed: number; transfersChanged: boolean; details: string[] };
type Library = { scenarios: Scenario[]; nextNumber: number; canApply: boolean; canChooseFlow?: boolean; plan: { service_date: string; operating_config_id: string; version?: number } | null; current: { scenario_id: string; scenario_revision: number } | null };
async function readPlans(date = ''): Promise<Library> {
  const response = await authFetch('/api/v1/operating-plans' + (date ? '?serviceDate=' + date : ''));
  const data = await readApiJson(response);
  if (!response.ok) throw new Error(data.error?.message ?? 'Không tải được phương án.');
  return data;
}

export function PlanManagement({ onManual }: { onManual?: () => void }) {
  const [data, setData] = useState<Library | null>(null);
  const [selected, setSelected] = useState('');
  const [serviceDate, setServiceDate] = useState('');
  const [target, setTarget] = useState('');
  const [label, setLabel] = useState('');
  const [importDate, setImportDate] = useState(currentOperatingDate);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const pendingFile = useRef<FormData | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const initialized = useRef(false);
  const scenarios = data?.scenarios ?? [];
  const chosen = scenarios.find(item => item.id === selected);
  const activeScenario = scenarios.find(item => item.id === data?.current?.scenario_id);

  useEffect(() => {
    let active = true;
    const accept = (body: Library) => {
      if (!active) return;
      setData(body);
      const first = body.current?.scenario_id ?? body.scenarios.find(item => item.number === 1)?.id ?? '';
      setSelected(old => old || first);
      if (!serviceDate) setServiceDate(body.plan?.service_date ?? currentOperatingDate());
      if (!initialized.current) {
        initialized.current = true;
        const initial = body.scenarios.find(item => item.id === first);
        if (initial) { setLabel(initial.label); setImportDate(initial.effective_from ?? currentOperatingDate()); }
        setTarget(first);
      }
    };
    void readPlans(serviceDate).then(accept).catch(error => { if (active) setNotice(error.message); });
    const updated = () => { setPreview(null); void readPlans(serviceDate).then(accept).catch(error => setNotice(error.message)); };
    window.addEventListener('operating-plans-refresh', updated);
    return () => { active = false; window.removeEventListener('operating-plans-refresh', updated); };
  }, [serviceDate]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !target) return;
    setBusy(true); setNotice(''); setPreview(null);
    const form = new FormData(event.currentTarget);
    form.set('scenarioId', target === 'new' ? '' : target);
    try {
      const response = await authFetch('/api/v1/import/routes', { method: 'POST', body: form });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error([body.error?.message, ...(body.error?.details ?? [])].filter(Boolean).join(' '));
      pendingFile.current = form; setImportPreview(body);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Không đọc được file PA.'); }
    finally { setBusy(false); }
  }
  async function confirmUpload() {
    if (busy || !importPreview || !pendingFile.current) return;
    setBusy(true); setNotice('');
    pendingFile.current.set('confirm', 'true'); pendingFile.current.set('token', importPreview.token);
    try {
      const response = await authFetch('/api/v1/import/routes', { method: 'POST', body: pendingFile.current });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error?.message ?? 'Chưa lưu được PA.');
      const fresh = await readPlans(serviceDate); setData(fresh);
      setSelected(body.scenarioId); setTarget(body.scenarioId);
      pendingFile.current = null; setImportPreview(null); setPreview(null); setNotice(body.message);
      formRef.current?.reset();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa lưu được PA.'); }
    finally { setBusy(false); }
  }
  async function act(action: 'preview' | 'apply' | 'baseline-preview' | 'baseline-apply' | 'baseline-distances') {
    const source = action.startsWith('baseline-') ? scenarios.find(item => item.number === 1) : chosen;
    if (busy || !source?.config_id) return;
    setBusy(true); setNotice('');
    try {
      const response = await authFetch('/api/v1/operating-plans', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, scenarioId: source.id, configId: source.config_id, serviceDate, token: preview?.token }) });
      const body = await readApiJson(response);
      if (!response.ok) { setPreview(null); throw new Error([body.error?.message, ...(body.error?.details ?? [])].filter(Boolean).join(' ')); }
      if (action === 'preview' || action === 'baseline-preview') setPreview(body);
      else { setPreview(null); setNotice(action === 'baseline-distances' ? body.message : action === 'baseline-apply' ? 'Đã cập nhật bãi gốc theo PA1 cho ngày ' + serviceDate + '. Giữ nguyên trạm sạc và lịch sử chuyến.' : 'Đã áp dụng PA' + source.number + ' cho ngày ' + serviceDate + '.'); setData(await readPlans(serviceDate)); window.dispatchEvent(new Event('dispatch-tasks-refresh')); }
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Không áp dụng được PA.'); }
    finally { setBusy(false); }
  }
  async function download(path: string, filename: string) {
    try { await downloadWorkbook(path, filename); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Không tải được Excel.'); }
  }
  async function calculateDistances(action: 'distances' | 'prepare-transfers' | 'zero-distances' = 'distances') {
    if (busy || !chosen?.config_id) return;
    setBusy(true); setNotice(''); setPreview(null);
    try {
      const response = await authFetch('/api/v1/operating-plans/dispatch', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, scenarioId: chosen.id, configId: chosen.config_id, serviceDate }) });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error?.message ?? 'Chưa tính được cự ly.');
      setNotice(body.message); setData(await readPlans(serviceDate));
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa tính được cự ly.'); }
    finally { setBusy(false); }
  }

  return <section className={styles.panel}>
    <div className={styles.heading}><h2>Phương án đậu đêm</h2><div className={styles.actions}>
      {onManual && <button type="button" onClick={onManual}>+ Thêm thủ công</button>}
      <button type="button" onClick={() => void download('/api/v1/import/routes/template', 'mau-phuong-an.xlsx')}>Tải mẫu Excel</button>
    </div></div>
    <form ref={formRef} className={styles.form} onSubmit={event => void upload(event)}>
      <label>Lưu vào<select aria-label="Lưu vào phương án" disabled={busy || Boolean(importPreview)} value={target} required onChange={event => {
        const id = event.target.value; const item = scenarios.find(row => row.id === id);
        setTarget(id); setLabel(item?.label ?? ''); setImportDate(item?.effective_from ?? currentOperatingDate()); setPreview(null);
      }}><option value="">Chọn PA</option>{scenarios.map(item => <option key={item.id} value={item.id}>Cập nhật {scenarioLabel(item)}</option>)}
        <option value="new">Thêm PA{data?.nextNumber ?? ''} mới</option></select></label>
      <label>Mô tả<input name="label" value={label} maxLength={100} disabled={busy || Boolean(importPreview)} onChange={event => setLabel(event.target.value)} placeholder="Ví dụ: Mất điện APĐ" /></label>
      <label>Hiệu lực từ<input name="effectiveFrom" type="date" value={importDate} onChange={event => setImportDate(event.target.value)} disabled={busy || Boolean(importPreview)} required /></label>
      <label>File phương án<input name="file" type="file" accept=".xlsx,.xls,.csv" disabled={busy || Boolean(importPreview)} required /></label>
      <button disabled={busy || !target || Boolean(importPreview)} type="submit">Kiểm tra file</button>
    </form>
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {importPreview && <div className={styles.preview}>
      <h3>{target === 'new' ? 'Thêm' : 'Cập nhật'} PA{importPreview.number}</h3>
      <p>{importPreview.rowCount} đầu bến · Thêm {importPreview.added} · Sửa {importPreview.changed} · Bỏ {importPreview.removed}</p>
      {importPreview.transfersChanged && <p>Có thay đổi định mức chuyển trạm.</p>}
      {importPreview.missingKm > 0 && <p role="alert">{importPreview.missingKm} đầu bến thiếu cự ly, chưa thể áp dụng.</p>}
      {importPreview.unchanged && <p>Dữ liệu không đổi, giữ nguyên phiên bản hiện tại.</p>}
      {importPreview.details.length > 0 && <details><summary>Xem các đầu bến thay đổi</summary>{importPreview.details.map((line, index) => <p key={index}>{line}</p>)}</details>}
      <p>Ca đang chạy chỉ đổi khi admin xác nhận áp dụng.</p>
      <div className={styles.actions}><button disabled={busy} onClick={() => { pendingFile.current = null; setImportPreview(null); }}>Hủy</button>
        <button disabled={busy} onClick={() => void confirmUpload()}>Xác nhận {target === 'new' ? 'thêm' : 'cập nhật'} PA{importPreview.number}</button></div>
    </div>}
    <div className={styles.list} role="region" aria-label="Các phương án hiện tại"><table>
      <thead><tr><th>Phương án</th><th>Bản hiện tại</th><th>Hiệu lực</th></tr></thead>
      <tbody>{scenarios.map(item => <tr key={item.id}><td>{scenarioLabel(item)}
        {data?.current?.scenario_id === item.id && <small>Đang dùng v{data.current.scenario_revision} · {data.plan?.service_date}</small>}</td>
        <td>{item.revision ? 'v' + item.revision : 'Chưa có dữ liệu'}</td><td>{item.effective_from ?? '—'}</td></tr>)}</tbody>
    </table></div>
    {activeScenario && data?.current && data.plan && activeScenario.revision !== data.current.scenario_revision && <p role="status" className={styles.notice}>
      Ca {data.plan.service_date} đang dùng PA{activeScenario.number} v{data.current.scenario_revision}. Bản mới nhất là v{activeScenario.revision}; import PA chưa thay đổi ca này.
    </p>}
    <div className={styles.apply}>
      <label>Phương án<select aria-label="Phương án" disabled={busy || Boolean(importPreview)} value={selected} onChange={event => { setSelected(event.target.value); setPreview(null); }}>
        <option value="">Chọn PA</option>{scenarios.map(item => <option key={item.id} value={item.id}>{scenarioLabel(item)}</option>)}</select></label>
      <button type="button" disabled={busy || !chosen?.config_id} onClick={() => void download('/api/v1/export/overnight-plan?scenarioId=' + chosen?.id, 'PA' + chosen?.number + '-hien-tai.xlsx')}>Tải dữ liệu PA đã chọn</button>
      {data?.canApply && <><label>Ngày vận doanh<input aria-label="Ngày vận doanh" disabled={busy || Boolean(importPreview)} type="date" value={serviceDate} onChange={event => { setServiceDate(event.target.value); setPreview(null); }} required /></label>
        <button type="button" disabled={busy || !chosen?.config_id || !serviceDate || Boolean(importPreview)} onClick={() => void calculateDistances('prepare-transfers')}>Chuẩn bị km chuyển trạm</button>
        <button type="button" disabled={busy || !chosen?.config_id || !serviceDate || Boolean(importPreview)} onClick={() => void calculateDistances('zero-distances')}>Kiểm tra km 0</button>
        <button type="button" disabled={busy || !chosen?.config_id || !serviceDate || Boolean(importPreview)} onClick={() => void act('preview')}>Đối chiếu trước khi áp dụng</button></>}
    </div>
    {data?.canApply && data.plan && <div className={styles.actions}>
      <button type="button" disabled={busy || !serviceDate || Boolean(importPreview)} onClick={() => void act('baseline-preview')}>Đối chiếu bãi gốc từ PA1 mới nhất</button>
    </div>}
    {serviceDate && data?.canChooseFlow && <ChargeDispatchPanel key={serviceDate + ':' + (data?.plan?.version ?? 0)} serviceDate={serviceDate} disabled={busy} onChange={() => setPreview(null)} />}
    {chosen && chosen.missing_distance_rows > 0 && <p className={styles.notice}>PA{chosen.number}: {chosen.missing_distance_rows} đầu bến chưa có cự ly.</p>}
    {chosen?.effective_from && serviceDate && chosen.effective_from > serviceDate && <p className={styles.notice}>PA{chosen.number} có hiệu lực từ {chosen.effective_from}, sau ngày đang chọn.</p>}
    {preview && <div className={styles.preview}><h3>{preview.planName} · {serviceDate}</h3>
      {preview.baseline && <p>Chỉ cập nhật bãi gốc cho xe chưa thực hiện chuyến; giữ nguyên trạm sạc đang dùng.</p>}
      {(preview.retainedTasks?.length ?? 0) > 0 && <p>Giữ bãi và km của {preview.retainedTasks?.length} xe đã thực hiện chuyến: {preview.retainedTasks?.map(row => `${row.plate} (tuyến ${row.routeCode}, ${row.depot})`).join('; ')}.</p>}
      <p>{preview.newShift ? 'Tạo ca mới từ phương án này.' : preview.changes.length + ' đầu bến có thay đổi.'}</p>
      {preview.changes.map((change, index) => <p key={index}>Tuyến {change.routeCode} · {change.routeEnd}<br />{change.fromStation} → {change.toStation} · {change.vehicles} xe
        {change.fromDepot && change.toDepot && change.fromDepot !== change.toDepot && <small>Bãi đậu: {change.fromDepot} → {change.toDepot} · chỉ cập nhật xe chưa bắt đầu chuyến</small>}
        {change.outboundKm != null && <small>Bãi → trạm: {change.outboundKm} km · Trạm → bãi: {change.returnKm ?? '—'} km</small>}</p>)}
      {(preview.stationDecisions?.length ?? 0) > 0 && <p>Xe tại trạm: {preview.stationDecisions?.filter(row => row.decision === 'return').length} trả bãi · {preview.stationDecisions?.filter(row => row.decision === 'transfer').length} chuyển trạm · {preview.unknownCount ?? 0} cần chọn.</p>}
      {(preview.stationDecisions?.length ?? 0) > 0 && <details><summary>Chi tiết xe trả bãi / chuyển trạm</summary>
        {preview.stationDecisions?.map(row => <p key={row.taskId}>{row.plate} · {flowLabel(row.decision)}<br />{row.stationName} → {row.destinationName ?? '—'} · {row.distanceKm ?? '—'} km</p>)}
      </details>}
      {(preview.unknownCount ?? 0) > 0 && <p role="alert">Chọn phân luồng cho xe chưa có pin hợp lệ, sau đó đối chiếu lại.</p>}
      {(preview.missingPairs?.length ?? 0) > 0 && <div>
        <p role="alert">Còn {preview.missingPairs?.length} cặp điểm thiếu cự ly.</p>
        {preview.missingPairs?.map(pair => <p key={[pair.fromKind, pair.fromId, pair.toKind, pair.toId].join(':')}>{pair.fromName} → {pair.toName}</p>)}
        <button type="button" disabled={busy} onClick={() => void (preview.baseline ? act('baseline-distances') : calculateDistances())}>Tính km còn thiếu</button>
      </div>}
      <small>Cự ly tự tính: © openrouteservice by HeiGIT · Dữ liệu © OpenStreetMap contributors</small>
      <div className={styles.actions}><button disabled={busy} onClick={() => setPreview(null)}>Hủy</button>
        <button disabled={busy || preview.canApply === false} onClick={() => void act(preview.baseline ? 'baseline-apply' : 'apply')}>{busy ? 'Đang áp dụng…' : 'Xác nhận áp dụng'}</button></div>
    </div>}
  </section>;
}
