-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0043: notification preference columns and finite values,
-- finite task timestamps, and connected apps removing project memberships.
begin;
create function pg_temp.check_limits(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Limit assertion failed: %', label; end if; end; $$;
create function pg_temp.act_as(user_id uuid, extra jsonb default '{}'::jsonb) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', user_id::text, true);
  perform set_config('request.jwt.claims', (jsonb_build_object('sub', user_id, 'role', 'authenticated') || extra)::text, true);
end; $$;
grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
 ('b0000000-0000-4000-8000-000000000001','limits-owner@example.invalid',now(),'{}','{}'),
 ('b0000000-0000-4000-8000-000000000002','limits-member@example.invalid',now(),'{}','{}');
insert into public.projects(id,owner_id,name,is_inbox) values
 ('b0100000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000001','Limits shared project',false);
insert into public.tasks(id,owner_id,project_id,name) values
 ('b0200000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000001','b0100000-0000-4000-8000-000000000001','Limits task');
insert into public.project_members(project_id,user_id,status) values
 ('b0100000-0000-4000-8000-000000000001','b0000000-0000-4000-8000-000000000002','accepted');

set local role authenticated;
select pg_temp.act_as('b0000000-0000-4000-8000-000000000001');

-- The browser saves settings with an upsert; last_sent_at and id stay server-side.
insert into public.notification_preferences(user_id,notification_key,channel,enabled,schedule_type,time_of_day,timezone,config)
values ('b0000000-0000-4000-8000-000000000001','daily_summary','email',true,'daily','08:00','Europe/Warsaw','{}')
on conflict (user_id,notification_key,channel) do update set enabled=excluded.enabled, timezone=excluded.timezone;
insert into public.notification_preferences(user_id,notification_key,channel,enabled,schedule_type,time_of_day,timezone,config)
values ('b0000000-0000-4000-8000-000000000001','daily_summary','email',false,'daily','08:00','UTC','{}')
on conflict (user_id,notification_key,channel) do update set enabled=excluded.enabled, timezone=excluded.timezone;
select pg_temp.check_limits((select not enabled and timezone='UTC' from public.notification_preferences
  where user_id='b0000000-0000-4000-8000-000000000001'), 'settings upsert still works');
do $$ begin
 begin
  update public.notification_preferences set last_sent_at='infinity'
  where user_id='b0000000-0000-4000-8000-000000000001';
  raise exception 'Browser role changed last_sent_at';
 exception when insufficient_privilege then null;
 end;
 begin
  update public.notification_preferences set id='00000000-0000-0000-0000-000000000000'
  where user_id='b0000000-0000-4000-8000-000000000001';
  raise exception 'Browser role changed the preference id';
 exception when insufficient_privilege then null;
 end;
 begin
  insert into public.notification_preferences(user_id,notification_key,channel,enabled,schedule_type,last_sent_at)
  values ('b0000000-0000-4000-8000-000000000001','weekly_summary','email',true,'weekly','2026-01-01');
  raise exception 'Browser role inserted last_sent_at';
 exception when insufficient_privilege then null;
 end;
 begin
  update public.notification_preferences set timezone=repeat('z', 65)
  where user_id='b0000000-0000-4000-8000-000000000001';
  raise exception 'Oversized timezone accepted';
 exception when check_violation then null;
 end;
 begin
  update public.tasks set when_complete='infinity' where id='b0200000-0000-4000-8000-000000000001';
  raise exception 'Infinite completion time accepted';
 exception when check_violation then null;
 end;
 begin
  insert into public.tasks(owner_id,project_id,name,creation_date)
  values ('b0000000-0000-4000-8000-000000000001','b0100000-0000-4000-8000-000000000001','Infinite task','-infinity');
  raise exception 'Infinite creation time accepted';
 exception when check_violation then null;
 end;
end $$;

reset role;
do $$ begin
 begin
  update public.notification_preferences set last_sent_at='infinity'
  where user_id='b0000000-0000-4000-8000-000000000001';
  raise exception 'Infinite last_sent_at accepted';
 exception when check_violation then null;
 end;
end $$;
set local role authenticated;

-- Connected apps cannot remove memberships, for the owner or the member.
select pg_temp.act_as('b0000000-0000-4000-8000-000000000001', '{"client_id":"mcp-client"}');
delete from public.project_members where project_id='b0100000-0000-4000-8000-000000000001';
select pg_temp.act_as('b0000000-0000-4000-8000-000000000002', '{"client_id":"mcp-client"}');
delete from public.project_members where project_id='b0100000-0000-4000-8000-000000000001';
select pg_temp.act_as('b0000000-0000-4000-8000-000000000001');
select pg_temp.check_limits(exists (select 1 from public.project_members
  where project_id='b0100000-0000-4000-8000-000000000001' and user_id='b0000000-0000-4000-8000-000000000002'),
  'connected app cannot remove a membership');
delete from public.project_members where project_id='b0100000-0000-4000-8000-000000000001'
  and user_id='b0000000-0000-4000-8000-000000000002';
select pg_temp.check_limits(not exists (select 1 from public.project_members
  where project_id='b0100000-0000-4000-8000-000000000001'),
  'owner session still removes a member');

rollback;
