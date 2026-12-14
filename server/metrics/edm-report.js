// Marketing — EDM (ActiveCampaign Contact Performance + All Campaigns Performance).
//
// Backs public/edm.html (/api/marketing/edm). Plain SELECT of the latest row of
// public.edm_report_metrics — a daily snapshot cache filled by the Claude Code
// routine `edm-sync` (routines/edm-sync.md), which pulls the contact KPIs, list
// health (per-list active/total), the engagement segmentation and the account-level
// campaign summary + per-campaign rows from the ActiveCampaign MCP. The server only
// SELECTs the latest row — no source calls at request time.

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC =
  'Live: ActiveCampaign, via a daily Supabase snapshot (edm_report_metrics, filled by ' +
  'the edm-sync routine using the AC MCP). Contact totals, list health, engagement ' +
  'segmentation and per-window campaign reports are all from ActiveCampaign.';

// Latest snapshot row (most recent captured_at wins).
const LATEST_SQL = `
  SELECT total_contacts, active_contacts, nonactive_contacts, top_lists, segmentation,
         camp_count, camp_total_sends, camp_open_rate, camp_click_rate, camp_click_to_open_rate,
         camp_bounce_rate, camp_unsubscribe_rate, camp_total_unique_opens, camp_total_unique_clicks,
         camp_total_bounces, camp_total_unsubscribes, campaigns, campaign_windows, captured_at
  FROM public.edm_report_metrics
  ORDER BY captured_at DESC
  LIMIT 1`;

// Contact-total history: the last snapshot of each day (the table is append-only, so this is the
// trail the Compare deltas on the Contact KPI cards read — a past snapshot vs the latest one).
const HISTORY_SQL = `
  SELECT DISTINCT ON (captured_at::date)
         to_char(captured_at::date, 'YYYY-MM-DD') AS d,
         total_contacts, active_contacts, nonactive_contacts, segmentation
  FROM public.edm_report_metrics
  ORDER BY captured_at::date ASC, captured_at DESC`;

// "Enquiries from EDMs" KPI — new ActiveCampaign contacts whose captured lead channel is
// Email, counted by the Australian financial year of the contact's creation date (cdate).
// Mirrors social-enquiries.js. Straight from public.ac_new_contacts_src (the AC new-contact
// source mirror); i_query = ac_new_contacts_src where src_lead_channel = 'Email'.
const ENQ_SQL = `
  SELECT
    (CASE WHEN cdate IS NULL THEN NULL
          ELSE extract(year from cdate)::int
               + CASE WHEN extract(month from cdate) >= 7 THEN 1 ELSE 0 END
     END) AS fy_end,
    count(*)::int AS n
  FROM public.ac_new_contacts_src
  WHERE lower(src_lead_channel) = 'email'
  GROUP BY 1`;

function pending(note) {
  return {
    contact: { total: null, active: null, nonactive: null, lists: [], segmentation: [] },
    campaigns: { summary: null, rows: [] },
    enquiries: { total: 0, byFy: {} },
    capturedAt: null,
    meta: { status: 'pending', source: SRC, note },
  };
}

export async function getEdmReport() {
  if (!supabaseConfigured()) return pending('Supabase not configured.');

  const rows = await q(LATEST_SQL);
  if (!rows.length) return pending('No snapshot yet — run the edm-sync routine.');

  const r = rows[0];
  const n = (v) => (v == null ? null : Number(v));
  let history = [];
  try {
    history = (await q(HISTORY_SQL)).map((h) => {
      // Per-day engagement segments, computed the same way as the live Contact
      // segmentation card: engaged/quiet/dormant from the engagement-tag counts,
      // Not tagged = (total − active) + (active not in any band). Feeds the
      // Contact segmentation trend line graph on edm.html.
      const seg = {};
      (h.segmentation || []).forEach((s) => { seg[s.key] = Number(s.count) || 0; });
      const total = n(h.total_contacts), active = n(h.active_contacts);
      const engaged = seg.active || 0, quiet = seg.quiet || 0, dormant = seg.dormant || 0;
      const subscribed = Math.max((active || 0) - engaged - quiet - dormant, 0);
      const notTagged = Math.max((total || 0) - (active || 0), 0) + subscribed;
      const hasSeg = (h.segmentation || []).length > 0;
      return {
        d: h.d, total, active, nonactive: n(h.nonactive_contacts),
        engaged: hasSeg ? engaged : null,
        quiet: hasSeg ? quiet : null,
        dormant: hasSeg ? dormant : null,
        notTagged: hasSeg ? notTagged : null,
      };
    });
  } catch (err) {
    console.error('[edm-report] history failed:', err.message);   // deltas just degrade to "no data"
  }

  // EDM-sourced enquiries (lead channel = Email), bucketed by financial year.
  let enquiries = { total: 0, byFy: {} };
  try {
    for (const er of await q(ENQ_SQL)) {
      const nn = Number(er.n) || 0;
      enquiries.total += nn;
      if (er.fy_end != null) {
        const fy = Number(er.fy_end);
        enquiries.byFy[fy] = (enquiries.byFy[fy] || 0) + nn;
      }
    }
  } catch (err) {
    console.error('[edm-report] enquiries failed:', err.message);   // card degrades to "—"
    enquiries = null;
  }

  return {
    contact: {
      total: n(r.total_contacts),
      active: n(r.active_contacts),
      nonactive: n(r.nonactive_contacts),
      history,   // [{d,total,active,nonactive}] oldest → newest, one per day
      // List health — top lists by total size: active / total (non_deleted) plus the
      // per-list engagement bands (engaged/quiet/dormant/notTagged, summing to `active`)
      // when the snapshot carries them; null when a list hasn't been band-counted yet.
      lists: (r.top_lists || []).map((l) => ({
        name: l.name,
        active: n(l.active != null ? l.active : l.active_subscribers),
        total: n(l.total != null ? l.total : l.total_subscribers),
        engaged: n(l.engaged),
        quiet: n(l.quiet),
        dormant: n(l.dormant),
        notTagged: n(l.notTagged != null ? l.notTagged : l.not_tagged),
      })),
      // Engagement segmentation — counts of the AC engagement tags.
      segmentation: (r.segmentation || []).map((s) => ({
        key: s.key,
        label: s.label,
        count: n(s.count),
        tag: s.tag,
        desc: s.desc,
      })),
    },
    campaigns: {
      summary: {
        count: n(r.camp_count),
        totalSends: n(r.camp_total_sends),
        openRate: n(r.camp_open_rate),
        clickRate: n(r.camp_click_rate),
        clickToOpenRate: n(r.camp_click_to_open_rate),
        bounceRate: n(r.camp_bounce_rate),
        unsubscribeRate: n(r.camp_unsubscribe_rate),
        totalUniqueOpens: n(r.camp_total_unique_opens),
        totalUniqueClicks: n(r.camp_total_unique_clicks),
        totalBounces: n(r.camp_total_bounces),
        totalUnsubscribes: n(r.camp_total_unsubscribes),
      },
      rows: r.campaigns || [],
    },
    // EDM-sourced enquiries: { total, byFy:{<fyEnd>:n} } or null if the query failed.
    enquiries,
    // Per-window precomputed campaign data (fy22–fy27, 30d, 90d, 12m, all).
    // Each key maps to { summary, campaigns, from, to }. When present, the
    // frontend reads the matching window directly instead of filtering the
    // all-time rows by lastSent.
    campaignWindows: r.campaign_windows || {},
    capturedAt: r.captured_at,
    meta: { status: 'live', source: SRC, note: null },
  };
}
