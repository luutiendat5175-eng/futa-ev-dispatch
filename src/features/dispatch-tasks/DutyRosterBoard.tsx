'use client';
import type { TaskRouting } from '@/domain/operating-plans/routing';


import { useEffect, useMemo, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { createClient } from '@/infrastructure/supabase/client';
import { DepotMultiFilter } from './DepotMultiFilter';
import { RosterMultiFilter } from './RosterMultiFilter';
import { rosterDepotOptions } from './rosterDepotOptions';
import { VehicleSignalControls, updateVehicleSignal, type SignalPlan } from './VehicleSignalControls';
import type { VehicleSignals } from '@/domain/vehicle-signals/observations';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import type { VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';
import { RosterVehicleDialog } from './RosterVehicleDialog';
import styles from './DutyRosterBoard.module.css';
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import { displayServiceDate } from '@/domain/operating-plans/viewContext';
import { readApiJson } from '@/shared/http/readApiJson';

type ViewContext = { operatingDate: string; viewDate: string; readOnly: boolean; reason?: string | null; message?: string | null; visibleVehicles?: number };

type Row = {
  depotId: string | null;
  depotName: string;
  scheduleId: string;
  sequence: number | null;
  departureAt: string;
  licensePlate: string;
  priority: number;
  chargingStation: string;
  location: string;
  taskId?: string;
  taskStatus?: string;
  assignedUserId: string | null;
  receivingControl?: VehicleReceivingControl | null;
  routing?: TaskRouting;
  signals?: VehicleSignals | null;
};
type End = { name: string; rows: Row[] };
type Route = { routeCode: string; routeName: string; ends: End[] };
type DetailRow = Row & { routeCode: string; routeEndName: string };
type BalanceGroup = { key: string; location: string; depotName: string; rows: DetailRow[] };

const locations = ['Trạm sạc', 'Đang về sạc', 'Đang trả xe', 'Đã trả xe', 'Chưa nhận'] as const;
const locationOptions = locations.map((location) => ({ id: location, name: location }));
const formatTime = (value: string) => new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit',
}).format(new Date(value));
const formatUpdatedAt = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});
const buildAt = process.env.NEXT_PUBLIC_DISPATCH_BUILD_AT;
const buildVersion = process.env.NEXT_PUBLIC_DISPATCH_BUILD_VERSION;
const returned = (location: string) => location === 'Đã trả xe' || location === 'Đã sạc';
const locationClass = (location: string) => returned(location) ? 'roster-charged' : location === 'Chưa nhận' ? 'roster-waiting' : location === 'Đang về sạc' ? 'roster-outbound' : location === 'Đang trả xe' ? 'roster-returning' : '';
function rosterRowClass(row: Row, handoverFeedActive: boolean) {
  if (row.receivingControl?.locked) return styles.receivingLocked;
  if (row.location === 'Chưa nhận' && handoverFeedActive && row.signals) {
    return row.signals.reportAt ? styles.reportedShift : styles.awaitingShiftReport;
  }
  return locationClass(row.location);
}

export function DutyRosterBoard({ query, view = 'roster' }: { query: string; view?: 'roster' | 'balance' }) {
  const [depotFilter, setDepotFilter] = useState<string[]>([]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [actor, setActor] = useState<CurrentUserContext | null>(null);
  const role = actor?.role ?? '';
  const [selectedSchedule, setSelectedSchedule] = useState<string | null>(null);
  const [controlAvailable, setControlAvailable] = useState(false);
  const [vehicleNotice, setVehicleNotice] = useState('');
  const [routeFilter, setRouteFilter] = useState<string[]>([]);
  const [stationFilter, setStationFilter] = useState<string[]>([]);
  const [locationFilter, setLocationFilter] = useState<string[]>([]);
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [plan, setPlan] = useState<SignalPlan | null>(null);
  const [chargingSyncedAt, setChargingSyncedAt] = useState<string | null>(null);
  const [handoverFeedActive, setHandoverFeedActive] = useState(false);
  const [revision, setRevision] = useState(0);
  const [viewDate, setViewDate] = useState<string | null>(null);
  const [viewContext, setViewContext] = useState<ViewContext | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [signalError, setSignalError] = useState('');
  const reload = () => setRevision(value => value + 1);
  useEffect(() => { setViewDate(new URL(window.location.href).searchParams.get('serviceDate') || ''); }, []);
  const readOnly = viewContext?.readOnly === true;
  const shownDate = viewContext?.viewDate || viewDate || currentOperatingDate();
  function chooseDate(date: string) {
    const url = new URL(window.location.href);
    if (date) url.searchParams.set('serviceDate', date); else url.searchParams.delete('serviceDate');
    window.history.replaceState(null, '', url);
    setViewDate(date); setViewContext(null); setRoutes([]); setPlan(null); setSelectedSchedule(null);
    setDepotFilter([]); setRouteFilter([]); setStationFilter([]); setLocationFilter([]); setExpandedGroup(null); setLoading(true); setError('');
    setVehicleNotice(''); setSignalError('');
    setRevision(value => value + 1);
  }

  useEffect(() => {
    if (viewDate === null) return;
    let active = true;
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const [rosterResponse, actorResponse] = await Promise.all([
          authFetch(`/api/v1/dashboard/roster${viewDate ? `?serviceDate=${encodeURIComponent(viewDate)}` : ''}`), authFetch('/api/v1/me'),
        ]);
        const roster = await readApiJson(rosterResponse);
        if (!active) return;
        if (!rosterResponse.ok) throw new Error(roster.error?.message ?? 'Không tải được Bảng tài.');
        setRoutes(roster.routes ?? []);
        setPlan(roster.plan ?? null);
        setViewContext(roster.context ?? null);
        setChargingSyncedAt(roster.chargingSyncedAt ?? null);
        setHandoverFeedActive(roster.handoverFeedActive === true);
        setControlAvailable(roster.receivingControlAvailable === true);
        if (actorResponse.ok) {
          const actor = await readApiJson(actorResponse);
          if (active) setActor(actor);
        }
        setError('');
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Không tải được Bảng tài.');
      } finally {
        inFlight = false;
        if (active) setLoading(false);
      }
    };
    void load();
    const onVisible = () => { if (!document.hidden) void load(); };
    const timer = window.setInterval(onVisible, 180000 + Math.random() * 10000);
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [revision, viewDate]);

  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener('dispatch-tasks-refresh', refresh);
    window.addEventListener('dispatch-task-updated', refresh);
    return () => {
      window.removeEventListener('dispatch-tasks-refresh', refresh);
      window.removeEventListener('dispatch-task-updated', refresh);
    };
  }, []);

  const selectedRow = selectedSchedule
    ? routes.flatMap(route => route.ends.flatMap(end => end.rows)).find(row => row.scheduleId === selectedSchedule)
    : undefined;
  useEffect(() => {
    if (selectedSchedule && !selectedRow) setSelectedSchedule(null);
  }, [selectedSchedule, selectedRow]);

  function updateReceivingControl(row: Row, control: VehicleReceivingControl) {
    setRoutes(current => current.map(route => ({
      ...route, ends: route.ends.map(end => ({
        ...end, rows: end.rows.map(item => item.scheduleId === row.scheduleId ? { ...item, receivingControl: control } : item),
      })),
    })));
    setSelectedSchedule(current => current === row.scheduleId ? null : current);
    setVehicleNotice(`Đã lưu thay đổi cho xe ${row.licensePlate}.`);
    window.dispatchEvent(new Event('dispatch-tasks-refresh'));
  }

  const activePlanId = plan?.id;
  useEffect(() => {
    if (!activePlanId) return;
    const client = createClient();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = client.channel(`roster-shift-feed:${activePlanId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicle_shift_feed_updates', filter: `daily_plan_id=eq.${activePlanId}` }, () => {
        if (document.hidden || timer) return;
        timer = setTimeout(() => { timer = undefined; setRevision(value => value + 1); }, 750 + Math.random() * 1700);
      }).subscribe();
    return () => { clearTimeout(timer); void client.removeChannel(channel); };
  }, [activePlanId]);

  async function checkDepot(row: Row, decision: 'confirmed' | 'wrong_depot' | 'revoked') {
    if (!row.taskId || !row.signals?.reportAt || checking) return;
    if (decision === 'confirmed' && !window.confirm(`Gỡ đánh dấu sai bãi cho xe ${row.licensePlate}?`)) return;
    setChecking(row.taskId); setSignalError('');
    try { await updateVehicleSignal({ action: 'check', taskId: row.taskId, reportedAt: row.signals.reportAt, decision }); reload(); }
    catch (error) { setSignalError(error instanceof Error ? error.message : 'Chưa ghi nhận được xác nhận bãi.'); }
    finally { setChecking(null); }
  }

  function vehicleLocation(row: Row) {
    const signals = row.signals;
    const soc = signals?.charging?.soc;
    const canCheckDepot = !readOnly && row.location === 'Chưa nhận' && signals?.reportAt && row.taskId && row.depotId && (role === 'admin' || role === 'dieu_phoi');
    const decision = signals?.depotDecision;
    return <>
      {soc == null || returned(row.location) || row.location === 'Đang trả xe' ? row.location : <b>{soc}%</b>}
      {canCheckDepot && <div className={styles.signalActions}>
        {(decision === 'wrong_depot' || decision === 'revoked') && <button disabled={checking !== null} onClick={() => void checkDepot(row, 'confirmed')}>Gỡ đánh dấu</button>}
        {decision !== 'wrong_depot' && <button disabled={checking !== null} onClick={() => void checkDepot(row, 'wrong_depot')}>Báo sai bãi</button>}
      </div>}
    </>;
  }

  const stations = useMemo(() => [...new Set(routes.flatMap((route) => route.ends.flatMap((end) => end.rows.map((row) => row.chargingStation))).filter(Boolean))].sort().map((name) => ({ id: name, name })), [routes]);
  const depots = useMemo(() => {
    const rows = routes.filter((route) => !routeFilter.length || routeFilter.includes(route.routeCode)).flatMap((route) => route.ends.flatMap((end) => end.rows));
    const selectedRows = routes.flatMap((route) => route.ends.flatMap((end) => end.rows)).filter((row) => row.depotId && depotFilter.includes(row.depotId));
    const options = rosterDepotOptions(rows, stationFilter);
    const existing = new Set(options.map(({ id }) => id));
    return [...options, ...rosterDepotOptions(selectedRows, []).filter(({ id }) => !existing.has(id))];
  }, [routes, routeFilter, stationFilter, depotFilter]);
  const matchesBase = (row: Row, routeCode: string) =>
    (!depotFilter.length || (row.depotId !== null && depotFilter.includes(row.depotId))) &&
    (!stationFilter.length || stationFilter.includes(row.chargingStation)) &&
    (!query || `${row.licensePlate} ${routeCode} ${row.chargingStation} ${row.depotName}`.toLowerCase().includes(query.toLowerCase()));

  const scopedRows = useMemo<DetailRow[]>(() => routes.flatMap((route) =>
    (!routeFilter.length || routeFilter.includes(route.routeCode))
      ? route.ends.flatMap((end) => end.rows.filter((row) => matchesBase(row, route.routeCode)).map((row) => ({ ...row, routeCode: route.routeCode, routeEndName: end.name })))
      : [],
  ), [routes, routeFilter, stationFilter, query, depotFilter]);

  const detailRows = useMemo(() => scopedRows.filter((row) => !locationFilter.length || locationFilter.includes(row.location)), [scopedRows, locationFilter]);

  const filtered = useMemo(() => routes
    .filter((route) => !routeFilter.length || routeFilter.includes(route.routeCode))
    .map((route) => ({
      ...route,
      ends: route.ends.map((end) => ({ ...end, rows: end.rows.filter((row) => matchesBase(row, route.routeCode) && (!locationFilter.length || locationFilter.includes(row.location))) })).filter((end) => end.rows.length),
    }))
    .filter((route) => route.ends.length), [routes, routeFilter, stationFilter, query, depotFilter, locationFilter]);

  const statusCounts = useMemo(() => new Map(locations.map((location) => [location, scopedRows.filter((row) => row.location === location).length])), [scopedRows]);
  const balanceGroups = useMemo<BalanceGroup[]>(() => {
    const groups = new Map<string, BalanceGroup>();
    for (const row of detailRows) {
      const key = `${row.location}:${row.depotId ?? 'unknown'}`;
      const group = groups.get(key) ?? { key, location: row.location, depotName: row.depotName, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
    return [...groups.values()].sort((a, b) => locations.indexOf(a.location as typeof locations[number]) - locations.indexOf(b.location as typeof locations[number]) || a.depotName.localeCompare(b.depotName, 'vi'));
  }, [detailRows]);

  return <section className="roster-panel">
    <div className="roster-heading">
      <h2>{view === 'balance' ? 'Cân đối xe theo vị trí' : 'Xem theo bảng tài'}</h2>
      <div className={styles.dateControls}>
        <label>Ngày Bảng tài <input type="date" aria-label="Ngày Bảng tài" value={shownDate} onChange={event => { if (event.target.value) chooseDate(event.target.value); }} /></label>
        <button type="button" onClick={() => chooseDate('')}>Ca đang vận hành</button>
        <span>{readOnly ? `Chỉ xem ca ${displayServiceDate(shownDate)} · Ca đang chạy: ${displayServiceDate(viewContext!.operatingDate)}` : `Ca ${displayServiceDate(shownDate)}`}</span>
      </div>
      {view === 'roster' && chargingSyncedAt && <small className={styles.signalNote}>Đồng bộ pin FUTA EV lúc <time dateTime={chargingSyncedAt}>{formatUpdatedAt.format(new Date(chargingSyncedAt))}</time></small>}
      <p>{view === 'balance' ? 'Theo trạng thái, trạm sạc và bãi đỗ gốc. Mở từng thẻ để xem BSX, tuyến và đầu bến.' : handoverFeedActive ? 'Xe chưa nhận: vàng nếu đã báo hết ca, xám nếu chưa báo · Xanh lá: đã trả xe · Xanh dương: đang về sạc · Cam: đang trả xe.' : 'Vàng: chưa nhận · Xanh lá: đã trả xe · Xanh dương: đang về sạc · Cam: đang trả xe.'}</p>
      {routes.length > 0 && <div className={styles.multiFilters}>
        <RosterMultiFilter label="Tuyến" options={routes.map(({ routeCode }) => ({ id: routeCode, name: `Tuyến ${routeCode}` }))} selected={routeFilter} onChange={(ids) => { setRouteFilter(ids); setExpandedGroup(null); }} />
        <RosterMultiFilter label="Trạm sạc" options={stations} selected={stationFilter} onChange={(ids) => { setStationFilter(ids); setExpandedGroup(null); }} />
        {view === 'roster' && <RosterMultiFilter label="Trạng thái" options={locationOptions} selected={locationFilter} onChange={setLocationFilter} />}
      </div>}
    </div>
    <DepotMultiFilter options={depots} selected={depotFilter} onChange={(ids) => { setDepotFilter(ids); setExpandedGroup(null); }} />
    {!readOnly && view === 'roster' && (role === 'admin' || role === 'dieu_phoi') && plan && <VehicleSignalControls key={plan.id} plan={plan} reload={reload} />}
    {signalError && <p role="alert" className="dashboard-error">{signalError}</p>}
    {view === 'roster' && vehicleNotice && <p role="status" className={styles.vehicleNotice}>{vehicleNotice}</p>}
    {!readOnly && view === 'roster' && actor && selectedRow?.taskId && selectedRow.taskStatus && (
      <RosterVehicleDialog key={selectedRow.scheduleId} actor={actor} controlAvailable={controlAvailable}
        row={{ ...selectedRow, taskId: selectedRow.taskId, taskStatus: selectedRow.taskStatus }}
        onClose={() => setSelectedSchedule(null)} onControlChanged={control => updateReceivingControl(selectedRow, control)}
        onReceived={() => {
          setSelectedSchedule(current => current === selectedRow.scheduleId ? null : current);
          setVehicleNotice(`Đã nhận xe ${selectedRow.licensePlate} và lưu ảnh.`);
        }} />
    )}
    {view === 'balance' && <section className={styles.balance} aria-labelledby="roster-balance-title">
      <div className={styles.balanceHeading}>
        <div><h3 id="roster-balance-title">Cân đối xe theo vị trí</h3><p>{stationFilter.length ? stationFilter.join(', ') : 'Tất cả trạm trong phạm vi được cấp quyền'} · {detailRows.length} xe phù hợp</p></div>
        <button type="button" className={!locationFilter.length ? styles.active : ''} onClick={() => { setLocationFilter([]); setExpandedGroup(null); }}>Tất cả ({scopedRows.length})</button>
      </div>
      <div className={styles.statusFilters} aria-label="Lọc theo trạng thái xe">
        {locations.map((location) => <button key={location} type="button" aria-pressed={locationFilter.includes(location)} className={locationFilter.includes(location) ? styles.active : ''} onClick={() => { setLocationFilter((selected) => selected.includes(location) ? selected.filter((value) => value !== location) : [...selected, location]); setExpandedGroup(null); }}>{location} ({statusCounts.get(location) ?? 0})</button>)}
      </div>
      <div className={styles.balanceGrid}>
        {balanceGroups.map((group) => <article className={styles.balanceCard} key={group.key}>
          <header><span>{group.location}</span><strong>{group.rows.length} xe</strong></header>
          <p>Bãi gốc: <b>{group.depotName}</b></p>
          <button type="button" className={styles.detailToggle} onClick={() => setExpandedGroup((current) => current === group.key ? null : group.key)}>{expandedGroup === group.key ? 'Ẩn chi tiết' : 'Xem xe và tuyến'}</button>
          {expandedGroup === group.key && <div className={styles.detailList}>
            {group.rows.map((row) => <div key={row.scheduleId}><b>{row.licensePlate}</b><span>Tuyến {row.routeCode} · {row.routeEndName} · STT {row.sequence ?? '—'} · XB {formatTime(row.departureAt)}</span></div>)}
          </div>}
        </article>)}
      </div>
      {!balanceGroups.length && !loading && !error && <p className={styles.empty}>{viewContext?.message || 'Không có xe phù hợp với bộ lọc hiện tại.'}</p>}
    </section>}
    {error && <p className="dashboard-error">{error}</p>}
    {view === 'roster' && (loading ? <p>Đang tải Bảng tài…</p> : <div className={styles.rosterScroll} role="region" aria-label="Bảng tài theo tuyến" tabIndex={0}>
      {filtered.map((route) => <section className={`route-table ${styles.routeTable}`} key={route.routeCode}><h3>Tuyến {route.routeCode}</h3>{route.ends.map((end, endIndex) => <div key={`${end.name}-${endIndex}`}><h4>{end.name}</h4><table><thead><tr><th>STT</th><th>Giờ XB</th><th>BSX</th><th>Ưu tiên</th><th>Trạm sạc</th><th>Vị trí hiện tại</th></tr></thead><tbody>{end.rows.map((row, index) => <tr key={row.scheduleId} className={rosterRowClass(row, handoverFeedActive)}><td>{row.sequence ?? index + 1}</td><td>{formatTime(row.departureAt)}</td><td>
        {!readOnly && actor && row.taskId ? <button type="button" className={styles.plateButton} onClick={() => {
          setVehicleNotice('');
          setSelectedSchedule(row.scheduleId);
        }}>{row.licensePlate}</button> : row.licensePlate}
        {row.receivingControl?.locked && <span className="visually-hidden">Xe đang khóa nhận</span>}
        {row.receivingControl?.note && <span className={styles.rosterReceivingNote}>{row.receivingControl.note}</span>}
      </td><td>Ưu tiên {row.priority}</td><td>{row.chargingStation}</td><td className={styles.signalCell}>{vehicleLocation(row)}</td></tr>)}</tbody></table></div>)}</section>)}
      {!filtered.length && !error && <p role="status">{viewContext?.message || 'Không có xe phù hợp với bộ lọc. Hãy bỏ bớt điều kiện lọc để kiểm tra.'}</p>}
    </div>)}
    {view === 'roster' && buildAt && <small className={styles.signalNote}>Bản cập nhật <time dateTime={buildAt}>{formatUpdatedAt.format(new Date(buildAt))}</time>{buildVersion && ` · ${buildVersion}`}</small>}
  </section>;
}
