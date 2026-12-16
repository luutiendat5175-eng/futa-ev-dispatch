import { NextResponse } from 'next/server';
/** Old tabs cannot bypass the shared preparation lock with multipart uploads. */
export async function POST() {
  return NextResponse.json({ error: { code: 'CLIENT_UPDATE_REQUIRED', message: 'Hãy tải lại trang. Chọn một xe, chuẩn bị ảnh rồi bấm Xác nhận giao/nhận xe; bản cũ không còn được gửi ảnh trực tiếp.' } }, { status: 410 });
}
