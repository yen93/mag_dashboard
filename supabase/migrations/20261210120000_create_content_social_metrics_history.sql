-- public.content_social_metrics_history — append-only dated history for the login-gated
-- content figures whose CURRENT value lives in public.content_social_metrics (one row per
-- metric_key, overwritten in place). This table keeps EVERY dated reading so a metric like
-- LinkedIn newsletter subscribers can show a real period-over-period delta (latest vs prior
-- / vs a year ago) on the dashboard, exactly like the weekly follower snapshots.
--
-- UPSERT-only, keyed by (metric_key, as_of): re-running a sync on the same day overwrites
-- that day's row, never duplicates. The linkedin-newsletter-sync edge fn writes here in
-- addition to content_social_metrics. Nothing is ever truncated or bulk-deleted.

create table if not exists public.content_social_metrics_history (
  metric_key   text        not null,       -- e.g. li_newsletter_subscribers_james
  as_of        date        not null,       -- the day this reading was captured
  value        numeric,                    -- the figure on that day
  source       text,                       -- 'manual' | 'linkedin-cookie' | ...
  captured_at  timestamptz default now(),
  primary key (metric_key, as_of)
);

create index if not exists content_social_metrics_history_key_date_idx
  on public.content_social_metrics_history (metric_key, as_of);

alter table public.content_social_metrics_history enable row level security;

-- Seed with whatever current readings already exist (one row per metric), so the series
-- has a starting point. A real delta appears once the next weekly sync adds a second row.
insert into public.content_social_metrics_history (metric_key, as_of, value, source)
select metric_key, as_of, value, source
  from public.content_social_metrics
 where as_of is not null and value is not null
on conflict (metric_key, as_of) do nothing;
