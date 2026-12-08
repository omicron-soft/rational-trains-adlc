alter table public.countries
  drop constraint if exists countries_fx_rate_source_check;

alter table public.countries
  add constraint countries_fx_rate_source_check
  check (fx_rate_source in ('ecb', 'nbp'));
