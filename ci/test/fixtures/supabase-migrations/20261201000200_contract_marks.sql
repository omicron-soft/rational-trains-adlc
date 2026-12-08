-- contract: the account type moved to tax_account_types in 20260917040000; nothing reads this column since 0.6.12
alter table public.holdings_accounts drop column if exists type;
drop type if exists public.holdings_account_type;
