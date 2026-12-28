begin;
create index if not exists task_events_actor_transition_time_idx on public.task_events(actor_profile_id,occurred_at desc,id desc) where event_type='transition';
create or replace function public.map_latest_physical_event_ids(p_plan uuid,p_stations uuid[])
returns table(id uuid) language sql stable security definer set search_path=public as $$
 select latest.id from (
   select distinct on(event.actor_profile_id) event.id,event.actor_profile_id
   from task_events event join dispatch_tasks task on task.id=event.task_id
   where event.event_type='transition' and event.actor_profile_id is not null
     and task.to_station_id=any(p_stations)
     and (task.daily_plan_id=p_plan or (task.status in('nhan_xe_dau_ben','nhan_tram_sac') and task.assigned_profile_id=event.actor_profile_id))
   order by event.actor_profile_id,event.occurred_at desc,event.id desc
 ) latest
$$;
revoke all on function public.map_latest_physical_event_ids(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.map_latest_physical_event_ids(uuid,uuid[]) to service_role;

-- RLS and server routes must agree about station assignments.
create or replace function public.can_access_dispatch_task(p_task_id uuid)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
  select 1 from dispatch_tasks task where task.id=p_task_id and (
   public.current_role() in('admin','dieu_do') or task.assigned_profile_id=auth.uid()
   or public.actor_can_access_plan_station(auth.uid(),task.daily_plan_id,task.to_station_id)))
$$;
revoke all on function public.can_access_dispatch_task(uuid) from public,anon;
grant execute on function public.can_access_dispatch_task(uuid) to authenticated,service_role;
drop policy if exists "staff read permitted tasks" on public.dispatch_tasks;
create policy "staff read permitted tasks" on public.dispatch_tasks for select to authenticated using(public.can_access_dispatch_task(id));
drop policy if exists "staff read own events" on public.task_events;
create policy "staff read own events" on public.task_events for select to authenticated using(
 exists(select 1 from profiles where id=auth.uid() and is_active) and (actor_profile_id=auth.uid() or public.can_access_dispatch_task(task_id)));
commit;
