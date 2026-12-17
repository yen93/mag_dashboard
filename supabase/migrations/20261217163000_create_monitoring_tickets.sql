-- Auto-generated system issue tickets for AI & Automation > Monitoring (public/monitoring.html).
--
-- Backs GET /api/monitoring-tickets (which scans live DB Automations, Claude Code
-- Routines, and n8n Workflows, automatically opening an active ticket when an
-- automation fails or flags a warning, and auto-resolving it once the automation
-- returns to healthy) plus admin manual resolve / reopen / notes endpoints.
--
-- Written LIVE by the dashboard server (server/metrics/monitoring-tickets.js) over
-- the direct pooled pg connection (SUPABASE_DB_URL). RLS is on with no policies
-- (same posture as public.dashboard_tickets — owner pooled connection only).

create table if not exists public.monitoring_tickets (
  id              bigint generated always as identity primary key,
  automation_uid  text        not null,
  source          text        not null check (source in ('db', 'claude', 'n8n')),
  slug            text        not null,
  automation_name text        not null,
  department      text,
  severity        text        not null default 'warning' check (severity in ('failed', 'warning')),
  status          text        not null default 'active'  check (status in ('active', 'resolved')),
  issue_summary   text        not null,
  last_run_notes  text,
  last_run_at     timestamptz,
  detected_at     timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  resolved_at     timestamptz,
  resolution_type text        check (resolution_type is null or resolution_type in ('auto', 'manual')),
  resolved_by     text,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.monitoring_tickets is
  'Auto-detected system issue tickets for AI & Automation > Monitoring. At most one active ticket per automation_uid; auto-resolves on recovery or manually by an admin. RLS on, no policies (owner pooled connection only).';

-- Ensure at most one active ticket exists per automation at any time (history of resolved tickets is preserved).
create unique index if not exists monitoring_tickets_active_uid_idx
  on public.monitoring_tickets (automation_uid)
  where status = 'active';

create index if not exists monitoring_tickets_status_detected_idx
  on public.monitoring_tickets (status, detected_at desc);

alter table public.monitoring_tickets enable row level security;
