-- Add demo_organised to public.sales_liv_deals (AC "Demo organised?" deal custom
-- field, dealCustomFieldMeta id 13; dropdown Yes/No). Used by the Inbound tab's
-- "Demos Booked" metric: a deal counts as a booked demo when demo_date IS NOT NULL
-- OR demo_organised = 'Yes'. Filled by sales-deals-sync's base field sweep (daily)
-- and the ?backfill=1 pass, same bulk-feed mechanism as direct_or_indirect.
alter table public.sales_liv_deals
  add column if not exists demo_organised text;

comment on column public.sales_liv_deals.demo_organised is
  'AC "Demo organised?" (dealCustomFieldMeta id 13): Yes / No / null. Filled by sales-deals-sync base sweep + ?backfill=1. Inbound "Demos Booked" = demo_date IS NOT NULL OR demo_organised = ''Yes''.';
