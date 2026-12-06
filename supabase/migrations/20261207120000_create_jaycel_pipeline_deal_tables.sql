-- Two cache tables behind JAYCEL's post-conference pipelines, filled daily by the
-- jaycel-deals-sync edge function. Both are UPSERT-only on deal_id (never
-- truncated), mirroring the sales_liv_deals pattern: the dashboard (or any reader)
-- does a plain SELECT and makes zero ActiveCampaign calls at request time.
--
--   trojan_horse_deals  <- AC dealGroup 17  "PROJECT TROJAN HORSE: POST CONFERENCE (JAYCEL)"
--   exec_x_master_deals <- AC dealGroup 14  "EXECUTIVE X MASTER (JAYCEL)"
--
-- Base deal columns come from the Supabase AC mirror; the pipeline-specific deal
-- custom-field values come from bulk dealCustomFieldData feed sweeps (see the
-- edge function). value is stored in DOLLARS (the mirror's cents / 100); currency
-- is lower-cased. status is the deal status label (open/won/lost/other).

create table if not exists public.trojan_horse_deals (
  deal_id                    text primary key,
  title                      text,
  value                      numeric,
  currency                   text,
  status                     text,        -- deal status: open / won / lost / other
  stage_id                   text,
  date_created               timestamptz,
  deal_mdate                 timestamptz,
  account                    text,
  account_id                 text,
  contact                    text,
  contact_id                 text,
  owner                      text,
  owner_id                   text,
  debrief_call_organised     text,        -- AC deal field 29 "Debrief call organised?"
  debrief_call_fathom_link   text,        -- AC deal field 43 "Debrief Call Fathom Link"
  synced_at                  timestamptz,
  updated_at                 timestamptz default now()
);

comment on table public.trojan_horse_deals is
  'All deals in AC dealGroup 17 "PROJECT TROJAN HORSE: POST CONFERENCE (JAYCEL)" + their debrief fields. Filled by jaycel-deals-sync (upsert-only on deal_id).';

create index if not exists trojan_horse_deals_stage_idx on public.trojan_horse_deals (stage_id);
create index if not exists trojan_horse_deals_status_idx on public.trojan_horse_deals (status);

create table if not exists public.exec_x_master_deals (
  deal_id                      text primary key,
  title                        text,
  value                        numeric,
  currency                     text,
  status                       text,       -- deal status: open / won / lost / other
  stage_id                     text,
  date_created                 timestamptz,
  deal_mdate                   timestamptz,
  account                      text,
  account_id                   text,
  contact                      text,
  contact_id                   text,
  owner                        text,
  owner_id                     text,
  invited_to_executive_x       text,       -- AC deal field 30 "Invited to Executive X?"
  executive_x_participant      text,       -- AC deal field 9  "Executive X Participant"
  post_executive_x_debrief_call text,      -- AC deal field 53 "Post Executive X debrief call?"
  synced_at                    timestamptz,
  updated_at                   timestamptz default now()
);

comment on table public.exec_x_master_deals is
  'All deals in AC dealGroup 14 "EXECUTIVE X MASTER (JAYCEL)" + their Executive X fields. Filled by jaycel-deals-sync (upsert-only on deal_id).';

create index if not exists exec_x_master_deals_stage_idx on public.exec_x_master_deals (stage_id);
create index if not exists exec_x_master_deals_status_idx on public.exec_x_master_deals (status);
