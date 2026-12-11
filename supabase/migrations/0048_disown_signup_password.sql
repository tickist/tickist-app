-- A sign-up confirmation link proves only that the mailbox owner holds the
-- address, not that they chose the password stored at sign-up: someone else
-- may have signed up with their address. When the person who opened the link
-- says they did not create the account, the browser calls this function to
-- remove that password and sign out every other session; they then set their
-- own password (Supabase Auth asks for no current password when none is set).
--
-- Only a session opened from an email link (`amr` method `otp`) within 30
-- minutes of the confirmation may call it, never a password sign-in and never
-- a connected app, so it cannot be used to skip the current-password check.

create or replace function public.disown_signup_password()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_claims jsonb := auth.jwt();
  v_session_id text := coalesce(v_claims ->> 'session_id', '');
begin
  if v_user_id is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  if coalesce(v_claims ->> 'client_id', '') <> '' then
    raise exception 'Not available to connected apps' using errcode = '42501';
  end if;

  if not coalesce(v_claims -> 'amr' @> '[{"method": "otp"}]'::jsonb, false) then
    raise exception 'Open the confirmation link again' using errcode = '42501';
  end if;

  if not exists (
    select 1
    from auth.users u
    where u.id = v_user_id
      and u.email_confirmed_at > now() - interval '30 minutes'
  ) then
    raise exception 'The confirmation is too old' using errcode = '42501';
  end if;

  -- An empty hash never matches, like reset_repeat_signup_password (0036).
  update auth.users
  set encrypted_password = ''
  where id = v_user_id;

  -- Refresh tokens are removed with their sessions.
  delete from auth.sessions s
  where s.user_id = v_user_id
    and s.id::text <> v_session_id;
end;
$$;

revoke all on function public.disown_signup_password() from public, anon;
grant execute on function public.disown_signup_password() to authenticated;
