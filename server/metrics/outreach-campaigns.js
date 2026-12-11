// Marketing — Outreach Campaigns (partner campaign calendar).
//
// Reads public.outreach_campaigns (upsert-only mirror of the two Monday.com
// partner-outreach boards: Speakers Bureau 18419101508 + The Tailor 18418138814),
// filled weekly by the outreach-campaigns-sync routine (Monday MCP connector).
// Backs the per-partner campaigns tables + the chart month tooltips on
// public/email_partners.html (/api/marketing/outreach-campaigns).

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC = 'Supabase public.outreach_campaigns (Monday.com partner-outreach boards: ' +
  'Speakers Bureau + The Tailor), refreshed weekly by outreach-campaigns-sync';

const SQL = `
  SELECT
    item_id        AS "itemId",
    board_id       AS "boardId",
    partner,
    campaign_name  AS "name",
    to_char(target_date, 'YYYY-MM-DD') AS date,
    month,
    fy_end         AS "fyEnd",
    status,
    material,
    content_pillar AS "contentPillar",
    forwardable,
    group_title    AS "groupTitle",
    item_url       AS "url"
  FROM public.outreach_campaigns
  ORDER BY target_date DESC NULLS LAST, campaign_name`;

export async function getOutreachCampaigns() {
  if (!supabaseConfigured()) {
    return {
      campaigns: [],
      meta: { status: 'pending', source: SRC, note: 'Supabase not configured.' },
    };
  }

  const rows = await q(SQL);
  const campaigns = rows.map((r) => ({
    itemId: r.itemId,
    boardId: r.boardId,
    partner: r.partner,                 // 'tailor' | 'bureau'
    isTailor: r.partner === 'tailor',
    name: r.name || '',
    date: r.date || '',
    month: r.month || '',
    fyEnd: Number(r.fyEnd) || 0,
    fy: r.fyEnd ? `FY${String(r.fyEnd).slice(-2)}` : '',
    status: r.status || '',
    material: r.material || '',
    contentPillar: r.contentPillar || '',
    forwardable: r.forwardable || '',
    groupTitle: r.groupTitle || '',
    url: r.url || '',
  }));

  return {
    campaigns,
    meta: {
      status: campaigns.length ? 'live' : 'pending',
      source: SRC,
      note: campaigns.length ? null : 'No outreach campaigns found — run the outreach-campaigns-sync routine.',
    },
  };
}
