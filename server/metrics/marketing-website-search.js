// Marketing — Website & Search.
//
// Live metrics for public/website_search.html:
//
// 1. Primary enquiries (total / organic / cpc):
//    DEFINITION (per the owner): counts ONLY leads that correspond to a real,
//    existing saved ActiveCampaign contact. Source = public.ga4_ac_contact_source
//    (GA4 & Ads leads matched to AC), restricted to rows whose contact_id actually
//    exists in public.activecampaign_contacts — this drops the synthetic
//    'roas-<deal_id>' rows and anything not backed by a saved contact. One matched
//    contact = one enquiry.
//
// 2. organicAll ("Organic enquiries incl. unmatched"):
//    Organic-medium website FORM conversions from public.ga4_ac_event_matches,
//    counting EVERY organic form event — matched to an AC contact OR not.
//    Enquiry form events only (form_submit / Contact_Form_Submit_Alt /
//    form_submissions / Form_submission_thankyou_1).
//
// 3. Website sessions + Visits from AI tools:
//    Latest weekly snapshot per Australian FY from
//    public.ga4_website_traffic_snapshots (filled weekly by the
//    ga4-website-traffic-sync edge function via the GA4 Data API runReport).
//    The same sync also fills public.ga4_website_traffic_monthly (one row per
//    calendar month) → returned as `trafficByMonth` for the traffic chart's
//    "Monthly" view. Monthly sums reconcile with the per-FY snapshot totals.
//
// 4. New Google reviews:
//    Per-FY count and average star rating from public.google_reviews (by
//    review_create_time).
//
// 5. Phone enquiries (click-to-call):
//    Monthly GA4 `click_to_call` (phone-number click) events by channel per AU FY,
//    from public.ga4_click_to_call_monthly (weekly GA4 Data API snapshot via the
//    ga4-click-to-call-sync edge function). Powers the "Phone enquiries" KPI card +
//    the "Phone enquiries · Click-to-call" trend chart and by-channel table.
//
// 6. Time spent on the website (page engagement):
//    Per-(month, page) GA4 `userEngagementDuration` (seconds) + `screenPageViews`
//    from public.ga4_page_engagement_monthly (weekly GA4 Data API snapshot via the
//    ga4-page-engagement-sync edge function; top 40 pages/month). Returned as
//    `pageEngagement` = { byMonth (monthly time-on-site totals), pages (top 20/month
//    for the drill table) }. Powers the "Time spent on the website" graph + its
//    click-a-month top-pages table on website_search.html.

import { q, supabaseConfigured } from '../providers/supabase.js';

// Fixed channel order for the click-to-call breakdown (matches the edge function's buckets).
const C2C_CHANNELS = ['Google Ads', 'Bing Ads', 'Organic', 'Direct', 'Other'];

const SRC =
  'Live (Supabase): website sessions + AI-tool visits from public.ga4_website_traffic_snapshots ' +
  '(weekly GA4 Data API snapshot per AU FY); enquiries (total/organic/cpc) = GA4 & Ads leads ' +
  '(ga4_ac_contact_source) attributable to Google/Bing search or paid ads, excluding test/internal; ' +
  'organic incl. unmatched = ' +
  'all organic-medium website form conversions from ga4_ac_event_matches; Google reviews from ' +
  'public.google_reviews (review_create_time, star_rating); phone enquiries = GA4 click_to_call ' +
  'events by channel from public.ga4_click_to_call_monthly; time spent on the website = GA4 ' +
  'userEngagementDuration by page/month from public.ga4_page_engagement_monthly.';

// ---- Shared "enquiry" definition (one source of truth for every enquiry query) ----
// An enquiry on this page = a GA4/Ads contact-source row attributable to Google/Bing
// search or paid ads — source / channel / medium contains organic / bing / google /
// cpc, OR the row is flagged a Google Ads lead (google_ads_ac_field = 'Yes') — EXCLUDING
// obvious test rows and internal staff (name contains "test", or an @myadventuregroup
// email). Identity + the exclude read activecampaign_contacts via a LEFT JOIN (alias c),
// so rows with no saved contact are still counted. Every query below (per-FY cards,
// per-month line, custom-range roll-up, and the detail table) uses BOTH clauses, so the
// KPI cards, the chart's Enquiries line and the "All enquiries" table all reconcile.
const ENQ_WHERE = `(
       cs.source ILIKE '%organic%' OR cs.source ILIKE '%bing%'
    OR cs.source ILIKE '%google%'  OR cs.source ILIKE '%cpc%'
    OR cs.channel ILIKE '%bing%'   OR cs.channel ILIKE '%google%'
    OR cs.channel ILIKE '%cpc%'    OR cs.channel ILIKE '%organic%'
    OR cs.medium ILIKE '%bing%'    OR cs.medium ILIKE '%google%'
    OR cs.medium ILIKE '%cpc%'     OR cs.medium ILIKE '%organic%'
    OR cs.google_ads_ac_field = 'Yes'
  )`;
const ENQ_EXCLUDE = `NOT (
       btrim(coalesce(c."firstName", '') || ' ' || coalesce(c."lastName", '')) ILIKE '%test%'
    OR coalesce(c.email, cs.email, '') ILIKE '%myadventuregroup%'
  )`;

// Primary enquiries = the shared enquiry set, split by medium, per FY.
const MATCHED_SQL = `
  WITH e AS (
    SELECT
      cs.fy,
      CASE WHEN cs.fy ~ '^FY[0-9]{2}$' THEN 2000 + right(cs.fy, 2)::int END AS fy_end,
      lower(coalesce(cs.medium, '')) AS med
    FROM public.ga4_ac_contact_source cs
    LEFT JOIN public.activecampaign_contacts c ON c.id::text = cs.contact_id
    WHERE cs.fy IS NOT NULL
      AND ${ENQ_WHERE}
      AND ${ENQ_EXCLUDE}
  )
  SELECT
    fy,
    fy_end                                   AS "fyEnd",
    count(*)                                 AS total,
    count(*) FILTER (WHERE med = 'organic')  AS organic,
    count(*) FILTER (WHERE med LIKE '%cpc%') AS cpc
  FROM e
  GROUP BY fy, fy_end
  ORDER BY fy_end`;

// Per-enquiry DETAIL list for the "All enquiries" table — the shared enquiry set
// (ENQ_WHERE + ENQ_EXCLUDE), with the contact's identity + attribution. One row per
// contact_source row; newest first. Its length equals the Enquiries KPI card count.
const ENQUIRY_LIST_SQL = `
  SELECT
    cs.contact_id                                 AS "contactId",
    NULLIF(btrim(c."firstName"), '')              AS "firstName",
    NULLIF(btrim(c."lastName"), '')               AS "lastName",
    COALESCE(NULLIF(btrim(c.email), ''), NULLIF(btrim(cs.email), '')) AS email,
    NULLIF(btrim(c.phone), '')                    AS phone,
    COALESCE(NULLIF(btrim(c.orgname), ''), NULLIF(btrim(c.organization), '')) AS company,
    NULLIF(btrim(cs.channel), '')                 AS channel,
    NULLIF(btrim(cs.source), '')                  AS source,
    NULLIF(btrim(cs.medium), '')                  AS medium,
    NULLIF(btrim(cs.campaign), '')                AS campaign,
    NULLIF(btrim(cs.google_ads_ac_field), '')     AS "googleAdsAcField",
    cs.confidence                                 AS confidence,
    cs.fy                                          AS fy,
    CASE WHEN cs.fy ~ '^FY[0-9]{2}$' THEN 2000 + right(cs.fy, 2)::int END AS "fyEnd",
    to_char(cs.cdate, 'YYYY-MM-DD')               AS "date"
  FROM public.ga4_ac_contact_source cs
  LEFT JOIN public.activecampaign_contacts c ON c.id::text = cs.contact_id
  WHERE ${ENQ_WHERE}
    AND ${ENQ_EXCLUDE}
  ORDER BY cs.cdate DESC NULLS LAST`;

// Organic enquiries INCL. unmatched = every organic-medium website form conversion
// (matched to an AC contact or not), per FY, from the event-level matches table.
const ORGANIC_ALL_SQL = `
  WITH e AS (
    SELECT
      event_count,
      (extract(year FROM event_time)::int
        + CASE WHEN extract(month FROM event_time) >= 7 THEN 1 ELSE 0 END) AS fy_end
    FROM public.ga4_ac_event_matches
    WHERE medium = 'organic'
      AND event_kind = 'ga4_form'
      AND event_name IN ('form_submit', 'Contact_Form_Submit_Alt', 'form_submissions', 'Form_submission_thankyou_1')
  )
  SELECT
    'FY' || lpad((fy_end - 2000)::text, 2, '0') AS fy,
    fy_end                                       AS "fyEnd",
    coalesce(sum(event_count), 0)                AS organic_all
  FROM e
  GROUP BY fy_end
  ORDER BY fy_end`;

// Latest weekly snapshot per FY for Website sessions + Visits from AI tools.
const TRAFFIC_SNAPSHOT_SQL = `
  SELECT DISTINCT ON (fy_end)
    'FY' || lpad((fy_end - 2000)::text, 2, '0') AS fy,
    fy_end                                       AS "fyEnd",
    to_char(snapshot_date, 'YYYY-MM-DD')         AS "snapshotDate",
    website_sessions                             AS sessions,
    ai_tool_visits                               AS "aiVisits",
    ai_sources_breakdown                         AS "aiSources"
  FROM public.ga4_website_traffic_snapshots
  ORDER BY fy_end, snapshot_date DESC`;

// Per-MONTH website sessions + AI-tool visits (the "Monthly" view of the traffic chart).
// One row per calendar month from public.ga4_website_traffic_monthly (same GA4 pull as the
// FY snapshot, before FY roll-up). Starts Apr 2023 (GA4 go-live); sums reconcile per FY.
const TRAFFIC_MONTHLY_SQL = `
  SELECT
    year_month                                   AS "yearMonth",
    to_char(month_start, 'YYYY-MM')              AS "month",
    fy_end                                       AS "fyEnd",
    'FY' || lpad((fy_end - 2000)::text, 2, '0')  AS fy,
    website_sessions                             AS sessions,
    ai_tool_visits                               AS "aiVisits",
    ai_sources_breakdown                         AS "aiSources"
  FROM public.ga4_website_traffic_monthly
  ORDER BY year_month`;

// "Time spent on the website" per month = SUM of per-page user-engagement seconds
// (GA4 attributes engagement to the page it happened on, so the stored top-40 pages
// sum back to the month's site total at this site's low page cardinality).
const PAGE_ENGAGEMENT_MONTH_SQL = `
  SELECT
    year_month                       AS "yearMonth",
    to_char(month_start, 'YYYY-MM')  AS "month",
    fy_label                         AS fy,
    fy_end                           AS "fyEnd",
    sum(engagement_seconds)::bigint  AS seconds,
    sum(page_views)::bigint          AS views
  FROM public.ga4_page_engagement_monthly
  GROUP BY year_month, month_start, fy_label, fy_end
  ORDER BY year_month`;

// Top pages (by engagement time) per month for the click-to-drill table — top 20/month.
const PAGE_ENGAGEMENT_PAGES_SQL = `
  WITH ranked AS (
    SELECT
      year_month, month_start, fy_label, fy_end, page_path, page_title,
      engagement_seconds, page_views,
      row_number() OVER (
        PARTITION BY year_month
        ORDER BY engagement_seconds DESC, page_views DESC
      ) AS rn
    FROM public.ga4_page_engagement_monthly
  )
  SELECT
    year_month                       AS "yearMonth",
    to_char(month_start, 'YYYY-MM')  AS "month",
    fy_label                         AS fy,
    fy_end                           AS "fyEnd",
    page_path                        AS "pagePath",
    page_title                       AS "pageTitle",
    engagement_seconds               AS seconds,
    page_views                       AS views
  FROM ranked
  WHERE rn <= 20
  ORDER BY year_month, seconds DESC`;

// "Website downloads" per month = SUM of per-file GA4 file_download counts.
const DOWNLOADS_MONTH_SQL = `
  SELECT
    year_month                       AS "yearMonth",
    to_char(month_start, 'YYYY-MM')  AS "month",
    fy_label                         AS fy,
    fy_end                           AS "fyEnd",
    sum(downloads)::bigint           AS downloads,
    count(*)::int                    AS files
  FROM public.ga4_file_downloads_monthly
  GROUP BY year_month, month_start, fy_label, fy_end
  ORDER BY year_month`;

// Per-(month, file) download rows for the top-files table. Low cardinality (~250 rows
// total), so all are returned; the client aggregates per file across the selected period.
const DOWNLOADS_FILES_SQL = `
  SELECT
    year_month                       AS "yearMonth",
    to_char(month_start, 'YYYY-MM')  AS "month",
    fy_label                         AS fy,
    fy_end                           AS "fyEnd",
    file_path                        AS "filePath",
    file_extension                   AS ext,
    page_path                        AS "pagePath",
    downloads
  FROM public.ga4_file_downloads_monthly
  ORDER BY year_month, downloads DESC`;

// Google reviews count + average star rating per AU FY.
const REVIEWS_SQL = `
  WITH r AS (
    SELECT
      (extract(year FROM review_create_time)::int
        + CASE WHEN extract(month FROM review_create_time) >= 7 THEN 1 ELSE 0 END) AS fy_end,
      NULLIF(star_rating, '')::numeric AS stars
    FROM public.google_reviews
    WHERE review_create_time IS NOT NULL
  )
  SELECT
    'FY' || lpad((fy_end - 2000)::text, 2, '0') AS fy,
    fy_end                                       AS "fyEnd",
    count(*)                                     AS reviews,
    round(avg(stars), 2)                         AS "avgStars"
  FROM r
  GROUP BY fy_end
  ORDER BY fy_end`;

// Monthly GA4 click_to_call events by channel (phone enquiries). One row per
// (year_month, channel); the page aggregates per FY (KPI + table) and plots the
// monthly stacked trend. Monthly granularity only — not range-filterable.
const CLICK_TO_CALL_SQL = `
  SELECT
    year_month                                   AS "yearMonth",
    (substr(year_month, 1, 4) || '-' || substr(year_month, 5, 2)) AS "month",
    channel,
    fy_end                                       AS "fyEnd",
    'FY' || lpad((fy_end - 2000)::text, 2, '0')  AS fy,
    events::int                                  AS events
  FROM public.ga4_click_to_call_monthly
  ORDER BY year_month, channel`;

// Monthly enquiries (total / organic / cpc) by AU FY — the per-month series the
// Compare toggle windows so "vs previous period" genuinely differs from "vs last
// year" on the partial current FY (mirrors marketing.html's byMonth windowing).
// FY grouped from cdate (same basis as the generated cs.fy used by MATCHED_SQL),
// so the per-FY sums reconcile with the annual cards.
const MATCHED_MONTH_SQL = `
  WITH e AS (
    SELECT
      to_char(date_trunc('month', cs.cdate), 'YYYY-MM') AS month,
      (extract(year FROM cs.cdate)::int
        + CASE WHEN extract(month FROM cs.cdate) >= 7 THEN 1 ELSE 0 END) AS fy_end,
      lower(coalesce(cs.medium, '')) AS med
    FROM public.ga4_ac_contact_source cs
    LEFT JOIN public.activecampaign_contacts c ON c.id::text = cs.contact_id
    WHERE cs.cdate IS NOT NULL
      AND ${ENQ_WHERE}
      AND ${ENQ_EXCLUDE}
  )
  SELECT
    month,
    fy_end                                   AS "fyEnd",
    count(*)                                 AS total,
    count(*) FILTER (WHERE med = 'organic')  AS organic,
    count(*) FILTER (WHERE med LIKE '%cpc%') AS cpc
  FROM e
  GROUP BY month, fy_end
  ORDER BY month`;

// Monthly Google reviews (count + star sum/count) by AU FY — lets the Compare
// toggle window the average-rating delta (windowed weighted avg = sumStars/starCount).
const REVIEWS_MONTH_SQL = `
  WITH r AS (
    SELECT
      to_char(date_trunc('month', review_create_time), 'YYYY-MM') AS month,
      (extract(year FROM review_create_time)::int
        + CASE WHEN extract(month FROM review_create_time) >= 7 THEN 1 ELSE 0 END) AS fy_end,
      NULLIF(star_rating, '')::numeric AS stars
    FROM public.google_reviews
    WHERE review_create_time IS NOT NULL
  )
  SELECT
    month,
    fy_end            AS "fyEnd",
    count(*)          AS reviews,
    sum(stars)        AS "sumStars",
    count(stars)      AS "starCount"
  FROM r
  GROUP BY month, fy_end
  ORDER BY month`;

// Build the click-to-call payload section from the raw (month, channel) rows:
// { channels, byMonth:[{month,fy,fyEnd,channels{},total}], byFy:{FY:{fyEnd,total,channels{}}}, total:{total,channels{}} }
function buildClickToCall(rows) {
  const zeroCh = () => Object.fromEntries(C2C_CHANNELS.map((c) => [c, 0]));
  const byMonthMap = new Map();          // 'YYYY-MM' -> {month, fy, fyEnd, channels, total}
  const byFy = {};                       // 'FY27' -> {fyEnd, total, channels}
  const total = { total: 0, channels: zeroCh() };

  for (const r of rows) {
    const ev = Number(r.events) || 0;
    const ch = C2C_CHANNELS.includes(r.channel) ? r.channel : 'Other';

    let m = byMonthMap.get(r.month);
    if (!m) { m = { month: r.month, fy: r.fy, fyEnd: Number(r.fyEnd), channels: zeroCh(), total: 0 }; byMonthMap.set(r.month, m); }
    m.channels[ch] += ev; m.total += ev;

    if (!byFy[r.fy]) byFy[r.fy] = { fyEnd: Number(r.fyEnd), total: 0, channels: zeroCh() };
    byFy[r.fy].channels[ch] += ev; byFy[r.fy].total += ev;

    total.channels[ch] += ev; total.total += ev;
  }

  const byMonth = [...byMonthMap.values()].sort((a, b) => a.month.localeCompare(b.month));
  return { channels: C2C_CHANNELS.slice(), byMonth, byFy, total };
}

// ---- Custom date-range variants (day-level; $1=from, $2=to, 'YYYY-MM-DD' or null) ----
// Only the genuinely dated sources are range-filterable: AC-matched enquiries (cs.cdate),
// organic-incl-unmatched (event_time), Google reviews (review_create_time). The weekly
// cumulative traffic snapshot (sessions / AI-tool visits) has no sub-FY history, so it is
// NOT computed here — the page greys those tiles while a custom range is active.
const MATCHED_RANGE_SQL = `
  WITH e AS (
    SELECT lower(coalesce(cs.medium, '')) AS med
    FROM public.ga4_ac_contact_source cs
    LEFT JOIN public.activecampaign_contacts c ON c.id::text = cs.contact_id
    WHERE cs.cdate IS NOT NULL
      AND ($1::date IS NULL OR cs.cdate::date >= $1::date)
      AND ($2::date IS NULL OR cs.cdate::date <= $2::date)
      AND ${ENQ_WHERE}
      AND ${ENQ_EXCLUDE}
  )
  SELECT count(*)                                 AS total,
         count(*) FILTER (WHERE med = 'organic')  AS organic,
         count(*) FILTER (WHERE med LIKE '%cpc%') AS cpc
  FROM e`;

const ORGANIC_ALL_RANGE_SQL = `
  SELECT coalesce(sum(event_count), 0) AS organic_all
  FROM public.ga4_ac_event_matches
  WHERE medium = 'organic' AND event_kind = 'ga4_form'
    AND event_name IN ('form_submit', 'Contact_Form_Submit_Alt', 'form_submissions', 'Form_submission_thankyou_1')
    AND ($1::date IS NULL OR event_time::date >= $1::date)
    AND ($2::date IS NULL OR event_time::date <= $2::date)`;

const REVIEWS_RANGE_SQL = `
  WITH r AS (
    SELECT NULLIF(star_rating, '')::numeric AS stars
    FROM public.google_reviews
    WHERE review_create_time IS NOT NULL
      AND ($1::date IS NULL OR review_create_time::date >= $1::date)
      AND ($2::date IS NULL OR review_create_time::date <= $2::date)
  )
  SELECT count(*) AS reviews, round(avg(stars), 2) AS "avgStars" FROM r`;

async function rangeRollup(from, to) {
  const n = (v) => Number(v) || 0;
  const [m, oa, rv] = await Promise.all([
    q(MATCHED_RANGE_SQL, [from, to]).then((r) => r[0] || {}).catch(() => ({})),
    q(ORGANIC_ALL_RANGE_SQL, [from, to]).then((r) => r[0] || {}).catch(() => ({})),
    q(REVIEWS_RANGE_SQL, [from, to]).then((r) => r[0] || {}).catch(() => ({})),
  ]);
  return {
    from, to,
    total: n(m.total), organic: n(m.organic), cpc: n(m.cpc),
    organicAll: n(oa.organic_all),
    reviews: n(rv.reviews),
    avgStars: rv.avgStars != null ? Number(rv.avgStars) : null,
    sessions: null, aiVisits: null, // snapshot-only — greyed on the page under a custom range
  };
}

export async function getWebsiteSearch(opts = {}) {
  const { from = null, to = null } = opts || {};
  if (!supabaseConfigured()) {
    return {
      byFy: {},
      total: {
        total: 0, organic: 0, cpc: 0, organicAll: 0,
        sessions: null, aiVisits: null, reviews: 0, avgStars: null,
      },
      clickToCall: { channels: C2C_CHANNELS.slice(), byMonth: [], byFy: {}, total: { total: 0, channels: {} } },
      enqByMonth: [],
      enquiries: [],
      reviewsByMonth: [],
      trafficByMonth: [],
      pageEngagement: { byMonth: [], pages: [] },
      downloads: { byMonth: [], files: [] },
      meta: { status: 'pending', source: SRC, note: 'Supabase not configured.' },
    };
  }
  const n = (v) => Number(v) || 0;
  const [matched, organicAll, trafficRows, reviewRows, clickRows, matchedMonth, reviewMonth, trafficMonthRows, enquiryRows, pageEngMonthRows, pageEngPageRows, dlMonthRows, dlFileRows] = await Promise.all([
    q(MATCHED_SQL),
    q(ORGANIC_ALL_SQL),
    q(TRAFFIC_SNAPSHOT_SQL).catch(() => []), // graceful fallback if migration not yet applied
    q(REVIEWS_SQL).catch(() => []),
    q(CLICK_TO_CALL_SQL).catch(() => []),    // graceful fallback until ga4-click-to-call-sync has run
    q(MATCHED_MONTH_SQL).catch(() => []),    // monthly enquiries for the Compare-toggle windowing
    q(REVIEWS_MONTH_SQL).catch(() => []),    // monthly reviews for the Compare-toggle windowing
    q(TRAFFIC_MONTHLY_SQL).catch(() => []),  // monthly website sessions + AI visits (traffic chart "Monthly" view)
    q(ENQUIRY_LIST_SQL).catch(() => []),     // per-enquiry detail list (the "All enquiries" table)
    q(PAGE_ENGAGEMENT_MONTH_SQL).catch(() => []), // monthly time-on-site totals (engagement graph)
    q(PAGE_ENGAGEMENT_PAGES_SQL).catch(() => []), // top pages per month (engagement drill table)
    q(DOWNLOADS_MONTH_SQL).catch(() => []),       // monthly download totals (downloads graph)
    q(DOWNLOADS_FILES_SQL).catch(() => []),       // per-month file downloads (top-files table)
  ]);
  // Time spent on the website: monthly totals + per-month top pages (the drill table).
  const pageEngByMonth = (pageEngMonthRows || []).map((r) => ({
    yearMonth: r.yearMonth, month: r.month, fy: r.fy, fyEnd: n(r.fyEnd),
    seconds: n(r.seconds), views: n(r.views),
  }));
  const pageEngPages = (pageEngPageRows || []).map((r) => ({
    yearMonth: r.yearMonth, month: r.month, fy: r.fy, fyEnd: n(r.fyEnd),
    pagePath: r.pagePath || '', pageTitle: r.pageTitle || '',
    seconds: n(r.seconds), views: n(r.views),
  }));
  // Website downloads: monthly totals + per-(month, file) rows (the top-files table).
  const downloadsByMonth = (dlMonthRows || []).map((r) => ({
    yearMonth: r.yearMonth, month: r.month, fy: r.fy, fyEnd: n(r.fyEnd),
    downloads: n(r.downloads), files: n(r.files),
  }));
  const downloadFiles = (dlFileRows || []).map((r) => ({
    yearMonth: r.yearMonth, month: r.month, fy: r.fy, fyEnd: n(r.fyEnd),
    filePath: r.filePath || '', ext: r.ext || '', pagePath: r.pagePath || '',
    downloads: n(r.downloads),
  }));
  const clickToCall = buildClickToCall(clickRows);
  const trafficByMonth = trafficMonthRows.map((r) => ({
    yearMonth: r.yearMonth, month: r.month, fy: r.fy, fyEnd: n(r.fyEnd),
    sessions: n(r.sessions), aiVisits: n(r.aiVisits),
    aiSources: r.aiSources || {},
  }));
  const enqByMonth = matchedMonth.map((r) => ({
    month: r.month, fyEnd: n(r.fyEnd),
    total: n(r.total), organic: n(r.organic), cpc: n(r.cpc),
  }));
  // Per-enquiry detail rows (identity + attribution) for the "All enquiries" table.
  const enquiries = (enquiryRows || []).map((r) => ({
    contactId: r.contactId || null,
    firstName: r.firstName || null,
    lastName: r.lastName || null,
    email: r.email || null,
    phone: r.phone || null,
    company: r.company || null,
    channel: r.channel || null,
    source: r.source || null,
    medium: r.medium || null,
    campaign: r.campaign || null,
    googleAdsAcField: r.googleAdsAcField || null,
    confidence: r.confidence || null,
    fy: r.fy || null,
    fyEnd: n(r.fyEnd),
    date: r.date || null,
  }));
  const reviewsByMonth = reviewMonth.map((r) => ({
    month: r.month, fyEnd: n(r.fyEnd),
    reviews: n(r.reviews),
    sumStars: r.sumStars != null ? Number(r.sumStars) : 0,
    starCount: n(r.starCount),
  }));

  const byFy = {};                                  // keyed by "FY27"
  const total = {
    total: 0, organic: 0, cpc: 0, organicAll: 0,
    sessions: trafficRows.length ? 0 : null,
    aiVisits: trafficRows.length ? 0 : null,
    reviews: 0, avgStars: null,
  };

  // Ensure a record exists for an FY key (from any source).
  const ensure = (fy, fyEnd) => {
    if (!byFy[fy]) {
      byFy[fy] = {
        total: 0, organic: 0, cpc: 0, organicAll: 0,
        sessions: null, aiVisits: null, reviews: 0, avgStars: null,
        fyEnd: n(fyEnd),
      };
    }
    return byFy[fy];
  };

  for (const r of matched) {
    const rec = ensure(r.fy, r.fyEnd);
    rec.total = n(r.total); rec.organic = n(r.organic); rec.cpc = n(r.cpc);
    total.total += rec.total; total.organic += rec.organic; total.cpc += rec.cpc;
  }
  for (const r of organicAll) {
    const rec = ensure(r.fy, r.fyEnd);
    rec.organicAll = n(r.organic_all);
    total.organicAll += rec.organicAll;
  }
  for (const r of trafficRows) {
    const rec = ensure(r.fy, r.fyEnd);
    rec.sessions = n(r.sessions);
    rec.aiVisits = n(r.aiVisits);
    rec.snapshotDate = r.snapshotDate || null;
    total.sessions = (total.sessions || 0) + rec.sessions;
    total.aiVisits = (total.aiVisits || 0) + rec.aiVisits;
  }

  let weightedStars = 0;
  for (const r of reviewRows) {
    const cnt = n(r.reviews);
    const stars = r.avgStars != null ? Number(r.avgStars) : null;
    total.reviews += cnt;
    if (stars != null) weightedStars += stars * cnt;
    if (r.fyEnd >= 2022) {
      const rec = ensure(r.fy, r.fyEnd);
      rec.reviews = cnt;
      rec.avgStars = stars;
    }
  }
  if (total.reviews > 0) {
    total.avgStars = Math.round((weightedStars / total.reviews) * 100) / 100;
  }

  const range = (from || to) ? await rangeRollup(from, to) : null;

  return {
    byFy, total, clickToCall, enqByMonth, enquiries, reviewsByMonth, trafficByMonth,
    pageEngagement: { byMonth: pageEngByMonth, pages: pageEngPages },
    downloads: { byMonth: downloadsByMonth, files: downloadFiles },
    range, meta: { status: 'live', source: SRC, note: null },
  };
}
