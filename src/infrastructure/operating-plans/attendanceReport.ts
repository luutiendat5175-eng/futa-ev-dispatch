import 'server-only';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { currentOperatingDate } from '@/domain/operating-plans/routing';

export type WorkSession = {
  id: string; profile_id: string; checked_in_at: string; checked_out_at: string | null; note: string | null;
  profiles: { full_name: string; employee_code: string; role: string } | null;
};

export async function loadAttendanceReport(actor: CurrentUserContext, params: URLSearchParams) {
  const db = createServiceRoleClient();
  const requestedDate = actor.role === 'lai_xe' ? currentOperatingDate() : params.get('serviceDate');
  let planQuery = db.from('daily_plans').select('id,service_date,shift_started_at,shift_ends_at').order('service_date', { ascending: false }).limit(1);
  if (requestedDate) planQuery = planQuery.eq('service_date', requestedDate);
  const { data: plan, error: planError } = await planQuery.maybeSingle();
  if (planError) throw planError;
  const queryText = params.get('q')?.trim().toLowerCase();
  const sessions = plan ? await fetchAllPages<WorkSession>((from, to) => {
    let query = db.from('work_sessions')
      .select('id,profile_id,checked_in_at,checked_out_at,note,profiles!work_sessions_profile_id_fkey(full_name,employee_code,role)')
      .or(`daily_plan_id.eq.${plan.id},and(daily_plan_id.is.null,checked_in_at.gte.${plan.shift_started_at},checked_in_at.lt.${plan.shift_ends_at})`)
      .order('checked_in_at', { ascending: false }).order('id').range(from, to);
    if (actor.role === 'lai_xe') query = query.eq('profile_id', actor.userId);
    return query;
  }) : [];
  const { data: activeSession, error } = await db.from('work_sessions').select('id,profile_id,checked_in_at,checked_out_at')
    .eq('profile_id', actor.userId).is('checked_out_at', null).limit(1).maybeSingle();
  if (error) throw error;
  return {
    plan, sessions: sessions.filter(session => !queryText || `${session.profiles?.full_name ?? ''} ${session.profiles?.employee_code ?? ''}`.toLowerCase().includes(queryText)),
    activeSession, actorId: actor.userId, actorName: actor.fullName, actorRole: actor.role,
  };
}
