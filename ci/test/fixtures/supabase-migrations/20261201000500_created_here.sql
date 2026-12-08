create table public.country_inflation_annual (
  country_code text not null,
  year int not null,
  rate numeric
);
alter table public.country_inflation_annual add column source text not null;
alter table public.country_inflation_annual add constraint country_inflation_annual_year_check check (year > 1900);

drop policy if exists "inflation readable" on public.country_inflation_annual;
create policy "inflation readable" on public.country_inflation_annual for select using (true);

create or replace function public.inflation_of(p_country text) returns numeric
language sql stable as $$ select rate from public.country_inflation_annual where country_code = p_country $$;
