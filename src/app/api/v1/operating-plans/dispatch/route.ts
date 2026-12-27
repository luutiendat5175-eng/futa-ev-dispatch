import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';
import { prepareRoadDistances } from '@/infrastructure/operating-plans/roadDistance';

export const maxDuration = 60;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('policy'), serviceDate: date, targetSoc: z.number().min(1).max(100), maxAgeMinutes: z.number().int().min(5).max(120) }),
  z.object({ action: z.literal('choices'), serviceDate: date, choices: z.array(z.object({ taskId: z.string().uuid(), updatedAt: z.string().datetime({ offset: true }), decision: z.enum(['auto', 'return', 'transfer']) })).min(1).max(2000) }),
  z.object({ action: z.literal('distances'), serviceDate: date, scenarioId: z.string().uuid(), configId: z.string().uuid() }),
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
    const results = await prepareRoadDistances(db, actor.userId, preview.missingPairs ?? []);
    const failed = results.filter(row => !row.saved);
    return NextResponse.json({ message: `Đã tính ${results.filter(row => row.saved).length} cặp điểm. ${failed.map(row => `${row.pair}: ${row.message}`).join(' ')}`, results });
  } catch (error) { return failure(error); }
}
function failure(error: unknown) {
  if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
  return planErrorResponse(error);
}
