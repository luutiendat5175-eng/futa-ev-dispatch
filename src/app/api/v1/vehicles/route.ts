import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import { canPerform } from '@/shared/permissions/permissionMatrix';

/** Vehicle master list for QR printing. Uses the server client so RLS cannot
 * accidentally return an empty list to a permitted admin/dispatcher. */
export async function GET() {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'xuat_danh_sach_xe')) return NextResponse.json({ error: { code: 'FORBIDDEN', message: 'Bạn không có quyền tải danh mục xe hoặc in nhãn QR. Dùng chức năng Quét QR để nhận xe.' } }, { status: 403 });
    const db = createServiceRoleClient();
    const data = await fetchAllPages((from, to) => db.from('vehicles').select('id,license_plate,vehicle_type_code').eq('is_active', true).order('license_plate').order('id').range(from, to));
    return NextResponse.json({ vehicles: data ?? [] });
  } catch (caught) { return NextResponse.json({ error: { message: caught instanceof Error ? caught.message : 'Không tải được danh sách xe.' } }, { status: 400 }); }
}
