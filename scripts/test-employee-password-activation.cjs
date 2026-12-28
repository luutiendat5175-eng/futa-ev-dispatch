const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { randomUUID } = require('node:crypto');
const ts = require('typescript');

const runtime = process.env.PGLITE_MODULE ?? path.resolve('artifacts/vehicle-receiving-test-runtime/node_modules/@electric-sql/pglite');
const { PGlite } = require(runtime);
const { pgcrypto } = require(path.join(runtime, 'dist/contrib/pgcrypto.cjs'));
const db = new PGlite({ extensions: { pgcrypto } });

function load(file, imports = {}) {
  const filename = path.resolve(file);
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  mod.require = name => Object.hasOwn(imports, name) ? imports[name] : require(name);
  mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, filename);
  return mod.exports;
}

const scalar = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value ?? null;
const activation = fs.readFileSync('supabase/migrations/202612220002_employee_password_activation.sql', 'utf8');
const cutover = fs.readFileSync('supabase/manual-imports/20261222_disable_shared_employee_password.sql', 'utf8');
const admin = randomUUID(), driver = randomUUID(), inactive = randomUUID(), legacy = randomUUID(), other = randomUUID();
const password = 'Mot mat khau moi 2026';

async function checkOverview() {
  const all = Array.from({ length: 1500 }, (_, index) => ({
    status: index < 1000 ? 'chua_sac' : 'doi_sac', to_station_id: index === 0 ? 'other-station' : 'station',
    from_depot_id: 'depot', vehicles: { vehicle_type_code: 'B30' },
  }));
  all.push({ ...all[0], to_station_id: 'station', status: 'qua_han' });
  let role = 'admin';
  const ranges = [];
  const auth = { getCurrentUserContext: async () => ({ role, userId: driver }), UnauthenticatedError: class extends Error {} };
  const mockDb = { from(table) {
    if (table === 'daily_plans') {
      const query = { select: () => query, eq: () => query, order: () => query, limit: () => query, maybeSingle: () => ({ data: { id: 'plan' } }) };
      return query;
    }
    if (table === 'employee_station_base_assignments') {
      let calls = 0;
      const query = { select: () => query, eq: () => ++calls === 2 ? { data: [{ charging_station_id: 'station' }] } : query };
      return query;
    }
    if (table === 'plan_station_assignments') {
      const query = { select: () => query, eq: () => query, then: resolve => Promise.resolve({ data: [] }).then(resolve) };
      return query;
    }
    assert.equal(table, 'dispatch_tasks');
    let rows = all;
    const query = {
      select: () => query, eq: () => query, order: () => query,
      neq: (key, value) => { rows = rows.filter(row => row[key] !== value); return query; },
      in: (key, values) => { rows = rows.filter(row => values.includes(row[key])); return query; },
      range: (from, to) => { ranges.push([from, to]); return { data: rows.slice(from, to + 1) }; },
    };
    return query;
  } };
  const server = { createServiceRoleClient: () => mockDb };
  const helpers = load('src/infrastructure/vehicle-signals/data.ts', {
    'server-only': {}, '@/infrastructure/supabase/server': server, '@/domain/vehicle-signals/observations': {},
  });
  const { GET } = load('src/app/api/v1/dashboard/summary/route.ts', {
    '@/infrastructure/supabase/server': server, '@/infrastructure/vehicle-signals/data': helpers,
    '@/infrastructure/auth/getCurrentUserContext': auth,
    '@/infrastructure/operating-plans/currentPlan': require('./lib/load-ts.cjs').loadTs('src/infrastructure/operating-plans/currentPlan.ts'),
    '@/infrastructure/operating-plans/stationAccess': require('./lib/load-ts.cjs').loadTs('src/infrastructure/operating-plans/stationAccess.ts', { '@/infrastructure/supabase/server': server }),
  });
  const result = await (await GET()).json();
  assert.deepEqual(ranges, [[0, 999], [1000, 1999]]);
  assert.equal(result.stations.reduce((sum, station) => sum + (station.atStation.B30 ?? 0) + station.depots[0].waiting.B30, 0), 1500);
  role = 'lai_xe';
  const scoped = await (await GET()).json();
  assert.equal(scoped.stations.length, 1);
  assert.equal(scoped.stations[0].atStation.B30 + scoped.stations[0].depots[0].waiting.B30, 1499);
  console.log('PASS overview: all 1,500 active tasks counted with station scope and expired tasks excluded');
}

async function main() {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema extensions;
    create extension pgcrypto schema extensions;
    create table auth.users(id uuid primary key, encrypted_password text, last_sign_in_at timestamptz, updated_at timestamptz);
    create table auth.refresh_tokens(user_id varchar(255));
    create table auth.sessions(user_id uuid);
    create table public.profiles(id uuid primary key references auth.users, employee_code text unique, role text, is_active boolean);
  `);
  for (const [id, code, role, active, initial] of [
    [admin, 'ADMIN_A', 'admin', true, '123456'],
    [driver, 'LX0001', 'lai_xe', true, null],
    [inactive, 'LX0002', 'lai_xe', false, null],
    [legacy, 'LX0003', 'lai_xe', true, '123456'],
    [other, 'LX0004', 'lai_xe', true, 'Some other password'],
  ]) {
    await db.query("insert into auth.users(id,encrypted_password) values($1,extensions.crypt($2,extensions.gen_salt('bf',4)))", [id, initial]);
    await db.query('insert into profiles values($1,$2,$3,$4)', [id, code, role, active]);
  }
  await db.exec(activation);
  assert.equal(await scalar("select has_table_privilege('authenticated','employee_password_activations','select') value"), false);
  assert.equal(await scalar("select has_function_privilege('anon','claim_employee_password_activation(text,text)','execute') value"), false);
  await assert.rejects(db.exec(cutover), /ACTIVATE_AND_SIGN_IN_AS_ADMIN/);
  await db.exec('rollback');
  assert.equal(await scalar("select encrypted_password=extensions.crypt('123456',encrypted_password) value from auth.users where id=$1", [legacy]), true);

  const domain = load('src/domain/auth/employeeCredentials.ts');
  const crypto = load('src/infrastructure/auth/passwordActivation.ts', { 'server-only': {} });
  const rpcParams = {
    issue_employee_password_activation: ['p_admin_id','p_profile_id','p_code_hash'],
    claim_employee_password_activation: ['p_employee_code','p_code_hash'],
    finish_employee_password_activation: ['p_profile_id','p_code_hash','p_retry'],
  };
  let actor = { userId: admin, role: 'admin' };
  let writes = 0;
  const imports = {
    '@/domain/auth/employeeCredentials': domain,
    '@/infrastructure/auth/passwordActivation': crypto,
    '@/infrastructure/auth/getCurrentUserContext': { getCurrentUserContext: async () => actor, UnauthenticatedError: class extends Error {} },
    '@/infrastructure/supabase/server': { createServiceRoleClient: () => ({
      async rpc(name, params) {
        const keys = rpcParams[name];
        try {
          return { data: await scalar(`select public.${name}(${keys.map((_, index) => '$' + (index + 1)).join(',')}) value`, keys.map(key => params[key])) };
        } catch (err) { return { error: { message: err.message } }; }
      },
      auth: { admin: { async updateUserById(id, { password: next }) {
        if (next === 'Not strong enough') return { error: { code: 'weak_password' } };
        writes++;
        await db.query("update auth.users set encrypted_password=extensions.crypt($2,extensions.gen_salt('bf',4)) where id=$1", [id, next]);
        return {};
      } } },
    }) },
  };
  const issueRoute = load('src/app/api/v1/admin/users/[profileId]/activation/route.ts', imports);
  const activateRoute = load('src/app/api/v1/auth/activate/route.ts', imports);
  const request = body => new Request('http://localhost', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const issue = profileId => issueRoute.POST(request({}), { params: Promise.resolve({ profileId }) });
  const redeem = (code, employeeCode = 'lx0001', next = password) => activateRoute.POST(request({ code, employeeCode, password: next }));

  actor = { userId: driver, role: 'lai_xe' };
  assert.equal((await issue(driver)).status, 403);
  actor = { userId: admin, role: 'admin' };
  assert.equal((await issue(inactive)).status, 409);
  const expired = await (await issue(driver)).json();
  await db.query("update employee_password_activations set expires_at=clock_timestamp()-interval '1 second' where profile_id=$1", [driver]);
  assert.equal((await redeem(expired.code)).status, 400);
  const earlier = await (await issue(driver)).json();
  const response = await issue(driver);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const issued = await response.json();
  assert.ok(Date.parse(issued.expiresAt) - Date.now() > 23 * 60 * 60 * 1000);
  assert.equal(await scalar('select code_hash value from employee_password_activations where profile_id=$1', [driver]), crypto.hashActivationCode(domain.activationCodeKey(issued.code)));
  assert.equal((await redeem(earlier.code)).status, 400);
  assert.equal((await redeem(issued.code, 'LX0004')).status, 400);
  assert.equal((await redeem(issued.code, 'LX0001', '123456')).status, 400);
  assert.equal((await redeem(issued.code, 'LX0001', 'Not strong enough')).status, 400);

  const results = await Promise.all([redeem(issued.code), redeem(issued.code)]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
  assert.equal(writes, 1);
  assert.equal(await scalar('select encrypted_password=extensions.crypt($2,encrypted_password) value from auth.users where id=$1', [driver, password]), true);
  const reset = await (await issue(driver)).json();
  assert.equal((await redeem(reset.code, 'LX0001', 'A different password')).status, 200);
  assert.equal((await redeem(reset.code)).status, 400);
  const adminCode = await (await issue(admin)).json();
  assert.equal((await redeem(adminCode.code, 'ADMIN_A')).status, 200);
  await db.query('update auth.users set last_sign_in_at=clock_timestamp() where id=$1', [admin]);
  for (const id of [legacy, other]) {
    await db.query('insert into auth.sessions values($1)', [id]);
    await db.query('insert into auth.refresh_tokens values($1)', [id]);
  }
  await db.exec(cutover);
  assert.equal(await scalar('select encrypted_password is null value from auth.users where id=$1', [legacy]), true);
  assert.equal(await scalar('select count(*)::int value from auth.sessions where user_id=$1', [legacy]), 0);
  assert.equal(await scalar('select count(*)::int value from auth.refresh_tokens where user_id=$1', [legacy]), 0);
  assert.equal(await scalar('select count(*)::int value from auth.sessions where user_id=$1', [other]), 1);
  assert.equal(await scalar("select encrypted_password=extensions.crypt('Some other password',encrypted_password) value from auth.users where id=$1", [other]), true);
  await db.exec(cutover);
  console.log('PASS password activation: roles, disabled profile, expiry, reissue, wrong MSNV, weak password, concurrent redemption, reset, and guarded shared-password cutover');
}

main().then(checkOverview).catch(error => { console.error(error); process.exitCode = 1; }).finally(() => db.close());
