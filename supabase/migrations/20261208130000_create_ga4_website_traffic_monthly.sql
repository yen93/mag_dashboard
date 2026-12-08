-- ga4_website_traffic_monthly — per-month GA4 Website Sessions + Visits from AI tools.
--
-- Sibling of public.ga4_website_traffic_snapshots (which only keeps per-FINANCIAL-YEAR
-- rollups). This table keeps the MONTHLY series that drives the "Monthly" view of the
-- "GA4 Website Traffic & AI Tool Visits" chart on website_search.html. One row per
-- calendar month (natural key = year_month 'YYYYMM'); the ga4-website-traffic-sync edge
-- function re-pulls the full GA4 history each run and UPSERTs every month in place.
--
-- UPSERT-ONLY / NEVER TRUNCATE: the current (partial) month updates in place each weekly
-- run; prior months are never deleted or truncated.

create table if not exists public.ga4_website_traffic_monthly (
  year_month            text        primary key,                 -- 'YYYYMM'
  month_start           date        not null,                    -- first day of the month
  fy_end                integer     not null,                    -- Australian FY end-year (Jul–Jun)
  fy_label              text        not null,                    -- 'FY27'
  website_sessions      bigint      not null default 0,
  ai_tool_visits        bigint      not null default 0,
  ai_sources_breakdown  jsonb       not null default '{}'::jsonb,
  synced_at             timestamptz not null default now()
);

create index if not exists ga4_website_traffic_monthly_fy_idx
  on public.ga4_website_traffic_monthly (fy_end, month_start);

-- Upsert-only reload (matches reload_ga4_website_traffic_snapshots). _rows is a JSON array
-- of { year_month, month_start, fy_end, fy_label, website_sessions, ai_tool_visits,
-- ai_sources_breakdown }. Returns the number of rows affected.
create or replace function public.reload_ga4_website_traffic_monthly(_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  n int;
begin
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'reload_ga4_website_traffic_monthly: refusing to upsert with empty payload';
  end if;

  insert into public.ga4_website_traffic_monthly (
    year_month, month_start, fy_end, fy_label,
    website_sessions, ai_tool_visits, ai_sources_breakdown, synced_at
  )
  select
    r.year_month,
    r.month_start,
    r.fy_end,
    coalesce(nullif(r.fy_label, ''), 'FY' || lpad((r.fy_end - 2000)::text, 2, '0')),
    coalesce(r.website_sessions, 0),
    coalesce(r.ai_tool_visits, 0),
    coalesce(r.ai_sources_breakdown, '{}'::jsonb),
    now()
  from jsonb_to_recordset(_rows) as r(
    year_month           text,
    month_start          date,
    fy_end               int,
    fy_label             text,
    website_sessions     bigint,
    ai_tool_visits       bigint,
    ai_sources_breakdown jsonb
  )
  where r.year_month is not null and r.month_start is not null and r.fy_end is not null
  on conflict (year_month) do update set
    month_start          = excluded.month_start,
    fy_end               = excluded.fy_end,
    fy_label             = excluded.fy_label,
    website_sessions     = excluded.website_sessions,
    ai_tool_visits       = excluded.ai_tool_visits,
    ai_sources_breakdown = excluded.ai_sources_breakdown,
    synced_at            = excluded.synced_at;

  get diagnostics n = row_count;
  return n;
end;
$function$;
