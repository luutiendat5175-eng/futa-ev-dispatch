'use client';

import { readApiJson } from '@/shared/http/readApiJson';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { useEvidencePreparation } from '@/features/evidence/useEvidencePreparation';
import { downloadWorkbook } from '@/shared/spreadsheets/downloadWorkbook';

type Session = { id: string; profile_id: string; checked_in_at: string; checked_out_at: string | null; profiles: { full_name: string; employee_code: string; role: string } | null };
const time = (value: string) => new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));

export function AttendanceScreen() {
  const [serviceDate, setServiceDate] = useState('');
  const [active, setActive] = useState<Pick<Session, 'id' | 'checked_in_at'> | null>(null);
  const [exporting, setExporting] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]); const [actorName, setActorName] = useState(''); const [actorRole, setActorRole] = useState(''); const [q, setQ] = useState(''); const [notice, setNotice] = useState(''); const [busy, setBusy] = useState(false); const [photos, setPhotos] = useState<File[]>([]); const cameraInput = useRef<HTMLInputElement>(null); const uploadInput = useRef<HTMLInputElement>(null);
  const params = useMemo(() => { const value = new URLSearchParams(); if (q) value.set('q', q); if (serviceDate) value.set('serviceDate', serviceDate); return value; }, [q, serviceDate]);
  const load = useCallback(() => authFetch(`/api/v1/attendance?${params}`).then(async response => {
    const data = await readApiJson(response);
    if (!response.ok) throw new Error(data.error?.message ?? 'Không tải được chấm công.');
    setSessions(data.sessions ?? []); setActorName(data.actorName ?? ''); setActorRole(data.actorRole ?? '');
    setActive(data.activeSession ?? null);
    if (!serviceDate && data.plan) setServiceDate(data.plan.service_date);
  }).catch(error => setNotice(error instanceof Error ? error.message : 'Không tải được chấm công.')), [params, serviceDate]);
  useEffect(() => { void load(); }, [load]);
  async function exportExcel() {
    if (exporting) return;
    setExporting(true);
    try { await downloadWorkbook(`/api/v1/attendance/export?${params}`, `cham-cong-${serviceDate}.xlsx`); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Không xuất được Excel.'); }
    finally { setExporting(false); }
  }
  const { getPrepared } = useEvidencePreparation(photos, actorName || 'Nhân viên', active ? 'Chấm công ra ca' : 'Chấm công vào ca', true, !active);
  const requestId = useRef<string | null>(null);
  useEffect(() => { requestId.current = null; }, [photos, active?.id]);
  const submit = async (action: 'in' | 'out') => {
    if (!photos.length) { setNotice('Hãy chọn ít nhất một ảnh trước khi chấm công.'); return; }
    setBusy(true); setNotice('');
    try {
      setNotice('Đang chuẩn bị ảnh…'); const { prepared, position } = await getPrepared();
      const body = new FormData(); body.set('action', action); body.set('requestId', requestId.current ??= crypto.randomUUID()); if (active) body.set('sessionId', active.id); if (position) { body.set('latitude', String(position.coords.latitude)); body.set('longitude', String(position.coords.longitude)); } prepared.forEach((photo) => body.append('photos', photo)); const response = await authFetch('/api/v1/attendance', { method: 'POST', body }); const data = await readApiJson(response); if (!response.ok) throw new Error(data.error?.message);
      setPhotos([]); setNotice(action === 'in' ? 'Đã vào ca.' : 'Đã ra ca.'); void load();
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Không thể chấm công.'); } finally { setBusy(false); }
  };
  const addPhotos = (selected: FileList | null) => { if (selected?.length) setPhotos((old) => [...old, ...Array.from(selected)].slice(0, 5)); };
  return <main className="attendance-page"><header><div><h1>Chấm công</h1><p>Vào/ra ca có ảnh và thời gian. GPS được ghi khi vào ca.</p></div><button className="primary" disabled={busy} onClick={() => void submit(active ? 'out' : 'in')}>{busy ? 'Đang ghi nhận…' : active ? 'Ra ca' : 'Vào ca'}</button></header><div className="attendance-tools"><input value={q} onChange={(event) => setQ(event.target.value)} placeholder="Tìm tên hoặc MSNV…"/>{actorRole && actorRole !== 'lai_xe' && <><input type="date" aria-label="Ngày vận doanh" value={serviceDate} onChange={event => setServiceDate(event.target.value)} /><button disabled={exporting} onClick={() => void exportExcel()}>{exporting ? 'Đang xuất…' : 'Xuất Excel'}</button></>}</div><div className="attendance-photo"><input ref={cameraInput} className="visually-hidden" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" onChange={(event) => addPhotos(event.target.files)}/><input ref={uploadInput} className="visually-hidden" type="file" multiple accept="image/jpeg,image/png,image/webp" onChange={(event) => addPhotos(event.target.files)}/><div className="photo-actions"><button type="button" onClick={() => cameraInput.current?.click()}>Chụp ảnh</button><button type="button" onClick={() => uploadInput.current?.click()}>Chọn / tải ảnh</button></div><span>{photos.length ? `Đã chọn ${photos.length} ảnh` : 'Chọn hoặc tải ảnh chấm công (ít nhất 1)'}</span></div>{notice && <p className="attendance-notice">{notice}</p>}<section className="attendance-summary"><strong>{active ? 'Đang trong ca' : 'Chưa vào ca'}</strong><span>{active ? `Bắt đầu ${time(active.checked_in_at)}` : 'Chọn ảnh, bật GPS rồi bấm “Vào ca”.'}</span></section><section className="attendance-list"><h2>Lịch sử chấm công</h2>{sessions.map((session) => <article key={session.id}><strong>{session.profiles?.full_name ?? '—'} <small>· {session.profiles?.employee_code}</small></strong><span>Vào: {time(session.checked_in_at)}</span><span>{session.checked_out_at ? `Ra: ${time(session.checked_out_at)}` : 'Đang làm việc'}</span></article>)}{!sessions.length && <p>Chưa có phiên làm việc.</p>}</section></main>;
}
