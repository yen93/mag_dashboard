// Marketing Channel Items — the distinct VENDORS (line items) behind each "Spend by type"
// bucket, per month, with ex-GST spend amounts (except Wages, which are never exposed or
// displayed). Powers the drill-down modal on spend_roi.html: click a bar in the
// "Spend by type" chart → list the specific vendors under that type.
//
// Mirrors marketing-channel-summary.js's BY_TYPE bucketing EXACTLY (same LEFT JOIN +
// coalesce(type,'Uncategorized')) so the item list matches the bar it drills into. Each
// row carries a 'Mon-YYYY' month so the client can FY/range-filter it the same way the
// chart filters the bars.

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC = 'Live (Supabase): marketing_channel_monthly × marketing_channel_vendor_map (Xero bank txns)';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function monLabel(d) {
  const s = String(d).slice(0, 10);
  const [y, m] = s.split('-').map(Number);
  return `${MON[m - 1]}-${y}`;
}

// Distinct (type bucket, Xero account bucket, vendor, month) with summed ex-GST spend.
// Mirrors marketing-channel-summary.js's BY_TYPE and BY_ACCOUNT bucketing EXACTLY so
// both "By type" and "By account" drill-downs reconcile to the bar totals.
// In the JS mapping below, Wages spend is completely omitted so individual wage
// figures are never exposed in the API or to the client.
// 'Uncategorized' = unmapped vendors.
const SQL = `
  SELECT coalesce(m.type, 'Uncategorized') AS type,
         CASE c.account_code
           WHEN '302' THEN 'Advertising and marketing'
           WHEN '475' THEN 'Website Expenses'
           WHEN '332' THEN 'Software subscriptions'
           WHEN '411' THEN 'Printing, stationery & postage'
           WHEN '377' THEN 'WrkPod Staff'
           ELSE 'Account ' || c.account_code
         END AS account,
         c.account_code AS account_code,
         coalesce(nullif(btrim(c.vendor), ''), 'Unknown vendor') AS vendor,
         to_char(c.month, 'YYYY-MM-01') AS month,
         round(sum(c.amount), 2)::numeric AS amount
  FROM public.marketing_channel_monthly c
  LEFT JOIN public.marketing_channel_vendor_map m ON m.contact_id = c.contact_id
  GROUP BY 1, 2, 3, 4, 5`;

export async function getMarketingChannelItems() {
  if (!supabaseConfigured()) {
    return { items: [], meta: { source: SRC, status: 'pending', note: 'Supabase not configured (set SUPABASE_DB_URL).' } };
  }
  const rows = await q(SQL);
  const isWages = (t) => String(t || '').trim().toLowerCase() === 'wages';
  const items = rows.map((r) => {
    const item = {
      type: r.type,
      account: r.account,
      accountCode: r.account_code,
      vendor: r.vendor,
      month: monLabel(r.month),
    };
    if (!isWages(r.type) && r.amount != null) item.amount = Number(r.amount) || 0;
    return item;
  });
  return {
    items,
    meta: {
      source: SRC,
      status: items.length ? 'live' : 'pending',
      note: `${items.length} vendor-month item(s) across the marketing spend types.`,
    },
  };
}
