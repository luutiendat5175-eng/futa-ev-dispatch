import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';
import { canAccessTask } from '@/infrastructure/operating-plans/taskAccess';
export async function GET(_request: Request, context: { params: Promise<{ taskId: string }> }) {
  try {
    const actor = await getCurrentUserContext(), { taskId } = await context.params, db = createServiceRoleClient();
    const { data, error } = await db.from('dispatch_tasks').select('status,assigned_profile_id,updated_at,daily_plan_id,to_station_id').eq('id', taskId).maybeSingle();
    if (error) throw error;
    if (!data || !await canAccessTask(db, actor, data)) return NextResponse.json({ error: { message: 'Không tìm thấy xe trong phạm vi được phân công.' } }, { status: 404 });
    return NextResponse.json({ status: data.status, assigned_profile_id: data.assigned_profile_id, updated_at: data.updated_at }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) { return NextResponse.json({ error: { message: error instanceof UnauthenticatedError ? 'Bạn cần đăng nhập.' : 'Không đọc được trạng thái xe.' } }, { status: error instanceof UnauthenticatedError ? 401 : 500 }); }
}
