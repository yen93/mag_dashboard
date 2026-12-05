-- Add post-event upsell columns to public.sales_liv_deals.
-- Source: two AC "post conference" deal custom-field dropdowns (Yes / No / null):
--   * post_event_gift_sent  <- "Post conference gift sent?"              (dealCustomFieldMeta id 51)
--   * post_event_vids_sold  <- "Upsell: Post conference video series"    (dealCustomFieldMeta id 52)
-- Populated by sales-deals-sync: the daily base pass sweeps fields 51 + 52 for the
-- in-scope (2026) deals; the ?backfill=1 mode fills them for all group-3 deals back
-- to 2021 (same bulk-feed mechanism as direct_or_indirect / lead_type / demo_organised).
-- Upsert-only — never truncated.
alter table public.sales_liv_deals
  add column if not exists post_event_gift_sent text,
  add column if not exists post_event_vids_sold text;

comment on column public.sales_liv_deals.post_event_gift_sent is
  'AC "Post conference gift sent?" (dealCustomFieldMeta id 51): Yes / No / null. Filled by sales-deals-sync base sweep + ?backfill=1.';
comment on column public.sales_liv_deals.post_event_vids_sold is
  'AC "Upsell: Post conference video series" (dealCustomFieldMeta id 52): Yes / No / null. Filled by sales-deals-sync base sweep + ?backfill=1.';
