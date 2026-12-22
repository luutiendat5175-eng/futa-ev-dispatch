-- Run after deploying the activation screen and testing sign-in with a new admin password.
begin;

do $$
declare
  crypto_schema text;
  legacy_users uuid[];
begin
  select n.nspname into strict crypto_schema
  from pg_catalog.pg_extension e join pg_catalog.pg_namespace n on n.oid=e.extnamespace
  where e.extname='pgcrypto';

  -- Prevent concurrent password updates from racing the comparison and clearing.
  lock table auth.users in share row exclusive mode;
  execute format(
    'select array_agg(u.id) from auth.users u join public.profiles p on p.id=u.id
     where case when u.encrypted_password ~ ''^\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}$''
       then u.encrypted_password=%I.crypt($1,u.encrypted_password) else false end',
    crypto_schema
  ) into legacy_users using '123456';

  if legacy_users is null then
    raise notice 'No employees still use the shared password.';
    return;
  end if;
  if not exists (
    select 1 from public.profiles p
    join public.employee_password_activations a on a.profile_id=p.id
    join auth.users u on u.id=p.id
    where p.role='admin' and p.is_active and a.completed_at is not null
      and u.last_sign_in_at >= a.completed_at
      and nullif(u.encrypted_password,'') is not null and p.id <> all(legacy_users)
  ) then
    raise exception 'ACTIVATE_AND_SIGN_IN_AS_ADMIN_BEFORE_CUTOVER';
  end if;

  update auth.users set encrypted_password=null, updated_at=clock_timestamp() where id=any(legacy_users);
  delete from auth.refresh_tokens where user_id=any(legacy_users::text[]);
  delete from auth.sessions where user_id=any(legacy_users);
  raise notice 'Disabled the shared password for % employees.', cardinality(legacy_users);
end
$$;

commit;
