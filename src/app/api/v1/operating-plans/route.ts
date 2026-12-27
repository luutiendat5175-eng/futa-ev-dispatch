import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';
import { readScenarioLibrary } from '@/infrastructure/operating-plans/scenarioData';
import { prepareRoadDistances } from '@/infrastructure/operating-plans/roadDistance';

export const maxDuration = 60;

export async function GET(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (!['admin', 'dieu_do'].includes(actor.role)) return NextResponse.json({ error: { message: 'Bạn không có quyền quản lý phương án.' } }, { status: 403 });
    const db = createServiceRoleClient();
    const scenarios = await readScenarioLibrary(db);
    const date = new URL(request.url).searchParams.get('serviceDate');
    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: { message: 'Ngày vận doanh không hợp lệ.' } }, { status: 400 });
    let query = db.from('daily_plans').select('id,service_date,operating_config_id,version').order('service_date', { ascending: false }).limit(1);
    if (date) query = query.eq('service_date', date);
    const { data: plan, error } = await query.maybeSingle();
    if (error) throw error;
    const current = plan?.operating_config_id ? await db.from('overnight_plan_configs')
      .select('scenario_id,scenario_revision').eq('id', plan.operating_config_id).maybeSingle() : { data: null, error: null };
    if (current.error) throw current.error;
    return NextResponse.json({ scenarios, nextNumber: Math.max(0, ...scenarios.map(item => item.number)) + 1, plan, current: current.data, canApply: actor.role === 'admin', canChooseFlow: actor.role === 'admin' });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}

const actionSchema = z.object({
  action: z.enum(['preview', 'apply', 'default', 'baseline-preview', 'baseline-apply', 'baseline-distances']), configId: z.string().uuid(),
  scenarioId: z.string().uuid().optional(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), token: z.string().max(100).optional(),
});

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin') return NextResponse.json({ error: { message: 'Chỉ admin được chuyển phương án.' } }, { status: 403 });
    const body = actionSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: { message: 'Thông tin phương án không hợp lệ.' } }, { status: 400 });
    const { action, configId, serviceDate, token, scenarioId } = body.data;
    const db = createServiceRoleClient();
    const scenarios = await readScenarioLibrary(db);
    const selected = scenarios.find(item => item.config_id === configId && (!scenarioId || item.id === scenarioId));
    if (!selected) return planErrorResponse({ message: 'SCENARIO_VERSION_CHANGED' });
    if (action.startsWith('baseline-')) {
      if (selected.number !== 1 || !serviceDate) return planErrorResponse({ message: 'SCENARIO_BASELINE_ONLY' });
      const { data, error } = await db.rpc('refresh_shift_baseline', {
        p_actor: actor.userId, p_baseline: configId, p_service_date: serviceDate,
        p_preview: action !== 'baseline-apply', p_token: token ?? null,
      });
      if (error) return planErrorResponse(error);
      if (action === 'baseline-distances') {
        const results = await prepareRoadDistances(db, actor.userId, data.missingPairs ?? []);
        return NextResponse.json({ message: `Đã tính ${results.filter(row => row.saved).length} cặp điểm cho bãi gốc. ${results.filter(row => !row.saved).map(row => `${row.pair}: ${row.message}`).join(' ')} Đối chiếu bãi gốc lại trước khi xác nhận.`, results });
      }
      return NextResponse.json(data);
    }
    const result = action === 'default'
      ? await db.rpc('set_default_overnight_scenario', { p_actor: actor.userId, p_config: configId })
      : serviceDate ? await db.rpc('apply_numbered_scenario', {
        p_actor: actor.userId, p_scenario: selected.id, p_config: configId, p_service_date: serviceDate, p_preview: action === 'preview', p_token: token ?? null,
      }) : { error: { message: 'PLAN_INVALID' }, data: null };
    if (result.error) return planErrorResponse(result.error);
    return NextResponse.json(result.data ?? { ok: true });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}
