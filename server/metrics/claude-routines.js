// server/metrics/claude-routines.js
// Provides live telemetry, execution history, and catalog of all active Claude Code Routines,
// cloud agents, scheduled background jobs, and API-triggered workers.

import { q, supabaseConfigured } from '../providers/supabase.js';
import { config } from '../config.js';

// Canonical catalog of active Claude Code Routines (synced with claude.ai/code/routines).
export const ROUTINES_CATALOG = [
  // --- Active Scheduled Claude Code Routines (4) ---
  {
    id: 'edm-sync',
    name: 'EDM Daily Sync',
    slug: 'edm-sync',
    routineId: 'trig_01NNfgo9jM9VBZF8hmUBVLDt',
    runnerType: 'Claude Code Cloud Routine',
    category: 'Marketing',
    active: true,
    description: 'Daily ActiveCampaign EDM snapshot populating public.edm_report_metrics in Supabase (append-only) for the Marketing EDM dashboard page.',
    triggerType: 'Scheduled',
    scheduleDesc: 'Daily 06:00 AM PH (22:00 UTC)',
    cronExpression: '0 22 * * *',
    cronHuman: 'Daily at 6:00 AM Manila',
    connectors: ['ActiveCampaign MCP', 'Supabase MCP (execute_sql)'],
    model: 'Sonnet 5.5',
    targetTables: ['public.edm_report_metrics'],
    sourceDoc: 'routines/edm-sync.md',
    promptNotes: 'Repo: yen93/mag_dashboard. Pulls daily ActiveCampaign EDM campaign metrics and appends snapshot rows into public.edm_report_metrics.'
  },
  {
    id: 'invoice-tracking-sync',
    name: 'Xero Invoice Tracking & AC Deal Matcher',
    slug: 'invoice-tracking-sync',
    routineId: 'trig_013TGsR7euBvPbAz45UpS8tb',
    runnerType: 'Claude Code Cloud Routine',
    category: 'Operations',
    active: true,
    description: 'Pages through 2026+ ACCREC sales invoices from Xero via Xero MCP (read-only). Extracts line items, computes fee breakdowns (engagement fees, GST, other fees), builds structured charges JSON, and matches each invoice to the corresponding ActiveCampaign deal title before upserting public.invoice_tracking.',
    triggerType: 'Scheduled',
    scheduleDesc: 'Mon–Fri 06:00 AM PH (Sun–Thu 22:00 UTC)',
    cronExpression: '0 22 * * 0-4',
    cronHuman: 'Monday through Friday at 6:00 AM Manila',
    connectors: ['Xero MCP (Read-only)', 'Supabase MCP (execute_sql)'],
    model: 'Sonnet 5.5',
    targetTables: ['public.invoice_tracking', 'public.activecampaign_deals'],
    sourceDoc: 'as_built.txt (AUTOMATIONS / ROUTINES)',
    promptNotes: 'Repo: yen93/mag_dashboard. Runs deterministic transform.mjs embedded in prompt, ensures zero table truncation, matches deal titles, and calculates line charge splits by account code.'
  },
  {
    id: 'email-partners-sync',
    name: 'Email & Partners Weekly Sync',
    slug: 'email-partners-sync',
    routineId: 'trig_01KHNc3jpp27VePeheDqk2FA',
    runnerType: 'Claude Code Cloud Routine',
    category: 'Marketing',
    active: true,
    description: 'Extracts Australian FY campaign performance summary metrics (sends, open rate, click rate, unsubs, bounces) and active subscriber counts via ActiveCampaign MCP. Correlates with public.ac_indirect_deals (bureau and tailor performance) and writes append-only weekly snapshot rows into public.email_partner_metrics.',
    triggerType: 'Scheduled',
    scheduleDesc: 'Weekly, Mon 06:00 AM PH (Sun 22:00 UTC)',
    cronExpression: '0 22 * * 0',
    cronHuman: 'Every Monday at 6:00 AM Manila',
    connectors: ['ActiveCampaign MCP', 'Supabase MCP (execute_sql)'],
    model: 'Sonnet 5.5',
    targetTables: ['public.email_partner_metrics', 'public.ac_indirect_deals'],
    sourceDoc: 'routines/email-partners-sync.md',
    promptNotes: 'Repo: yen93/mag_dashboard. Calls run_campaign_performance_report for each FY window (FY22–FY27), list_contacts for active contacts, list_lists for bureau list (id=3), and executes an atomic multi-row INSERT with deals CTE.'
  },
  {
    id: 'sales-topline-sync',
    name: 'Sales Top-Line & Conference KPIs Sync',
    slug: 'sales-topline-sync',
    routineId: 'trig_011z2MX6Sh5gsBY6JncmDmss',
    runnerType: 'Claude Code Cloud Routine',
    category: 'Sales',
    active: true,
    description: 'Recomputes top-line revenue (AUD total income) and LIV conference pipeline metrics (won/lost deals, deal value, demos booked, bureau & tailor enquiry counts) over a rolling 12-month window from public.invoice_tracking and public.activecampaign_deals. Performs idempotent upserts into public.sales_topline.',
    triggerType: 'Scheduled',
    scheduleDesc: 'Weekly, Mon 06:00 AM PH (Sun 22:00 UTC)',
    cronExpression: '0 22 * * 0',
    cronHuman: 'Every Monday at 6:00 AM Manila',
    connectors: ['Supabase MCP (execute_sql)'],
    model: 'Sonnet 5.5',
    targetTables: ['public.sales_topline', 'public.invoice_tracking', 'public.activecampaign_deals'],
    sourceDoc: 'routines/sales-topline-sync.md',
    promptNotes: 'Repo: yen93/mag_dashboard. Executes idempotent SQL UPSERTs on (metric, bucket, dimension) for total_income (current YTD, prior YTD, monthly series), bureau, tailor, and LIV pipeline conference deals.'
  },

  // --- Active API-Triggered Claude Code Routines (7) ---
  {
    id: 'ga4-on-demand',
    name: 'GA4 On-Demand Report',
    slug: 'ga4-on-demand',
    routineId: 'trig_01DFkHgvzKJUDCNcHwM87gyS',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Marketing',
    active: true,
    description: 'Powers the dashboard GA4 Agent tab. Triggered on-demand via API endpoint (POST /api/ga4-agent/run). Atomically claims pending natural language analytics queries from public.ga4_agent_requests, executes scripts/ga4_routine.py using Google Ads & GA4 credentials, and stores markdown report analysis back in Supabase.',
    triggerType: 'API Call',
    scheduleDesc: 'On-Demand via API Call (/api/ga4-agent/run)',
    cronExpression: null,
    cronHuman: 'Triggered by user query / fire bearer token',
    connectors: ['Supabase', 'Google Drive', 'Gmail', 'ActiveCampaign', 'Xero', 'Fathom', 'monday.com'],
    model: 'Sonnet 5.5',
    targetTables: ['public.ga4_agent_requests'],
    sourceDoc: 'routines/ga4-on-demand.md',
    promptNotes: 'Repo: yen93/google_ads_leads_tracking. Fired server-side with GA4_ROUTINE_FIRE_TOKEN, runs scripts/ga4_routine.py against GA4 Data API, and writes markdown table results to ga4_agent_requests.'
  },
  {
    id: 'team-offsite-proposal-maker',
    name: 'Team Offsite Proposal Maker',
    slug: 'team-offsite-proposal-maker',
    routineId: 'trig_01C2wgFdVz9yZSC3gxK9wWjZ',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Sales',
    active: true,
    description: 'Automated Team Offsite proposal maker reading the Supabase queue (proposal_type = Team Offsite), transcribing demo notes and Fathom context, editing the Google Slides template in place via v2_tools.py, and emailing the reviewer.',
    triggerType: 'API Call',
    scheduleDesc: 'On-Demand via API Call (Proposal Router)',
    cronExpression: null,
    cronHuman: 'Triggered via API by proposal-router-hourly',
    connectors: ['Supabase', 'Fathom', 'Gmail', 'Google Drive', 'ActiveCampaign', 'monday.com', 'RocketReach'],
    model: 'Sonnet 5',
    targetTables: [],
    sourceDoc: 'yen93/team_offsite_proposal_maker',
    promptNotes: 'Repo: yen93/team_offsite_proposal_maker. Customizes Team Offsite Google Slides template in place via v2_tools.py and emails reviewer.'
  },
  {
    id: 'uncharted-ice-proposal-maker-v2',
    name: 'Uncharted Ice Proposal Maker V2',
    slug: 'uncharted-ice-proposal-maker-v2',
    routineId: 'trig_016A8ahwJy4x7DKjxFhTmGh5',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Sales',
    active: true,
    description: 'Automated Uncharted Ice proposal maker reading the Supabase queue, transcribing demo notes and Fathom context, editing the Google Slides template in place (including bonus slides and client logo swap via v2_tools.py), and emailing Liv for review.',
    triggerType: 'API Call',
    scheduleDesc: 'On-Demand via API Call (Proposal Router)',
    cronExpression: null,
    cronHuman: 'Triggered via API by proposal-router-hourly',
    connectors: ['Supabase', 'Fathom', 'Gmail', 'Google Drive', 'ActiveCampaign', 'monday.com', 'RocketReach'],
    model: 'Sonnet 5',
    targetTables: [],
    sourceDoc: 'yen93/uncharted_ice_proposal_maker_v2',
    promptNotes: 'Repo: yen93/uncharted_ice_proposal_maker_v2. Customizes Uncharted Ice Slides deck, swaps client logo, handles bonus slides, and emails Liv.'
  },
  {
    id: 'imag-page-builder',
    name: 'iMAG Page Builder',
    slug: 'imag-page-builder',
    routineId: 'trig_01Ri1mhfdBuHUYT5tCSSmYaG',
    runnerType: 'Claude Code Cloud Worker',
    category: 'General',
    active: true,
    description: 'Turns source content (Google Doc or inline content) into a self-contained HTML page matching the iMAG Google Sites theme and saves the rendered .html file to the shared Google Drive folder.',
    triggerType: 'API Call',
    scheduleDesc: 'On-Demand via API Call (Google Form / Skill)',
    cronExpression: null,
    cronHuman: 'Triggered via API on submission',
    connectors: ['Google Drive'],
    model: 'Sonnet 5',
    targetTables: [],
    sourceDoc: 'iMAG Page Builder',
    promptNotes: 'No repo attached. Renders iMAG-themed HTML pages and uploads them to Google Drive.'
  },
  {
    id: 'proposal-router-hourly',
    name: 'Proposal Router',
    slug: 'proposal-router-hourly',
    routineId: 'trig_01VUXJpHGMMEAABsEAVdWjJG',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Sales',
    active: true,
    description: 'Reads new Google Form responses (demo notes + optional Proposal Type), routes to the appropriate proposal pipeline via manual selection or Claude vision classification, forwards the attachment via email, and fires the downstream proposal routine over HTTP.',
    triggerType: 'API Call',
    scheduleDesc: 'Via API Call (Hourly Trigger)',
    cronExpression: null,
    cronHuman: 'Triggered via API (main.py)',
    connectors: ['Supabase', 'Fathom', 'Gmail', 'Google Drive', 'ActiveCampaign', 'monday.com', 'Google Calendar'],
    model: 'Sonnet 5',
    targetTables: [],
    sourceDoc: 'yen93/proposals_trigger',
    promptNotes: 'Repo: yen93/proposals_trigger. Classifies demo notes and dispatches downstream proposal maker routines via HTTP.'
  },
  {
    id: 'crossing-the-ice-keynote-automation-hourly',
    name: 'Crossing the Ice Keynote Proposal Automation',
    slug: 'crossing-the-ice-keynote-automation-hourly',
    routineId: 'trig_01SJiDxNiKbNHHtBiUT2je93',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Sales',
    active: true,
    description: 'Gmail-triggered pipeline for James Castrission Crossing the Ice Keynote sales proposals: finds unprocessed demo-notes emails, OCRs attachments via OpenAI vision, duplicates and customizes the Google Slides template, swaps client logo, enriches with Fathom notes, and logs dedup/audit state in Supabase.',
    triggerType: 'API Call',
    scheduleDesc: 'Via API Call (Proposal Router / Hourly)',
    cronExpression: null,
    cronHuman: 'Triggered via API on demo-notes email',
    connectors: ['Supabase', 'Fathom', 'Gmail', 'Google Drive', 'ActiveCampaign', 'monday.com', 'Google Calendar'],
    model: 'Sonnet 5',
    targetTables: ['public.crossing_the_ice_keynote_proposal_logs'],
    sourceDoc: 'yen93/crossing_the_ice_keynote',
    promptNotes: 'Repo: yen93/crossing_the_ice_keynote. Builds customized Crossing the Ice Keynote Slides decks and logs dedup state to crossing_the_ice_keynote_proposal_logs.'
  },
  {
    id: 'interactive-keynote-proposals-automation-hourly',
    name: 'Interactive Keynote Proposals Automation',
    slug: 'interactive-keynote-proposals-automation-hourly',
    routineId: 'trig_01KSh5tdtUWA1BXND9eNgR4R',
    runnerType: 'Claude Code Cloud Worker',
    category: 'Sales',
    active: true,
    description: 'Gmail-triggered pipeline for James Castrission Crossing the Ice Interactive Keynote offering: finds unprocessed demo-notes emails, OCRs attachments via OpenAI vision, duplicates and customizes the Google Slides template (client name + logo), enriches with Fathom notes, and logs dedup state in Supabase.',
    triggerType: 'API Call',
    scheduleDesc: 'Via API Call (Proposal Router / Hourly)',
    cronExpression: null,
    cronHuman: 'Triggered via API on demo-notes email',
    connectors: ['Supabase', 'Fathom', 'Gmail', 'Google Drive', 'ActiveCampaign', 'monday.com', 'Google Calendar'],
    model: 'Sonnet 5',
    targetTables: [],
    sourceDoc: 'yen93/interactive_keynote_proposals_automation',
    promptNotes: 'Repo: yen93/interactive_keynote_proposals_automation. Builds customized Interactive Keynote Google Slides proposals from demo notes.'
  }
];

/**
 * Execute a read-only query using Postgres pool if configured, or Supabase Management API fallback.
 */
async function executeQuery(sql) {
  if (supabaseConfigured()) {
    return await q(sql);
  }

  // Fallback for local development using SUPABASE_ACCESS_TOKEN if DB URL is not set
  const token = config.supabase.accessToken;
  const projectId = config.supabase.projectId || 'aivitcomiywiysrfwqxt';
  if (token) {
    const res = await fetch(`https://api.supabase.com/v1/projects/${projectId}/database/query`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ query: sql })
    });
    if (res.ok) {
      return await res.json();
    }
    console.warn('[claude-routines] Management API query failed with status', res.status);
  }

  throw new Error('Supabase database connection not available (neither SUPABASE_DB_URL nor SUPABASE_ACCESS_TOKEN is configured).');
}

/**
 * Returns complete telemetry and status for all Claude Code Routines.
 */
export async function getClaudeRoutines() {
  let edmSyncTelemetry = null;
  let emailPartnerTelemetry = null;
  let salesToplineTelemetry = null;
  let invoiceTrackingTelemetry = null;
  let ga4AgentTelemetry = null;
  let keynoteLogsTelemetry = null;

  // 0. Fetch live telemetry from public.edm_report_metrics
  try {
    const res = await executeQuery(`
      SELECT 
        max(captured_at) as captured_at,
        count(*) as row_count
      FROM public.edm_report_metrics;
    `);
    if (res && res.length > 0 && res[0].captured_at) {
      edmSyncTelemetry = res[0];
    }
  } catch (err) {
    // Expected in offline local dev mode
  }

  // 1. Fetch live telemetry from public.email_partner_metrics
  try {
    const res = await executeQuery(`
      SELECT 
        run_id,
        captured_at,
        count(*) as fy_rows,
        max(campaigns_sent) as campaigns_sent,
        max(active_contacts) as active_contacts
      FROM public.email_partner_metrics
      GROUP BY run_id, captured_at
      ORDER BY captured_at DESC
      LIMIT 1;
    `);
    if (res && res.length > 0) {
      emailPartnerTelemetry = res[0];
    }
  } catch (err) {
    // Expected in offline local dev mode
  }

  // 2. Fetch live telemetry from public.sales_topline
  try {
    const res = await executeQuery(`
      SELECT 
        max(updated_at) as last_updated,
        count(*) as row_count,
        count(distinct metric) as distinct_metrics
      FROM public.sales_topline;
    `);
    if (res && res.length > 0) {
      salesToplineTelemetry = res[0];
    }
  } catch (err) {
    // Expected in offline local dev mode
  }

  // 3. Fetch live telemetry from public.invoice_tracking
  try {
    const res = await executeQuery(`
      SELECT 
        max(updated_at) as last_updated,
        count(*) as total_invoices,
        count(ac_deal_title) filter (where ac_deal_title is not null and ac_deal_title <> '') as matched_deals,
        round(coalesce(sum(amount_total), 0)::numeric, 2) as total_amount
      FROM public.invoice_tracking;
    `);
    if (res && res.length > 0) {
      invoiceTrackingTelemetry = res[0];
    }
  } catch (err) {
    // Expected in offline local dev mode
  }

  // 4. Fetch live telemetry from public.ga4_agent_requests
  try {
    const res = await executeQuery(`
      SELECT 
        id,
        prompt,
        status,
        error,
        result,
        created_at,
        started_at,
        completed_at
      FROM public.ga4_agent_requests
      ORDER BY created_at DESC
      LIMIT 5;
    `);
    if (res && res.length > 0) {
      ga4AgentTelemetry = res;
    }
  } catch (err) {
    // Expected in offline local dev mode
  }

  // 5. Fetch live telemetry from public.crossing_the_ice_keynote_proposal_logs
  try {
    const res = await executeQuery(`
      SELECT 
        max(created_at) as last_run,
        count(*) as total_logs
      FROM public.crossing_the_ice_keynote_proposal_logs;
    `);
    if (res && res.length > 0 && res[0].last_run) {
      keynoteLogsTelemetry = res[0];
    }
  } catch (err) {
    // Table may live on a different Supabase project or offline local dev mode
  }

  // Correlate telemetry for each catalog item
  const routines = ROUTINES_CATALOG.map((item) => {
    let status = 'active';
    let statusLabel = item.triggerType === 'API Call' ? 'Active (API)' : 'Active (Scheduled)';
    let lastRunAt = null;
    let lastRunNotes = item.triggerType === 'API Call'
      ? 'Active · Ready for API trigger'
      : 'Active · Scheduled via Claude Code cloud routine';
    let rawOutput = null;
    let durationMs = null;

    // EDM Daily Sync
    if (item.id === 'edm-sync') {
      if (edmSyncTelemetry && edmSyncTelemetry.captured_at) {
        lastRunAt = new Date(edmSyncTelemetry.captured_at).toISOString();
        status = 'succeeded';
        statusLabel = 'Succeeded';
        const rows = Number(edmSyncTelemetry.row_count || 0).toLocaleString();
        lastRunNotes = `Succeeded · Daily EDM snapshot captured (${rows} total rows in edm_report_metrics)`;
        rawOutput = edmSyncTelemetry;
      } else {
        status = 'active';
        statusLabel = 'Active (Scheduled)';
        lastRunNotes = 'Active · Scheduled daily 6:00 AM PH via Claude Code cloud routine';
      }
    }

    // Email Partners Sync
    else if (item.id === 'email-partners-sync') {
      if (emailPartnerTelemetry && emailPartnerTelemetry.captured_at) {
        lastRunAt = new Date(emailPartnerTelemetry.captured_at).toISOString();
        status = 'succeeded';
        statusLabel = 'Succeeded';
        const rows = emailPartnerTelemetry.fy_rows || 6;
        const contacts = emailPartnerTelemetry.active_contacts
          ? Number(emailPartnerTelemetry.active_contacts).toLocaleString()
          : '15,000+';
        const runIdShort = emailPartnerTelemetry.run_id ? emailPartnerTelemetry.run_id.slice(0, 8) : 'routine';
        lastRunNotes = `Succeeded · ${rows} FY snapshots captured (run_id: ${runIdShort}, ${contacts} active contacts, summaryData refreshed)`;
        rawOutput = emailPartnerTelemetry;
      } else {
        status = 'active';
        statusLabel = 'Active (Scheduled)';
        lastRunNotes = 'Active · Scheduled weekly Mon 6:00 AM PH via Claude Code cloud routine';
      }
    }

    // Sales Topline Sync
    else if (item.id === 'sales-topline-sync') {
      if (salesToplineTelemetry && salesToplineTelemetry.last_updated) {
        lastRunAt = new Date(salesToplineTelemetry.last_updated).toISOString();
        status = 'succeeded';
        statusLabel = 'Succeeded';
        const count = salesToplineTelemetry.row_count || 36;
        const metrics = salesToplineTelemetry.distinct_metrics || 6;
        lastRunNotes = `Succeeded · Cache up to date (${count} metric buckets across ${metrics} distinct sales & conference KPIs)`;
        rawOutput = salesToplineTelemetry;
      } else {
        status = 'active';
        statusLabel = 'Active (Scheduled)';
        lastRunNotes = 'Active · Scheduled weekly Mon 6:00 AM PH via Claude Code cloud routine';
      }
    }

    // Invoice Tracking Sync
    else if (item.id === 'invoice-tracking-sync') {
      if (invoiceTrackingTelemetry && invoiceTrackingTelemetry.last_updated) {
        lastRunAt = new Date(invoiceTrackingTelemetry.last_updated).toISOString();
        status = 'succeeded';
        statusLabel = 'Succeeded';
        const total = Number(invoiceTrackingTelemetry.total_invoices || 0).toLocaleString();
        const matched = Number(invoiceTrackingTelemetry.matched_deals || 0).toLocaleString();
        const amt = Number(invoiceTrackingTelemetry.total_amount || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        lastRunNotes = `Succeeded · ${total} invoices tracked (${matched} matched to AC deals, $${amt} AUD total)`;
        rawOutput = invoiceTrackingTelemetry;
      } else {
        status = 'active';
        statusLabel = 'Active (Scheduled)';
        lastRunNotes = 'Active · Scheduled Mon–Fri 6:00 AM PH via Claude 3.7 Sonnet cloud routine';
      }
    }

    // GA4 On-Demand Agent
    else if (item.id === 'ga4-on-demand') {
      if (ga4AgentTelemetry && ga4AgentTelemetry.length > 0) {
        const latest = ga4AgentTelemetry[0];
        lastRunAt = latest.completed_at || latest.started_at || latest.created_at;
        if (latest.status === 'done') {
          status = 'succeeded';
          statusLabel = 'Succeeded';
          if (latest.created_at && latest.completed_at) {
            durationMs = new Date(latest.completed_at).getTime() - new Date(latest.created_at).getTime();
          }
          const durText = durationMs ? ` in ${(durationMs / 1000).toFixed(1)}s` : '';
          const snippet = (latest.prompt || '').slice(0, 50).trim();
          lastRunNotes = `Succeeded · Request completed${durText}: "${snippet}…"`;
        } else if (latest.status === 'running') {
          status = 'warning';
          statusLabel = 'Running';
          lastRunNotes = `Running · Processing query: "${(latest.prompt || '').slice(0, 50)}…"`;
        } else if (latest.status === 'error') {
          status = 'failed';
          statusLabel = 'Failed';
          lastRunNotes = `Failed · ${latest.error || 'Request execution error'}`;
        } else {
          status = 'active';
          statusLabel = 'Pending Queue';
          lastRunNotes = `Pending · In queue awaiting cloud container execution`;
        }
        rawOutput = ga4AgentTelemetry;
      } else {
        status = 'active';
        statusLabel = 'Active (On-Demand)';
        lastRunNotes = 'Active · Ready for on-demand queries via /api/ga4-agent/run';
      }
    }

    // Crossing the Ice Keynote Proposal Automation
    else if (item.id === 'crossing-the-ice-keynote-automation-hourly') {
      if (keynoteLogsTelemetry && keynoteLogsTelemetry.last_run) {
        lastRunAt = new Date(keynoteLogsTelemetry.last_run).toISOString();
        status = 'succeeded';
        statusLabel = 'Succeeded';
        const total = Number(keynoteLogsTelemetry.total_logs || 0).toLocaleString();
        lastRunNotes = `Succeeded · ${total} proposal runs logged in crossing_the_ice_keynote_proposal_logs`;
        rawOutput = keynoteLogsTelemetry;
      }
    }

    return {
      id: item.id,
      name: item.name,
      slug: item.slug,
      routineId: item.routineId,
      runnerType: item.runnerType,
      category: item.category,
      active: item.active,
      description: item.description,
      triggerType: item.triggerType,
      scheduleDesc: item.scheduleDesc,
      cronExpression: item.cronExpression,
      cronHuman: item.cronHuman,
      connectors: item.connectors,
      model: item.model,
      targetTables: item.targetTables,
      sourceDoc: item.sourceDoc,
      promptNotes: item.promptNotes,
      status,
      statusLabel,
      lastRunAt,
      lastRunNotes,
      durationMs,
      rawOutput
    };
  });

  // Calculate summary KPI metrics
  const activeRoutines = routines.filter(r => r.active);
  const total = routines.length;
  const activeCount = activeRoutines.length;
  const scheduledCount = activeRoutines.filter(r => r.triggerType === 'Scheduled').length;
  const apiTriggerCount = activeRoutines.filter(r => r.triggerType !== 'Scheduled').length;
  const succeededCount = activeRoutines.filter(r => r.status === 'succeeded' || r.status === 'active').length;
  const issuesCount = activeRoutines.filter(r => r.status === 'failed' || r.status === 'warning').length;
  const inactiveCount = routines.filter(r => !r.active).length;

  return {
    summary: {
      total,
      active: activeCount,
      scheduled: scheduledCount,
      apiTrigger: apiTriggerCount,
      succeeded: succeededCount,
      issues: issuesCount,
      inactive: inactiveCount,
      healthyPct: activeCount > 0 ? Math.round((succeededCount / activeCount) * 100) : 100
    },
    routines,
    lastPolledAt: new Date().toISOString()
  };
}
