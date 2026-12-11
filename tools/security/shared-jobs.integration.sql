-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0046: project parent cycles, the paged task resume job,
-- per-recipient fairness of the email outbox claim, and avatar object names.
begin;
set local statement_timeout = '20s';
create function pg_temp.check_job(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Shared job assertion failed: %', label; end if; end; $$;
create function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
end; $$;
grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
 ('b3000000-0000-4000-8000-000000000001','jobs-owner@example.invalid',now(),'{}','{}'),
 ('b3000000-0000-4000-8000-000000000002','o''brien!jobs@example.invalid',now(),'{}','{}');
insert into public.projects(id,owner_id,name,is_inbox) values
 ('b3100000-0000-4000-8000-000000000001','b3000000-0000-4000-8000-000000000001','Root',false),
 ('b3100000-0000-4000-8000-000000000003','b3000000-0000-4000-8000-000000000002','Odd address project',false);
insert into public.projects(id,owner_id,name,is_inbox,ancestor_id) values
 ('b3100000-0000-4000-8000-000000000002','b3000000-0000-4000-8000-000000000001','Child',false,'b3100000-0000-4000-8000-000000000001');

-- A parent cycle is rejected, through the browser role too.
set local role authenticated;
select pg_temp.act_as('b3000000-0000-4000-8000-000000000001');
do $$ begin
 begin
  update public.projects set ancestor_id='b3100000-0000-4000-8000-000000000002'
  where id='b3100000-0000-4000-8000-000000000001';
  raise exception 'Parent cycle accepted';
 exception when invalid_parameter_value then null;
 end;
 begin
  update public.projects set ancestor_id=id where id='b3100000-0000-4000-8000-000000000002';
  raise exception 'Self parent accepted';
 exception when invalid_parameter_value then null;
 end;
end $$;
reset role;

-- A cycle that already exists does not trap the descendant walk.
alter table public.projects disable trigger assign_project_workspace_before_write;
update public.projects set ancestor_id='b3100000-0000-4000-8000-000000000002'
where id='b3100000-0000-4000-8000-000000000001';
alter table public.projects enable trigger assign_project_workspace_before_write;
insert into public.workspaces(id,owner_id,name,kind)
values ('b3500000-0000-4000-8000-000000000001','b3000000-0000-4000-8000-000000000001','Other',null);
alter table public.projects disable trigger assign_project_workspace_before_write;
update public.projects set workspace_id='b3500000-0000-4000-8000-000000000001'
where id='b3100000-0000-4000-8000-000000000001';
alter table public.projects enable trigger assign_project_workspace_before_write;
select pg_temp.check_job((select workspace_id='b3500000-0000-4000-8000-000000000001' from public.projects
  where id='b3100000-0000-4000-8000-000000000002'), 'descendant walk finishes on an existing cycle');

-- An address the outbox rejects does not stop other owners' tasks from resuming.
insert into public.tasks(id,owner_id,project_id,name,is_active,suspend_until) values
 ('b3200000-0000-4000-8000-000000000001','b3000000-0000-4000-8000-000000000002','b3100000-0000-4000-8000-000000000003','Odd owner task',false,now()-interval '2 minutes'),
 ('b3200000-0000-4000-8000-000000000002','b3000000-0000-4000-8000-000000000001','b3100000-0000-4000-8000-000000000002','Normal task',false,now()-interval '1 minute');
select pg_temp.check_job(public.resume_due_tasks() >= 2, 'resume job resumes every due task');
select pg_temp.check_job((select bool_and(is_active) from public.tasks
  where id in ('b3200000-0000-4000-8000-000000000001','b3200000-0000-4000-8000-000000000002')),
  'both owners'' tasks are active');

-- One recipient's backlog does not fill a claim.
update public.email_outbox set status='sent' where status='queued';
insert into public.email_outbox(to_email,subject,text,dedupe_key,created_at)
select 'flood@example.invalid','Flood','Flood','jobs-flood-'||n, now()-interval '1 hour'+make_interval(secs => n)
from generate_series(1, 10) n;
insert into public.email_outbox(to_email,subject,text,dedupe_key,created_at)
values ('quiet@example.invalid','Quiet','Quiet','jobs-quiet',now());
create temp table claimed_mail as select * from public.claim_email_outbox(5);
select pg_temp.check_job((select count(*) <= 2 from claimed_mail where to_email='flood@example.invalid'),
  'claim takes at most two rows per recipient');
select pg_temp.check_job(exists (select 1 from claimed_mail where to_email='quiet@example.invalid'),
  'another recipient is served in the same claim');

-- Avatar uploads accept only the name the app writes. Hosted Storage grants
-- the browser role table access; RLS decides, as here.
grant select, insert on storage.objects to authenticated;
set local role authenticated;
select pg_temp.act_as('b3000000-0000-4000-8000-000000000001');
insert into storage.objects(bucket_id,name,owner_id)
values ('avatars','b3000000-0000-4000-8000-000000000001/avatar','b3000000-0000-4000-8000-000000000001');
do $$ begin
 begin
  insert into storage.objects(bucket_id,name,owner_id)
  values ('avatars','b3000000-0000-4000-8000-000000000001/a/b/c?d','b3000000-0000-4000-8000-000000000001');
  raise exception 'Arbitrary avatar name accepted';
 exception when insufficient_privilege then null;
 end;
end $$;

rollback;
