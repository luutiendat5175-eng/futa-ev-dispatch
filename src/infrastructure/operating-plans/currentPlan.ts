import 'server-only';
import { currentOperatingDate } from '@/domain/operating-plans/routing';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';

/** Importing tomorrow's roster must never activate it ahead of the 08:00 boundary. */
export function operatingPlanQuery(db: ReturnType<typeof createServiceRoleClient>, columns: string, date = currentOperatingDate()) {
  return db.from('daily_plans').select(columns).eq('service_date', date).limit(1);
}
