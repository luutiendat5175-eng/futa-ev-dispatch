const fs=require('node:fs');
const { PGlite }=require('@electric-sql/pglite');
const migration=name=>fs.readFileSync('supabase/migrations/'+name,'utf8');
async function createAuditTestDb(pg=new PGlite(), atomicRelease=false) {
 await pg.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth; create schema storage; create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
 alter table storage.objects enable row level security;
 grant usage on schema auth,storage,public to anon,authenticated,service_role;
 alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;`);
 await pg.exec(migration('202608120001_dispatch_core.sql').split('alter table public.profiles enable row level security;')[0].replace('create extension if not exists pgcrypto;',''));
 await pg.exec("alter type dispatch_task_status add value if not exists 'qua_han'");
 await pg.exec(migration('202608120009_attendance_sessions.sql').split('alter table public.work_sessions enable row level security;')[0]);
 await pg.exec(`create table employee_station_base_assignments(profile_id uuid,charging_station_id uuid,is_active boolean default true);
 create table vehicle_shift_feed_updates(daily_plan_id uuid primary key,changed_at timestamptz default clock_timestamp());
 create function record_priority_violation_for_claim(uuid,uuid) returns void language sql as $$ select $$;
 create function refresh_operational_alerts(uuid) returns integer language sql security definer as $$ select 1 $$;
 alter table daily_vehicle_schedules add column roster_sequence integer;`);
 for(const name of ['202608140011_versioned_overnight_plan_config.sql','202608150012_loop_route_end_keys.sql','202612080001_google_drive_photo_index.sql','202612160001_atomic_drive_task_proof.sql','202612160002_early_photo_upload.sql','202612160003_single_photo_operation.sql','202612170001_vehicle_readiness_and_charging.sql','202612170002_automatic_shift_reports.sql','202612180001_shift_reports_display_only.sql','202612180002_refresh_roster_on_charging_updates.sql','202612200001_vehicle_charging_service_date.sql','202612220001_vehicle_receiving_controls.sql','202608150014_drop_legacy_route_end_unique_constraint.sql','202612220003_multiple_operating_plans.sql','202612240001_numbered_operating_scenarios.sql']) await pg.exec(migration(name));
 for(const name of ['202612250001_charge_aware_plan_switch.sql','202612270001_latest_location_catalog.sql','202612270002_pending_baseline_revision.sql','202612270003_shift_baseline_depots.sql'])await pg.exec(migration(name));
 // Mimic Supabase direct grants, not only PostgreSQL PUBLIC defaults.
 await pg.exec('grant execute on all functions in schema public to anon,authenticated,service_role; grant select on all tables in schema public,storage to authenticated;');
 if(atomicRelease) await pg.exec(fs.readFileSync('supabase/releases/20261228_audit_fixes.sql','utf8'));
 else for(const name of ['202612280001_audit_security_boundaries.sql','202612280002_atomic_attendance.sql','202612280003_scoped_map_events.sql','202612280004_attendance_read_scope.sql','202612280005_history_query_scope.sql'])await pg.exec(migration(name));
 await pg.exec(migration('202612290001_dated_roster_receipt_guard.sql'));
 await pg.exec(migration('202612290002_shift_report_evening_date.sql'));
 return pg;
}
module.exports={createAuditTestDb};
