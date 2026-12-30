-- Shared jobs that one account cannot stop or starve.
-- 1. A project parent cannot form a cycle, and the descendant walk stops on
--    any cycle that already exists.
-- 2. The task resume job works in ordered pages with a per-owner limit, and a
--    failing task is skipped instead of rolling back the job for everyone.
-- 3. The email outbox claim serves at most two rows per recipient per claim,
--    so one recipient's backlog does not hold up everyone else's email.
-- 4. Avatar uploads accept only the object name the app writes.

create or replace function public.assign_project_workspace()
returns trigger language plpgsql security definer set search_path = public as $$
declare parent_workspace uuid;
begin
  if new.is_inbox then
    new.workspace_id := null;
    new.ancestor_id := null;
  elsif new.ancestor_id is not null then
    -- The walk up from the new parent is bounded, so an existing cycle
    -- elsewhere cannot keep it running.
    if new.ancestor_id = new.id or exists (
      with recursive chain(id, depth) as (
        select p.ancestor_id, 1
        from public.projects p
        where p.id = new.ancestor_id
          and p.ancestor_id is not null
        union all
        select p.ancestor_id, c.depth + 1
        from public.projects p
        join chain c on p.id = c.id
        where p.ancestor_id is not null
          and c.depth < 64
      )
      select 1 from chain where chain.id = new.id
    ) then
      raise exception 'A project cannot be its own ancestor'
        using errcode = '22023';
    end if;

    select workspace_id into parent_workspace from public.projects
      where id = new.ancestor_id and owner_id = new.owner_id and not is_inbox;
    if parent_workspace is null then
      raise exception 'Parent project must belong to the same owner';
    end if;
    new.workspace_id := parent_workspace;
  elsif new.workspace_id is null then
    perform public.create_default_workspaces(new.owner_id);
    select id into new.workspace_id from public.workspaces
      where owner_id = new.owner_id and kind = 'private';
  end if;
  return new;
end;
$$;

create or replace function public.move_project_descendants()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.workspace_id is distinct from old.workspace_id then
    -- union (not union all) drops rows already seen, so a cycle ends the walk.
    with recursive descendants as (
      select id from public.projects where ancestor_id = new.id
      union
      select p.id from public.projects p join descendants d on p.ancestor_id = d.id
    )
    update public.projects set workspace_id = new.workspace_id
      where id in (select id from descendants) and workspace_id is distinct from new.workspace_id;
  end if;
  return null;
end;
$$;

create or replace function public.resume_due_tasks()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  due_task record;
  resumed_count integer := 0;
begin
  for due_task in
    select ranked.id
    from (
      select
        t.id,
        t.suspend_until,
        row_number() over (
          partition by t.owner_id
          order by t.suspend_until asc, t.id asc
        ) as owner_rank
      from public.tasks t
      where t.is_active = false
        and t.is_done = false
        and t.suspend_until is not null
        and t.suspend_until <= now()
    ) ranked
    where ranked.owner_rank <= 100
    order by ranked.suspend_until asc, ranked.id asc
    limit 2000
  loop
    begin
      update public.tasks
      set
        is_active = true,
        suspend_until = null
      where id = due_task.id
        and is_active = false
        and is_done = false;

      if found then
        resumed_count := resumed_count + 1;
      end if;
    exception when others then
      raise warning 'resume_due_tasks skipped task %: %', due_task.id, sqlerrm;
    end;
  end loop;

  return resumed_count;
end;
$$;

revoke all on function public.resume_due_tasks()
from public, anon, authenticated;

create or replace function public.claim_email_outbox(
  p_limit integer default 25
)
returns setof public.email_outbox
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 50));
begin
  return query
  with fair_queued as (
    select ranked.id
    from (
      select
        e.id,
        row_number() over (
          partition by coalesce(e.owner_id::text, lower(e.to_email))
          order by e.created_at asc
        ) as recipient_rank
      from public.email_outbox e
      where e.status = 'queued'
        and (e.retry_at is null or e.retry_at <= now())
    ) ranked
    where ranked.recipient_rank <= 2
  ),
  candidates as (
    select e.id
    from public.email_outbox e
    where e.id in (select id from fair_queued)
    order by e.created_at asc
    for update skip locked
    limit v_limit
  )
  update public.email_outbox e
  set
    status = 'sending',
    last_error = null
  from candidates c
  where e.id = c.id
  returning e.*;
end;
$$;

revoke all on function public.claim_email_outbox(integer)
from public, anon, authenticated;
grant execute on function public.claim_email_outbox(integer)
to service_role;

drop policy if exists avatars_insert_own on storage.objects;
create policy avatars_insert_own
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and name = auth.uid()::text || '/avatar'
  );

drop policy if exists avatars_update_own on storage.objects;
create policy avatars_update_own
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and name = auth.uid()::text || '/avatar'
  );
