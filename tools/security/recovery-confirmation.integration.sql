-- LOCAL ONLY. Run after migrations with ON_ERROR_STOP. All fixtures roll back.
-- Covers migration 0044: a recovery link that confirms an unconfirmed account
-- clears the password stored at sign-up.
begin;
create function pg_temp.check_recovery(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Recovery assertion failed: %', label; end if; end; $$;

update public.legal_releases set is_current=false where is_current;
insert into public.legal_releases(version,locale,terms_text,privacy_text,published_at,is_current)
values ('recovery-v1','en','Fixture terms, not for publication','Fixture privacy, not for publication',now()-interval '1 day',true);
insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data,raw_app_meta_data,encrypted_password,recovery_token,created_at) values
 ('b1000000-0000-4000-8000-000000000001','recovery-unconfirmed@example.invalid',null,
  '{"legal_version":"recovery-v1","terms_accepted":true}','{}','squatter-hash','recovery-token-1',now()),
 ('b1000000-0000-4000-8000-000000000002','recovery-confirmed@example.invalid',now(),
  '{"legal_version":"recovery-v1","terms_accepted":true}','{}','owner-hash','recovery-token-2',now());

-- Supabase Auth: Recover() clears recovery_token, then Confirm() sets email_confirmed_at.
update auth.users set recovery_token='' where id in
 ('b1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000002');
update auth.users set confirmation_token='', email_confirmed_at=now()
where id='b1000000-0000-4000-8000-000000000001';

select pg_temp.check_recovery((select encrypted_password='' from auth.users where id='b1000000-0000-4000-8000-000000000001'),
  'recovery confirmation clears the sign-up password');
select pg_temp.check_recovery((select encrypted_password='owner-hash' from auth.users where id='b1000000-0000-4000-8000-000000000002'),
  'recovery of a confirmed account keeps its password until the user changes it');

rollback;
