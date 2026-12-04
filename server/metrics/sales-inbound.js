// Sales › Inbound tab — inbound-enquiry LIV deals, with a per-FY toggle.
//
// Pipeline "Keynotes // Workshops // Immersive (LIV)" = activecampaign_deals."group" = '3'.
// "Inbound" = the AC "Inbound/ Outbound?" deal custom field (dealCustomFieldMeta id 14)
// resolves to an "Inbound Enquiry" option — mirrored onto sales_liv_deals.lead_type by the
// `sales-deals-sync` edge function's base field sweep (daily + the ?backfill=1 pass back to
// 2021), so this covers EVERY financial year, not just the in-scope 2026 rows.
//
// This reads the pre-computed caches ONLY — no ActiveCampaign calls at request time:
//   • public.sales_liv_deals     — direct_or_indirect / demo_date / demo_organised / status /
//                                  last_note / lead_type / date_created (per deal)
//   • public.activecampaign_deals — deal title + value (AC mirror), joined by deal id
//   • public.invoice_tracking     — Xero engagement_fee, joined by ac_deal_title = deal title
//
// Deal value: the Xero engagement fee (invoice_tracking, already in dollars) when a matching
// invoice exists, else the AC deal value (activecampaign_deals.value, in CENTS → ÷100).
// `dealValueSource` says which ('Xero' | 'AC'). We DON'T currency-convert — AC values are
// mixed AUD/USD; the figure is shown as stored.
//
// Returns ALL inbound deals (every FY) in one payload; the frontend builds the FY toggle
// from `fys` and filters + aggregates client-side (same approach as the ROI tab). Volume is
// small (<1000 rows), so this stays a single fast SELECT.

import { q, supabaseConfigured } from '../providers/supabase.js';
import { section } from '../lib/metric.js';

const SRC = 'Supabase cache (sales_liv_deals + activecampaign_deals + invoice_tracking)';

// One row per inbound LIV deal. fyEnd/month are derived from date_created (AU financial
// year: Jul–Jun, so FY-ending-year = month>=7 ? year+1 : year). demoBooked / won are the
// booleans the cards and charts key off, computed in SQL so the frontend stays simple.
const SELECT = `
  SELECT
    s.deal_id        AS "id",
    ad.title         AS "title",
    s.date_created   AS "cdate",
    (CASE WHEN EXTRACT(MONTH FROM s.date_created) >= 7
          THEN EXTRACT(YEAR FROM s.date_created) + 1
          ELSE EXTRACT(YEAR FROM s.date_created) END)::int AS "fyEnd",
    to_char(s.date_created, 'YYYY-MM')                     AS "month",
    ef.engagement_fee AS "engagementFee",
    COALESCE(ef.engagement_fee, round(ad.value::numeric / 100, 2)) AS "dealValue",
    CASE WHEN ef.engagement_fee IS NOT NULL THEN 'Xero'
         WHEN ad.value IS NOT NULL          THEN 'AC'
         ELSE NULL END                                     AS "dealValueSource",
    s.direct_or_indirect AS "directOrIndirect",
    s.demo_date          AS "demoDate",
    (s.demo_date IS NOT NULL OR lower(COALESCE(s.demo_organised, '')) = 'yes') AS "demoBooked",
    s.status             AS "status",
    (s.status = 'won')   AS "won",
    s.last_note          AS "lastNote"
  FROM public.sales_liv_deals s
  LEFT JOIN public.activecampaign_deals ad ON ad.id::text = s.deal_id::text
  LEFT JOIN LATERAL (
    SELECT sum(it.engagement_fee) AS engagement_fee
    FROM public.invoice_tracking it
    WHERE ad.title IS NOT NULL AND btrim(ad.title) <> ''
      AND lower(btrim(it.ac_deal_title)) = lower(btrim(ad.title))
  ) ef ON true
  WHERE lower(COALESCE(s.lead_type, '')) LIKE 'inbound%'
    AND s.date_created IS NOT NULL
  ORDER BY s.date_created DESC`;

export async function getSalesInbound() {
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
  let note = 'Inbound-enquiry LIV deals (AC "Inbound/ Outbound?" = Inbound) across every financial year · Supabase cache, refreshed daily by sales-deals-sync.';
  if (!rows.length) {
    status = 'pending';
    note = 'No inbound deals in the cache yet — the sales-deals-sync backfill has not populated lead_type.';
  }

  return {
    asOf: new Date().toISOString(),
    fys,
    deals: section(rows, { source: SRC, status, note }),
  };
}
