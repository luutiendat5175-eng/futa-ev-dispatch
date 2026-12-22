import 'server-only';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { readSignalPages, signalSchemaMissing } from './data';
import type { VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';

type ReceivingControlRow = { vehicle_id: string; locked: boolean; note: string; updated_at: string };

export function toReceivingControl(row: ReceivingControlRow): VehicleReceivingControl {
  return { locked: row.locked, note: row.note, updatedAt: row.updated_at };
}

export async function loadReceivingControls(db: ReturnType<typeof createServiceRoleClient>, planId: string, vehicleIds?: string[]) {
  try {
    const controls = await readSignalPages<ReceivingControlRow>((from, to) => {
      const query = db.from('vehicle_receiving_controls').select('vehicle_id,locked,note,updated_at').eq('daily_plan_id', planId);
      return (vehicleIds?.length ? query.in('vehicle_id', vehicleIds) : query).order('vehicle_id').range(from, to);
    });
    return new Map(controls.map(row => [row.vehicle_id, toReceivingControl(row)]));
  } catch (error) {
    if (signalSchemaMissing(error)) return null;
    throw error;
  }
}
