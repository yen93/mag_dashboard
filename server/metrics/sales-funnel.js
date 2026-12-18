// Sales › Overview — "Sales funnel against FY targets".
//
// Five rows are LIVE, counted for the CURRENT Australian financial year (Jul–Jun) from the
// pre-computed Supabase caches (no ActiveCampaign calls at request time):
//   • Demo calls       — sales_liv_deals with a demo booked (demo_date set OR demo_organised='yes')
//   • Inbound won deals — sales_liv_deals status='won' AND lead_type ILIKE 'inbound%'
//   • Outbound won deals— sales_liv_deals status='won' AND lead_type cold/social-media/prior
//   • Conferences won   — sales_liv_deals status='won' (every won LIV engagement)
//   • Debrief calls     — trojan_horse_deals debrief_call_organised='yes'
// (All counted by the deal's CREATED date falling in the current FY — the same fyEnd rule the
// Inbound / Outbound / Post-Conference / Trojan Horse tabs use.)
//
// The four DEPTH-of-funnel programmes (Executive X leaders, Leader X participants, Offsite
// programs, Leadership programs) have NO data source wired yet → returned status:'needs-setup'
// with value null (the frontend shows them as dashed "Not recorded of N" rows).
//
// Targets are the agreed FY2026 set, hardcoded below (there is no targets table yet) — edit
// TARGETS / FY_LABEL here if they change. The even-pace marker is computed from how far through
// the FY today is: pace(target) = round(target × elapsed-days / total-days-in-FY).

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC = 'Supabase cache (sales_liv_deals + trojan_horse_deals)';

// Agreed FY2026 funnel targets. FY_LABEL is shown in the card heading.
const FY_LABEL = 'FY2026';
const TARGETS = {
  demo: 100, inboundWon: 60, outboundWon: 20, conferencesWon: 80, debrief: 50,
  execXLeaders: 40, leaderXParticipants: 20, offsitePrograms: 15, leadershipPrograms: 5,
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];

// Current Australian financial year (Jul–Jun): FY-ending-year = month>=7 ? year+1 : year.
function auFyEnd(d) { return (d.getMonth() + 1) >= 7 ? d.getFullYear() + 1 : d.getFullYear(); }

// Distinct financial years present in the deal mirror (newest first) → the FY toggle options.
const FYS_SQL = `
  SELECT DISTINCT (CASE WHEN EXTRACT(MONTH FROM cdate) >= 7
                        THEN EXTRACT(YEAR FROM cdate) + 1
                        ELSE EXTRACT(YEAR FROM cdate) END)::int AS fy_end
  FROM public.activecampaign_deals WHERE cdate IS NOT NULL ORDER BY 1 DESC`;

// All five live counts in one round-trip, for the given fyEnd.
const SQL = `
  WITH liv AS (
    SELECT
      (CASE WHEN EXTRACT(MONTH FROM date_created) >= 7
            THEN EXTRACT(YEAR FROM date_created) + 1
            ELSE EXTRACT(YEAR FROM date_created) END)::int AS fy_end,
      (demo_date IS NOT NULL OR lower(COALESCE(demo_organised, '')) = 'yes') AS demo_booked,
      (status = 'won') AS won,
      lower(COALESCE(lead_type, '')) AS lt
    FROM public.sales_liv_deals
    WHERE date_created IS NOT NULL
  ),
  th AS (
    SELECT
      (CASE WHEN EXTRACT(MONTH FROM date_created) >= 7
            THEN EXTRACT(YEAR FROM date_created) + 1
            ELSE EXTRACT(YEAR FROM date_created) END)::int AS fy_end,
      (lower(COALESCE(debrief_call_organised, '')) = 'yes') AS debrief_yes
    FROM public.trojan_horse_deals
    WHERE date_created IS NOT NULL
  )
  SELECT
    (SELECT count(*) FROM liv WHERE fy_end = $1 AND demo_booked)::int AS demo_calls,
    (SELECT count(*) FROM liv WHERE fy_end = $1 AND won AND lt LIKE 'inbound%')::int AS inbound_won,
    (SELECT count(*) FROM liv WHERE fy_end = $1 AND won
       AND (lt LIKE '%cold%' OR lt LIKE '%social media%' OR lt LIKE '%prior%'))::int AS outbound_won,
    (SELECT count(*) FROM liv WHERE fy_end = $1 AND won)::int AS conferences_won,
    (SELECT count(*) FROM th  WHERE fy_end = $1 AND debrief_yes)::int AS debrief_calls`;

export async function getSalesFunnel(fyArg) {
  const now = new Date();
  const currentFyEnd = auFyEnd(now);
  const fyEnd = Number.isInteger(fyArg) ? fyArg : currentFyEnd;
  const isCurrent = fyEnd === currentFyEnd;
  const fyLabel = 'FY' + String(fyEnd).slice(-2);

  // Even-pace fraction: for the CURRENT FY = elapsed days / total days (pace marker tracks today);
  // a COMPLETED past FY is fully elapsed (frac 1); a future FY is 0.
  const fyStartMs = Date.UTC(fyEnd - 1, 6, 1);     // 1 Jul (FY start)
  const fyNextMs = Date.UTC(fyEnd, 6, 1);          // 1 Jul next year (FY end)
  const totalDays = Math.round((fyNextMs - fyStartMs) / 86400000);
  const frac = isCurrent
    ? (totalDays ? Math.max(0, Math.min(totalDays, Math.floor((Date.now() - fyStartMs) / 86400000))) / totalDays : 0)
    : (fyEnd < currentFyEnd ? 1 : 0);
  const pace = (target) => Math.round(target * frac);
  const dateLabel = isCurrent ? (now.getDate() + ' ' + MONTHS[now.getMonth()]) : ('end of ' + fyLabel);

  // Pull the five live counts; on any failure fall back to pending so the page still renders.
  let counts = null;
  let fys = [];
  let status = 'live';
  let note = `Counts for ${fyLabel}${isCurrent ? ' (to date)' : ''} · Supabase caches, refreshed daily. Black line = even pace to ${dateLabel}.`;
  if (!supabaseConfigured()) {
    status = 'pending';
    note = 'Supabase not configured (set SUPABASE_DB_URL).';
  } else {
    try {
      const [[r], fysRows] = await Promise.all([q(SQL, [fyEnd]), q(FYS_SQL)]);
      counts = r || {};
      fys = (fysRows || []).map((x) => ({ fyEnd: x.fy_end, fy: 'FY' + String(x.fy_end).slice(-2) }));
      if (!fys.some((f) => f.fyEnd === currentFyEnd)) fys.unshift({ fyEnd: currentFyEnd, fy: 'FY' + String(currentFyEnd).slice(-2) });
    } catch (err) {
      status = 'pending';
      note = 'Could not read the sales caches: ' + err.message;
    }
  }

  // live(target, value) → a wired row; needs(target) → an unwired "Not recorded" row.
  const liveRow = (key, name, target, value) => ({
    key, name, target,
    value: (value === null || value === undefined) ? null : Number(value),
    pace: pace(target),
    status: (counts ? 'live' : 'needs-setup'),
  });
  const needsRow = (key, name, target) => ({ key, name, target, value: null, pace: null, status: 'needs-setup' });

  const c = counts || {};
  const sections = [
    {
      title: 'Top of funnel',
      rows: [
        liveRow('demo', 'Demo calls', TARGETS.demo, c.demo_calls),
        liveRow('inboundWon', 'Inbound won deals', TARGETS.inboundWon, c.inbound_won),
        liveRow('outboundWon', 'Outbound won deals', TARGETS.outboundWon, c.outbound_won),
        liveRow('conferencesWon', 'Conferences won', TARGETS.conferencesWon, c.conferences_won),
      ],
    },
    {
      title: 'Depth of funnel',
      rows: [
        liveRow('debrief', 'Debrief calls', TARGETS.debrief, c.debrief_calls),
        needsRow('execXLeaders', 'Executive X leaders', TARGETS.execXLeaders),
        needsRow('leaderXParticipants', 'Leader X participants', TARGETS.leaderXParticipants),
        needsRow('offsitePrograms', 'Offsite programs', TARGETS.offsitePrograms),
        needsRow('leadershipPrograms', 'Leadership programs', TARGETS.leadershipPrograms),
      ],
    },
  ];

  return {
    asOf: new Date().toISOString(),
    fyEnd,
    fyLabel,
    isCurrent,
    fys,
    targetsLabel: FY_LABEL,
    pace: { fraction: frac, dateLabel },
    sections,
    meta: { source: SRC, status, note },
  };
}
