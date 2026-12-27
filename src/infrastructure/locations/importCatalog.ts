import 'server-only';
import { NextResponse } from 'next/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { canPerform } from '@/shared/permissions/permissionMatrix';
import { parseDepotsSheet } from '@/domain/location/parseDepotsSheet';
import { parseStationsSheet } from '@/domain/location/parseStationsSheet';
import { planCatalogReplacement, type CatalogLocation } from '@/domain/location/catalogReplacement';

export async function importCatalog(request: Request, kind: 'depot' | 'station') {
  try {
    const actor = await getCurrentUserContext();
    if (!canPerform(actor.role, 'import_bang_tuyen_sheet')) return failure('Chỉ admin hoặc điều độ được cập nhật danh mục.', 403);
    const form = await request.formData(), file = form.get('file');
    if (!(file instanceof File) || file.size > 10_000_000) return failure('Chọn file danh mục tối đa 10 MB.', 400);
    const parsed = (kind === 'depot' ? parseDepotsSheet : parseStationsSheet)(Buffer.from(await file.arrayBuffer()), file.name);
    if (parsed.errors.length) return NextResponse.json({ error: { message: 'File có dòng lỗi, chưa lưu dữ liệu nào.', details: parsed.errors } }, { status: 422 });
    if (!parsed.validRows.length) return failure('File không có địa điểm hợp lệ.', 422);
    const db = createServiceRoleClient(), table = kind === 'depot' ? 'depots' : 'charging_stations';
    const existing = await fetchAllPages<CatalogLocation>((a, b) => db.from(table).select('id,code,name,x,y').order('id').range(a, b));
    const rows = planCatalogReplacement(existing, parsed.validRows);
    const preview = form.get('confirm') !== 'true';
    const { data, error } = await db.rpc('replace_location_catalog', { p_actor: actor.userId, p_kind: kind,
      p_source: file.name, p_rows: rows, p_preview: preview, p_token: String(form.get('token') ?? '') || null });
    if (error) {
      if (['PGRST202', '42883'].includes(error.code)) return failure('Cần chạy migration 202612270001 để thay thế danh mục an toàn.', 503);
      if (error.message.includes('LOCATION_CATALOG_CHANGED')) return failure('Danh mục vừa thay đổi. Hãy đối chiếu lại file trước khi xác nhận.', 409);
      throw new Error(error.message);
    }
    return NextResponse.json({ ...data, message: preview ? 'Đã đối chiếu danh sách đầy đủ. Chưa thay đổi dữ liệu.'
      : `Đã cập nhật danh mục: thêm ${data.created}, sửa ${data.updated}, ngừng dùng ${data.deactivated}. Giữ nguyên PA và lịch sử chuyến.` });
  } catch (error) {
    return failure(error instanceof UnauthenticatedError ? 'Bạn cần đăng nhập lại.' : error instanceof Error ? error.message : 'Chưa cập nhật được danh mục.', error instanceof UnauthenticatedError ? 401 : 422);
  }
}
function failure(message: string, status: number) { return NextResponse.json({ error: { message } }, { status }); }
