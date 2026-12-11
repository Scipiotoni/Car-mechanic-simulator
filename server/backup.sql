-- Online backups for Blueprint Garage. Applied to the Supabase project "blueprint-garage-backup" (Frankfurt, free plan).
-- To set it up again: create a Supabase project, run this file in its SQL editor, then put the project URL and its
-- publishable key into CLOUD near the online backup code in index.html.
--
-- A player's backup code is never stored: rows are keyed by a SHA-256 of it, the table is closed to the API (RLS on,
-- no policies, no grants) and is only reached through the functions below, each of which needs the code. So backups
-- can't be listed, and the publishable key in the game can do nothing else.
create table public.garage_backups (
  id bytea primary key,
  data text not null,
  meta jsonb not null default '{}'::jsonb,
  rev integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.garage_backups is 'Blueprint Garage online backups. id = sha256 of the backup code. Only reached through the garage_backup_* functions.';
alter table public.garage_backups enable row level security;
revoke all on table public.garage_backups from public, anon, authenticated;

-- the row key for a code: 12 characters of Crockford base32 (no I, L, O, U), already upper-cased by the game
create function public.garage_backup_key(p_code text) returns bytea
language plpgsql immutable set search_path = '' as $$
begin
  if p_code is null or p_code !~ '^[0-9A-HJKMNP-TV-Z]{12}$' then
    raise exception 'bad backup code' using errcode = '22023';
  end if;
  return sha256(convert_to('blueprint-garage:' || p_code, 'UTF8'));
end $$;
revoke execute on function public.garage_backup_key(text) from public, anon, authenticated;

-- what is stored for a code (revision, time, day/money/cars summary), without the save itself; null if none
create function public.garage_backup_info(p_code text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('rev', b.rev, 'at', b.updated_at, 'meta', b.meta)
  from public.garage_backups b where b.id = public.garage_backup_key(p_code)
$$;

-- the save for a code; null if none
create function public.garage_backup_get(p_code text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('rev', b.rev, 'at', b.updated_at, 'meta', b.meta, 'data', b.data)
  from public.garage_backups b where b.id = public.garage_backup_key(p_code)
$$;

-- store a save. p_base is the revision the game last saw: if the backup has moved on since (another device saved),
-- nothing is written and the current revision comes back so the player can choose. p_base -1 overwrites whatever is there.
create function public.garage_backup_put(p_code text, p_data text, p_meta jsonb, p_base integer) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  k bytea := public.garage_backup_key(p_code);
  cur public.garage_backups%rowtype;
begin
  if p_data is null or length(p_data) < 10 or length(p_data) > 2000000 then
    raise exception 'backup too big' using errcode = '22023';
  end if;
  if p_meta is null or jsonb_typeof(p_meta) <> 'object' or length(p_meta::text) > 1000 then
    p_meta := '{}'::jsonb;
  end if;
  select * into cur from public.garage_backups where id = k for update;
  if not found then
    if pg_total_relation_size('public.garage_backups') > 400 * 1024 * 1024 then
      return jsonb_build_object('ok', false, 'full', true); -- keep well inside the free plan's 500 MB
    end if;
    insert into public.garage_backups (id, data, meta) values (k, p_data, p_meta);
    return jsonb_build_object('ok', true, 'rev', 1, 'at', now());
  end if;
  if p_base >= 0 and cur.rev <> p_base then
    return jsonb_build_object('ok', false, 'rev', cur.rev, 'at', cur.updated_at, 'meta', cur.meta);
  end if;
  if cur.updated_at > now() - interval '2 seconds' then
    return jsonb_build_object('ok', false, 'wait', true);
  end if;
  update public.garage_backups set data = p_data, meta = p_meta, rev = cur.rev + 1, updated_at = now() where id = k;
  return jsonb_build_object('ok', true, 'rev', cur.rev + 1, 'at', now());
end $$;

-- remove the backup for a code
create function public.garage_backup_delete(p_code text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from public.garage_backups where id = public.garage_backup_key(p_code);
  return found;
end $$;

revoke execute on function public.garage_backup_info(text), public.garage_backup_get(text),
  public.garage_backup_put(text, text, jsonb, integer), public.garage_backup_delete(text) from public;
grant execute on function public.garage_backup_info(text), public.garage_backup_get(text),
  public.garage_backup_put(text, text, jsonb, integer), public.garage_backup_delete(text) to anon, authenticated;
