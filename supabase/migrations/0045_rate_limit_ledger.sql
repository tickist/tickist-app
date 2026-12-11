-- Rate limits that the limited account cannot reset.
-- Limits on emails and notifications were counted from rows the user can
-- delete or rewrite (notifications, task reminders, invitations). They now
-- count rows of rate_limit_events, which only server code writes.
-- 1. consume_rate_limit checks and records one event atomically per account.
-- 2. Task-resume emails, reminder emails, project invitations and task-event
--    notifications use it.
-- 3. The reminder caps also apply when a reminder becomes scheduled again.

create table if not exists public.rate_limit_events (
  id bigint generated always as identity primary key,
  kind text not null check (char_length(kind) <= 64),
  actor_id uuid not null references auth.users(id) on delete cascade,
  subject text check (subject is null or char_length(subject) <= 200),
  created_at timestamptz not null default now()
);

create index if not exists rate_limit_events_kind_actor_created_idx
  on public.rate_limit_events (kind, actor_id, created_at);
create index if not exists rate_limit_events_actor_idx
  on public.rate_limit_events (actor_id);

alter table public.rate_limit_events enable row level security;
revoke all on public.rate_limit_events from public, anon, authenticated;
grant select, insert, delete on public.rate_limit_events to service_role;

-- Returns false, and records nothing, when the account (actor) already has
-- p_actor_limit events of this kind in the window, or p_subject_limit events
-- for the same subject. Old events of the kind are pruned on the way.
create or replace function public.consume_rate_limit(
  p_kind text,
  p_actor_id uuid,
  p_subject text,
  p_actor_limit integer,
  p_subject_limit integer,
  p_window interval
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_kind is null or p_actor_id is null or p_window is null
     or p_window <= interval '0' then
    raise exception 'Invalid rate limit' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('rate_limit:' || p_kind || ':' || p_actor_id::text, 0)
  );

  delete from public.rate_limit_events e
  where e.kind = p_kind
    and e.actor_id = p_actor_id
    and e.created_at < now() - greatest(p_window, interval '7 days');

  if p_actor_limit is not null and (
    select count(*)
    from public.rate_limit_events e
    where e.kind = p_kind
      and e.actor_id = p_actor_id
      and e.created_at > now() - p_window
  ) >= p_actor_limit then
    return false;
  end if;

  if p_subject_limit is not null and (
    select count(*)
    from public.rate_limit_events e
    where e.kind = p_kind
      and e.actor_id = p_actor_id
      and e.subject is not distinct from p_subject
      and e.created_at > now() - p_window
  ) >= p_subject_limit then
    return false;
  end if;

  insert into public.rate_limit_events (kind, actor_id, subject)
  values (p_kind, p_actor_id, p_subject);

  return true;
end;
$$;

revoke all on function public.consume_rate_limit(text, uuid, text, integer, integer, interval)
from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, uuid, text, integer, integer, interval)
to service_role;

create or replace function public.notify_task_resumed()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  notification_id uuid := gen_random_uuid();
  recipient_email text;
  task_name text;
  dedupe text := format('task_resumed:%s:%s', new.id, current_date);
begin
  if old.is_active = false
    and new.is_active = true
    and new.is_done = false then
    if exists (select 1 from public.email_outbox where dedupe_key = dedupe) then
      return new;
    end if;

    -- Counted in a ledger the recipient cannot delete.
    if not public.consume_rate_limit(
      'task-resumed', new.owner_id, null, 20, null, interval '1 day'
    ) then
      return new;
    end if;

    task_name := coalesce(public.clean_display_text(new.name, 200), 'Task');

    insert into public.notifications (
      id,
      recipient_id,
      title,
      description,
      type,
      icon
    )
    values (
      notification_id,
      new.owner_id,
      'Task resumed',
      format('Task "%s" is active again.', task_name),
      'task-resumed',
      'play'
    );

    select lower(trim(u.email))
      into recipient_email
    from auth.users u
    where u.id = new.owner_id;

    if coalesce(recipient_email, '') <> '' then
      -- The email is best effort: an address Supabase Auth accepts but the
      -- outbox rejects must not stop the resume job for every account.
      begin
        perform public.enqueue_email(
          recipient_email,
          format(
            'Task resumed: %s',
            coalesce(public.clean_display_text(new.name, 120), 'Task')
          ),
          null,
          format('Your task "%s" is active again in Tickist.', task_name),
          'task_resumed',
          dedupe
        );
      exception when others then
        raise warning 'Task-resume email skipped for task %: %', new.id, sqlerrm;
      end;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.notify_task_resumed()
from public, anon, authenticated;

create or replace function public.claim_due_task_reminders(p_limit integer default 25)
returns setof public.task_reminders
language plpgsql
security definer
set search_path = public
as $$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 25), 100));
begin
  return query
  with recovered as (
    update public.task_reminders r
    set
      status = 'scheduled',
      last_error = coalesce(r.last_error, 'Recovered stale processing lock')
    where r.status = 'processing'
      and r.updated_at < now() - interval '15 minutes'
    returning r.id
  ),
  saturated_owners as (
    select e.actor_id as owner_id
    from public.rate_limit_events e
    where e.kind = 'task-reminder-email'
      and e.created_at > now() - interval '1 day'
    group by e.actor_id
    having count(*) >= 50
  ),
  fair_due as (
    select ranked.id
    from (
      select
        r.id,
        row_number() over (
          partition by r.owner_id
          order by r.remind_at asc, r.created_at asc
        ) as owner_rank
      from public.task_reminders r
      where r.status in ('scheduled', 'failed')
        and r.remind_at <= now()
        and r.owner_id not in (select owner_id from saturated_owners)
    ) ranked
    where ranked.owner_rank <= 5
  ),
  candidates as (
    select r.id
    from public.task_reminders r
    where r.id in (select id from fair_due)
    order by r.remind_at asc, r.created_at asc
    for update skip locked
    limit v_limit
  ),
  claimed as (
    update public.task_reminders r
    set
      status = 'processing',
      last_error = null
    from candidates c
    where r.id = c.id
    returning r.*
  ),
  -- Each claim counts towards the owner's daily cap in a ledger the owner
  -- cannot change, unlike the reminder rows themselves.
  counted as (
    insert into public.rate_limit_events (kind, actor_id, subject)
    select 'task-reminder-email', claimed.owner_id, claimed.id::text
    from claimed
  ),
  pruned as (
    delete from public.rate_limit_events e
    where e.kind = 'task-reminder-email'
      and e.created_at < now() - interval '7 days'
  )
  select * from claimed;
end;
$$;

revoke all on function public.claim_due_task_reminders(integer)
from public, anon, authenticated;
grant execute on function public.claim_due_task_reminders(integer)
to service_role;

create or replace function public.limit_task_reminders()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Server-side workers (no user) are not limited.
  if auth.uid() is null or new.status <> 'scheduled' then
    return new;
  end if;

  -- A row that is already scheduled was counted when it became scheduled.
  if tg_op = 'UPDATE' and old.status = 'scheduled' then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('task_reminders:' || new.owner_id::text, 0));

  if new.task_id is not null and (
    select count(*)
    from public.task_reminders r
    where r.task_id = new.task_id
      and r.status = 'scheduled'
  ) >= 20 then
    raise exception 'A task can have at most 20 scheduled reminders'
      using errcode = '54000';
  end if;

  if (
    select count(*)
    from public.task_reminders r
    where r.owner_id = new.owner_id
      and r.status = 'scheduled'
  ) >= 500 then
    raise exception 'An account can have at most 500 scheduled reminders'
      using errcode = '54000';
  end if;

  return new;
end;
$$;

revoke all on function public.limit_task_reminders()
from public, anon, authenticated;

drop trigger if exists limit_task_reminders on public.task_reminders;
create trigger limit_task_reminders
before insert or update of status on public.task_reminders
for each row
execute function public.limit_task_reminders();
