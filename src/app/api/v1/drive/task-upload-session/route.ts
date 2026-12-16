import { NextResponse } from 'next/server';
/** Older tabs must reload; the current client uses the authenticated server upload. */
export async function POST() {
  return NextResponse.json({ error: { code: 'CLIENT_UPDATE_REQUIRED', message: 'Hãy tải lại trang để sử dụng luồng tải ảnh mới.' } }, { status: 410 });
}
