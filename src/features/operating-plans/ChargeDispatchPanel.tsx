'use client';

import { useCallback, useEffect, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { flowLabel, type ChargeDispatch, type DispatchChoice } from '@/domain/operating-plans/chargeDispatch';
import styles from './PlanManagement.module.css';

export function ChargeDispatchPanel({ serviceDate, onChange, disabled = false }: { serviceDate: string; onChange: () => void; disabled?: boolean }) {
  const [data, setData] = useState<ChargeDispatch | null>(null);
  const [notice, setNotice] = useState('');
  const [working, setBusy] = useState(false);
  const busy = working || disabled;
  const [target, setTarget] = useState(100);
  const [maxAge, setMaxAge] = useState(20);
  const [station, setStation] = useState('');
  const [search, setSearch] = useState('');
  const [checked, setChecked] = useState<string[]>([]);
  const [choice, setChoice] = useState<DispatchChoice>('return');
  const load = useCallback(async () => {
    const response = await authFetch('/api/v1/operating-plans/dispatch?serviceDate=' + serviceDate);
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message ?? 'Không tải được phân luồng xe.');
    return body as ChargeDispatch;
  }, [serviceDate]);
  useEffect(() => {
    let live = true;
    if (serviceDate) void load().then(body => {
      if (live) { setData(body); setTarget(body.policy?.targetSoc ?? 100); setMaxAge(body.policy?.maxAgeMinutes ?? 20); }
    }).catch(error => { if (live) setNotice(error.message); });
    return () => { live = false; };
  }, [load, serviceDate]);

  async function save(action: 'policy' | 'choices') {
    setBusy(true); setNotice('');
    try {
      const body = action === 'policy' ? { action, serviceDate, targetSoc: target, maxAgeMinutes: maxAge }
        : { action, serviceDate, choices: checked.map(taskId => ({ taskId, decision: choice, updatedAt: data?.vehicles.find(row => row.taskId === taskId)?.updatedAt })) };
      const response = await authFetch('/api/v1/operating-plans/dispatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? 'Chưa lưu được phân luồng.');
      setNotice(result.message); setData(await load()); setChecked([]); onChange();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa lưu được phân luồng.'); }
    finally { setBusy(false); }
  }
  async function refresh() {
    setBusy(true); setNotice('');
    try { setData(await load()); setChecked([]); onChange(); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa tải được pin mới.'); }
    finally { setBusy(false); }
  }
  const vehicles = data?.vehicles ?? [];
  const stations = [...new Map(vehicles.map(row => [row.stationId, row.stationName])).entries()];
  const rows = vehicles.filter(row => (!station || row.stationId === station) && row.plate.toUpperCase().replace(/[\s.-]/g, '').includes(search.toUpperCase().replace(/[\s.-]/g, '')));
  const allChecked = rows.length > 0 && rows.every(row => checked.includes(row.taskId));

  return <section className={styles.dispatch} aria-label="Phân luồng xe tại trạm">
    <h3>Phân luồng xe tại trạm · {serviceDate}</h3>
    {data?.canSetPolicy ? <div className={styles.apply}>
      <label>Ngưỡng trả bãi (%)<input aria-label="Ngưỡng trả bãi (%)" type="number" min="1" max="100" step="0.1" value={target} onChange={e => setTarget(Number(e.target.value))} disabled={busy} /></label>
      <label>Pin còn mới trong (phút)<input aria-label="Pin còn mới trong (phút)" type="number" min="5" max="120" value={maxAge} onChange={e => setMaxAge(Number(e.target.value))} disabled={busy} /></label>
      <button type="button" disabled={busy || !data.serviceDate} onClick={() => void save('policy')}>Lưu ngưỡng pin</button>
    </div> : data?.policy && <p>Ngưỡng trả bãi: {data.policy.targetSoc}% · Dữ liệu pin trong {data.policy.maxAgeMinutes} phút</p>}
    {notice && <p role="status" className={styles.notice}>{notice}</p>}
    {data && vehicles.length === 0 && <p>Chưa có xe đang chờ tại trạm.</p>}
    {vehicles.length > 0 && <>
      <div className={styles.apply}>
        <label>Trạm đang đỗ<select value={station} onChange={e => { setStation(e.target.value); setChecked([]); }} disabled={busy}>
          <option value="">Tất cả trạm</option>{stations.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Tìm biển số<input value={search} onChange={e => { setSearch(e.target.value); setChecked([]); }} disabled={busy} /></label>
        <button type="button" disabled={busy} onClick={() => void refresh()}>Cập nhật pin</button>
        <button type="button" disabled={busy || !rows.length} onClick={() => setChecked(allChecked ? [] : rows.map(row => row.taskId))}>{allChecked ? 'Bỏ chọn' : `Chọn ${rows.length} xe hiển thị`}</button>
      </div>
      <div className={styles.list}><table><thead><tr>
        <th><input aria-label="Chọn các xe đang hiển thị" type="checkbox" disabled={busy || !rows.length} checked={allChecked} onChange={() => setChecked(allChecked ? [] : rows.map(row => row.taskId))} /></th>
        <th>Biển số</th><th>Trạm hiện tại</th><th>Pin</th><th>Phân luồng</th>
      </tr></thead><tbody>{rows.map(row => <tr key={row.taskId}>
        <td className={styles.choiceCell}><input aria-label={'Chọn xe ' + row.plate} type="checkbox" disabled={busy} checked={checked.includes(row.taskId)} onChange={() => setChecked(old => old.includes(row.taskId) ? old.filter(id => id !== row.taskId) : [...old, row.taskId])} /></td>
        <td className={styles.plateCell}>{row.plate}</td><td className={styles.stationCell}>{row.stationName}</td>
        <td className={styles.socCell}>{row.soc == null ? '—' : row.soc + '%'}{!row.validSoc && <small>Chưa có pin mới hợp lệ</small>}</td>
        <td className={styles.flowCell}>{flowLabel(row.decision)}<small>{row.choice === 'auto' ? 'Tự động' : 'Điều phối chọn'}</small></td>
      </tr>)}</tbody></table></div>
      <div className={styles.apply}>
        <label>Với {checked.length} xe đã chọn<select aria-label="Phân luồng các xe đã chọn" value={choice} disabled={busy} onChange={e => setChoice(e.target.value as DispatchChoice)}>
          <option value="return">Trả về bãi</option><option value="transfer">Chuyển trạm theo PA</option><option value="auto">Tự động theo ngưỡng pin</option></select></label>
        <button type="button" disabled={busy || !checked.length} onClick={() => void save('choices')}>Lưu phân luồng</button>
      </div>
      <p>Lựa chọn được thực hiện khi admin xác nhận áp dụng PA. Xe không chọn dùng ngưỡng pin; xe thiếu pin hợp lệ cần chọn riêng.</p>
    </>}
  </section>;
}
