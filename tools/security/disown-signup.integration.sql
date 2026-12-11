-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0048: only a fresh email-link session may remove the
-- password stored at sign-up, and doing so signs out every other session.
begin;
create function pg_temp.check_disown(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Disown assertion failed: %', label; end if; end; $$;
create function pg_temp.claims(user_id uuid, method text, extra jsonb default '{}') returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', user_id::text, true);
  perform set_config('request.jwt.claims', (jsonb_build_object(
    'sub', user_id, 'role', 'authenticated',
    'session_id', 'b5100000-0000-4000-8000-000000000001',
    'amr', jsonb_build_array(jsonb_build_object('method', method, 'timestamp', 1))) || extra)::text, true);
end; $$;
create function pg_temp.refused() returns boolean language plpgsql as $$
begin
  perform public.disown_signup_password();
  return false;
exception when insufficient_privilege then
  return true;
end; $$;
grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,encrypted_password) values
 ('b5000000-0000-4000-8000-000000000001','disown-fresh@example.invalid',now(),'{}','{}','squatter-hash'),
 ('b5000000-0000-4000-8000-000000000002','disown-old@example.invalid',now()-interval '2 hours','{}','{}','owner-hash');
insert into auth.sessions(id,user_id) values
 ('b5100000-0000-4000-8000-000000000001','b5000000-0000-4000-8000-000000000001'),
 ('b5100000-0000-4000-8000-000000000002','b5000000-0000-4000-8000-000000000001'),
 ('b5100000-0000-4000-8000-000000000003','b5000000-0000-4000-8000-000000000002');

set local role authenticated;

select pg_temp.claims('b5000000-0000-4000-8000-000000000001', 'password');
select pg_temp.check_disown(pg_temp.refused(), 'a password sign-in cannot remove the password');
select pg_temp.claims('b5000000-0000-4000-8000-000000000001', 'otp', '{"client_id":"mcp-client"}');
select pg_temp.check_disown(pg_temp.refused(), 'a connected app cannot remove the password');
select pg_temp.claims('b5000000-0000-4000-8000-000000000002', 'otp');
select pg_temp.check_disown(pg_temp.refused(), 'an old confirmation cannot remove the password');

reset role;
select pg_temp.check_disown((select encrypted_password='squatter-hash' from auth.users where id='b5000000-0000-4000-8000-000000000001'),
  'refused calls keep the password');
select pg_temp.check_disown((select encrypted_password='owner-hash' from auth.users where id='b5000000-0000-4000-8000-000000000002'),
  'an old account keeps its password');

set local role authenticated;
select pg_temp.claims('b5000000-0000-4000-8000-000000000001', 'otp');
select public.disown_signup_password();

reset role;
select pg_temp.check_disown((select encrypted_password='' from auth.users where id='b5000000-0000-4000-8000-000000000001'),
  'a fresh email-link session removes the sign-up password');
select pg_temp.check_disown((select array_agg(id::text order by id) from auth.sessions where user_id='b5000000-0000-4000-8000-000000000001')
  = array['b5100000-0000-4000-8000-000000000001'], 'other sessions are signed out, the current one stays');
select pg_temp.check_disown(exists(select 1 from auth.sessions where id='b5100000-0000-4000-8000-000000000003'),
  'other accounts keep their sessions');
select pg_temp.check_disown(not has_function_privilege('anon', 'public.disown_signup_password()', 'execute'),
  'anonymous callers cannot run it');

rollback;
