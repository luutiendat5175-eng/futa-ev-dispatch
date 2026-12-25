import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import type { Scenario } from '@/domain/operating-plans/scenarioLibrary';
import type { StoredPaRow } from '@/domain/route/paConfigMerge';

export const scenarioRowColumns = 'route_code,route_name,route_end_name,route_end_key,overnight_depot_id,charging_station_id,planned_vehicle_count,mobilization_minutes,buffer_minutes,note,outbound_km,return_km';
export const readScenarioLibrary = (db = createServiceRoleClient()) => fetchAllPages<Scenario>((from, to) =>
  db.from('operating_scenario_library').select('*').order('number').range(from, to));
export const readScenarioRows = (configId: string, db = createServiceRoleClient()) => fetchAllPages<StoredPaRow>((from, to) =>
  db.from('overnight_plan_config_ends').select(scenarioRowColumns).eq('config_id', configId).order('route_code').order('route_end_key').range(from, to));

export async function defaultConfigForDate(db: ReturnType<typeof createServiceRoleClient>, serviceDate: string) {
  const { data, error } = await db.rpc('default_overnight_config', { p_service_date: serviceDate });
  if (error) throw error;
  return data ? { id: data as string } : null;
}
