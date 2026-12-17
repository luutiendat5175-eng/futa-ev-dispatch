import { timingSafeEqual } from 'node:crypto';
import { NextResponse } from 'next/server';
import { ShiftSheetError, syncShiftSheet } from '@/infrastructure/vehicle-signals/googleSheets';

export const maxDuration = 60;

export async function POST(request: Request) {
  const secret = process.env.SHIFT_SHEET_SYNC_TOKEN;
  const authorization = request.headers.get('authorization') ?? '';
  if (!secret || secret.length < 32) return NextResponse.json({ error: 'Chưa cấu hình đồng bộ Google Sheet.' }, { status: 503 });
  const expected = Buffer.from(`Bearer ${secret}`), supplied = Buffer.from(authorization);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied,expected)) return NextResponse.json({ error: 'Không có quyền đồng bộ.' }, { status: 401 });
  try { return NextResponse.json(await syncShiftSheet(), { headers: { 'Cache-Control': 'no-store' } }); }
  catch (error) {
    console.error('Shift sheet sync failed', { code: (error as {code?:string})?.code });
    return NextResponse.json({ error: error instanceof ShiftSheetError ? error.message : 'Đồng bộ thất bại. Kiểm tra cấu hình, migration và kết nối Google.' }, { status: 503 });
  }
}
