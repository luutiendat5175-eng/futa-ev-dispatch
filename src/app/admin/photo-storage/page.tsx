'use client';
import { useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { authFetch } from '@/infrastructure/auth/authFetch';
type Folder = { name: string; link: string };
export default function PhotoStoragePage() {
  const [message, setMessage] = useState('Kiểm tra quyền kết nối Gmail và ghi vào thư mục lưu ảnh.'), [folder, setFolder] = useState<Folder | null>(null), [busy, setBusy] = useState(false), [errorCode, setErrorCode] = useState('');
  async function check(create = false) {
    if (create && !window.confirm('Tạo thư mục DieuPhoiXe-App trong Gmail đã kết nối và dùng thư mục này cho ảnh mới? Thư mục và ảnh cũ vẫn được giữ.')) return;
    setBusy(true); setFolder(null); setErrorCode('');
    try {
      const response = await authFetch('/api/v1/drive/status', create ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmation: 'CREATE_APP_FOLDER' }) } : {});
      const data = await response.json();
      if (!response.ok) { setErrorCode(data.error?.code ?? ''); throw new Error(`${data.error?.message ?? 'Không kiểm tra được Drive.'} (${data.error?.code ?? response.status})`); }
      setFolder(data.folder); setMessage('Đã xác nhận ứng dụng có quyền ghi vào thư mục. Hãy thử gửi lại ảnh trên thẻ xe.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Không thể kết nối.'); }
    finally { setBusy(false); }
  }
  return <AppShell><main style={{ maxWidth: 800, padding: 24 }}><h1>Lưu trữ ảnh</h1><p>Ảnh giao nhận xe: Google Drive. Ảnh mới được nén tối đa 200 KB.</p>
    <p role="status">{message}</p>{folder && <p><a href={folder.link} target="_blank" rel="noopener noreferrer">Mở thư mục {folder.name}</a></p>}
    <p><button type="button" disabled={busy} onClick={() => void check()}>Kiểm tra kết nối Drive</button></p>
    {['DRIVE_TOKEN_INVALID', 'DRIVE_CLIENT_INVALID', 'DRIVE_AUTH_FAILED'].includes(errorCode) && <section>
      <h2>Kết nối lại Gmail</h2>
      <ol>
        <li>Google Cloud → Google Auth Platform → Audience: chuyển app sang In production trước khi cấp token dùng lâu dài. Token cấp ở Testing có thể hết hạn sau 7 ngày.</li>
        <li>Mở <a href="https://developers.google.com/oauthplayground/" target="_blank" rel="noopener noreferrer">OAuth Playground</a> → bánh răng → Use your own OAuth credentials. Dùng đúng Client ID/Secret đã đặt trên Vercel.</li>
        <li>Chọn scope https://www.googleapis.com/auth/drive.file, đăng nhập Gmail lưu ảnh và cấp quyền lại. Bấm Exchange authorization code for tokens.</li>
        <li>Sao chép Refresh token mới vào GOOGLE_DRIVE_REFRESH_TOKEN tại Vercel, chọn đúng môi trường Production và Redeploy. Không dùng Access token thay cho Refresh token.</li>
        <li>Trở lại đây và bấm Kiểm tra kết nối Drive. Chỉ tạo thư mục sau khi OAuth đã hợp lệ.</li>
      </ol>
      <p>Không gửi Client secret hoặc refresh token qua chat, ảnh chụp màn hình hay GitHub.</p>
    </section>}
    <p>Nếu thư mục tạo tay chưa được OAuth cấp quyền, dùng nút dưới để ứng dụng tạo thư mục có quyền truy cập. Không cần đổi biến môi trường.</p>
    <button type="button" disabled={busy || ['DRIVE_TOKEN_INVALID', 'DRIVE_CLIENT_INVALID', 'DRIVE_AUTH_FAILED'].includes(errorCode)} onClick={() => void check(true)}>Tạo và sử dụng thư mục của ứng dụng</button>
  </main></AppShell>;
}
