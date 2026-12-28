-- Read-only assertions. Does not select employee details or change a vehicle.
do $$
begin
  if position('TASK_SHIFT_NOT_ACTIVE' in pg_get_functiondef('public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status)'::regprocedure))=0 then raise exception 'MISSING_DATED_RECEIPT_GUARD'; end if;
  if position('(plan.service_date + 1)' in pg_get_functiondef('public.import_sheet_shift_reports(uuid,jsonb)'::regprocedure))=0 then raise exception 'MISSING_EVENING_FORM_DATE'; end if;
  if has_function_privilege('anon','public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status)','execute') or has_function_privilege('authenticated','public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status)','execute') or has_function_privilege('authenticated','public.import_sheet_shift_reports(uuid,jsonb)','execute') or has_function_privilege('authenticated','public.import_vehicle_signals(uuid,text,jsonb,uuid)','execute') then raise exception 'UNEXPECTED_PUBLIC_WRITE_PERMISSION'; end if;
  if not has_function_privilege('service_role','public.assert_early_photo_access(uuid,uuid,public.dispatch_task_status)','execute') or not has_function_privilege('service_role','public.import_sheet_shift_reports(uuid,jsonb)','execute') then raise exception 'MISSING_SERVICE_PERMISSION'; end if;
end $$;
select '20261229' release,'OK' status,((clock_timestamp() at time zone 'Asia/Ho_Chi_Minh')-interval '8 hours')::date operating_date;
select p.service_date,count(s.id) scheduled_vehicles from public.daily_plans p left join public.daily_vehicle_schedules s on s.daily_plan_id=p.id group by p.id,p.service_date order by p.service_date desc limit 5;
