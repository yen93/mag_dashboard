// Sales › Post Conference tab — WON conference engagements and their post-conference
// follow-up (gift sent + video-package upsell), with a per-FY toggle.
//
// Pipeline "Keynotes // Workshops // Immersive (LIV)" = activecampaign_deals."group" = '3'.
// Scope here = the WON deals in that pipeline (sales_liv_deals.status = 'won') — the universe
// eligible for a post-conference gift / video-package upsell — across every financial year
// (reads ALL rows, not just in_scope, so the backfilled pre-2026 history feeds the older FYs).
//
// The two post-conference signals come from the sales_liv_deals columns filled by
// sales-deals-sync's base sweep (AC deal custom fields, Yes/No):
//   • post_event_gift_sent  — field 51 "Post conference gift sent?"
//   • post_event_vids_sold  — field 52 "Upsell: Post conference video series"
// Both are null today (brand-new fields) → the gift/video figures read 0 until the team
// starts tagging deals; the cohort of won deals is live now.
//
// Reads the pre-computed caches ONLY — no ActiveCampaign calls at request time:
//   • public.sales_liv_deals      — lead_type / stage_id / demo_organised / demo_date / status /
//                                   post_event_gift_sent / post_event_vids_sold / date_created.
//   • public.activecampaign_deals — deal title + value (AC mirror), joined by deal id.
//   • public.invoice_tracking     — Xero engagement_fee, joined by ac_deal_title = deal title.
//
// Deal value: the Xero engagement fee (invoice_tracking, already in dollars) when a matching
// invoice exists, else the AC deal value (activecampaign_deals.value, in CENTS → ÷100).
// `dealValueSource` says which ('Xero' | 'AC'). No currency conversion (AC values are mixed
// AUD/USD; shown as stored).
//
// Returns ALL won deals (every FY) in one payload; the frontend builds the FY toggle from
// `fys` and filters + aggregates client-side (same approach as Inbound / Outbound / ROI).

import { q, supabaseConfigured } from '../providers/supabase.js';
import { section } from '../lib/metric.js';

const SRC = 'Supabase cache (sales_liv_deals + activecampaign_deals + invoice_tracking)';

const SELECT = `
  SELECT
    s.deal_id        AS "id",
    ad.title         AS "title",
    s.date_created   AS "cdate",
    (CASE WHEN EXTRACT(MONTH FROM s.date_created) >= 7
          THEN EXTRACT(YEAR FROM s.date_created) + 1
          ELSE EXTRACT(YEAR FROM s.date_created) END)::int AS "fyEnd",
    to_char(s.date_created, 'YYYY-MM')                     AS "month",
    s.lead_type      AS "leadType",
    s.stage_id       AS "stageId",
    -- Human-readable stage label. ac_deals_ytd carries the live stage_id → stage_name
    -- map (self-maintaining); a handful of fully-deleted legacy stages have no name
    -- anywhere → fall back to "Stage <id>".
    CASE
      WHEN st.stage_name IS NOT NULL AND btrim(st.stage_name) <> '' THEN st.stage_name
      WHEN s.stage_id IS NOT NULL   AND btrim(s.stage_id)   <> '' THEN 'Stage ' || s.stage_id
      ELSE NULL
    END                                                    AS "stage",
    s.demo_date      AS "demoDate",
    s.demo_organised AS "demoOrganised",
    (s.demo_date IS NOT NULL OR lower(COALESCE(s.demo_organised, '')) = 'yes') AS "demoBooked",
    s.status         AS "status",
    (s.status = 'won') AS "won",
    s.post_event_gift_sent AS "giftSent",
    s.post_event_vids_sold AS "vidsSold",
    (lower(COALESCE(s.post_event_gift_sent, '')) = 'yes') AS "giftYes",
    (lower(COALESCE(s.post_event_vids_sold, '')) = 'yes') AS "vidsYes",
    ef.engagement_fee AS "engagementFee",
    COALESCE(ef.engagement_fee, round(ad.value::numeric / 100, 2)) AS "dealValue",
    CASE WHEN ef.engagement_fee IS NOT NULL THEN 'Xero'
         WHEN ad.value IS NOT NULL          THEN 'AC'
         ELSE NULL END                                     AS "dealValueSource"
  FROM public.sales_liv_deals s
  LEFT JOIN public.activecampaign_deals ad ON ad.id::text = s.deal_id::text
  LEFT JOIN (
    SELECT DISTINCT ON (stage_id) stage_id::text AS sid, stage_name
    FROM public.ac_deals_ytd
    WHERE stage_name IS NOT NULL AND btrim(stage_name) <> ''
    ORDER BY stage_id, deal_updated_at DESC NULLS LAST
  ) st ON st.sid = s.stage_id::text
  LEFT JOIN LATERAL (
    SELECT sum(it.engagement_fee) AS engagement_fee
    FROM public.invoice_tracking it
    WHERE ad.title IS NOT NULL AND btrim(ad.title) <> ''
      AND lower(btrim(it.ac_deal_title)) = lower(btrim(ad.title))
  ) ef ON true
  WHERE s.status = 'won'
    AND s.date_created IS NOT NULL
  ORDER BY s.date_created DESC`;

export async function getSalesPostConference() {
  if (!supabaseConfigured()) {
    return {
      asOf: new Date().toISOString(),
      fys: [],
      deals: section([], { source: SRC, status: 'pending', note: 'Supabase not configured (set SUPABASE_DB_URL).' }),
    };
  }

  const rows = await q(SELECT);

  // Distinct financial years present, newest first, for the FY toggle.
  const fySet = {};
  for (const r of rows) { if (r.fyEnd) fySet[r.fyEnd] = true; }
  const fys = Object.keys(fySet)
    .map(Number)
    .sort((a, b) => b - a)
    .map((e) => ({ fyEnd: e, fy: 'FY' + String(e).slice(-2) }));

  let status = 'live';
  let note = 'Won LIV conference engagements and their post-conference follow-up (gift sent · video-package upsell) across every financial year · Supabase cache, refreshed daily by sales-deals-sync. Gift/video figures stay 0 until deals are tagged in AC (fields new 2026-09-23).';
  if (!rows.length) {
    status = 'pending';
    note = 'No won LIV conference deals in the cache yet.';
  }

  return {
    asOf: new Date().toISOString(),
    fys,
    deals: section(rows, { source: SRC, status, note }),
  };
}
