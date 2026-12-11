-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0047: invitees answer invitations without rewriting them,
-- task steps, tags and assignees need current project access, linked tags
-- belong to people with access, and assignee errors do not reveal accounts.
begin;
create function pg_temp.check_share(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Sharing assertion failed: %', label; end if; end; $$;
create function pg_temp.act_as(user_id uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', user_id::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
end; $$;
grant execute on all functions in schema pg_temp to authenticated;

insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data) values
 ('b4000000-0000-4000-8000-000000000001','share-owner@example.invalid',now(),'{}','{}'),
 ('b4000000-0000-4000-8000-000000000002','share-member@example.invalid',now(),'{}','{}'),
 ('b4000000-0000-4000-8000-000000000003','share-removed@example.invalid',now(),'{}','{}'),
 ('b4000000-0000-4000-8000-000000000004','share-invitee@example.invalid',now(),'{}','{}'),
 ('b4000000-0000-4000-8000-000000000005','share-stranger@example.invalid',now(),'{}','{}');
insert into public.projects(id,owner_id,name,is_inbox) values
 ('b4100000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000001','Shared',false);
insert into public.project_members(project_id,user_id,status) values
 ('b4100000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000002','accepted');
insert into public.project_members(project_id,user_id,status,invited_email,invited_by,invited_at) values
 ('b4100000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000004','pending','share-invitee@example.invalid','b4000000-0000-4000-8000-000000000001',now());
insert into public.project_invitations(project_id,invited_email,invited_by) values
 ('b4100000-0000-4000-8000-000000000001','share-invitee@example.invalid','b4000000-0000-4000-8000-000000000001'),
 ('b4100000-0000-4000-8000-000000000001','someone-else@example.invalid','b4000000-0000-4000-8000-000000000001');
insert into public.tasks(id,owner_id,project_id,name) values
 ('b4200000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000001','b4100000-0000-4000-8000-000000000001','Owner task'),
 ('b4200000-0000-4000-8000-000000000002','b4000000-0000-4000-8000-000000000003','b4100000-0000-4000-8000-000000000001','Removed member task');
insert into public.tags(id,owner_id,name) values
 ('b4300000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000001','owner tag'),
 ('b4300000-0000-4000-8000-000000000005','b4000000-0000-4000-8000-000000000005','stranger private tag');

set local role authenticated;

-- An invitee cannot rewrite the invitation while accepting it.
select pg_temp.act_as('b4000000-0000-4000-8000-000000000004');
do $$ begin
 begin
  update public.project_members set status='accepted', accepted_at=now(), invited_email='someone-else@example.invalid'
  where project_id='b4100000-0000-4000-8000-000000000001' and user_id='b4000000-0000-4000-8000-000000000004';
  raise exception 'Invitee rewrote invited_email';
 exception when insufficient_privilege then null;
 end;
end $$;
update public.project_members set status='accepted', accepted_at=now()
where project_id='b4100000-0000-4000-8000-000000000001' and user_id='b4000000-0000-4000-8000-000000000004';
reset role;
select pg_temp.check_share((select array_agg(invited_email order by invited_email) = array['someone-else@example.invalid']
  from public.project_invitations where project_id='b4100000-0000-4000-8000-000000000001'),
  'accepting closes only the invitee''s own invitation record');
set local role authenticated;

-- A removed collaborator cannot change steps of the task they wrote there.
select pg_temp.act_as('b4000000-0000-4000-8000-000000000003');
do $$ begin
 begin
  insert into public.task_steps(task_id,content) values ('b4200000-0000-4000-8000-000000000002','Injected step');
  raise exception 'Removed collaborator added a step';
 exception when insufficient_privilege then null;
 end;
end $$;

-- A member still edits shared tasks, with tags and assignees from the project.
select pg_temp.act_as('b4000000-0000-4000-8000-000000000002');
insert into public.task_steps(task_id,content) values ('b4200000-0000-4000-8000-000000000001','Member step');
insert into public.task_tags(task_id,tag_id) values ('b4200000-0000-4000-8000-000000000001','b4300000-0000-4000-8000-000000000001');
insert into public.task_assignees(task_id,user_id) values ('b4200000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000002');
do $$ begin
 begin
  insert into public.task_tags(task_id,tag_id) values ('b4200000-0000-4000-8000-000000000001','b4300000-0000-4000-8000-000000000005');
  raise exception 'Unrelated user''s tag linked';
 exception when insufficient_privilege then null;
 end;
 begin
  insert into public.task_assignees(task_id,user_id) values ('b4200000-0000-4000-8000-000000000001','b4000000-0000-4000-8000-000000000005');
  raise exception 'Assignee without project access accepted';
 exception when insufficient_privilege then null;
 end;
 begin
  insert into public.task_assignees(task_id,user_id) values ('b4200000-0000-4000-8000-000000000001','b4ffffff-0000-4000-8000-000000000000');
  raise exception 'Unknown assignee accepted';
 exception when insufficient_privilege then null;
 end;
end $$;

rollback;
