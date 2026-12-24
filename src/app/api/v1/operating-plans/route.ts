import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { planErrorResponse } from '@/infrastructure/operating-plans/errors';

export async function GET() {
  try {
    const actor = await getCurrentUserContext();
    if (!['admin', 'dieu_do'].includes(actor.role)) return NextResponse.json({ error: { message: 'Bạn không có quyền quản lý phương án.' } }, { status: 403 });
    const db = createServiceRoleClient();
    const configs = await fetchAllPages((from, to) => db.from('overnight_plan_configs')
      .select('id,name,version,status,effective_from,source_name,created_at').order('version', { ascending: false }).range(from, to));
    const { data: plan, error } = await db.from('daily_plans').select('id,service_date,operating_config_id,version')
      .order('service_date', { ascending: false }).limit(1).maybeSingle();
    if (error) throw error;
    return NextResponse.json({ configs, plan, canApply: actor.role === 'admin' });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}

const actionSchema = z.object({
  action: z.enum(['preview', 'apply', 'default']), configId: z.string().uuid(),
  serviceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), token: z.string().max(100).optional(),
});

export async function POST(request: Request) {
  try {
    const actor = await getCurrentUserContext();
    if (actor.role !== 'admin') return NextResponse.json({ error: { message: 'Chỉ admin được chuyển phương án.' } }, { status: 403 });
    const body = actionSchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return NextResponse.json({ error: { message: 'Thông tin phương án không hợp lệ.' } }, { status: 400 });
    const { action, configId, serviceDate, token } = body.data;
    const db = createServiceRoleClient();
    const result = action === 'default'
      ? await db.rpc('set_default_overnight_scenario', { p_actor: actor.userId, p_config: configId })
      : serviceDate ? await db.rpc('apply_overnight_scenario', {
        p_actor: actor.userId, p_config: configId, p_service_date: serviceDate, p_preview: action === 'preview', p_token: token ?? null,
      }) : { error: { message: 'PLAN_INVALID' }, data: null };
    if (result.error) return planErrorResponse(result.error);
    return NextResponse.json(result.data ?? { ok: true });
  } catch (error) {
    if (error instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 });
    return planErrorResponse(error);
  }
}
