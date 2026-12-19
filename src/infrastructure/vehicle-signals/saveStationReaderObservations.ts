import 'server-only';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';

export type ChargingObservation = {
  vehicle_id: string;
  station_id: string;
  session_id: string;
  state: 'charging' | 'finished';
  soc: number | null;
  started_at: string;
  finished_at: string | null;
  observed_at: string;
};

export async function saveOtherStationObservations(db: ReturnType<typeof createServiceRoleClient>, planId: string, readings: ChargingObservation[]) {
  // The reader may see a scheduled bus at another known station. Preserve the
  // actual station and use conditional updates to avoid overwriting newer readings.
  if (!readings.length) return 0;
  const { data: inserted, error: insertError } = await db.from('vehicle_charging_observations').upsert(
    readings.map((row) => ({ ...row, daily_plan_id: planId, source: 'station_reader' })),
    { onConflict: 'daily_plan_id,vehicle_id', ignoreDuplicates: true },
  ).select('vehicle_id');
  if (insertError) throw insertError;
  const insertedIds = new Set((inserted as { vehicle_id: string }[]).map((row) => row.vehicle_id));
  const updated = await Promise.all(readings.filter((row) => !insertedIds.has(row.vehicle_id)).map(async (row) => {
    const { data, error } = await db.from('vehicle_charging_observations').update({ ...row, source: 'station_reader' })
      .eq('daily_plan_id', planId).eq('vehicle_id', row.vehicle_id)
      .or(`started_at.lt.${row.started_at},and(started_at.eq.${row.started_at},session_id.eq.${encodeFilterValue(row.session_id)},observed_at.lt.${row.observed_at}${row.state === 'charging' ? ',state.eq.charging' : ''})`)
      .select('vehicle_id');
    if (error) throw error;
    return data.length;
  }));
  return insertedIds.size + updated.reduce((sum, count) => sum + count, 0);
}

function encodeFilterValue(value: string) {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}
