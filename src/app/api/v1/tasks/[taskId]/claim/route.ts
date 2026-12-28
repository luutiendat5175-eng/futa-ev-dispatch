import { NextResponse } from 'next/server';
/** Receipt is confirmed atomically with photos through /confirm. */
export async function POST() { return NextResponse.json({ error: { code: 'RELOAD_REQUIRED', message: 'Hãy tải lại trang và dùng bước chuẩn bị ảnh để nhận xe.' } }, { status: 410 }); }
