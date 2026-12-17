// server/metrics/monitoring-tickets.js
// Auto-generated system issue tickets for AI & Automation > Monitoring
// (public/monitoring.html, /api/monitoring-tickets).
//
// On every poll/scan, reconciles live automation telemetry (DB Automations,
// Claude Code Routines, n8n Workflows) against public.monitoring_tickets:
//   - Any active automation with status 'failed' or 'warning' gets an active
//     monitoring ticket (at most one active ticket per automation_uid).
//   - Existing active tickets are refreshed with the latest severity/notes/last_run_at.
//   - Active tickets whose automation has returned to healthy ('succeeded' or
//     'active') are automatically marked 'resolved' (resolution_type = 'auto').
//   - Admins can also manually resolve, reopen, or add triage notes.

import { q } from '../providers/supabase.js';

function clip(v, max) {
  const s = (v == null ? '' : String(v)).trim();
  return s.length > max ? s.slice(0, max) : s;
}

function toApi(r) {
  return {
    id: Number(r.id),
    automationUid: r.automation_uid,
    source: r.source,
    slug: r.slug,
    automationName: r.automation_name,
    department: r.department || 'General',
    severity: r.severity,
    status: r.status,
    issueSummary: r.issue_summary || '',
    lastRunNotes: r.last_run_notes || '',
    lastRunAt: r.last_run_at ? new Date(r.last_run_at).toISOString() : null,
    detectedAt: r.detected_at ? new Date(r.detected_at).toISOString() : null,
    lastSeenAt: r.last_seen_at ? new Date(r.last_seen_at).toISOString() : null,
    resolvedAt: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
    resolutionType: r.resolution_type || null,
    resolvedBy: r.resolved_by || '',
    notes: r.notes || '',
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function buildIssueSummary(it) {
  const st = it.status === 'failed' ? 'Failed' : 'Warning';
  const lbl = it.statusLabel && it.statusLabel.toLowerCase() !== st.toLowerCase()
    ? ` (${it.statusLabel})`
    : '';
  return `${st}${lbl} on last run`;
}

function computeSummary(tickets, breakdown) {
  const sevenDaysAgo = Date.now() - 7 * 86400000;
  const summary = {
    active: 0,
    failed: 0,
    warning: 0,
    resolved: 0,
    resolved_7d: 0,
    total_monitored: (breakdown.db || 0) + (breakdown.claude || 0) + (breakdown.n8n || 0),
    breakdown,
  };

  for (const t of tickets) {
    if (t.status === 'active') {
      summary.active += 1;
      if (t.severity === 'failed') summary.failed += 1;
      else summary.warning += 1;
    } else if (t.status === 'resolved') {
      summary.resolved += 1;
      if (t.resolvedAt && new Date(t.resolvedAt).getTime() >= sevenDaysAgo) {
        summary.resolved_7d += 1;
      }
    }
  }
  return summary;
}

/**
 * Reconcile live automation items across DB, Claude, and n8n with
 * public.monitoring_tickets and return the full ticket list + summary.
 *
 * `sources`: { db: [...], claude: [...], n8n: [...] } (active items only).
 */
export async function syncAndGetMonitoringTickets(sources) {
  const dbList = (sources?.db || []).map((it) => ({ ...it, _source: 'db' }));
  const claudeList = (sources?.claude || []).map((it) => ({ ...it, _source: 'claude' }));
  const n8nList = (sources?.n8n || []).map((it) => ({ ...it, _source: 'n8n' }));
  const allLive = [...dbList, ...claudeList, ...n8nList];

  const breakdown = { db: dbList.length, claude: claudeList.length, n8n: n8nList.length };

  // Index live automations by automation_uid ("source:slug")
  const liveByUid = new Map();
  const issueItems = [];
  for (const it of allLive) {
    const slug = String(it.slug || it.id || '').trim();
    if (!slug) continue;
    const uid = `${it._source}:${slug}`;
    liveByUid.set(uid, it);
    if (it.status === 'failed' || it.status === 'warning') {
      issueItems.push({ uid, slug, item: it });
    }
  }

  let existingRows;
  try {
    existingRows = await q(
      `select id, automation_uid, source, slug, automation_name, department,
              severity, status, issue_summary, last_run_notes, last_run_at,
              detected_at, last_seen_at, resolved_at, resolution_type,
              resolved_by, notes, created_at, updated_at
         from public.monitoring_tickets
        where status = 'active'`
    );
  } catch (err) {
    // Graceful fallback if the monitoring_tickets migration hasn't been run yet
    if (err && err.code === '42P01') {
      const nowIso = new Date().toISOString();
      const synthetic = issueItems.map(({ uid, slug, item }, idx) => ({
        id: idx + 1,
        automationUid: uid,
        source: item._source,
        slug,
        automationName: item.name || slug,
        department: item.category || 'General',
        severity: item.status === 'failed' ? 'failed' : 'warning',
        status: 'active',
        issueSummary: buildIssueSummary(item),
        lastRunNotes: clip(item.lastRunNotes || '', 4000),
        lastRunAt: item.lastRunAt || null,
        detectedAt: nowIso,
        lastSeenAt: nowIso,
        resolvedAt: null,
        resolutionType: null,
        resolvedBy: '',
        notes: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      }));
      return {
        tickets: synthetic,
        summary: computeSummary(synthetic, breakdown),
        newlyCreated: 0,
        autoResolved: 0,
        tableReady: false,
        lastPolledAt: nowIso,
      };
    }
    throw err;
  }

  const activeByUid = new Map();
  for (const r of existingRows) {
    activeByUid.set(r.automation_uid, r);
  }

  let newlyCreated = 0;
  let autoResolved = 0;

  // 1. Upsert active tickets for every automation currently failing or warning
  for (const { uid, slug, item } of issueItems) {
    const severity = item.status === 'failed' ? 'failed' : 'warning';
    const summaryText = buildIssueSummary(item);
    const notesText = clip(item.lastRunNotes || '', 4000) || null;
    const dept = clip(item.category || 'General', 120) || 'General';
    const name = clip(item.name || slug, 200);
    const lastRunAt = item.lastRunAt || null;

    if (!activeByUid.has(uid)) {
      await q(
        `insert into public.monitoring_tickets
           (automation_uid, source, slug, automation_name, department,
            severity, status, issue_summary, last_run_notes, last_run_at)
         values ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9)
         on conflict (automation_uid) where status = 'active'
         do update set
           automation_name = excluded.automation_name,
           department      = excluded.department,
           severity        = excluded.severity,
           issue_summary   = excluded.issue_summary,
           last_run_notes  = excluded.last_run_notes,
           last_run_at     = excluded.last_run_at,
           last_seen_at    = now(),
           updated_at      = now()`,
        [uid, item._source, slug, name, dept, severity, summaryText, notesText, lastRunAt]
      );
      newlyCreated += 1;
    } else {
      await q(
        `update public.monitoring_tickets
            set automation_name = $1,
                department      = $2,
                severity        = $3,
                issue_summary   = $4,
                last_run_notes  = $5,
                last_run_at     = $6,
                last_seen_at    = now(),
                updated_at      = now()
          where id = $7`,
        [name, dept, severity, summaryText, notesText, lastRunAt, activeByUid.get(uid).id]
      );
    }
  }

  // 2. Auto-resolve active tickets whose automation is now healthy
  for (const r of existingRows) {
    // Only auto-resolve if that source returned telemetry on this scan
    if (breakdown[r.source] === 0) continue;
    const live = liveByUid.get(r.automation_uid);
    if (!live) continue;
    if (live.status === 'succeeded' || live.status === 'active') {
      await q(
        `update public.monitoring_tickets
            set status          = 'resolved',
                resolved_at     = now(),
                resolution_type = 'auto',
                resolved_by     = 'Auto-recovered',
                last_run_at     = coalesce($1, last_run_at),
                updated_at      = now()
          where id = $2 and status = 'active'`,
        [live.lastRunAt || null, r.id]
      );
      autoResolved += 1;
    }
  }

  // 3. Read back all monitoring tickets (active first by newest detected, then resolved by newest resolved)
  const allRows = await q(
    `select id, automation_uid, source, slug, automation_name, department,
            severity, status, issue_summary, last_run_notes, last_run_at,
            detected_at, last_seen_at, resolved_at, resolution_type,
            resolved_by, notes, created_at, updated_at
       from public.monitoring_tickets
      order by
        case when status = 'active' then 0 else 1 end asc,
        case when status = 'active' then detected_at else coalesce(resolved_at, updated_at) end desc`
  );

  const tickets = allRows.map(toApi);
  return {
    tickets,
    summary: computeSummary(tickets, breakdown),
    newlyCreated,
    autoResolved,
    tableReady: true,
    lastPolledAt: new Date().toISOString(),
  };
}

/** Manually resolve an active monitoring ticket (admin only). */
export async function resolveMonitoringTicket(id, user, notes) {
  const params = [user?.name || user?.email || 'Admin'];
  let notesSql = '';
  if (notes !== undefined) {
    params.push(clip(notes, 4000) || null);
    notesSql = `, notes = $${params.length}`;
  }
  params.push(id);
  const rows = await q(
    `update public.monitoring_tickets
        set status          = 'resolved',
            resolved_at     = now(),
            resolution_type = 'manual',
            resolved_by     = $1
            ${notesSql},
            updated_at      = now()
      where id = $${params.length}
     returning id, automation_uid, source, slug, automation_name, department,
               severity, status, issue_summary, last_run_notes, last_run_at,
               detected_at, last_seen_at, resolved_at, resolution_type,
               resolved_by, notes, created_at, updated_at`,
    params
  );
  return rows.length ? toApi(rows[0]) : null;
}

/** Reopen a resolved monitoring ticket (admin only). */
export async function reopenMonitoringTicket(id) {
  const rows = await q(
    `update public.monitoring_tickets
        set status          = 'active',
            resolved_at     = null,
            resolution_type = null,
            resolved_by     = null,
            updated_at      = now()
      where id = $1
     returning id, automation_uid, source, slug, automation_name, department,
               severity, status, issue_summary, last_run_notes, last_run_at,
               detected_at, last_seen_at, resolved_at, resolution_type,
               resolved_by, notes, created_at, updated_at`,
    [id]
  );
  return rows.length ? toApi(rows[0]) : null;
}

/** Save triage notes on a monitoring ticket (admin only). */
export async function updateMonitoringTicketNotes(id, notes) {
  const rows = await q(
    `update public.monitoring_tickets
        set notes      = $1,
            updated_at = now()
      where id = $2
     returning id, automation_uid, source, slug, automation_name, department,
               severity, status, issue_summary, last_run_notes, last_run_at,
               detected_at, last_seen_at, resolved_at, resolution_type,
               resolved_by, notes, created_at, updated_at`,
    [clip(notes, 4000) || null, id]
  );
  return rows.length ? toApi(rows[0]) : null;
}
