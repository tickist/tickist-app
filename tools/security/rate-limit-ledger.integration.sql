-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0045: the server-only rate ledger, task-resume and reminder
-- email caps that deleting or rewriting rows cannot reset, and reminder caps
-- when a reminder becomes scheduled again.
begin;
create function pg_temp.check_rate(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Rate assertion failed: %', label; end if; end; $$;
create function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
end; $$;
grant execute on all functions in schema pg_temp to authenticated;

select pg_temp.check_rate(not has_table_privilege('authenticated', 'public.rate_limit_events', 'select')
  and not has_table_privilege('authenticated', 'public.rate_limit_events', 'delete')
  and not has_table_privilege('anon', 'public.rate_limit_events', 'select'),
  'browser roles cannot read or change the ledger');
select pg_temp.check_rate(not has_function_privilege('authenticated',
  'public.consume_rate_limit(text, uuid, text, integer, integer, interval)', 'execute'),
  'browser roles cannot record rate events');

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
 ('b2000000-0000-4000-8000-000000000001','rate-owner@example.invalid',now(),'{}','{}'),
 ('b2000000-0000-4000-8000-000000000002','rate-other@example.invalid',now(),'{}','{}');
insert into public.projects(id,owner_id,name,is_inbox) values
 ('b2100000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','Rate project',false),
 ('b2100000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000002','Other project',false);

-- consume_rate_limit counts per account and per subject.
select pg_temp.check_rate(
  public.consume_rate_limit('fixture', 'b2000000-0000-4000-8000-000000000001', 'a', 2, 1, interval '1 hour')
  and public.consume_rate_limit('fixture', 'b2000000-0000-4000-8000-000000000001', 'b', 2, 1, interval '1 hour'),
  'events within the limits are recorded');
select pg_temp.check_rate(
  not public.consume_rate_limit('fixture', 'b2000000-0000-4000-8000-000000000001', 'c', 2, 1, interval '1 hour'),
  'account limit refuses the next event');
select pg_temp.check_rate(
  not public.consume_rate_limit('fixture', 'b2000000-0000-4000-8000-000000000002', 'a', null, 1, interval '1 hour')
  = false,
  'another account has its own count');
select pg_temp.check_rate(
  not public.consume_rate_limit('fixture', 'b2000000-0000-4000-8000-000000000002', 'a', null, 1, interval '1 hour'),
  'subject limit refuses a repeat');

-- Deleting task-resume notifications does not reset the daily cap of 20.
insert into public.tasks(id,owner_id,project_id,name,is_active)
select ('b2200000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  'b2000000-0000-4000-8000-000000000001','b2100000-0000-4000-8000-000000000001','Resume '||n,false
from generate_series(1, 21) n;
update public.tasks set is_active=true
where id in (select ('b2200000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid from generate_series(1, 20) n);
select pg_temp.check_rate((select count(*) = 20 from public.notifications
  where recipient_id='b2000000-0000-4000-8000-000000000001' and type='task-resumed'),
  'first 20 resumes notify');
delete from public.notifications where recipient_id='b2000000-0000-4000-8000-000000000001';
update public.tasks set is_active=true where id='b2200000-0000-4000-8000-000000000021';
select pg_temp.check_rate(not exists (select 1 from public.notifications
  where recipient_id='b2000000-0000-4000-8000-000000000001' and type='task-resumed'),
  'deleted notifications do not reset the resume cap');

-- Reminder email cap reads the ledger, not the owner's reminder rows.
insert into public.rate_limit_events(kind,actor_id,subject)
select 'task-reminder-email','b2000000-0000-4000-8000-000000000001',null from generate_series(1, 50);
insert into public.tasks(id,owner_id,project_id,name) values
 ('b2300000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001','b2100000-0000-4000-8000-000000000001','Reminder owner task'),
 ('b2300000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000002','b2100000-0000-4000-8000-000000000002','Reminder other task');
insert into public.task_reminders(id,task_id,owner_id,remind_at,status) values
 ('b2400000-0000-4000-8000-000000000001','b2300000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001',now()-interval '1 minute','scheduled'),
 ('b2400000-0000-4000-8000-000000000002','b2300000-0000-4000-8000-000000000002','b2000000-0000-4000-8000-000000000002',now()-interval '1 minute','scheduled');
create temp table claimed_reminders as select * from public.claim_due_task_reminders(100);
select pg_temp.check_rate(not exists (select 1 from claimed_reminders where owner_id='b2000000-0000-4000-8000-000000000001'),
  'saturated owner is skipped');
select pg_temp.check_rate(exists (select 1 from claimed_reminders where id='b2400000-0000-4000-8000-000000000002'),
  'other owner is served');
select pg_temp.check_rate((select count(*) = 1 from public.rate_limit_events
  where kind='task-reminder-email' and actor_id='b2000000-0000-4000-8000-000000000002'),
  'claim records the email in the ledger');

-- Reminder caps also apply when cancelled reminders are scheduled again.
set local role authenticated;
select pg_temp.act_as('b2000000-0000-4000-8000-000000000001');
insert into public.task_reminders(task_id,owner_id,remind_at,status)
select 'b2300000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000001',
  now()+make_interval(days => n),'cancelled'
from generate_series(1, 21) n;
do $$ begin
 begin
  update public.task_reminders set status='scheduled'
  where task_id='b2300000-0000-4000-8000-000000000001' and status='cancelled';
  raise exception 'Reminder cap bypassed through an update';
 exception when program_limit_exceeded then null;
 end;
end $$;

rollback;
