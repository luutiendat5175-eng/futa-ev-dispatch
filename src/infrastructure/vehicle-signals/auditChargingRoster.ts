import 'server-only';
import { plateKey } from '@/domain/vehicle-signals/observations';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { readSignalPages } from './data';

export type ChargingAuditTask = { id: string; status: string; vehicles: { license_plate: string } };
type Event = { task_id: string; event_type: string; from_status: string | null; to_status: string; occurred_at: string };
type Session = { startedAt: string; finishedAt: string };

const nextStates: Record<string, readonly string[]> = {
  chua_sac: ['nhan_xe_dau_ben'],
  nhan_xe_dau_ben: ['giao_tram_sac'],
  giao_tram_sac: ['doi_sac', 'nhan_tram_sac'],
  doi_sac: ['nhan_tram_sac'],
  nhan_tram_sac: ['giao_dau_ben', 'hoan_thanh'],
  giao_dau_ben: ['hoan_thanh'],
};

export async function auditChargingRoster(
  db: ReturnType<typeof createServiceRoleClient>,
  tasks: ChargingAuditTask[],
  cutoff: number,
  reportPlates: Set<string>,
  finishedByPlate: Map<string, Session[]>,
) {
  const eventsByTask = new Map<string, Event[]>();
  const endsAt = new Date(cutoff).toISOString();
  for (let offset = 0; offset < tasks.length; offset += 100) {
    const ids = tasks.slice(offset, offset + 100).map((task) => task.id);
    const events = await readSignalPages<Event>((from, to) => db.from('task_events').select('task_id,event_type,from_status,to_status,occurred_at')
      .in('task_id', ids).in('event_type', ['transition', 'rollback', 'claim']).lt('occurred_at', endsAt)
      .order('occurred_at').order('id').range(from, to));
    for (const event of events) {
      const list = eventsByTask.get(event.task_id) ?? [];
      list.push(event);
      eventsByTask.set(event.task_id, list);
    }
  }

  const rosterPlates = new Set<string>(), withHistory = new Set<string>(), missingHistory = new Set<string>();
  const outOfSequence = new Set<string>(), returningBeforeChargeFinished = new Set<string>();
  for (const task of tasks) {
    const plate = plateKey(task.vehicles.license_plate);
    rosterPlates.add(plate);
    const events = eventsByTask.get(task.id) ?? [];
    if (events.length) withHistory.add(plate);
    if (!events.length && task.status !== 'chua_sac') missingHistory.add(plate);
    let previousStatus: string | null = null;
    for (const event of events) {
      if (!event.to_status) continue;
      if (event.event_type === 'rollback') { previousStatus = event.to_status; continue; }
      const from = event.from_status ?? previousStatus;
      if ((previousStatus && from !== previousStatus) || (from ? !nextStates[from]?.includes(event.to_status) : event.to_status !== 'nhan_xe_dau_ben')) {
        outOfSequence.add(plate);
      }
      if (event.to_status === 'nhan_tram_sac' && finishedByPlate.get(plate)?.some(({ startedAt, finishedAt }) =>
        Date.parse(startedAt) <= Date.parse(event.occurred_at) && Date.parse(finishedAt) > Date.parse(event.occurred_at))) {
        returningBeforeChargeFinished.add(plate);
      }
      previousStatus = event.to_status;
    }
  }
  const roster = [...rosterPlates].sort();
  return {
    rosterVehicles: roster.length,
    withChargingReport: roster.filter((plate) => reportPlates.has(plate)).length,
    withFinalSoc: roster.filter((plate) => finishedByPlate.has(plate)).length,
    noChargingReport: roster.filter((plate) => !reportPlates.has(plate)),
    noFinalSoc: roster.filter((plate) => reportPlates.has(plate) && !finishedByPlate.has(plate)),
    withHistory: withHistory.size,
    missingHistory: [...missingHistory].sort(),
    outOfSequence: [...outOfSequence].sort(),
    returningBeforeChargeFinished: [...returningBeforeChargeFinished].sort(),
  };
}
