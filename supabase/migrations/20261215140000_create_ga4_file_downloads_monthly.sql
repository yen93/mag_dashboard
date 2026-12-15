-- ga4_file_downloads_monthly — per-month, per-file GA4 file-download counts.
--
-- Drives the "Website downloads" monthly trend + top-files table on website_search.html.
-- One row per (calendar month, file path):
--   downloads = GA4 `eventCount` for event `file_download` (enhanced measurement)
-- Monthly "total downloads" = SUM(downloads) over that month's files.
--
-- Filled weekly by the ga4-file-downloads-sync edge function, which re-pulls the full
-- GA4 history each run (dimensions yearMonth + fileName + fileExtension + pagePath,
-- metric eventCount, filtered to eventName = file_download) and UPSERTs every
-- (month, file) in place. page_path = the page that drove the most downloads of that
-- file that month (a representative source page).
--
-- UPSERT-ONLY / NEVER TRUNCATE: the current (partial) month updates in place each weekly
-- run; prior months/files are never deleted or truncated.

create table if not exists public.ga4_file_downloads_monthly (
  year_month      text        not null,                 -- 'YYYYMM'
  file_path       text        not null,                 -- GA4 fileName (the file URL path)
  month_start     date        not null,                 -- first day of the month
  fy_end          integer     not null,                 -- Australian FY end-year (Jul–Jun)
  fy_label        text        not null,                 -- 'FY27'
  file_extension  text        not null default '',       -- 'pdf' / 'zip' / 'mp4' …
  page_path       text        not null default '',       -- top source page for the file that month
  downloads       bigint      not null default 0,        -- GA4 file_download eventCount
  synced_at       timestamptz not null default now(),
  primary key (year_month, file_path)
);

create index if not exists ga4_file_downloads_monthly_fy_idx
  on public.ga4_file_downloads_monthly (fy_end, month_start);

create index if not exists ga4_file_downloads_monthly_month_idx
  on public.ga4_file_downloads_monthly (year_month, downloads desc);

-- Upsert-only reload (matches reload_ga4_page_engagement_monthly). _rows is a JSON array
-- of { year_month, file_path, month_start, fy_end, fy_label, file_extension, page_path,
-- downloads }. Returns the number of rows affected.
create or replace function public.reload_ga4_file_downloads_monthly(_rows jsonb)
returns integer
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  n int;
begin
  if _rows is null or jsonb_typeof(_rows) <> 'array' or jsonb_array_length(_rows) = 0 then
    raise exception 'reload_ga4_file_downloads_monthly: refusing to upsert with empty payload';
  end if;

  insert into public.ga4_file_downloads_monthly (
    year_month, file_path, month_start, fy_end, fy_label,
    file_extension, page_path, downloads, synced_at
  )
  select
    r.year_month,
    r.file_path,
    r.month_start,
    r.fy_end,
    coalesce(nullif(r.fy_label, ''), 'FY' || lpad((r.fy_end - 2000)::text, 2, '0')),
    coalesce(r.file_extension, ''),
    coalesce(r.page_path, ''),
    coalesce(r.downloads, 0),
    now()
  from jsonb_to_recordset(_rows) as r(
    year_month      text,
    file_path       text,
    month_start     date,
    fy_end          int,
    fy_label        text,
    file_extension  text,
    page_path       text,
    downloads       bigint
  )
  where r.year_month is not null and r.file_path is not null
    and r.month_start is not null and r.fy_end is not null
  on conflict (year_month, file_path) do update set
    month_start    = excluded.month_start,
    fy_end         = excluded.fy_end,
    fy_label       = excluded.fy_label,
    file_extension = excluded.file_extension,
    page_path      = excluded.page_path,
    downloads      = excluded.downloads,
    synced_at      = excluded.synced_at;

  get diagnostics n = row_count;
  return n;
end;
$function$;
