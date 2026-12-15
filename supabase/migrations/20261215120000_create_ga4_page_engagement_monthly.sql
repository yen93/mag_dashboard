-- ga4_page_engagement_monthly — per-month, per-page GA4 user-engagement time.
--
-- Drives the "Time spent on the website" monthly trend + click-to-drill top-pages
-- table on website_search.html. One row per (calendar month, page path):
--   engagement_seconds = GA4 `userEngagementDuration` (total engaged seconds on that
--                        page that month, summed across all users)
--   page_views         = GA4 `screenPageViews`
-- The monthly "time spent on the whole website" is just SUM(engagement_seconds) over
-- that month's pages (GA4 attributes engagement to the page it happened on, so the
-- per-page durations sum back to the site total at this site's low page cardinality).
--
-- Filled weekly by the ga4-page-engagement-sync edge function, which re-pulls the full
-- GA4 history each run (dimensions yearMonth + pagePath, metric userEngagementDuration)
-- and UPSERTs every (month, page) in place.
--
-- UPSERT-ONLY / NEVER TRUNCATE: the current (partial) month updates in place each weekly
-- run; prior months/pages are never deleted or truncated.

create table if not exists public.ga4_page_engagement_monthly (
  year_month          text        not null,                 -- 'YYYYMM'
  page_path           text        not null,                 -- GA4 pagePath (no query string)
  month_start         date        not null,                 -- first day of the month
  fy_end              integer     not null,                 -- Australian FY end-year (Jul–Jun)
  fy_label            text        not null,                 -- 'FY27'
  page_title          text        not null default '',
  engagement_seconds  bigint      not null default 0,        -- GA4 userEngagementDuration (seconds)
  page_views          bigint      not null default 0,        -- GA4 screenPageViews
  synced_at           timestamptz not null default now(),
  primary key (year_month, page_path)
);

create index if not exists ga4_page_engagement_monthly_fy_idx
  on public.ga4_page_engagement_monthly (fy_end, month_start);

create index if not exists ga4_page_engagement_monthly_month_idx
  on public.ga4_page_engagement_monthly (year_month, engagement_seconds desc);

-- Upsert-only reload (matches reload_ga4_website_traffic_monthly). _rows is a JSON array
-- of { year_month, page_path, month_start, fy_end, fy_label, page_title,
-- engagement_seconds, page_views }. Returns the number of rows affected.
create or replace function public.reload_ga4_page_engagement_monthly(_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  n int;
begin
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'reload_ga4_page_engagement_monthly: refusing to upsert with empty payload';
  end if;

  insert into public.ga4_page_engagement_monthly (
    year_month, page_path, month_start, fy_end, fy_label,
    page_title, engagement_seconds, page_views, synced_at
  )
  select
    r.year_month,
    r.page_path,
    r.month_start,
    r.fy_end,
    coalesce(nullif(r.fy_label, ''), 'FY' || lpad((r.fy_end - 2000)::text, 2, '0')),
    coalesce(r.page_title, ''),
    coalesce(r.engagement_seconds, 0),
    coalesce(r.page_views, 0),
    now()
  from jsonb_to_recordset(_rows) as r(
    year_month          text,
    page_path           text,
    month_start         date,
    fy_end              int,
    fy_label            text,
    page_title          text,
    engagement_seconds  bigint,
    page_views          bigint
  )
  where r.year_month is not null and r.page_path is not null
    and r.month_start is not null and r.fy_end is not null
  on conflict (year_month, page_path) do update set
    month_start        = excluded.month_start,
    fy_end             = excluded.fy_end,
    fy_label           = excluded.fy_label,
    page_title         = excluded.page_title,
    engagement_seconds = excluded.engagement_seconds,
    page_views         = excluded.page_views,
    synced_at          = excluded.synced_at;

  get diagnostics n = row_count;
  return n;
end;
$function$;
