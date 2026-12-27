type Routing = { origin_station_id?: string };
export type MapEvent = {
  id: string; task_id: string; event_type: string; occurred_at: string; to_status: string;
  actor_profile_id: string | null; profiles?: { full_name: string } | null;
  metadata?: { route_snapshot?: { depot_id?: string; station_id?: string; routing?: Routing } } | null;
  dispatch_tasks: {
    status: string; assigned_profile_id: string | null; from_depot_id: string | null; to_station_id: string | null;
    routing?: Routing | null; vehicles?: { license_plate: string } | null;
  } | null;
};
export type MapStaffLocation = {
  taskId: string; employeeId: string; vehiclePlate: string; employeeName: string; occurredAt: string;
  stationId?: string; depotId?: string; originStationId?: string;
  kind: 'outbound' | 'inbound' | 'station' | 'depot'; isLate: boolean; dueAt?: string;
};
export function latestPhysicalEvents(events: MapEvent[]) {
  const latest = new Map<string, MapEvent>();
  for (const event of [...events].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || b.id.localeCompare(a.id))) {
    // A manager's rollback is a correction, not their physical position.
    if (event.event_type !== 'transition' || !event.actor_profile_id || latest.has(event.actor_profile_id)) continue;
    latest.set(event.actor_profile_id, event);
  }
  return [...latest.values()];
}
export function projectStaffLocations(events: MapEvent[], late = new Map<string, string>()): MapStaffLocation[] {
  return latestPhysicalEvents(events).flatMap(event => {
    const task = event.dispatch_tasks;
    if (!task || ['chua_sac', 'moi', 'qua_han'].includes(task.status)) return [];
    const live = ['nhan_xe_dau_ben', 'nhan_tram_sac'].includes(task.status)
      && task.assigned_profile_id === event.actor_profile_id;
    const kind = live ? task.status === 'nhan_xe_dau_ben' ? 'outbound' : 'inbound'
      : ['giao_tram_sac', 'doi_sac'].includes(event.to_status) ? 'station'
        : ['giao_dau_ben', 'hoan_thanh'].includes(event.to_status) ? 'depot' : null;
    // Historical receipt events must never resurrect a moving route.
    if (!kind) return [];
    const snapshot = event.metadata?.route_snapshot;
    return [{ taskId: event.task_id, employeeId: event.actor_profile_id!, kind,
      vehiclePlate: task.vehicles?.license_plate ?? '—', employeeName: event.profiles?.full_name ?? '—', occurredAt: event.occurred_at,
      stationId: (live ? task.to_station_id : snapshot?.station_id ?? task.to_station_id) ?? undefined,
      depotId: (live ? task.from_depot_id : snapshot?.depot_id ?? task.from_depot_id) ?? undefined,
      originStationId: kind === 'outbound' ? task.routing?.origin_station_id : undefined,
      isLate: late.has(event.id), dueAt: late.get(event.id),
    }];
  });
}

type LiveTask = { id: string; status: string; assigned_profile_id: string | null; from_depot_id: string | null; to_station_id: string | null; routing?: Routing | null; updated_at?: string | null };
/** Reconcile the slower map response against the live task feed. */
export function syncMapStaffWithTasks(staff: MapStaffLocation[], tasks: LiveTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  return staff.flatMap(row => {
    if (row.kind !== 'outbound' && row.kind !== 'inbound') return [row];
    const task = byId.get(row.taskId);
    if (!task || task.assigned_profile_id !== row.employeeId || !['nhan_xe_dau_ben', 'nhan_tram_sac'].includes(task.status)) return [];
    const kind = task.status === 'nhan_xe_dau_ben' ? 'outbound' : 'inbound';
    return [{ ...row, kind, stationId: task.to_station_id ?? undefined, depotId: task.from_depot_id ?? undefined,
      originStationId: kind === 'outbound' ? task.routing?.origin_station_id : undefined,
      occurredAt: kind !== row.kind ? task.updated_at ?? row.occurredAt : row.occurredAt,
    } as MapStaffLocation];
  });
}
