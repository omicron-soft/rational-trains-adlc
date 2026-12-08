do $$
begin
  if exists (select 1 from public.holdings_dividend_prompts where dividend_id is null) then
    delete from public.holdings_dividend_prompts where dividend_id is null;
  end if;
end
$$;
