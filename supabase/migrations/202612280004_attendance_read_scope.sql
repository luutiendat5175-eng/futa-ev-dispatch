begin;
create or replace function public.can_read_work_session(p_session uuid)
returns boolean language sql stable security definer set search_path=public as $$
 select exists(select 1 from profiles where id=auth.uid() and is_active) and exists(
 select 1 from work_sessions session where session.id=p_session and (
  session.profile_id=auth.uid() or public.current_role()='admin' or
  (public.current_role()='dieu_phoi' and (exists(select 1 from employee_station_base_assignments target
    where target.profile_id=session.profile_id and target.is_active
    and public.actor_can_access_plan_station(auth.uid(),session.daily_plan_id,target.charging_station_id))
   or exists(select 1 from plan_station_assignments target where target.profile_id=session.profile_id and target.daily_plan_id=session.daily_plan_id
    and public.actor_can_access_plan_station(auth.uid(),session.daily_plan_id,target.charging_station_id))))))
$$;
revoke all on function public.can_read_work_session(uuid) from public,anon;
grant execute on function public.can_read_work_session(uuid) to authenticated,service_role;
drop policy if exists "staff read work sessions" on public.work_sessions;
create policy "staff read work sessions" on public.work_sessions for select to authenticated using(public.can_read_work_session(id));
drop policy if exists "staff read attendance photos" on public.work_session_photos;
create policy "staff read attendance photos" on public.work_session_photos for select to authenticated using(public.can_read_work_session(work_session_id));
commit;
