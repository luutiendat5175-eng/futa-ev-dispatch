import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';
import { prepareRoadDistances } from '@/infrastructure/operating-plans/roadDistance';
import { findTransferDistancePairs, findZeroDistancePairs } from '@/infrastructure/operating-plans/prepareTransferDistances';

export const maxDuration = 60;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('policy'), serviceDate: date, targetSoc: z.number().min(1).max(100), maxAgeMinutes: z.number().int().min(5).max(120) }),
  z.object({ action: z.literal('choices'), serviceDate: date, choices: z.array(z.object({ taskId: z.string().uuid(), updatedAt: z.string().datetime({ offset: true }), decision: z.enum(['auto', 'return', 'transfer']) })).min(1).max(2000) }),
  z.object({ action: z.literal('distances'), serviceDate: date, scenarioId: z.string().uuid(), configId: z.string().uuid() }),
  z.object({ action: z.literal('prepare-transfers'), serviceDate: date, scenarioId: z.string().uuid(), configId: z.string().uuid() }),
  z.object({ action: z.literal('zero-distances'), serviceDate: date, scenarioId: z.string().uuid(), configId: z.string().uuid() }),
]);

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!['admin', 'dieu_phoi'].includes(actor.role)) return NextResponse.json({ error: { message: 'Bạn không có quyền phân luồng xe.' } }, { status: 403 });
    const db = createServiceRoleClient();
    let requestedDate = new URL(request.url).searchParams.get('serviceDate');
    if (!requestedDate) {
      const latest = await db.from('daily_plans').select('service_date').neq('status', 'superseded').order('service_date', { ascending: false }).limit(1).maybeSingle();
      if (latest.error) throw latest.error;
      if (!latest.data) return NextResponse.json({ serviceDate: null, vehicles: [], policy: { targetSoc: 100, maxAgeMinutes: 20 }, canSetPolicy: actor.role === 'admin' });
      requestedDate = latest.data.service_date;
    }
    const serviceDate = date.safeParse(requestedDate);
    if (!serviceDate.success) return NextResponse.json({ error: { message: 'Chọn ngày vận doanh hợp lệ.' } }, { status: 400 });
    const { data, error } = await db.rpc('read_plan_charge_dispatch', { p_actor: actor.userId, p_service_date: serviceDate.data });
    if (error) throw error;
    return NextResponse.json(data);
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!['admin', 'dieu_phoi'].includes(actor.role)) return NextResponse.json({ error: { message: 'Bạn không có quyền phân luồng xe.' } }, { status: 403 });
    const parsed = input.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: { message: 'Thông tin phân luồng chưa hợp lệ.' } }, { status: 400 });
    const body = parsed.data;
    const db = createServiceRoleClient();
    if (body.action === 'choices') {
      const { error } = await db.rpc('save_plan_vehicle_dispositions', { p_actor: actor.userId, p_service_date: body.serviceDate, p_choices: body.choices });
      if (error) throw error;
      return NextResponse.json({ message: 'Đã lưu lựa chọn. Admin đối chiếu và xác nhận áp dụng PA để thực hiện.' });
    }
    if (actor.role !== 'admin') return NextResponse.json({ error: { message: 'Chỉ admin được đặt ngưỡng pin hoặc chuẩn bị cự ly.' } }, { status: 403 });
    if (body.action === 'policy') {
      const { error } = await db.rpc('save_plan_charge_policy', { p_actor: actor.userId, p_service_date: body.serviceDate, p_target: body.targetSoc, p_max_age: body.maxAgeMinutes });
      if (error) throw error;
      return NextResponse.json({ message: 'Đã lưu ngưỡng pin cho ca. Đối chiếu PA để cập nhật phân luồng.' });
    }
    const { data: preview, error } = await db.rpc('apply_numbered_scenario', { p_actor: actor.userId, p_scenario: body.scenarioId,
      p_config: body.configId, p_service_date: body.serviceDate, p_preview: true, p_token: null });
    if (error) throw error;
    if (body.action === 'zero-distances') {
      const before = await findZeroDistancePairs(db, body.configId);
      const results = before.pending.length ? await prepareRoadDistances(db, actor.userId, before.pending) : [];
      const checked = await findZeroDistancePairs(db, body.configId);
      return NextResponse.json({ repairs: checked.repairs, results, remaining: checked.pending.length, message: [
        `Có ${checked.repairs.length} đầu bến ghi 0 km ở hai vị trí tách biệt.`,
        ...checked.available.map(row => `${row.pair}: ${row.km} km · khoảng ${row.minutes} phút`),
        ...results.filter(row => !row.saved).map(row => `${row.pair}: ${row.message}`),
        checked.pending.length ? `Còn ${checked.pending.length} cặp chưa tính xong.` : 'Đã có cự ly hai chiều để đối chiếu.',
        'Chưa sửa định mức PA. Cập nhật file PA và xác nhận phiên bản mới để lưu thay đổi.',
      ].join('\n') });
    }
    if (body.action === 'prepare-transfers') {
      const { pending, available } = await findTransferDistancePairs(db, body.configId, body.serviceDate);
      const results = pending.length ? await prepareRoadDistances(db, actor.userId, pending) : [];
      const details = results.map(row => row.saved ? `${row.pair}: ${row.km} km · khoảng ${row.minutes} phút` : `${row.pair}: ${row.message}`);
      const remaining = pending.length - results.filter(row => row.saved).length;
      return NextResponse.json({ message: [
        `Đã chuẩn bị ${results.filter(row => row.saved).length} cặp mới; ${available.length} cặp đã có định mức hoặc kết quả lưu.`,
        ...available.map(row => `${row.pair}: ${row.km} km · khoảng ${row.minutes} phút (${row.source === 'import' ? 'Định mức PA' : 'Đã tính từ tọa độ'})`),
        ...details, remaining > 0 ? `Còn ${remaining} cặp chưa tính xong. Có thể bấm chuẩn bị tiếp.` : 'Không thay đổi PA, trạng thái xe hoặc lịch sử chuyến.',
      ].join('\n'), results, available, remaining });
    }
    const results = await prepareRoadDistances(db, actor.userId, preview.missingPairs ?? []);
    const failed = results.filter(row => !row.saved);
    return NextResponse.json({ message: `Đã tính ${results.filter(row => row.saved).length} cặp điểm. ${failed.map(row => `${row.pair}: ${row.message}`).join(' ')}`, results });
  } catch (error) { return failure(error); }
}
function failure(error: unknown) {
  if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
  return planErrorResponse(error);
}
