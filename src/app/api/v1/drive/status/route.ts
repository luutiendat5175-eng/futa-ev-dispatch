import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { driveErrorMessage, initializeDriveRoot, inspectDrive } from '@/infrastructure/google-drive/server';
async function handle(request?: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin') return NextResponse.json({ error: { message: 'Chỉ admin được kiểm tra cấu hình Drive.' } }, { status: 403 });
    if (request) {
      const body = await request.json();
      if (body.confirmation !== 'CREATE_APP_FOLDER') return NextResponse.json({ error: { message: 'Thiếu xác nhận tạo thư mục.' } }, { status: 400 });
    }
    const folder = request ? await initializeDriveRoot() : await inspectDrive();
    return NextResponse.json({ ok: true, folder }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const detail = error instanceof UnauthenticatedError ? { code: 'UNAUTHENTICATED', message: 'Vui lòng đăng nhập.' } : driveErrorMessage(error);
    return NextResponse.json({ error: detail }, { status: error instanceof UnauthenticatedError ? 401 : 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
export async function GET() { return handle(); }
export async function POST(request: Request) { return handle(request); }
