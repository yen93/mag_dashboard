-- Add direct_or_indirect to public.sales_liv_deals.
-- Source: AC "Deal Source?" deal custom field (dealCustomFieldMeta id 6):
--   'Direct' / 'Indirect' / a raw option label (e.g. 'Post-Conference') / null.
-- Populated by sales-deals-sync: the daily base pass sweeps field 6 for the
-- in-scope (2026) deals; the ?backfill=1 mode fills it for all group-3 deals
-- back to 2021 (pre-2026 rows written in_scope=false so they stay off the Sales
-- page). Upsert-only — never truncated.
alter table public.sales_liv_deals
  add column if not exists direct_or_indirect text;

comment on column public.sales_liv_deals.direct_or_indirect is
  'AC "Deal Source?" (dealCustomFieldMeta id 6): Direct / Indirect / raw option (e.g. Post-Conference) / null when unset. Filled by sales-deals-sync base sweep + ?backfill=1.';
