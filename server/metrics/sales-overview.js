// Sales › Overview (sales_overview_v2.html) — the three income cards + the eight tab-preview
// mini-graphs, for a chosen Australian financial year (Jul–Jun). The page's FY toggle re-fetches
// with ?fy=<fyEnd>; with no fy the current FY (to date) is used.
//
// Everything reads the pre-computed Supabase caches (no ActiveCampaign calls at request time):
//   • activecampaign_deals  — won deal value by pipeline ("group"); status=1 = won, value in CENTS,
//                             cdate = created. Groups: 3 = LIV (Keynotes/Workshops/Immersive),
//                             5 = MAG_Team_Offsite (JAYCEL).
//   • sales_liv_deals       — lead_type / stage_id / status / post_event_* (per LIV deal).
//   • trojan_horse_deals    — debrief_call_organised / debrief_call_fathom_link.
//   • exec_x_master_deals   — Executive X deals.
//
// CARDS (sum of won deal value ÷100, selected FY):
//   • Total income     — ALL won deals (every pipeline)
//   • Conference and speaking income — won LIV deals (group 3)
//   • Offsites and experiences income— won MAG_Team_Offsite deals (group 5)
// Values are summed as stored (AC values are mixed AUD/USD; not currency-converted).
//
// TAB GRAPHS (monthly series over the selected FY) — the signature chart of each Sales tab.

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC = 'Supabase caches (activecampaign_deals + sales_liv_deals + trojan_horse_deals + exec_x_master_deals)';

function auFyEnd(d) { return (d.getMonth() + 1) >= 7 ? d.getFullYear() + 1 : d.getFullYear(); }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function fyLabelOf(fyEnd) { return 'FY' + String(fyEnd).slice(-2); }

// Distinct financial years present in the deal mirror (newest first) → the FY toggle options.
const FYS_SQL = `
  SELECT DISTINCT (CASE WHEN EXTRACT(MONTH FROM cdate) >= 7
                        THEN EXTRACT(YEAR FROM cdate) + 1
                        ELSE EXTRACT(YEAR FROM cdate) END)::int AS fy_end
  FROM public.activecampaign_deals WHERE cdate IS NOT NULL ORDER BY 1 DESC`;

// $1 = FY start (1 Jul), $2 = FY next (1 Jul next year).
const CARDS_SQL = `
  SELECT
    coalesce(sum(value) FILTER (WHERE status = 1), 0) / 100.0                      AS all_won,
    coalesce(sum(value) FILTER (WHERE status = 1 AND "group" = '3'), 0) / 100.0    AS liv_won,
    coalesce(sum(value) FILTER (WHERE status = 1 AND "group" = '5'), 0) / 100.0    AS offsite_won,
    count(*) FILTER (WHERE status = 1)::int                                        AS all_won_n,
    count(*) FILTER (WHERE status = 1 AND "group" = '3')::int                      AS liv_won_n,
    count(*) FILTER (WHERE status = 1 AND "group" = '5')::int                      AS offsite_won_n,
    string_agg(DISTINCT upper(currency), ', ') FILTER (WHERE status = 1 AND value IS NOT NULL) AS currencies
  FROM public.activecampaign_deals
  WHERE cdate >= $1 AND cdate < $2`;

const GRP3_SQL = `
  SELECT to_char(cdate, 'YYYY-MM') AS ym,
    count(*)::int                                   AS total,
    count(*) FILTER (WHERE status = 1)::int         AS won,
    (coalesce(sum(value) FILTER (WHERE status = 1), 0) / 100.0)::float8 AS won_val
  FROM public.activecampaign_deals
  WHERE "group" = '3' AND cdate >= $1 AND cdate < $2
  GROUP BY 1`;

const OUTBOUND_PRED = `(lower(coalesce(lead_type,'')) LIKE '%cold%'
     OR lower(coalesce(lead_type,'')) LIKE '%social media%'
     OR lower(coalesce(lead_type,'')) LIKE '%prior%')`;
const LIV_SQL = `
  SELECT to_char(date_created, 'YYYY-MM') AS ym,
    count(*) FILTER (WHERE lower(coalesce(lead_type,'')) LIKE 'inbound%')::int AS inbound_enq,
    count(*) FILTER (WHERE ${OUTBOUND_PRED})::int AS outbound_total,
    count(*) FILTER (WHERE ${OUTBOUND_PRED} AND stage_id IS NOT NULL AND stage_id <> '71')::int AS outbound_replied,
    count(*) FILTER (WHERE ${OUTBOUND_PRED} AND status = 'won')::int AS outbound_won,
    count(*) FILTER (WHERE status = 'won')::int AS won_all,
    count(*) FILTER (WHERE status = 'won' AND lower(coalesce(post_event_gift_sent,'')) = 'yes')::int AS gift,
    count(*) FILTER (WHERE status = 'won' AND lower(coalesce(post_event_vids_sold,'')) = 'yes')::int AS vids
  FROM public.sales_liv_deals
  WHERE date_created >= $1 AND date_created < $2
  GROUP BY 1`;

const TH_SQL = `
  SELECT to_char(date_created, 'YYYY-MM') AS ym,
    count(*)::int AS total,
    count(*) FILTER (WHERE lower(coalesce(debrief_call_organised,'')) = 'yes')::int AS debrief_org,
    count(*) FILTER (WHERE debrief_call_fathom_link IS NOT NULL AND btrim(debrief_call_fathom_link) <> ''
      AND lower(btrim(debrief_call_fathom_link)) NOT IN ('n/a','na','none','-'))::int AS debrief_delivered
  FROM public.trojan_horse_deals
  WHERE date_created >= $1 AND date_created < $2
  GROUP BY 1`;

const EXECX_SQL = `
  SELECT to_char(date_created, 'YYYY-MM') AS ym, count(*)::int AS n
  FROM public.exec_x_master_deals
  WHERE date_created >= $1 AND date_created < $2
  GROUP BY 1`;

// Colours (match the dashboard chart palette used on the tabs).
const C = { blue: '#3b6ef0', green: '#17a673', orange: '#f0a63b', purple: '#7c5cff' };

export async function getSalesOverview(fyArg) {
  const now = new Date();
  const currentFyEnd = auFyEnd(now);
  const fyEnd = Number.isInteger(fyArg) ? fyArg : currentFyEnd;
  const isCurrent = fyEnd === currentFyEnd;
  const fyLabel = fyLabelOf(fyEnd);
  const fyStart = (fyEnd - 1) + '-07-01';
  const fyNext = fyEnd + '-07-01';

  // Month keys Jul(fyEnd-1) → Jun(fyEnd); the CURRENT FY stops at this month.
  const months = [];
  let y = fyEnd - 1, m = 7;
  const nowYm = now.getFullYear() + '-' + pad(now.getMonth() + 1);
  for (let i = 0; i < 12; i++) {
    const ym = y + '-' + pad(m);
    months.push(ym);
    if (isCurrent && ym === nowYm) break;
    m++; if (m > 12) { m = 1; y++; }
  }

  const base = { asOf: new Date().toISOString(), fyEnd, fyLabel, isCurrent, fys: [], months };

  if (!supabaseConfigured()) {
    return { ...base, cards: null, graphs: null,
      meta: { source: SRC, status: 'pending', note: 'Supabase not configured (set SUPABASE_DB_URL).' } };
  }

  let cardsRow, grp3, liv, th, execx, fysRows;
  try {
    [[cardsRow], grp3, liv, th, execx, fysRows] = await Promise.all([
      q(CARDS_SQL, [fyStart, fyNext]),
      q(GRP3_SQL, [fyStart, fyNext]),
      q(LIV_SQL, [fyStart, fyNext]),
      q(TH_SQL, [fyStart, fyNext]),
      q(EXECX_SQL, [fyStart, fyNext]),
      q(FYS_SQL),
    ]);
  } catch (err) {
    return { ...base, cards: null, graphs: null,
      meta: { source: SRC, status: 'pending', note: 'Could not read the sales caches: ' + err.message } };
  }

  const fys = (fysRows || []).map((r) => ({ fyEnd: r.fy_end, fy: fyLabelOf(r.fy_end) }));
  // Make sure the current FY is always offered even before it has any deals.
  if (!fys.some((f) => f.fyEnd === currentFyEnd)) fys.unshift({ fyEnd: currentFyEnd, fy: fyLabelOf(currentFyEnd) });

  // index each monthly result by ym for alignment to `months`
  const idx = (rows) => { const o = {}; for (const r of rows) o[r.ym] = r; return o; };
  const g3 = idx(grp3), lv = idx(liv), t = idx(th), ex = idx(execx);
  const col = (map, field, dflt = 0) => months.map((ym) => (map[ym] ? Number(map[ym][field]) : dflt));
  const winRate = months.map((ym) => {
    const r = g3[ym];
    return r && r.total > 0 ? Math.round((r.won / r.total) * 100) : null;
  });

  const toDate = isCurrent ? ' to date' : '';
  const curTxt = cardsRow && cardsRow.currencies ? ` Values summed as stored in ${cardsRow.currencies} (not currency-converted).` : '';
  const money = (v) => (v === null || v === undefined) ? 0 : Number(v);
  const cards = {
    totalIncome: {
      value: money(cardsRow && cardsRow.all_won), n: (cardsRow && cardsRow.all_won_n) || 0,
      note: `Total value of all WON deals created in ${fyLabel}${toDate}, every pipeline.${curTxt}`,
    },
    conferenceIncome: {
      value: money(cardsRow && cardsRow.liv_won), n: (cardsRow && cardsRow.liv_won_n) || 0,
      note: `Total value of WON LIV deals (Keynotes // Workshops // Immersive, AC pipeline 3) created in ${fyLabel}${toDate}.${curTxt}`,
    },
    offsiteIncome: {
      value: money(cardsRow && cardsRow.offsite_won), n: (cardsRow && cardsRow.offsite_won_n) || 0,
      note: `Total value of WON MAG_Team_Offsite deals (JAYCEL, AC pipeline 5) created in ${fyLabel}${toDate}.${curTxt}`,
    },
  };

  const graphs = {
    'sales-enquiries': { title: 'Conference income by month', type: 'line', status: 'live',
      series: [{ label: 'Conference income', color: C.green, data: col(g3, 'won_val') }] },
    'conference': { title: 'Win rate per month', type: 'line', status: 'live',
      series: [{ label: 'Win rate %', color: C.blue, data: winRate }] },
    'inbound': { title: 'Inbound enquiries per month', type: 'bar', status: 'live',
      series: [{ label: 'Inbound enquiries', color: C.blue, data: col(lv, 'inbound_enq') }] },
    'outbound': { title: 'Outreach funnel per month', type: 'line', status: 'live',
      series: [
        { label: 'Outreach', color: C.blue, data: col(lv, 'outbound_total') },
        { label: 'Replied', color: C.orange, data: col(lv, 'outbound_replied') },
        { label: 'Won', color: C.green, data: col(lv, 'outbound_won') },
      ] },
    'post-conference': { title: 'Won deals & post-conference actions per month', type: 'line', status: 'live',
      series: [
        { label: 'Won deals', color: C.blue, data: col(lv, 'won_all') },
        { label: 'Gifts sent', color: C.orange, data: col(lv, 'gift') },
        { label: 'Video packages', color: C.purple, data: col(lv, 'vids') },
      ] },
    'trojan-horse': { title: 'Project Trojan Horse — debrief funnel per month', type: 'line', status: 'live',
      series: [
        { label: 'Trojan Horse deals', color: C.blue, data: col(t, 'total') },
        { label: 'Debrief organised', color: C.orange, data: col(t, 'debrief_org') },
        { label: 'Debrief delivered', color: C.green, data: col(t, 'debrief_delivered') },
      ] },
    'executive-x': { title: 'New Executive X deals by month', type: 'bar', status: 'live',
      series: [{ label: 'New Exec X deals', color: C.purple, data: col(ex, 'n') }] },
    'offsites-experiences': { title: 'Offsites & experiences — sample', type: 'mock', status: 'pending',
      series: [{ label: 'Sample', color: C.blue, data: months.map((_, i) => [36, 42, 50, 44, 58, 52, 48, 55, 60, 46, 52, 50][i] || 40) }] },
  };

  return {
    ...base, fys,
    cards,
    graphs,
    meta: { source: SRC, status: 'live', note: `${fyLabel}${toDate} · Supabase caches, refreshed daily.` },
  };
}
