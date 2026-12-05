// Sales › Outbound tab — outbound-OUTREACH LIV deals, with a per-FY toggle.
//
// Pipeline "Keynotes // Workshops // Immersive (LIV)" = activecampaign_deals."group" = '3'.
// "Outbound" here = the outreach lead-types on sales_liv_deals.lead_type (mirrored from the AC
// "Inbound/ Outbound?" deal custom field, id 14, by the sales-deals-sync base sweep + ?backfill
// pass back to 2021), so coverage spans every financial year. The outreach channels, per the
// product owner's definition, are:
//   • Cold         — lead_type ILIKE '%cold%'          ("Outbound - COLD (INDUSTRY BASED)")
//   • Social media — lead_type ILIKE '%social media%'   ("Outbound - SOCIAL MEDIA SCROLLING …")
//   • Prior        — lead_type ILIKE '%prior%'          (forward-compat; none yet)
//
// Reads the pre-computed caches ONLY — no ActiveCampaign calls at request time:
//   • public.sales_liv_deals      — lead_type / stage_id / demo_organised / demo_date / status /
//                                   date_created (per deal). Reads ALL rows (NOT in_scope) so the
//                                   backfilled pre-2026 history feeds the older FYs.
//   • public.activecampaign_deals — deal title + value (AC mirror), joined by deal id.
//   • public.invoice_tracking     — Xero engagement_fee, joined by ac_deal_title = deal title.
//
// Derived per-row booleans the cards/charts key off (computed in SQL so the frontend stays thin):
//   replied    = stage_id IS NOT NULL AND stage_id <> '71'   -- 71 = CONTACT MADE – NO REPLY;
//                                                               anything else = the lead replied /
//                                                               the deal moved on.
//   demoBooked = demo_date IS NOT NULL OR lower(demo_organised) = 'yes'
//                NOTE: NOT "demo_organised IS NOT NULL" — that would count the 1,534 'No' rows as
//                booked demos (≈ every deal). 'Yes'/has-date is the real booked signal (~82).
//   won        = status = 'won'   -- an outbound "locked-in engagement".
//
// Deal value: the Xero engagement fee (invoice_tracking, already in dollars) when a matching
// invoice exists, else the AC deal value (activecampaign_deals.value, in CENTS → ÷100).
// `dealValueSource` says which ('Xero' | 'AC'). No currency conversion (AC values are mixed
// AUD/USD; shown as stored).
//
// Returns ALL outbound-outreach deals (every FY) in one payload; the frontend builds the FY
// toggle from `fys` and filters + aggregates client-side (same approach as Inbound / ROI).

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
    CASE WHEN s.lead_type ILIKE '%cold%'         THEN 'Cold'
         WHEN s.lead_type ILIKE '%social media%' THEN 'Social media'
         WHEN s.lead_type ILIKE '%prior%'        THEN 'Prior'
         ELSE 'Other' END                                  AS "channel",
    s.stage_id       AS "stageId",
    -- Human-readable stage label. ac_deals_ytd carries the live stage_id → stage_name
    -- map (self-maintaining), so renamed stages stay correct; a handful of fully-deleted
    -- legacy stages have no name anywhere → fall back to "Stage <id>".
    CASE
      WHEN st.stage_name IS NOT NULL AND btrim(st.stage_name) <> '' THEN st.stage_name
      WHEN s.stage_id IS NOT NULL   AND btrim(s.stage_id)   <> '' THEN 'Stage ' || s.stage_id
      ELSE NULL
    END                                                    AS "stage",
    (s.stage_id IS NOT NULL AND s.stage_id <> '71')        AS "replied",
    s.demo_date      AS "demoDate",
    s.demo_organised AS "demoOrganised",
    (s.demo_date IS NOT NULL OR lower(COALESCE(s.demo_organised, '')) = 'yes') AS "demoBooked",
    s.status         AS "status",
    (s.status = 'won') AS "won",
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
  WHERE (s.lead_type ILIKE '%cold%' OR s.lead_type ILIKE '%social media%' OR s.lead_type ILIKE '%prior%')
    AND s.date_created IS NOT NULL
  ORDER BY s.date_created DESC`;

export async function getSalesOutbound() {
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
  let note = 'Outbound-outreach LIV deals (cold / social-media / prior) across every financial year · Supabase cache, refreshed daily by sales-deals-sync.';
  if (!rows.length) {
    status = 'pending';
    note = 'No outbound-outreach deals in the cache yet — the sales-deals-sync backfill has not populated lead_type.';
  }

  return {
    asOf: new Date().toISOString(),
    fys,
    deals: section(rows, { source: SRC, status, note }),
  };
}
