import { operatingPlanQuery } from './currentPlan';
import 'server-only';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import { assignedStationIds } from './stationAccess';

export type WorkSession = {
  id: string; profile_id: string; checked_in_at: string; checked_out_at: string | null; note: string | null;
  profiles: { full_name: string; employee_code: string; role: string } | null;
};

export async function loadAttendanceReport(actor: CurrentUserContext, params: URLSearchParams) {
  const db = createServiceRoleClient();
  const requestedDate = actor.role === 'lai_xe' ? currentOperatingDate() : params.get('serviceDate') ?? currentOperatingDate();
  const planQuery = operatingPlanQuery(db, 'id,service_date,shift_started_at,shift_ends_at', requestedDate);

  const { data: plan, error: planError } = await planQuery.maybeSingle();
  if (planError) throw planError;
  const queryText = params.get('q')?.trim().toLowerCase();
  let permittedProfiles: string[] | null = actor.role === 'lai_xe' ? [actor.userId] : null;
  if (actor.role === 'dieu_phoi' && plan) {
    const stationIds = await assignedStationIds(db, actor.userId, plan.id);
    const [base, temporary] = stationIds.length ? await Promise.all([
      fetchAllPages<{ profile_id: string }>((from, to) => db.from('employee_station_base_assignments').select('profile_id').in('charging_station_id', stationIds).eq('is_active', true).order('profile_id').range(from, to)),
      fetchAllPages<{ profile_id: string }>((from, to) => db.from('plan_station_assignments').select('profile_id').eq('daily_plan_id', plan.id).in('charging_station_id', stationIds).order('profile_id').range(from, to)),
    ]) : [[], []];
    permittedProfiles = [...new Set([actor.userId, ...base.map(row => row.profile_id), ...temporary.map(row => row.profile_id)])];
  }
  const sessions = plan ? await fetchAllPages<WorkSession>((from, to) => {
    let query = db.from('work_sessions')
      .select('id,profile_id,checked_in_at,checked_out_at,note,profiles!work_sessions_profile_id_fkey(full_name,employee_code,role)')
      .or(`daily_plan_id.eq.${plan.id},and(daily_plan_id.is.null,checked_in_at.gte.${plan.shift_started_at},checked_in_at.lt.${plan.shift_ends_at})`)
      .order('checked_in_at', { ascending: false }).order('id').range(from, to);
    if (permittedProfiles) query = query.in('profile_id', permittedProfiles);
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
