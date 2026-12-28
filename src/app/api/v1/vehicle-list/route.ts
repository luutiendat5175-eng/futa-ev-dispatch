import { NextResponse } from 'next/server';
export async function GET() { return NextResponse.json({ error: { message: 'Đường dữ liệu cũ đã ngừng sử dụng. Hãy tải lại trang.' } }, { status: 410 }); }
