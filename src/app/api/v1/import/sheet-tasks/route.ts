import { NextResponse } from 'next/server';
export async function POST() { return NextResponse.json({ error: { message: 'Luồng Sheet cũ đã ngừng sử dụng. Hãy tải lại trang.' } }, { status: 410 }); }
