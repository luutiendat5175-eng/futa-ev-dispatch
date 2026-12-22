'use client';

import { useEffect, useRef, useState } from 'react';
import { authFetch } from '@/infrastructure/auth/authFetch';
import styles from './EmployeeActivationDialog.module.css';

const formatExpiry = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh',
});

type Employee = { id: string; employeeCode: string; fullName: string };
type IssuedCode = { code: string; expiresAt: string };

export function EmployeeActivationDialog({ employee, onClose }: { employee: Employee; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const issuing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [message, setMessage] = useState('');

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);

  async function issue() {
    if (issuing.current) return;
    issuing.current = true;
    setMessage('');
    setBusy(true);
    try {
      const response = await authFetch(`/api/v1/admin/users/${employee.id}/activation`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? 'Chưa cấp được mã.');
      setIssued(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Chưa cấp được mã.');
    } finally {
      issuing.current = false;
      setBusy(false);
    }
  }

  async function copy() {
    if (!issued) return;
    try {
      await navigator.clipboard.writeText(issued.code);
      setMessage('Đã sao chép.');
    } catch {
      setMessage('Hãy chọn và sao chép mã bên trên.');
    }
  }

  return <dialog ref={dialog} aria-labelledby="employee-activation-title" onClose={onClose} onCancel={event => {
    if (busy) event.preventDefault();
  }} className={styles.dialog}>
    <h2 id="employee-activation-title">Mã kích hoạt</h2>
    <p>{employee.employeeCode} · {employee.fullName}</p>
    {issued ? <>
      <label>Mã dùng một lần<input readOnly value={issued.code} onFocus={event => event.currentTarget.select()} /></label>
      <p>Hết hạn lúc {formatExpiry.format(new Date(issued.expiresAt))}. Gửi riêng cho nhân viên trước khi đóng.</p>
    </> : <p>Mã có hạn 24 giờ. Cấp mã mới sẽ hủy hiệu lực mã cũ chưa dùng.</p>}
    {message && <p role={issued ? 'status' : 'alert'}>{message}</p>}
    <footer>
      <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>Đóng</button>
      {issued ? <button type="button" className="primary" onClick={() => void copy()}>Sao chép mã</button> :
        <button type="button" className="primary" disabled={busy} onClick={() => void issue()}>{busy ? 'Đang cấp…' : 'Cấp mã'}</button>}
    </footer>
  </dialog>;
}
