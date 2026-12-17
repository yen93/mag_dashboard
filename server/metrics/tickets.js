// server/metrics/tickets.js
// Internal ticketing / feedback board behind the AI & Automation > Ticketing page
// (public/ticketing.html, /api/tickets). Unlike most metric modules this one both
// READS and WRITES public.dashboard_tickets live over the pooled pg connection:
//   - any signed-in full-access team member can FILE a ticket (insert),
//   - admins TRIAGE it (update status/priority/assignee/admin_notes).
// There is no sync routine and no edge function — the table is owned by this feature.

import { q } from '../providers/supabase.js';

export const TICKET_TYPES = ['issue', 'feedback', 'build_feedback', 'build_request', 'check_in', 'other'];
export const TICKET_PRIORITIES = ['low', 'medium', 'high', 'urgent'];
export const TICKET_STATUSES = ['open', 'in_progress', 'resolved', 'closed'];

function clip(v, max) {
  const s = (v == null ? '' : String(v)).trim();
  return s.length > max ? s.slice(0, max) : s;
}

/** Shape a DB row for the API (camelCase, ISO dates, numeric id). */
function toApi(r) {
  return {
    id: Number(r.id),
    ticketType: r.ticket_type,
    title: r.title,
    description: r.description || '',
    relatedBuild: r.related_build || '',
    priority: r.priority,
    status: r.status,
    submittedByEmail: r.submitted_by_email,
    submittedByName: r.submitted_by_name || '',
    assignee: r.assignee || '',
    adminNotes: r.admin_notes || '',
    commentCount: Number(r.comment_count || 0),
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function toCommentApi(r) {
  return {
    id: Number(r.id),
    ticketId: Number(r.ticket_id),
    authorEmail: r.author_email,
    authorName: r.author_name || '',
    body: r.body,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
  };
}

/** List every ticket (newest first) + summary counts for the KPI tiles. */
export async function getTickets() {
  let rows;
  try {
    rows = await q(
      `select t.id, t.ticket_type, t.title, t.description, t.related_build,
              t.priority, t.status, t.submitted_by_email, t.submitted_by_name,
              t.assignee, t.admin_notes, t.created_at, t.updated_at,
              coalesce(c.cnt, 0) as comment_count
         from public.dashboard_tickets t
         left join (
           select ticket_id, count(*)::int as cnt
             from public.dashboard_ticket_comments
            group by ticket_id
         ) c on c.ticket_id = t.id
        order by t.created_at desc`
    );
  } catch (err) {
    // Graceful fallback if the comments table migration hasn't been applied yet.
    if (err && err.code === '42P01') {
      rows = await q(
        `select id, ticket_type, title, description, related_build, priority, status,
                submitted_by_email, submitted_by_name, assignee, admin_notes,
                created_at, updated_at
           from public.dashboard_tickets
          order by created_at desc`
      );
    } else {
      throw err;
    }
  }
  const tickets = rows.map(toApi);

  const summary = {
    total: tickets.length,
    open: 0,
    in_progress: 0,
    resolved: 0,
    closed: 0,
    urgent_open: 0,
  };
  for (const t of tickets) {
    if (summary[t.status] !== undefined) summary[t.status] += 1;
    if ((t.status === 'open' || t.status === 'in_progress') && t.priority === 'urgent') {
      summary.urgent_open += 1;
    }
  }

  return { tickets, summary, lastPolledAt: new Date().toISOString() };
}

/** Fetch a single ticket by id, or null if not found. */
export async function getTicketById(id) {
  const rows = await q(
    `select id, ticket_type, title, description, related_build, priority, status,
            submitted_by_email, submitted_by_name, assignee, admin_notes,
            created_at, updated_at
       from public.dashboard_tickets
      where id = $1`,
    [id]
  );
  return rows.length ? toApi(rows[0]) : null;
}

/**
 * File a new ticket. `user` is the verified JWT user (never trust the body for
 * identity). Returns the created ticket. Throws Error with `.status` for a 400.
 */
export async function createTicket(user, body) {
  body = body || {};
  const ticketType = String(body.ticketType || '').trim();
  const title = clip(body.title, 200);
  const description = clip(body.description, 8000);
  const relatedBuild = clip(body.relatedBuild, 200);
  let priority = String(body.priority || 'medium').trim();

  if (!TICKET_TYPES.includes(ticketType)) {
    const err = new Error('A valid ticket type is required.');
    err.status = 400;
    throw err;
  }
  if (!title) {
    const err = new Error('A title is required.');
    err.status = 400;
    throw err;
  }
  if (!TICKET_PRIORITIES.includes(priority)) priority = 'medium';

  const rows = await q(
    `insert into public.dashboard_tickets
       (ticket_type, title, description, related_build, priority,
        submitted_by_email, submitted_by_name)
     values ($1, $2, $3, $4, $5, $6, $7)
     returning id, ticket_type, title, description, related_build, priority, status,
               submitted_by_email, submitted_by_name, assignee, admin_notes,
               created_at, updated_at`,
    [
      ticketType,
      title,
      description || null,
      relatedBuild || null,
      priority,
      user.email,
      user.name || null,
    ]
  );
  return toApi(rows[0]);
}

// Sentiment choices the check-in form may send (optional). Maps the stored value
// to a readable label for the ticket body.
const CHECKIN_SENTIMENTS = {
  great: '😄 Great',
  good: '🙂 Good',
  okay: '😐 Okay',
  rough: '😟 Rough',
};

/**
 * File an AI & Automation team check-in as a `check_in` ticket, ATTRIBUTED to the
 * submitter. `user` is the verified JWT user (identity comes from the token, never
 * the body). `body` carries the form answers; every field is optional, but at least
 * one of the three main free-text answers (or an "anything else") must be present.
 * Returns the created ticket. Throws Error with `.status = 400` when the submission
 * is empty.
 */
export async function createCheckin(user, body) {
  body = body || {};
  user = user || {};

  const sentimentKey = String(body.sentiment || '').trim();
  const sentiment = CHECKIN_SENTIMENTS[sentimentKey] || '';
  const working = clip(body.working, 4000);
  const notWorking = clip(body.notWorking, 4000);
  const improve = clip(body.improve, 4000);
  const anythingElse = clip(body.anythingElse, 4000);
  const area = clip(body.area, 120);

  // Needs-attention flag bumps priority; otherwise these are low-urgency pulse-checks.
  const priority = body.needsAttention ? 'high' : 'low';

  if (!working && !notWorking && !improve && !anythingElse && !sentiment) {
    const err = new Error('Please fill in at least one part of the check-in.');
    err.status = 400;
    throw err;
  }

  // Readable date for the title (AU/Manila-ish — just a human stamp, not tz-critical).
  const dateStr = new Date().toLocaleDateString('en-AU', {
    day: 'numeric', month: 'short', year: 'numeric',
  });
  const title = `AI & Automation check-in — ${area || 'General'} · ${dateStr}`;

  // Compose a single readable description from the sections the person filled in.
  const parts = [];
  if (sentiment) parts.push(`Overall this fortnight: ${sentiment}`);
  if (working) parts.push(`🤖 How I can improve your AI systems:\n${working}`);
  if (notWorking) parts.push(`🧱 Frictions / roadblocks to address:\n${notWorking}`);
  if (improve) parts.push(`💡 AI & Automation ideas:\n${improve}`);
  if (anythingElse) parts.push(`📝 Anything else:\n${anythingElse}`);
  const description = clip(parts.join('\n\n'), 8000);

  const rows = await q(
    `insert into public.dashboard_tickets
       (ticket_type, title, description, related_build, priority,
        submitted_by_email, submitted_by_name)
     values ('check_in', $1, $2, $3, $4, $5, $6)
     returning id, ticket_type, title, description, related_build, priority, status,
               submitted_by_email, submitted_by_name, assignee, admin_notes,
               created_at, updated_at`,
    [
      title,
      description || null,
      area || null,
      priority,
      user.email || null,
      user.name || null,
    ]
  );
  return toApi(rows[0]);
}

/**
 * Triage an existing ticket (admins only — the route enforces that). Only the
 * fields present in `body` are updated. Returns `{ ticket, changes }`, or null
 * if the id doesn't exist. Throws Error with `.status` for an invalid value.
 */
export async function updateTicket(id, body) {
  body = body || {};
  const sets = [];
  const params = [];
  let i = 1;

  if (body.status !== undefined) {
    const status = String(body.status).trim();
    if (!TICKET_STATUSES.includes(status)) {
      const err = new Error('Invalid status.');
      err.status = 400;
      throw err;
    }
    sets.push(`status = $${i++}`); params.push(status);
  }
  if (body.priority !== undefined) {
    const priority = String(body.priority).trim();
    if (!TICKET_PRIORITIES.includes(priority)) {
      const err = new Error('Invalid priority.');
      err.status = 400;
      throw err;
    }
    sets.push(`priority = $${i++}`); params.push(priority);
  }
  if (body.assignee !== undefined) {
    sets.push(`assignee = $${i++}`); params.push(clip(body.assignee, 200) || null);
  }
  if (body.adminNotes !== undefined) {
    sets.push(`admin_notes = $${i++}`); params.push(clip(body.adminNotes, 8000) || null);
  }

  if (sets.length === 0) {
    const err = new Error('No updatable fields supplied.');
    err.status = 400;
    throw err;
  }

  const before = await getTicketById(id);
  if (!before) return null;

  params.push(id);
  const rows = await q(
    `update public.dashboard_tickets
        set ${sets.join(', ')}
      where id = $${i}
     returning id, ticket_type, title, description, related_build, priority, status,
               submitted_by_email, submitted_by_name, assignee, admin_notes,
               created_at, updated_at`,
    params
  );
  if (!rows.length) return null;

  const ticket = toApi(rows[0]);
  const changes = [];
  if (body.status !== undefined && ticket.status !== before.status) {
    changes.push({ field: 'status', label: 'Status', from: before.status, to: ticket.status });
  }
  if (body.priority !== undefined && ticket.priority !== before.priority) {
    changes.push({ field: 'priority', label: 'Priority', from: before.priority, to: ticket.priority });
  }
  if (body.assignee !== undefined && ticket.assignee !== before.assignee) {
    changes.push({ field: 'assignee', label: 'Assignee', from: before.assignee, to: ticket.assignee });
  }
  if (body.adminNotes !== undefined && ticket.adminNotes !== before.adminNotes) {
    changes.push({ field: 'adminNotes', label: 'Notes', from: before.adminNotes, to: ticket.adminNotes });
  }

  return { ticket, changes };
}

/** List comments for a ticket (oldest first). Gracefully degrades if table not yet migrated. */
export async function getTicketComments(ticketId) {
  try {
    const rows = await q(
      `select id, ticket_id, author_email, author_name, body, created_at
         from public.dashboard_ticket_comments
        where ticket_id = $1
        order by created_at asc, id asc`,
      [ticketId]
    );
    return { comments: rows.map(toCommentApi), tableReady: true };
  } catch (err) {
    if (err && err.code === '42P01') {
      return { comments: [], tableReady: false };
    }
    throw err;
  }
}

/**
 * Add an admin comment to a ticket and bump `dashboard_tickets.updated_at`.
 * Returns `{ comment, ticket }`, or null if the ticket doesn't exist.
 */
export async function addTicketComment(ticketId, user, bodyText) {
  const body = clip(bodyText, 4000);
  if (!body) {
    const err = new Error('Comment text is required.');
    err.status = 400;
    throw err;
  }

  const existing = await getTicketById(ticketId);
  if (!existing) return null;

  let rows;
  try {
    rows = await q(
      `insert into public.dashboard_ticket_comments
         (ticket_id, author_email, author_name, body)
       values ($1, $2, $3, $4)
       returning id, ticket_id, author_email, author_name, body, created_at`,
      [ticketId, user.email, user.name || null, body]
    );
  } catch (err) {
    if (err && err.code === '42P01') {
      const mErr = new Error('Comments table is not set up yet. Please run migration 20261217120000_create_dashboard_ticket_comments.sql in Supabase.');
      mErr.status = 503;
      throw mErr;
    }
    throw err;
  }

  const updatedRows = await q(
    `update public.dashboard_tickets
        set updated_at = now()
      where id = $1
     returning id, ticket_type, title, description, related_build, priority, status,
               submitted_by_email, submitted_by_name, assignee, admin_notes,
               created_at, updated_at`,
    [ticketId]
  );

  return {
    comment: toCommentApi(rows[0]),
    ticket: updatedRows.length ? toApi(updatedRows[0]) : existing,
  };
}
