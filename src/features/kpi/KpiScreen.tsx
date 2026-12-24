'use client';
import { useEffect, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { downloadWorkbook } from '@/shared/spreadsheets/downloadWorkbook';
import type { Trip } from '@/infrastructure/operating-plans/tripReport';
import styles from './KpiScreen.module.css';

type Person = {
  profileId: string; name: string; employeeCode: string; total: number; completed: number; onTime: number;
  outboundCompleted: number; returnCompleted: number; transferCompleted: number; totalKm: number; missingDistance: number;
};
type Data = {
  plan: { service_date: string } | null; stations: { id: string; code: string; name: string }[];
  people: Person[]; trips: Trip[]; canChooseDate: boolean; isPersonal: boolean; canAdjust: boolean;
  summary: { completed: number; outboundCompleted: number; returnCompleted: number; transferCompleted: number; totalKm: number; missingDistance: number };
};
const kind = { outbound: 'Chiều đi', return: 'Chiều về', transfer: 'Chuyển trạm' };
const time = (value: string | null) => value ? new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';
const km = (value: number) => new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 2 }).format(value);

export function KpiScreen() {
  const [data, setData] = useState<Data | null>(null);
  const [station, setStation] = useState('');
  const [date, setDate] = useState('');
  const [detailUser, setDetailUser] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  const params = new URLSearchParams();
  if (station) params.set('stationId', station);
  if (date) params.set('serviceDate', date);
  if (detailUser) params.set('detailUser', detailUser);
  const queryString = params.toString();
  useEffect(() => {
    let active = true;
    void authFetch(`/api/v1/kpi?${queryString}`).then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Không tải được KPI.');
      if (active) { setData(body); setNotice(''); }
    }).catch(error => { if (active) setNotice(error.message); });
    return () => { active = false; };
  }, [queryString, revision]);

  async function exportExcel() {
    if (exporting) return;
    setExporting(true);
    try { await downloadWorkbook(`/api/v1/kpi/export?${params}`, `san-luong-${data?.plan?.service_date ?? ''}.xlsx`); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Không xuất được Excel.'); }
    finally { setExporting(false); }
  }
  async function adjust(trip: Trip) {
    const value = window.prompt('Km phát sinh được duyệt (nhập tổng phần bổ sung cho chuyến này)', String(trip.adjustment_km));
    if (value === null) return;
    const adjustmentKm = Number(value.replace(',', '.'));
    const note = window.prompt('Lý do điều chỉnh cự ly', trip.adjustment_note ?? '');
    if (!note?.trim()) return;
    if (!Number.isFinite(adjustmentKm)) { setNotice('Cự ly không hợp lệ.'); return; }
    try {
      const response = await authFetch(`/api/v1/trips/${trip.id}/distance`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ adjustmentKm, note }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Chưa lưu được cự ly.');
      setRevision(value => value + 1);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Chưa lưu được cự ly.'); }
  }
  return <main className="kpi-page">
    <header><div><h1>{data?.isPersonal ? 'KPI cá nhân' : 'KPI vận hành'}</h1><p>Ngày vận doanh {data?.plan?.service_date ?? '—'}</p></div>
      <div className="kpi-actions">
        {data?.canChooseDate && <input type="date" aria-label="Ngày vận doanh" value={date} onChange={event => { setDate(event.target.value); setDetailUser(''); }} />}
        {data && !data.isPersonal && <>
          <select aria-label="Trạm sạc" value={station} onChange={event => { setStation(event.target.value); setDetailUser(''); }}>
            <option value="">Tất cả trạm được phép</option>{data.stations.map(row => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
          </select>
          <button disabled={exporting} onClick={() => void exportExcel()}>{exporting ? 'Đang xuất…' : 'Xuất Excel'}</button>
        </>}
      </div>
    </header>
    {notice && <p role="status">{notice}</p>}
    <section className="kpi-cards">
      <article><strong>{data?.summary.completed ?? 0}</strong><span>Chuyến hoàn thành</span></article>
      <article><strong>{data?.summary.outboundCompleted ?? 0}</strong><span>Chiều đi</span></article>
      <article><strong>{data?.summary.returnCompleted ?? 0}</strong><span>Chiều về</span></article>
      <article><strong>{data?.summary.transferCompleted ?? 0}</strong><span>Chuyển trạm</span></article>
    </section>
    <p>Km đã đối soát: <b>{km(data?.summary.totalKm ?? 0)}</b>{Boolean(data?.summary.missingDistance) && ` · ${data?.summary.missingDistance} chuyến cũ chưa có định mức`}</p>
    <div className={styles.scroll}><table className={styles.table}>
      <thead><tr><th>Nhân viên</th><th>Chiều đi</th><th>Chiều về</th><th>Chuyển trạm</th><th>Tổng chuyến</th><th>Km</th><th /></tr></thead>
      <tbody>{data?.people.map(person => <tr key={person.profileId}>
        <td><strong>{person.name}</strong><br />{person.employeeCode}</td><td>{person.outboundCompleted}</td><td>{person.returnCompleted}</td>
        <td>{person.transferCompleted}</td><td>{person.completed}</td><td>{km(person.totalKm)}</td>
        <td><button onClick={() => setDetailUser(person.profileId)}>Chi tiết</button></td>
      </tr>)}</tbody>
    </table></div>
    {(detailUser || data?.isPersonal) && <section>
      <h2>Chi tiết chuyến</h2>
      <div className={styles.scroll}><table className={styles.table}>
        <thead><tr><th>Xe</th><th>Hành trình</th><th>Phương án</th><th>Nhận / giao</th><th>Km</th><th /></tr></thead>
        <tbody>{data?.trips.map(trip => <tr key={trip.id}>
          <td>{trip.vehicles?.license_plate}<br />{kind[trip.kind]}</td>
          <td>{trip.from_name} → {trip.to_name}{trip.reroutes.length > 0 && <small>Đã đổi đích</small>}</td>
          <td>{trip.plan_name ?? 'Dữ liệu cũ'}{trip.plan_version ? ` · v${trip.plan_version}` : ''}</td>
          <td>{time(trip.started_at)}<br />{trip.completed_at ? time(trip.completed_at) : 'Đang đi'}</td>
          <td>{trip.distance_km === null ? 'Chưa có định mức' : km(Number(trip.distance_km) + Number(trip.adjustment_km))}</td>
          <td>{data.canAdjust && trip.state === 'completed' && trip.distance_km !== null && <button onClick={() => void adjust(trip)}>Duyệt phát sinh</button>}</td>
        </tr>)}</tbody>
      </table></div>
    </section>}
  </main>;
}
