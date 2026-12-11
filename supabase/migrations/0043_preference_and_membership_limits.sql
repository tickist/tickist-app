-- Further data limits.
-- 1. Browser roles write only the settings columns of notification
--    preferences; the digest runner alone records last_sent_at.
-- 2. Timestamps read by shared jobs reject infinity, and the preference
--    timezone has a length limit.
-- 3. Connected-app (OAuth client) tokens cannot remove project memberships.

revoke insert, update on public.notification_preferences from authenticated;
grant insert (
  user_id,
  notification_key,
  channel,
  enabled,
  schedule_type,
  day_of_week,
  time_of_day,
  timezone,
  config
) on public.notification_preferences to authenticated;
grant update (
  user_id,
  notification_key,
  channel,
  enabled,
  schedule_type,
  day_of_week,
  time_of_day,
  timezone,
  config
) on public.notification_preferences to authenticated;

alter table public.notification_preferences
drop constraint if exists notification_preferences_last_sent_at_finite;
alter table public.notification_preferences
add constraint notification_preferences_last_sent_at_finite
check (last_sent_at is null or isfinite(last_sent_at)) not valid;

alter table public.notification_preferences
drop constraint if exists notification_preferences_timezone_length;
alter table public.notification_preferences
add constraint notification_preferences_timezone_length
check (char_length(timezone) <= 64) not valid;

alter table public.tasks
drop constraint if exists tasks_when_complete_finite;
alter table public.tasks
add constraint tasks_when_complete_finite
check (when_complete is null or isfinite(when_complete)) not valid;

alter table public.tasks
drop constraint if exists tasks_creation_date_finite;
alter table public.tasks
add constraint tasks_creation_date_finite
check (creation_date is null or isfinite(creation_date)) not valid;

alter table public.tasks
drop constraint if exists tasks_modification_date_finite;
alter table public.tasks
add constraint tasks_modification_date_finite
check (modification_date is null or isfinite(modification_date)) not valid;

drop policy if exists project_members_delete_owner on public.project_members;
create policy project_members_delete_owner
  on public.project_members
  for delete
  to authenticated
  using (
    (
      public.is_project_owner(project_id)
      or (user_id = auth.uid() and status = 'accepted')
    )
    and coalesce(auth.jwt() ->> 'client_id', '') = ''
  );
