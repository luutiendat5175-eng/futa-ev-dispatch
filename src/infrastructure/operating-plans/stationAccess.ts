import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';

export async function assignedStationIds(db: ReturnType<typeof createServiceRoleClient>, actorId: string, planId: string) {
  const [base, temporary] = await Promise.all([
    db.from('employee_station_base_assignments').select('charging_station_id').eq('profile_id', actorId).eq('is_active', true),
    db.from('plan_station_assignments').select('charging_station_id').eq('profile_id', actorId).eq('daily_plan_id', planId),
  ]);
  if (base.error) throw base.error;
  if (temporary.error) throw temporary.error;
  return [...new Set<string>([...(base.data ?? []), ...(temporary.data ?? [])].map(row => row.charging_station_id))];
}
