with orphaned as (
  delete from public.holdings_dividend_prompts p
  where not exists (select 1 from public.holdings_dividends d where d.id = p.dividend_id)
  returning p.id
)
select count(*) from orphaned;
