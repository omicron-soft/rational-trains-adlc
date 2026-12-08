do $$
begin
  if not exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'fx_rate_cache') then
    create table public.fx_rate_cache (currency text primary key, rate numeric);
  end if;
  update public.fx_rate_cache set rate = 1 where currency = 'PLN';
end
$$;

update public.fx_rate_cache set rate = null where rate = 0;

do $$
begin
  begin
    create table public.profiles_archive (id uuid primary key);
  exception when duplicate_table then null;
  end;
  delete from public.profiles_archive;
end
$$;
