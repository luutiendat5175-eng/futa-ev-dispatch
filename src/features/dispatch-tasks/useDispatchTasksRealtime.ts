'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createClient } from '@/infrastructure/supabase/client';
import { authFetch } from '@/infrastructure/auth/authFetch';
import type { TaskStatus, TaskType } from '@/domain/task/taskStateMachine';
import type { VehicleReceivingControl } from '@/domain/task/vehicleReceivingControl';
import type { TaskRouting } from '@/domain/operating-plans/routing';
import { patchKnownTask } from './taskRealtimeMerge';
export interface DispatchTaskRow { previous_shift_date?: string | null; routing?: TaskRouting; id: string; task_type: TaskType; vehicle_id: string | null; assigned_profile_id: string | null; status: TaskStatus; eta_at: string | null; priority_lct_at: string | null; from_depot_id: string | null; to_station_id: string | null; completed_at: string | null; created_at: string; updated_at?: string | null; daily_plan_id?: string; vehicles?: { license_plate: string; vehicle_type_code: string | null } | null; charging_stations?: { name: string } | null; movement_mode?: 'di_doi' | 'dau_tram'; receiving_control?: VehicleReceivingControl | null; daily_vehicle_schedules?: { roster_sequence: number | null; earliest_departure_at: string | null; plan_route_ends?: { route_code: string } | null } | null }
export function useDispatchTasksRealtime() {
  const [tasks, setTasks] = useState<DispatchTaskRow[]>([]), [loading, setLoading] = useState(true), [loadError, setError] = useState<string | null>(null), [scopeNotice, setNotice] = useState<string | null>(null), [connectionStatus, setConnection] = useState<'connecting' | 'connected' | 'error'>('connecting');
  const mounted = useRef(true), rows = useRef(tasks), plan = useRef<string | null>(null), busy = useRef(false), pendingFull = useRef(false), pendingIds = useRef(new Set<string>()), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scheduleRef = useRef<() => void>(() => undefined);
  const retryAt = useRef(0), failureCount = useRef(0);
  const updateRows = useCallback((change: (old: DispatchTaskRow[]) => DispatchTaskRow[]) => { if (!mounted.current) return; rows.current = change(rows.current); setTasks(rows.current); }, []);
  const flush = useCallback(async () => {
    timer.current = undefined;
    if (!mounted.current || document.hidden || busy.current) return;
    const full = pendingFull.current, ids = [...pendingIds.current].slice(0, 100);
    if (!full && !ids.length) return;
    pendingFull.current = false;
    if (full) pendingIds.current.clear(); else ids.forEach(id => pendingIds.current.delete(id));
    busy.current = true;
    try {
      const response = await authFetch(`/api/v1/dashboard/tasks${full ? '' : `?ids=${encodeURIComponent(ids.join(','))}`}`, { cache: 'no-store' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error?.message ?? 'Không tải được task.');
      if (!mounted.current) return;
      const incoming = body.tasks as DispatchTaskRow[];
      if (!full && body.partial && body.plan?.id !== plan.current) { pendingFull.current = true; return; }
      if (full || !body.partial || body.plan?.id !== plan.current) {
        const changedPlan = body.plan?.id !== plan.current;
        updateRows(old => { const indexed = new Map(old.map(item => [item.id, item])); return changedPlan ? incoming : incoming.map(row => {
          const previous = indexed.get(row.id);
          return previous && Date.parse(previous.updated_at ?? '') > Date.parse(row.updated_at ?? '')
            ? { ...previous, receiving_control: row.receiving_control } : row;
        }); });
        plan.current = body.plan?.id ?? null; setNotice(body.notice ?? null);
      } else updateRows(old => {
        let next = old.filter(row => !ids.includes(row.id) || incoming.some(item => item.id === row.id));
        for (const item of incoming) next = next.some(row => row.id === item.id) ? patchKnownTask(next, item as unknown as Record<string, unknown>) : [...next, item];
        return next;
      });
      setError(null);
      failureCount.current = 0; retryAt.current = 0;
    } catch (error) { if (mounted.current) setError(error instanceof Error ? error.message : 'Mất kết nối dữ liệu.'); pendingFull.current = true; failureCount.current++; retryAt.current = Date.now() + Math.min(30_000, 2000 * 2 ** Math.min(failureCount.current, 4)); }
    finally { busy.current = false; if (mounted.current) { setLoading(false); if (pendingFull.current || pendingIds.current.size) scheduleRef.current(); } }
  }, [updateRows]);
  const schedule = useCallback(() => {
    if (timer.current || document.hidden || !mounted.current) return;
    // Bounded batch interval with jitter; never reset on every event (no starvation).
    timer.current = setTimeout(() => void flush(), Math.max(1000 + Math.random() * 700, retryAt.current - Date.now()));
  }, [flush]);
  useEffect(() => { scheduleRef.current = schedule; }, [schedule]);
  const refresh = useCallback(async () => { pendingFull.current = true; schedule(); }, [schedule]);
  useEffect(() => {
    mounted.current = true; pendingFull.current = true; void flush();
    const supabase = createClient(); let connected = false;
    let lastReceivingChange: string | undefined;
    let patchTimer: ReturnType<typeof setTimeout> | undefined;
    let patches: Record<string, unknown>[] = [];
    const batchPatch = (record: Record<string, unknown>) => {
      patches.push(record);
      if (patchTimer) return;
      patchTimer = setTimeout(() => {
        patchTimer = undefined; const batch = patches; patches = [];
        updateRows(old => batch.reduce((next, patch) => patchKnownTask(next, patch), old));
      }, 80);
    };
    const channel = supabase.channel('dispatch_tasks_changes').on('postgres_changes', { event: '*', schema: 'public', table: 'dispatch_tasks' }, (payload: { eventType: string; old: unknown; new: unknown }) => {
      const record = (payload.eventType === 'DELETE' ? payload.old : payload.new) as Record<string, unknown>, id = record.id as string;
      if (!id) { pendingFull.current = true; schedule(); return; }
      if (payload.eventType === 'DELETE') { updateRows(old => old.filter(row => row.id !== id)); return; }
      const old = rows.current.find(row => row.id === id);
      if (!old || old.status !== record.status || old.to_station_id !== record.to_station_id || old.assigned_profile_id !== record.assigned_profile_id) window.dispatchEvent(new Event('dispatch-map-dirty'));
      if (old && old.vehicle_id === record.vehicle_id && old.from_depot_id === record.from_depot_id && old.to_station_id === record.to_station_id && old.assigned_profile_id === record.assigned_profile_id && old.daily_plan_id === record.daily_plan_id) batchPatch(record);
      else { pendingIds.current.add(id); schedule(); }
    }).on('postgres_changes', { event: '*', schema: 'public', table: 'daily_plans' }, () => { pendingFull.current = true; schedule(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'vehicle_shift_feed_updates' }, ({ new: record }: { new: Record<string, unknown> }) => {
        if (!('daily_plan_id' in record) || record.daily_plan_id !== plan.current) return;
        const changed = record.receiving_controls_changed_at;
        if (typeof changed !== 'string' || changed === lastReceivingChange) return;
        lastReceivingChange = changed;
        pendingFull.current = true;
        schedule();
      })
      .subscribe((status: string) => {
        if (!mounted.current) return;
        if (status === 'SUBSCRIBED') { setConnection('connected'); if (connected) { pendingFull.current = true; schedule(); } connected = true; }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setConnection('error');
      });
    const manual = () => { pendingFull.current = true; schedule(); };
    const local = (event: Event) => { const patch = (event as CustomEvent).detail?.task; if (patch) updateRows(old => patchKnownTask(old, patch)); };
    const visibility = () => { if (!document.hidden) { pendingFull.current = true; schedule(); } };
    window.addEventListener('dispatch-tasks-refresh', manual); window.addEventListener('dispatch-task-updated', local); document.addEventListener('visibilitychange', visibility);
    const reconcile = setInterval(manual, 120_000 + Math.random() * 30_000);
    return () => { mounted.current = false; clearTimeout(timer.current); clearTimeout(patchTimer); timer.current = undefined; clearInterval(reconcile); window.removeEventListener('dispatch-tasks-refresh', manual); window.removeEventListener('dispatch-task-updated', local); document.removeEventListener('visibilitychange', visibility); void supabase.removeChannel(channel); };
  }, [flush, schedule, updateRows]);
  return { tasks, loading, loadError, scopeNotice, connectionStatus, refresh };
}
