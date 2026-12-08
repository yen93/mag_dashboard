-- Add debrief-call columns to public.sales_liv_deals.
-- Source: two AC deal custom fields, swept by sales-deals-sync (same bulk-feed
-- mechanism as demo_organised / post_event_gift_sent / post_event_vids_sold):
--   * debrief_is_organized  <- "Debrief call organised?"   (dealCustomFieldMeta id 29, checkbox Yes/No)
--   * debrief_fathom_link    <- "Debrief Call Fathom Link"  (dealCustomFieldMeta id 43, text / URL)
-- Populated by sales-deals-sync: the daily base pass sweeps fields 29 + 43 for the
-- in-scope (2026) deals; the ?backfill=1 mode fills them for all group-3 deals back
-- to 2021. Upsert-only — never truncated.
alter table public.sales_liv_deals
  add column if not exists debrief_is_organized text,
  add column if not exists debrief_fathom_link text;

comment on column public.sales_liv_deals.debrief_is_organized is
  'AC "Debrief call organised?" (dealCustomFieldMeta id 29, checkbox): Yes / No / null. Filled by sales-deals-sync base sweep + ?backfill=1.';
comment on column public.sales_liv_deals.debrief_fathom_link is
  'AC "Debrief Call Fathom Link" (dealCustomFieldMeta id 43, text): Fathom recording URL / null. Filled by sales-deals-sync base sweep + ?backfill=1.';
