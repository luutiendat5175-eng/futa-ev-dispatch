'use client';
import { useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { authFetch } from '@/infrastructure/auth/authFetch';
type Folder = { name: string; link: string };
export default function PhotoStoragePage() {
  const [message, setMessage] = useState('Kiểm tra quyền kết nối Gmail và ghi vào thư mục lưu ảnh.'), [folder, setFolder] = useState<Folder | null>(null), [busy, setBusy] = useState(false);
  async function check(create = false) {
    if (create && !window.confirm('Tạo thư mục DieuPhoiXe-App trong Gmail đã kết nối và dùng thư mục này cho ảnh mới? Thư mục và ảnh cũ vẫn được giữ.')) return;
    setBusy(true); setFolder(null);
    try {
      const response = await authFetch('/api/v1/drive/status', create ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation: 'CREATE_APP_FOLDER' }) } : {});
      const data = await response.json();
      if (!response.ok) throw new Error(`${data.error?.message ?? 'Không kiểm tra được Drive.'} (${data.error?.code ?? response.status})`);
      setFolder(data.folder); setMessage('Đã xác nhận ứng dụng có quyền ghi vào thư mục. Hãy thử gửi lại ảnh trên thẻ xe.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Không thể kết nối.'); }
    finally { setBusy(false); }
  }
  return <AppShell><main style={{ maxWidth: 800, padding: 24 }}><h1>Lưu trữ ảnh</h1><p>Ảnh giao nhận xe: Google Drive. Ảnh mới được nén tối đa 200 KB.</p>
    <p role="status">{message}</p>{folder && <p><a href={folder.link} target="_blank" rel="noopener noreferrer">Mở thư mục {folder.name}</a></p>}
    <p><button type="button" disabled={busy} onClick={() => void check()}>Kiểm tra kết nối Drive</button></p>
    <p>Nếu thư mục tạo tay chưa được OAuth cấp quyền, dùng nút dưới để ứng dụng tạo thư mục có quyền truy cập. Không cần đổi biến môi trường.</p>
    <button type="button" disabled={busy} onClick={() => void check(true)}>Tạo và sử dụng thư mục của ứng dụng</button>
  </main></AppShell>;
}
