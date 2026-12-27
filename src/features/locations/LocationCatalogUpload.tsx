'use client';
import { useState, type FormEvent } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import { downloadWorkbook } from '@/shared/spreadsheets/downloadWorkbook';

type Preview = { token: string; rows: number; created: number; updated: number; deactivated: number; deactivatedNames: string[] };
export function LocationCatalogUpload({ kind, onManual }: { kind: 'depot' | 'station'; onManual: () => void }) {
  const slug = kind === 'depot' ? 'depots' : 'stations', label = kind === 'depot' ? 'bãi đậu' : 'trạm sạc';
  const [file, setFile] = useState<File | null>(null), [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState(''), [error, setError] = useState('');
  async function submit(confirm = false) {
    if (!file || busy || (confirm && !preview)) return;
    setBusy(true); setError(''); setNotice('');
    const body = new FormData(); body.set('file', file);
    if (confirm && preview) { body.set('confirm', 'true'); body.set('token', preview.token); }
    try {
      const response = await authFetch(`/api/v1/import/${slug}`, { method: 'POST', body });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) setPreview(null);
        const details = (data.error?.details ?? []).map((row: { row: number; errors: string[] }) => `Dòng ${row.row}: ${row.errors.join(' ')}`);
        throw new Error([data.error?.message ?? 'Chưa cập nhật được danh mục.', ...details].join(' '));
      }
      if (data.preview) setPreview(data);
      else { setPreview(null); window.dispatchEvent(new Event('operating-plans-refresh')); window.dispatchEvent(new Event('dispatch-tasks-refresh')); }
      setNotice(data.message);
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Chưa kết nối được máy chủ.'); }
    finally { setBusy(false); }
  }
  async function download(template = false) {
    try { await downloadWorkbook(template ? `/api/v1/import/${slug}/template` : `/api/v1/export/${slug}`, `${slug}${template ? '-mau' : '-hien-tai'}.xlsx`); }
    catch (caught) { setError(caught instanceof Error ? caught.message : 'Chưa tải được danh mục.'); }
  }
  return <article className="import-card">
    <div><h2>{kind === 'depot' ? '1' : '2'}. Import {label}</h2>
      <p>Cột hệ thống đọc: <b>{kind === 'depot' ? 'Tên bãi | X | Y | Địa chỉ' : 'Tên trạm | X | Y | Công suất'}</b></p>
      <p>Import danh sách đầy đủ. Địa điểm vắng trong file mới sẽ ngừng cho chọn; PA và lịch sử chuyến vẫn được giữ.</p>
    </div>
    <div className="import-actions"><button type="button" onClick={onManual}>+ Thêm thủ công</button><button type="button" onClick={() => void download(true)}>Tải mẫu Excel</button><button type="button" onClick={() => void download()}>Tải dữ liệu hiện tại</button></div>
    <form onSubmit={(event: FormEvent) => { event.preventDefault(); void submit(); }}>
      <input aria-label={`File danh mục ${label}`} type="file" accept=".xlsx,.xls,.csv" disabled={busy} onChange={event => { setFile(event.target.files?.[0] ?? null); setPreview(null); setError(''); setNotice(''); }} />
      <button className="import-submit" disabled={busy || !file || Boolean(preview)}>{busy ? 'Đang xử lý…' : 'Đối chiếu danh mục'}</button>
    </form>
    {preview && <section aria-label={`Đối chiếu danh mục ${label}`} className="new-vehicle-confirm">
      <strong>{preview.rows} địa điểm · Thêm {preview.created} · Sửa {preview.updated} · Ngừng dùng {preview.deactivated}</strong>
      {preview.deactivatedNames.length > 0 && <details><summary>Địa điểm ngừng dùng</summary><ul>{preview.deactivatedNames.map(name => <li key={name}>{name}</li>)}</ul></details>}
      <div className="import-actions"><button type="button" disabled={busy} onClick={() => { setPreview(null); setNotice(''); }}>Hủy</button><button type="button" disabled={busy} onClick={() => void submit(true)}>Xác nhận thay thế danh mục</button></div>
    </section>}
    {notice && <p role="status" className="import-result">{notice}</p>}{error && <p role="alert" className="import-result import-result-error">{error}</p>}
  </article>;
}
