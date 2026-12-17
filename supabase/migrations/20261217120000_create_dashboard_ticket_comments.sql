-- Timestamped comments thread for dashboard_tickets (AI & Automation > Ticketing).
--
-- Backs GET /api/tickets/:id/comments and POST /api/tickets/:id/comments.
-- Admins (Julienne) post comments when triaging/following up on a ticket or
-- check-in; each comment triggers an email notification to the ticket's
-- submitter (submitted_by_email).
--
-- Written LIVE by the dashboard server (server/metrics/tickets.js) over the
-- direct pooled pg connection (SUPABASE_DB_URL). RLS is on with no policies
-- (same posture as public.dashboard_tickets — owner pooled connection only).

create table if not exists public.dashboard_ticket_comments (
  id           bigint generated always as identity primary key,
  ticket_id    bigint      not null references public.dashboard_tickets(id) on delete cascade,
  author_email text        not null,
  author_name  text,
  body         text        not null,
  created_at   timestamptz not null default now()
);

comment on table public.dashboard_ticket_comments is
  'Comments thread on public.dashboard_tickets. Written live by the dashboard server when admins comment on a ticket. RLS on, no policies (owner pooled connection only).';

create index if not exists dashboard_ticket_comments_ticket_idx
  on public.dashboard_ticket_comments (ticket_id, created_at asc);

alter table public.dashboard_ticket_comments enable row level security;
