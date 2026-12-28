begin;
create index if not exists task_events_time_id_idx on public.task_events(occurred_at desc,id desc);
create or replace function public.read_task_history_page(p_actor uuid,p_search text,p_station uuid,p_from timestamptz,p_to timestamptz,p_before_time timestamptz,p_before_id uuid,p_limit integer)
returns table(record jsonb) language sql stable security definer set search_path=public as $$
 select to_jsonb(event)||jsonb_build_object('profiles',jsonb_build_object('full_name',person.full_name,'employee_code',person.employee_code),
  'dispatch_tasks',jsonb_build_object('daily_plan_id',task.daily_plan_id,'status',task.status,'updated_at',task.updated_at,
   'daily_plans',jsonb_build_object('service_date',plan.service_date),'vehicles',jsonb_build_object('license_plate',bus.license_plate),
   'to_station_id',effective.station,'from_depot_id',coalesce((event.metadata->'route_snapshot'->>'depot_id')::uuid,task.from_depot_id),
   'charging_stations',jsonb_build_object('name',coalesce(event.metadata->'route_snapshot'->>'station_name',station.name)),
   'depots',jsonb_build_object('name',coalesce(event.metadata->'route_snapshot'->>'depot_name',depot.name)),
   'daily_vehicle_schedules',jsonb_build_object('plan_route_ends',jsonb_build_object('route_code',effective.route))))
 from task_events event join dispatch_tasks task on task.id=event.task_id
 join profiles actor on actor.id=p_actor and actor.is_active
 left join profiles person on person.id=event.actor_profile_id
 left join vehicles bus on bus.id=task.vehicle_id left join charging_stations station on station.id=task.to_station_id
 left join depots depot on depot.id=task.from_depot_id left join daily_plans plan on plan.id=task.daily_plan_id
 left join daily_vehicle_schedules schedule on schedule.id=task.daily_vehicle_schedule_id
 left join plan_route_ends endpoint on endpoint.id=schedule.plan_route_end_id
 cross join lateral(select coalesce((event.metadata->'route_snapshot'->>'station_id')::uuid,task.to_station_id) station,
  coalesce(event.metadata->'route_snapshot'->>'route_code',endpoint.route_code) route) effective
 where (actor.role in('admin','dieu_do') or event.actor_profile_id=p_actor or public.actor_can_access_plan_station(p_actor,task.daily_plan_id,effective.station))
 and (p_station is null or effective.station=p_station)
 and (p_from is null or event.occurred_at>=p_from) and (p_to is null or event.occurred_at<p_to)
 and (p_before_time is null or (event.occurred_at,event.id)<(p_before_time,p_before_id))
 and (nullif(p_search,'') is null or position(lower(p_search) in lower(concat_ws(' ',bus.license_plate,effective.route,person.full_name,person.employee_code)))>0)
 order by event.occurred_at desc,event.id desc limit greatest(1,least(coalesce(p_limit,1000),1000))
$$;
revoke all on function public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer) from public,anon,authenticated;
grant execute on function public.read_task_history_page(uuid,text,uuid,timestamptz,timestamptz,timestamptz,uuid,integer) to service_role;
commit;
