create or replace function public.close_dividend(p_id uuid) returns void
language plpgsql security definer as $$
begin
  update public.holdings_dividends set status = 'closed' where id = p_id;
  delete from public.holdings_dividend_prompts where dividend_id = p_id;
end;
$$;

create or replace function public.forget_prompts() returns trigger
language plpgsql as $fn$
begin
  delete from public.holdings_dividend_prompts where dividend_id = old.id;
  return old;
end;
$fn$;

-- update public.profiles set full_name = null;
/* delete from public.profiles; truncate public.profiles; */
comment on function public.close_dividend(uuid) is 'update the status; delete from the prompts; drop table x';
