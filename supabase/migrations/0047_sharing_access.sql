-- Sharing access follows current membership.
-- 1. An invitee who answers an invitation changes only its status and answer
--    times; the accepted invitation closes the record the owner created.
-- 2. Steps, tags and assignees of a task in a project need current access to
--    that project, as task updates already do (0033); owning the task is not
--    enough after leaving or being removed from the project.
-- 3. A task tag must belong to the caller, the task owner, or someone with
--    access to the task's project, and an assignee must be the task owner or
--    have access to the project. A rejected assignee fails the policy before
--    the foreign key, so the error does not reveal whether an account exists.

create or replace function public.authorize_project_member_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_owns_project boolean;
begin
  if actor is null then
    return new;
  end if;

  if coalesce(auth.jwt() ->> 'client_id', '') <> '' then
    raise exception 'Not available to connected apps'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if new.user_id = actor then
      raise exception 'A project owner cannot add themselves as a member'
        using errcode = '42501';
    end if;
    -- Direct sharing is limited to existing collaborators; everyone else is
    -- invited by email through the project-invite function. The same error for
    -- unknown and unrelated user ids keeps account existence private.
    if not public.is_existing_collaborator(new.user_id) then
      raise exception 'Invite this person by email'
        using errcode = '42501';
    end if;
    new.status := 'accepted';
    new.accepted_at := coalesce(new.accepted_at, now());
    return new;
  end if;

  if new.project_id is distinct from old.project_id
     or new.user_id is distinct from old.user_id then
    raise exception 'A membership cannot be moved to another project or user'
      using errcode = '42501';
  end if;

  select exists (
    select 1 from public.projects
    where id = old.project_id and owner_id = actor
  ) into actor_owns_project;

  if new.status = 'accepted'
     and old.status is distinct from 'accepted'
     and new.user_id <> actor then
    raise exception 'Only the invited person can accept an invitation'
      using errcode = '42501';
  end if;

  if not actor_owns_project then
    -- The invitee answers an invitation; everything else about it stays as
    -- the owner's invitation set it (the label, and the record it closes).
    if new.role is distinct from old.role
       or new.invited_via is distinct from old.invited_via
       or new.invited_email is distinct from old.invited_email
       or new.invited_by is distinct from old.invited_by
       or new.invited_project_name is distinct from old.invited_project_name
       or new.invited_at is distinct from old.invited_at
       or new.invitation_id is distinct from old.invitation_id then
      raise exception 'Only the project owner can change membership details'
        using errcode = '42501';
    end if;
    if new.status is distinct from old.status
       and not (old.status = 'pending' and new.status in ('accepted', 'declined')) then
      raise exception 'Invalid membership status change'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.authorize_project_member_change()
from public, anon, authenticated;

create or replace function public.complete_accepted_invitation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'accepted'
     and old.status is distinct from 'accepted'
     and old.invited_email is not null then
    delete from public.project_invitations
    where project_id = new.project_id
      and invited_email = lower(old.invited_email);
  end if;

  return new;
end;
$$;

revoke all on function public.complete_accepted_invitation()
from public, anon, authenticated;

-- True when the given account owns the project or is an accepted member.
-- Only the predicates below call it.
create or replace function public.account_has_project_access(
  p_project_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.projects p
    where p.id = p_project_id and p.owner_id = p_user_id
  ) or exists (
    select 1 from public.project_members m
    where m.project_id = p_project_id
      and m.user_id = p_user_id
      and m.status = 'accepted'
  );
$$;

revoke all on function public.account_has_project_access(uuid, uuid)
from public, anon, authenticated;

-- The caller may change the task's links, and the tag belongs to the caller,
-- the task owner, or someone with access to the task's project. Tags are
-- owner-only under RLS, so the check runs as definer.
create or replace function public.can_link_task_tag(p_task_id uuid, p_tag_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tasks t
    join public.tags g on g.id = p_tag_id
    where t.id = p_task_id
      and (
        (t.project_id is null and t.owner_id = auth.uid())
        or (t.project_id is not null and public.can_access_project(t.project_id))
      )
      and (
        g.owner_id = auth.uid()
        or g.owner_id = t.owner_id
        or (
          t.project_id is not null
          and public.account_has_project_access(t.project_id, g.owner_id)
        )
      )
  );
$$;

revoke all on function public.can_link_task_tag(uuid, uuid)
from public, anon, authenticated;
grant execute on function public.can_link_task_tag(uuid, uuid) to authenticated;

-- The caller may change the task's assignees, and the assignee is the task
-- owner or has access to the task's project.
create or replace function public.can_assign_task_user(p_task_id uuid, p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tasks t
    where t.id = p_task_id
      and (
        (t.project_id is null and t.owner_id = auth.uid())
        or (t.project_id is not null and public.can_access_project(t.project_id))
      )
      and (
        p_user_id = t.owner_id
        or (
          t.project_id is not null
          and public.account_has_project_access(t.project_id, p_user_id)
        )
      )
  );
$$;

revoke all on function public.can_assign_task_user(uuid, uuid)
from public, anon, authenticated;
grant execute on function public.can_assign_task_user(uuid, uuid) to authenticated;

drop policy if exists task_steps_mutate_collaborator on public.task_steps;
create policy task_steps_mutate_collaborator
  on public.task_steps
  for all
  to authenticated
  using (exists (
      select 1
      from public.tasks t
      where t.id = task_steps.task_id
        and (
          (t.project_id is null and t.owner_id = auth.uid())
          or (t.project_id is not null and public.can_access_project(t.project_id))
        )
    ))
  with check (exists (
      select 1
      from public.tasks t
      where t.id = task_steps.task_id
        and (
          (t.project_id is null and t.owner_id = auth.uid())
          or (t.project_id is not null and public.can_access_project(t.project_id))
        )
    ));

drop policy if exists task_tags_mutate_collaborator on public.task_tags;
create policy task_tags_mutate_collaborator
  on public.task_tags
  for all
  to authenticated
  using (exists (
      select 1
      from public.tasks t
      where t.id = task_tags.task_id
        and (
          (t.project_id is null and t.owner_id = auth.uid())
          or (t.project_id is not null and public.can_access_project(t.project_id))
        )
    ))
  with check (public.can_link_task_tag(task_tags.task_id, task_tags.tag_id));

drop policy if exists task_assignees_mutate_collaborator on public.task_assignees;
create policy task_assignees_mutate_collaborator
  on public.task_assignees
  for all
  to authenticated
  using (exists (
      select 1
      from public.tasks t
      where t.id = task_assignees.task_id
        and (
          (t.project_id is null and t.owner_id = auth.uid())
          or (t.project_id is not null and public.can_access_project(t.project_id))
        )
    ))
  with check (public.can_assign_task_user(task_assignees.task_id, task_assignees.user_id));
