-- Local only: run inside a disposable database. Fixtures are rolled back.
begin;

insert into auth.users
  (id, email, email_confirmed_at, raw_user_meta_data, raw_app_meta_data)
values
  ('00000000-0000-4000-8000-000000004901', 'theme-owner@example.invalid', now(), '{}', '{}'),
  ('00000000-0000-4000-8000-000000004902', 'theme-other@example.invalid', now(), '{}', '{}');

do $$
begin
  if (select array_agg(color_theme order by kind) from public.workspaces
      where owner_id = '00000000-0000-4000-8000-000000004901')
     is distinct from array['forest', 'ocean'] then
    raise exception 'Default workspaces must start with different themes';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000004901","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub',
  '00000000-0000-4000-8000-000000004901', true);

do $$
declare
  invalid text;
  affected integer;
begin
  update public.workspaces set color_theme = '#ff8800,#102030'
    where kind = 'work';
  get diagnostics affected = row_count;
  if affected <> 1 then
    raise exception 'An owner must change exactly their own workspace, got %', affected;
  end if;

  foreach invalid in array array[
    '', 'Ocean', '#ff8800', '#FF8800,#102030', '#ff8800,#102030;x',
    'url(x)', repeat('a', 25), E'ocean\n'
  ] loop
    begin
      update public.workspaces set color_theme = invalid where kind = 'work';
      raise exception 'Theme % must be rejected', invalid using errcode = 'P0002';
    exception when check_violation then null;
    end;
  end loop;
end;
$$;

reset role;

do $$
begin
  if (select color_theme from public.workspaces
      where owner_id = '00000000-0000-4000-8000-000000004902' and kind = 'work')
     <> 'ocean' then
    raise exception 'Another account''s theme must not change';
  end if;
end;
$$;

rollback;
