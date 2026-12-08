-- Google Drive is an optional private object store.  Existing Supabase paths
-- remain intact until every historical object has been verified and migrated.
alter table public.task_event_photos
  add column if not exists storage_provider text not null default 'supabase'
    check (storage_provider in ('supabase', 'google_drive')),
  add column if not exists drive_file_id text,
  add column if not exists drive_folder_path text,
  add column if not exists drive_synced_at timestamptz,
  add column if not exists content_sha256 text;

alter table public.work_session_photos
  add column if not exists storage_provider text not null default 'supabase'
    check (storage_provider in ('supabase', 'google_drive')),
  add column if not exists drive_file_id text,
  add column if not exists drive_folder_path text,
  add column if not exists drive_synced_at timestamptz,
  add column if not exists content_sha256 text;

create table if not exists public.drive_folders (
  path text primary key,
  folder_id text not null unique,
  created_at timestamptz not null default now()
);
alter table public.drive_folders enable row level security;
drop policy if exists "admins read drive folders" on public.drive_folders;
create policy "admins read drive folders" on public.drive_folders for select to authenticated using (public.is_admin());

create index if not exists task_event_photos_drive_file_idx on public.task_event_photos(drive_file_id) where drive_file_id is not null;
create index if not exists work_session_photos_drive_file_idx on public.work_session_photos(drive_file_id) where drive_file_id is not null;
