import 'server-only';
import type { CurrentUserContext } from '@/infrastructure/auth/getCurrentUserContext';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { assignedStationIds } from './stationAccess';

export async function canAccessTask(db: ReturnType<typeof createServiceRoleClient>, actor: CurrentUserContext,
  task: { daily_plan_id: string; to_station_id: string | null; assigned_profile_id?: string | null }) {
  if (actor.role === 'admin' || actor.role === 'dieu_do' || task.assigned_profile_id === actor.userId) return true;
  return task.to_station_id !== null && (await assignedStationIds(db, actor.userId, task.daily_plan_id)).includes(task.to_station_id);
}
