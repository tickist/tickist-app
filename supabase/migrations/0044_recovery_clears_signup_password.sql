-- A password-recovery link that confirms an unconfirmed account proves only
-- that the mailbox owner holds the address, not that they chose the password
-- stored at sign-up. Supabase Auth clears recovery_token when such a link is
-- used, before it confirms the address in the same transaction; the stored
-- password is cleared at that point, so the recovery session sets a new one.

create or replace function public.clear_password_on_recovery_confirmation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.email_confirmed_at is null
     and new.email_confirmed_at is null
     and coalesce(old.recovery_token, '') <> ''
     and coalesce(new.recovery_token, '') = '' then
    -- An empty hash never matches, like reset_repeat_signup_password (0036).
    new.encrypted_password := '';
  end if;

  return new;
end;
$$;

revoke all on function public.clear_password_on_recovery_confirmation()
from public, anon, authenticated;

drop trigger if exists clear_password_on_recovery_confirmation on auth.users;
create trigger clear_password_on_recovery_confirmation
before update of recovery_token on auth.users
for each row
execute function public.clear_password_on_recovery_confirmation();
