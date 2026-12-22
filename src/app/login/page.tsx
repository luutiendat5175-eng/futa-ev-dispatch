'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/infrastructure/supabase/client';
import { employeeAuthEmail, minimumPasswordLength, passwordRequirements, validNewPassword } from '@/domain/auth/employeeCredentials';

export default function LoginPage() {
  const router = useRouter();
  const [employeeCode, setEmployeeCode] = useState('');
  const [password, setPassword] = useState('');
  const [activate, setActivate] = useState(false);
  const [code, setCode] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    setNotice('');
    try {
      if (activate) {
        if (!validNewPassword(password)) throw new Error(passwordRequirements);
        if (password !== confirmation) throw new Error('Hai mật khẩu chưa khớp.');
        const response = await fetch('/api/v1/auth/activate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ employeeCode, code, password }),
        });
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error?.message ?? 'Chưa đặt được mật khẩu. Hãy thử lại.');
        }
        setActivate(false);
        setCode('');
        setConfirmation('');
        setPassword('');
        setNotice('Đã lưu mật khẩu. Bạn có thể đăng nhập.');
        return;
      }
      const { error: signInError } = await createClient().auth.signInWithPassword({ email: employeeAuthEmail(employeeCode), password });
      if (signInError) throw new Error('MSNV hoặc mật khẩu không đúng.');
      router.replace('/attendance');
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Chưa kết nối được. Hãy thử lại.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 20, background: 'linear-gradient(135deg,#e6fffb,#eff6ff)' }}>
      <form onSubmit={submit} style={{ width: 'min(100%, 380px)', display: 'grid', gap: 16, padding: 28, borderRadius: 18, background: '#fff', boxShadow: '0 18px 45px rgba(15,23,42,.12)' }}>
        <div>
          <p style={{ margin: 0, color: '#0d9488', fontWeight: 800, fontSize: 13 }}>EV DISPATCH</p>
          <h1 style={{ margin: '6px 0', fontSize: 26 }}>{activate ? 'Đặt mật khẩu' : 'Bắt đầu ca làm việc'}</h1>
          {activate && <p style={{ margin: 0, color: '#64748b', fontSize: 14 }}>Nhập mã dùng một lần do admin cấp. {passwordRequirements}</p>}
        </div>
        <label style={{ display: 'grid', gap: 6, fontSize: 14, fontWeight: 650 }}>
          Mã số nhân viên
          <input value={employeeCode} onChange={(event) => setEmployeeCode(event.target.value)} autoComplete="username" maxLength={100} required style={{ padding: 11, border: '1px solid #cbd5e1', borderRadius: 9 }} />
        </label>
        {activate && <label style={{ display: 'grid', gap: 6, fontSize: 14, fontWeight: 650 }}>
          Mã kích hoạt
          <input value={code} onChange={event => setCode(event.target.value)} autoComplete="one-time-code" autoCapitalize="characters" spellCheck={false} maxLength={80} required style={{ padding: 11, border: '1px solid #cbd5e1', borderRadius: 9 }} />
        </label>}
        <label style={{ display: 'grid', gap: 6, fontSize: 14, fontWeight: 650 }}>
          {activate ? 'Mật khẩu mới' : 'Mật khẩu'}
          <input key={activate ? 'new' : 'current'} value={password} onChange={(event) => setPassword(event.target.value)} type="password" autoComplete={activate ? 'new-password' : 'current-password'} minLength={activate ? minimumPasswordLength : undefined} required style={{ padding: 11, border: '1px solid #cbd5e1', borderRadius: 9 }} />
        </label>
        {activate && <label style={{ display: 'grid', gap: 6, fontSize: 14, fontWeight: 650 }}>
          Nhập lại mật khẩu mới
          <input value={confirmation} onChange={event => setConfirmation(event.target.value)} type="password" autoComplete="new-password" required style={{ padding: 11, border: '1px solid #cbd5e1', borderRadius: 9 }} />
        </label>}
        {error && <p role="alert" style={{ margin: 0, color: '#b91c1c', fontSize: 13 }}>{error}</p>}
        {notice && <p role="status" style={{ margin: 0, color: '#0f766e', fontSize: 13 }}>{notice}</p>}
        <button type="submit" disabled={loading} className="task-button task-button-primary" style={{ padding: 12 }}>
          {loading ? 'Đang xử lý…' : activate ? 'Lưu mật khẩu' : 'Vào ca làm việc'}
        </button>
        <button type="button" disabled={loading} onClick={() => {
          setActivate(value => !value);
          setPassword(''); setConfirmation(''); setCode(''); setError(null); setNotice('');
        }}>{activate ? 'Quay lại đăng nhập' : 'Kích hoạt hoặc đặt lại mật khẩu'}</button>
      </form>
    </main>
  );
}
