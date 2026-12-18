begin;

drop trigger if exists notify_charging_observation_insert on public.vehicle_charging_observations;
create trigger notify_charging_observation_insert after insert on public.vehicle_charging_observations
  referencing new table as changed_reports for each statement execute function public.notify_vehicle_shift_feed();

drop trigger if exists notify_charging_observation_update on public.vehicle_charging_observations;
create trigger notify_charging_observation_update after update on public.vehicle_charging_observations
  referencing new table as changed_reports for each statement execute function public.notify_vehicle_shift_feed();

commit;
