-- Each workspace has a colour theme, so the open workspace is recognisable
-- from the layout alone. The value is a preset key known to the browser, or
-- a custom "#accent,#background" pair of lowercase hex colours. The browser
-- shows its standard colours for a key it does not know, so presets can be
-- added without a migration.

alter table public.workspaces
add column color_theme text not null default 'indigo';

alter table public.workspaces
add constraint workspaces_color_theme_format
check (color_theme ~ '^([a-z]{1,24}|#[0-9a-f]{6},#[0-9a-f]{6})$');

with numbered as (
  select
    id,
    kind,
    row_number() over (
      partition by owner_id, kind order by created_at, id
    ) as position
  from public.workspaces
)
update public.workspaces w
set color_theme = case n.kind
  when 'work' then 'ocean'
  when 'private' then 'forest'
  else (array['sunset', 'plum', 'honey', 'rose', 'graphite'])
    [1 + (n.position - 1) % 5]
end
from numbered n
where n.id = w.id;

create or replace function public.create_default_workspaces(user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.workspaces (owner_id, name, kind, color_theme)
  values
    (user_id, 'Work', 'work', 'ocean'),
    (user_id, 'Private', 'private', 'forest')
  on conflict do nothing;
end;
$$;
