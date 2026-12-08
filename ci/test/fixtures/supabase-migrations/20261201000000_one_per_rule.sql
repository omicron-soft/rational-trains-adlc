alter table public.holdings_accounts drop column if exists type;
alter table public.holdings_accounts rename column broker to broker_name;
alter table public.holdings_accounts alter column tax_account_type_id set not null;
alter table public.profiles add column country_code text not null;
alter table public.profiles add column locale text not null default 'en';
update public.profiles set full_name = trim(first_name || ' ' || last_name) where full_name is null;
truncate table public.fx_rate_cache;
