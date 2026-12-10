// Marketing — Facebook main-card 28-day-window metric snapshots (Social Platforms › Facebook).
//
// Captures the headline Facebook main-card metrics as a DAILY time series of their trailing
// 28-day values, so the Meta-style main cards (Followers follows/unfollows/net, Views, Visits,
// Interactions, Video views) grow a real trend sparkline moving forward. It uses the SAME
// period=days_28 window that server/metrics/meta-fb-insights.js already proves works on this Page
// token — NOT the period=day daily-sum (unverified for page_media_view / page_video_views) — so
// every metric is captured uniformly and reliably.
//
// Self-refreshing (same trigger as the other meta-fb-* modules): on each read it upserts TODAY's
// snapshot (dedup on snapshot_date, coalesce so a transient Graph null never wipes a good value)
// and returns the full ascending series. Upsert-only, never destructive. Facebook only.

import { config, hasSource } from '../config.js';
import { q, supabaseConfigured } from '../providers/supabase.js';

const GRAPH = 'https://graph.facebook.com/v21.0';
const DAYS_RETURNED = 180;   // cap the series length handed to the frontend

const SRC =
  'Live (Meta Graph API → public.meta_fb_metric_daily): Facebook main-card metrics captured daily ' +
  'as their trailing 28-day values (period=days_28) — Follows (page_daily_follows_unique), Unfollows ' +
  '(page_daily_unfollows_unique), Views (page_media_view), Visits (page_views_total), Interactions ' +
  '(page_post_engagements), Video views (page_video_views) and Watch time (page_video_view_time, ms). ' +
  'One snapshot per day, captured moving forward on page view. Facebook only.';

const todayUtc = () => new Date().toISOString().slice(0, 10);

async function graphGet(path, params) {
  const url = new URL(GRAPH + path);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const r = await fetch(url, { signal: AbortSignal.timeout(12000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error ? j.error.message : `HTTP ${r.status}`);
  return j;
}

// A single metric's latest trailing-28-day value, isolated so one Meta deprecation can't null
// the rest. Mirrors meta-fb-insights.js's proven period=days_28 read.
async function metric28d(pageId, token, metric) {
  try {
    const ins = await graphGet(`/${pageId}/insights`, { metric, period: 'days_28', access_token: token });
    const vs = (ins.data && ins.data[0] && ins.data[0].values) || [];
    if (!vs.length) return null;
    const v = vs[vs.length - 1].value;
    return v == null || Number.isNaN(Number(v)) ? null : Number(v);
  } catch {
    return null;
  }
}

async function snapshotToday(pageId, token) {
  const [follows, unfollows, mediaViews, pageViews, interactions, videoViews, watchTimeMs] = await Promise.all([
    metric28d(pageId, token, 'page_daily_follows_unique'),
    metric28d(pageId, token, 'page_daily_unfollows_unique'),
    metric28d(pageId, token, 'page_media_view'),
    metric28d(pageId, token, 'page_views_total'),
    metric28d(pageId, token, 'page_post_engagements'),
    metric28d(pageId, token, 'page_video_views'),
    metric28d(pageId, token, 'page_video_view_time'),  // total watch time, ms
  ]);
  if (follows == null && unfollows == null && mediaViews == null && pageViews == null
      && interactions == null && videoViews == null && watchTimeMs == null) return;   // nothing to write
  await q(
    `insert into public.meta_fb_metric_daily
       (snapshot_date, follows, unfollows, media_views, page_views, interactions, video_views, video_watch_time_ms)
     values ($1::date, $2, $3, $4, $5, $6, $7, $8)
     on conflict (snapshot_date) do update set
       follows             = coalesce(excluded.follows,             meta_fb_metric_daily.follows),
       unfollows           = coalesce(excluded.unfollows,           meta_fb_metric_daily.unfollows),
       media_views         = coalesce(excluded.media_views,         meta_fb_metric_daily.media_views),
       page_views          = coalesce(excluded.page_views,          meta_fb_metric_daily.page_views),
       interactions        = coalesce(excluded.interactions,        meta_fb_metric_daily.interactions),
       video_views         = coalesce(excluded.video_views,         meta_fb_metric_daily.video_views),
       video_watch_time_ms = coalesce(excluded.video_watch_time_ms, meta_fb_metric_daily.video_watch_time_ms),
       captured_at         = now()`,
    [todayUtc(), follows, unfollows, mediaViews, pageViews, interactions, videoViews, watchTimeMs],
  );
}

export async function getMetaFbWindow() {
  if (!supabaseConfigured()) {
    return { data: [], meta: { status: 'pending', source: SRC, note: 'Supabase not configured.' } };
  }
  if (hasSource('meta')) {
    try {
      await snapshotToday(config.meta.pageId, config.meta.pageToken);
    } catch (err) {
      console.error('[meta-fb-window] snapshot failed:', err.message);
    }
  }
  const rows = await q(
    `select to_char(snapshot_date, 'YYYY-MM-DD') as date,
            follows, unfollows, media_views, page_views, interactions, video_views, video_watch_time_ms
       from public.meta_fb_metric_daily
      order by snapshot_date desc
      limit $1`,
    [DAYS_RETURNED],
  );
  const data = rows
    .map((r) => ({
      date: r.date,
      follows: r.follows == null ? null : Number(r.follows),
      unfollows: r.unfollows == null ? null : Number(r.unfollows),
      mediaViews: r.media_views == null ? null : Number(r.media_views),
      pageViews: r.page_views == null ? null : Number(r.page_views),
      interactions: r.interactions == null ? null : Number(r.interactions),
      videoViews: r.video_views == null ? null : Number(r.video_views),
      watchTimeMs: r.video_watch_time_ms == null ? null : Number(r.video_watch_time_ms),
    }))
    .reverse();   // ascending, oldest → newest

  return {
    data,
    meta: {
      status: data.length ? 'live' : 'pending',
      source: SRC,
      note: data.length
        ? `${data.length} daily 28-day-window snapshot(s).`
        : 'No snapshots yet — capturing from now on.',
    },
  };
}
