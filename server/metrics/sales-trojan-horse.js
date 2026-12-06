// Sales › Trojan Horse tab — JAYCEL's two post-conference nurture pipelines in one
// view, with a per-FY toggle:
//   • "PROJECT TROJAN HORSE: POST CONFERENCE (JAYCEL)"  (AC dealGroup 17) -> trojan_horse_deals
//   • "EXECUTIVE X MASTER (JAYCEL)"                      (AC dealGroup 14) -> exec_x_master_deals
//
// The two caches hold DISJOINT deals (a deal belongs to exactly one pipeline), so the
// "join … all columns" the brief asks for is a UNION of both into one combined deal list,
// each row tagged with its `pipeline`, carrying every substantive column of both tables
// (the other pipeline's custom fields are null on a row). Filled daily by jaycel-deals-sync.
//
// Reads the pre-computed caches ONLY — no ActiveCampaign calls at request time:
//   • public.trojan_horse_deals / public.exec_x_master_deals — base deal cols + the pipeline
//       custom fields (debrief_call_organised / debrief_call_fathom_link ; invited_to_executive_x /
//       executive_x_participant / post_executive_x_debrief_call).
//   • public.invoice_tracking — Xero engagement_fee, joined by ac_deal_title = deal title.
//
// Deal value (brief's deal_value rule): the Xero engagement fee (invoice_tracking, already in
// dollars) when a matching invoice exists, else the AC deal value (the cache `value` column, AC
// cents already ÷100 at sync time). `dealValueSource` = 'Xero' | 'AC' | null. No currency
// conversion (values are mixed AUD/USD; shown as stored).
//
// The four important_metrics (computed client-side from the per-row flags below):
//   1. Debrief calls : Engagements delivered  — debriefYes / (all Trojan Horse deals)
//   2. Debrief delivered : Debrief organised   — debriefDelivered (Fathom link) / debriefYes
//   3. Exec X invites : Exec X accepted        — execXAccepted / invitedExecXYes   (Exec X pipeline)
//   4. # Post-Exec X debrief calls delivered   — count(postExecXDebriefSet)        (Exec X pipeline)
//
// Returns ALL deals (every FY) in one payload; the frontend builds the FY toggle from `fys`
// and filters + aggregates client-side (same approach as Inbound / Outbound / Post Conference).

import { q, supabaseConfigured } from '../providers/supabase.js';
import { section } from '../lib/metric.js';

const SRC = 'Supabase cache (trojan_horse_deals + exec_x_master_deals + invoice_tracking)';

const SELECT = `
  WITH d AS (
    SELECT
      deal_id, 'Trojan Horse'::text AS pipeline, title, value, currency, status, stage_id,
      date_created, deal_mdate, account, contact, owner,
      debrief_call_organised, debrief_call_fathom_link,
      NULL::text AS invited_to_executive_x, NULL::text AS executive_x_participant,
      NULL::text AS post_executive_x_debrief_call
    FROM public.trojan_horse_deals
    UNION ALL
    SELECT
      deal_id, 'Exec X Master'::text AS pipeline, title, value, currency, status, stage_id,
      date_created, deal_mdate, account, contact, owner,
      NULL::text AS debrief_call_organised, NULL::text AS debrief_call_fathom_link,
      invited_to_executive_x, executive_x_participant, post_executive_x_debrief_call
    FROM public.exec_x_master_deals
  ),
  -- Stage-id -> name for the two JAYCEL pipelines (not in ac_deals_ytd, which is LIV-only).
  -- Snapshot of AC dealStages for groups 17 + 14; falls back to "Stage <id>" if AC adds one.
  stage_names(sid, nm) AS (VALUES
    ('165','UNQUALIFIED'), ('172','QUALIFIED'),
    ('196','ARCHIVED'), ('223','ACCEPTED | Spring 2026'),
    ('226','DECLINED Spring 2026 | 2027 Prospect Invitees'),
    ('230','TO INVITE | Autumn 2027'), ('231','HEADBOX FAMIL')
  )
  SELECT
    d.deal_id        AS "id",
    d.pipeline       AS "pipeline",
    d.title          AS "title",
    d.date_created   AS "cdate",
    (CASE WHEN EXTRACT(MONTH FROM d.date_created) >= 7
          THEN EXTRACT(YEAR FROM d.date_created) + 1
          ELSE EXTRACT(YEAR FROM d.date_created) END)::int AS "fyEnd",
    to_char(d.date_created, 'YYYY-MM')                     AS "month",
    d.account        AS "account",
    d.contact        AS "contact",
    d.owner          AS "owner",
    d.stage_id       AS "stageId",
    COALESCE(
      sn.nm,
      CASE WHEN d.stage_id IS NOT NULL AND btrim(d.stage_id) <> '' THEN 'Stage ' || d.stage_id ELSE NULL END
    )                                                      AS "stage",
    d.status         AS "status",
    d.currency       AS "currency",
    d.debrief_call_organised        AS "debriefOrganised",
    d.debrief_call_fathom_link      AS "debriefFathom",
    d.invited_to_executive_x        AS "invitedExecX",
    d.executive_x_participant       AS "execXParticipant",
    d.post_executive_x_debrief_call AS "postExecXDebrief",
    -- Metric flags.
    (lower(COALESCE(d.debrief_call_organised, '')) = 'yes')                        AS "debriefYes",
    (d.debrief_call_fathom_link IS NOT NULL
       AND btrim(d.debrief_call_fathom_link) <> ''
       AND lower(btrim(d.debrief_call_fathom_link)) NOT IN ('n/a','na','none','-')) AS "debriefDelivered",
    (lower(COALESCE(d.invited_to_executive_x, '')) = 'yes')                        AS "invitedExecXYes",
    (d.executive_x_participant IS NOT NULL AND btrim(d.executive_x_participant) <> '') AS "execXAccepted",
    (d.post_executive_x_debrief_call IS NOT NULL AND btrim(d.post_executive_x_debrief_call) <> '') AS "postExecXDebriefSet",
    ef.engagement_fee AS "engagementFee",
    COALESCE(ef.engagement_fee, d.value) AS "dealValue",
    CASE WHEN ef.engagement_fee IS NOT NULL THEN 'Xero'
         WHEN d.value IS NOT NULL          THEN 'AC'
         ELSE NULL END                                     AS "dealValueSource"
  FROM d
  LEFT JOIN stage_names sn ON sn.sid = d.stage_id::text
  LEFT JOIN LATERAL (
    SELECT sum(it.engagement_fee) AS engagement_fee
    FROM public.invoice_tracking it
    WHERE d.title IS NOT NULL AND btrim(d.title) <> ''
      AND lower(btrim(it.ac_deal_title)) = lower(btrim(d.title))
  ) ef ON true
  WHERE d.date_created IS NOT NULL
  ORDER BY d.date_created DESC`;

export async function getSalesTrojanHorse() {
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
  let note = 'JAYCEL post-conference nurture: Project Trojan Horse (debrief calls) + Executive X Master (invites / acceptance) across every financial year · Supabase cache, refreshed weekdays 05:30 PH by jaycel-deals-sync. Exec X invite / post-Exec X figures stay low until deals are tagged in AC.';
  if (!rows.length) {
    status = 'pending';
    note = 'No Trojan Horse / Executive X deals in the cache yet (run jaycel-deals-sync).';
  }

  return {
    asOf: new Date().toISOString(),
    fys,
    deals: section(rows, { source: SRC, status, note }),
  };
}
