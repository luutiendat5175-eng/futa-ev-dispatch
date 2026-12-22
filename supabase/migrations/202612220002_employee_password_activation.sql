begin;

create table public.employee_password_activations (
  profile_id uuid primary key references public.profiles(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  issued_by uuid references public.profiles(id) on delete set null,
  issued_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  completed_at timestamptz,
  pending_until timestamptz
);

alter table public.employee_password_activations enable row level security;
revoke all on public.employee_password_activations from public, anon, authenticated, service_role;

create function public.issue_employee_password_activation(p_admin_id uuid, p_profile_id uuid, p_code_hash text)
returns timestamptz
language plpgsql security definer set search_path = ''
as $$
declare
  issued timestamptz := clock_timestamp();
  expiration timestamptz;
begin
  if not exists(select 1 from public.profiles where id=p_admin_id and role='admin' and is_active) then
    raise exception 'ACTIVATION_FORBIDDEN';
  end if;
  perform 1 from public.profiles where id=p_profile_id and is_active for update;
  if not found then raise exception 'ACTIVATION_INACTIVE'; end if;
  insert into public.employee_password_activations as activation
    (profile_id, code_hash, issued_by, issued_at, expires_at)
    values (p_profile_id, p_code_hash, p_admin_id, issued, issued + interval '24 hours')
  on conflict (profile_id) do update set
    code_hash=excluded.code_hash, issued_by=excluded.issued_by, issued_at=excluded.issued_at,
    expires_at=excluded.expires_at, used_at=null, completed_at=null, pending_until=null
  where activation.pending_until is null or activation.pending_until <= clock_timestamp()
  returning expires_at into expiration;
  if not found then raise exception 'ACTIVATION_BUSY'; end if;
  return expiration;
end;
$$;

create function public.claim_employee_password_activation(p_employee_code text, p_code_hash text)
returns uuid
language sql security definer set search_path = ''
as $$
  update public.employee_password_activations a
  set used_at=clock_timestamp(), pending_until=clock_timestamp() + interval '2 minutes'
  from public.profiles p
  where a.profile_id=p.id and p.is_active and p.employee_code=p_employee_code
    and a.code_hash=p_code_hash and a.used_at is null and a.expires_at > clock_timestamp()
  returning a.profile_id;
$$;

create function public.finish_employee_password_activation(p_profile_id uuid, p_code_hash text, p_retry boolean)
returns void
language sql security definer set search_path = ''
as $$
  update public.employee_password_activations
  set pending_until=null, used_at=case when p_retry then null else used_at end,
      completed_at=case when p_retry then null else clock_timestamp() end
  where profile_id=p_profile_id and code_hash=p_code_hash and used_at is not null;
$$;

revoke all on function public.issue_employee_password_activation(uuid,uuid,text),
  public.claim_employee_password_activation(text,text), public.finish_employee_password_activation(uuid,text,boolean)
  from public, anon, authenticated;
grant execute on function public.issue_employee_password_activation(uuid,uuid,text),
  public.claim_employee_password_activation(text,text), public.finish_employee_password_activation(uuid,text,boolean)
  to service_role;

notify pgrst, 'reload schema';
commit;
