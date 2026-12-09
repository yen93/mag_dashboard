// Marketing — Facebook end-of-month ABSOLUTE follower reconstruction (Social Platforms tab).
//
// The Meta Graph API exposes no historical "total followers at month-end" metric — the page_fans
// time-series is deprecated. But page_daily_follows_unique / page_daily_unfollows_unique are still
// live and, unlike reach, have NO 30-day range cap, so a monthly NET change (follows − unfollows)
// can be summed for any past month Meta still retains (~2 years). We already cache that net change
// per month in public.meta_fb_monthly. This module anchors on the LIVE current total follower
// count and walks BACKWARD month-by-month, subtracting each month's net change, to reconstruct an
// end-of-month absolute follower series as far back as the data reaches. On each cache-miss it also
// (a) refreshes the current + previous month and (b) extends the backfill of meta_fb_monthly one
// batch further back, until Meta returns no data (the retention wall) or a 48-month floor.
//
// FACEBOOK ONLY. Instagram cannot be reconstructed the same way — it exposes no unfollows metric
// and follower_count is last-30-days only, so there is no multi-month net history to walk back
// through. Instagram (and LinkedIn, which has no historical follower API at all) can only
// accumulate forward from the weekly Apify snapshots in public.social_platform_stats.

import { config, hasSource } from '../config.js';
import { q, supabaseConfigured } from '../providers/supabase.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const FLOOR_MONTHS = 48;          // never walk the backfill past 4 years ago
const MAX_COLD_PER_CALL = 24;     // cap cold months backfilled in a single request (amortised over calls)
const REFRESH_MONTHS = 2;         // current + previous month refreshed on each cache-miss

const SRC =
  'Reconstructed (Meta Graph API → public.meta_fb_monthly): Facebook end-of-month follower totals, ' +
  'built by anchoring on the live current follower count and walking backward through each month\'s ' +
  'net change (page_daily_follows_unique − page_daily_unfollows_unique, which have no 30-day cap). ' +
  'Facebook only — Instagram exposes no unfollows metric and follower_count is last-30-days only, ' +
  'so its follower history cannot be reconstructed.';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const ym = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;

async function graphGet(path, params) {
  const url = new URL(GRAPH + path);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error ? j.error.message : `HTTP ${r.status}`);
  return j;
}

// Sum of a daily Page metric over one full calendar month (daily follows/unfollows have no 30-day cap).
async function monthSum(pageId, token, metric, monthStart) {
  const y = monthStart.getUTCFullYear();
  const m = monthStart.getUTCMonth();
  const nextMonth = new Date(Date.UTC(y, m + 1, 1));
  const j = await graphGet(`/${pageId}/insights`, {
    metric, period: 'day', since: ymd(monthStart), until: ymd(nextMonth), access_token: token,
  });
  const values = (j.data && j.data[0] && j.data[0].values) || [];
  if (!values.length) return null;
  return values.reduce((s, v) => s + (Number(v.value) || 0), 0);
}

async function upsertMonth(monthStart, follows, unfollows) {
  await q(
    `insert into public.meta_fb_monthly (month_start, follows, unfollows)
     values ($1::date, $2, $3)
     on conflict (month_start) do update
       set follows = excluded.follows, unfollows = excluded.unfollows, captured_at = now()`,
    [ymd(monthStart), follows, unfollows],
  );
}

// Refresh the current + previous month so the anchor month and the newest completed month stay current.
async function refreshRecentMonths(pageId, token) {
  const now = new Date();
  for (let i = REFRESH_MONTHS - 1; i >= 0; i--) {
    const ms = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    try {
      const [follows, unfollows] = await Promise.all([
        monthSum(pageId, token, 'page_daily_follows_unique', ms),
        monthSum(pageId, token, 'page_daily_unfollows_unique', ms),
      ]);
      if (follows == null && unfollows == null) continue;
      await upsertMonth(ms, follows, unfollows);
    } catch (err) {
      console.error('[meta-fb-followers] refresh', ym(ms), 'failed:', err.message);
    }
  }
}

// Walk BACKWARD from the oldest cached month, filling older months until Meta returns no data (the
// retention wall) or the floor is reached. Idempotent: filled months are skipped on later calls, and
// once the wall is hit each later call makes only a cheap 2-call probe before stopping.
async function backfillOlderMonths(pageId, token) {
  const row = (await q(`select to_char(min(month_start), 'YYYY-MM-DD') as mn from public.meta_fb_monthly`))[0];
  const now = new Date();
  const floor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - FLOOR_MONTHS, 1));
  let cursor;
  if (row && row.mn) {
    const d = new Date(row.mn + 'T00:00:00Z');
    cursor = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  } else {
    cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  }
  let cold = 0;
  while (cursor >= floor && cold < MAX_COLD_PER_CALL) {
    let follows = null;
    let unfollows = null;
    try {
      [follows, unfollows] = await Promise.all([
        monthSum(pageId, token, 'page_daily_follows_unique', cursor),
        monthSum(pageId, token, 'page_daily_unfollows_unique', cursor),
      ]);
    } catch (err) {
      console.error('[meta-fb-followers] backfill', ym(cursor), 'failed:', err.message);
      break;
    }
    if (follows == null && unfollows == null) break;   // hit the retention wall
    await upsertMonth(cursor, follows, unfollows);
    cold += 1;
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() - 1, 1));
  }
}

async function liveFollowers(pageId, token) {
  const prof = await graphGet(`/${pageId}`, { fields: 'followers_count,fan_count', access_token: token });
  if (prof.followers_count != null) return Number(prof.followers_count);
  if (prof.fan_count != null) return Number(prof.fan_count);
  return null;
}

export async function getMetaFbFollowers() {
  if (!supabaseConfigured()) {
    return { data: [], anchor: null, meta: { status: 'pending', source: SRC, note: 'Supabase not configured.' } };
  }

  let anchor = null;
  if (hasSource('meta')) {
    const { pageId, pageToken } = config.meta;
    try { await refreshRecentMonths(pageId, pageToken); } catch (err) { console.error('[meta-fb-followers] refresh batch:', err.message); }
    try { await backfillOlderMonths(pageId, pageToken); } catch (err) { console.error('[meta-fb-followers] backfill batch:', err.message); }
    try { anchor = await liveFollowers(pageId, pageToken); } catch (err) { console.error('[meta-fb-followers] live followers:', err.message); }
  }

  const rows = await q(
    `select to_char(month_start, 'YYYY-MM') as ym, follows, unfollows
       from public.meta_fb_monthly
      order by month_start asc`,
  );
  if (!rows.length) {
    return { data: [], anchor, meta: { status: 'pending', source: SRC, note: 'No Facebook monthly net-change data cached yet.' } };
  }

  // Without a live anchor the absolute series cannot be pinned, so report pending rather than guess.
  if (anchor == null) {
    return {
      data: [], anchor: null,
      meta: {
        status: 'pending', source: SRC,
        note: 'Live follower count unavailable (Meta token missing or Graph unreachable) — cannot anchor the reconstruction.',
      },
    };
  }

  const net = {};
  rows.forEach((r) => {
    const f = r.follows == null ? null : Number(r.follows);
    const u = r.unfollows == null ? null : Number(r.unfollows);
    net[r.ym] = (f == null && u == null) ? null : (f || 0) - (u || 0);
  });
  const monthsAsc = rows.map((r) => r.ym);
  const curYm = ym(new Date());

  // eom(newest completed month) = anchor − net(current month-to-date); then eom(m-1) = eom(m) − net(m).
  const points = [{ month: curYm, followers: anchor }];   // current (incomplete) month: plot the live total
  const completedDesc = monthsAsc.filter((m) => m < curYm).reverse();  // newest completed first
  let eom = anchor - (net[curYm] || 0);
  for (const m of completedDesc) {
    points.push({ month: m, followers: Math.round(eom) });
    eom -= (net[m] || 0);
  }
  points.sort((a, b) => a.month.localeCompare(b.month));   // ascending for the chart

  return {
    data: points,
    anchor,
    meta: {
      status: 'live',
      source: SRC,
      note: `${points.length} months of reconstructed Facebook end-of-month followers (from ${points[0].month}); anchored on the live total of ${anchor}.`,
    },
  };
}
