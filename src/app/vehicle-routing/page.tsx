'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { ChargeDispatchPanel } from '@/features/operating-plans/ChargeDispatchPanel';
import { authFetch } from '@/infrastructure/auth/authFetch';

export default function VehicleRoutingPage() {
  const [date, setDate] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    void authFetch('/api/v1/operating-plans/dispatch').then(async response => {
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Chưa tải được ca làm việc.');
      if (live) { setDate(body.serviceDate ?? ''); if (!body.serviceDate) setNotice('Chưa có Bảng tài.'); }
    }).catch(error => { if (live) setNotice(error.message); });
    return () => { live = false; };
  }, []);
  return <AppShell><main style={{ padding: '1.25rem', minWidth: 0 }}>
    <h1>Phân luồng xe</h1>
    {notice && <p role="status">{notice}</p>}
    <label>Ngày vận doanh <input aria-label="Ngày vận doanh phân luồng" type="date" value={date} onChange={event => setDate(event.target.value)} /></label>
    {date && <ChargeDispatchPanel key={date} serviceDate={date} onChange={() => undefined} />}
  </main></AppShell>;
}
