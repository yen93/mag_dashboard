import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { authRouter, requireAuth, requireFullAccess } from './auth.js';
import { getSales } from './metrics/sales.js';
import { getMarketing } from './metrics/marketing.js';
import { getOperations } from './metrics/operations.js';
import { getLivDeals } from './metrics/liv-deals.js';
import { getSalesTopline } from './metrics/sales-topline.js';
import { getToplineCards, cleanDate } from './metrics/sales-topline-cards.js';
import { getAcDealsTable } from './metrics/ac-deals-table.js';
import { getSalesInbound } from './metrics/sales-inbound.js';
import { getSalesOutbound } from './metrics/sales-outbound.js';
import { getSalesPostConference } from './metrics/sales-post-conference.js';
import { getSalesTrojanHorse } from './metrics/sales-trojan-horse.js';
import { getSalesFunnel } from './metrics/sales-funnel.js';
import { getSalesOverview } from './metrics/sales-overview.js';
import { getEducationOutreach } from './metrics/education-outreach.js';
import { getEducationInsight } from './educationInsight.js';
import { getMagBuyerSheet } from './metrics/mag-buyer-sheet.js';
import { getInvoiceTracking } from './metrics/invoice-tracking.js';
import { getAcContactSources } from './metrics/ac-contact-sources.js';
import { getNewPaidLeads } from './metrics/new-paid-leads.js';
import { getAcAdLeads } from './metrics/ac-ad-leads.js';
import { getPaidGoogleEnquiries } from './metrics/paid-google-enquiries.js';
import { getRoas } from './metrics/roas.js';
import { getRoasDeals } from './metrics/roas-deals.js';
import { getRoasCounted } from './metrics/roas-counted.js';
import { getMarketingRoi } from './metrics/marketing-roi.js';
import { getMarketingOverview } from './metrics/marketing-overview.js';
import { getMarketingLeadsBySource } from './metrics/marketing-leads-by-source.js';
import { getMarketingNurtureEvents } from './metrics/marketing-nurture-events.js';
import { getEmailPartnerMetrics } from './metrics/email-partner-metrics.js';
import { getIndirectDeals } from './metrics/indirect-deals.js';
import { getOutreachCampaigns } from './metrics/outreach-campaigns.js';
import { getMarketingPlatforms } from './metrics/marketing-platforms.js';
import { getMetaFbInsights } from './metrics/meta-fb-insights.js';
import { getMetaIgTrend } from './metrics/meta-ig-trend.js';
import { getMetaFbTrend } from './metrics/meta-fb-trend.js';
import { getMetaFbWindow } from './metrics/meta-fb-window.js';
import { getMetaFbFollowers } from './metrics/meta-fb-followers.js';
import { getMetaIgDemographics } from './metrics/meta-ig-demographics.js';
import { getMetaIgByType } from './metrics/meta-ig-by-type.js';
import { getMetaFbAudience, saveMetaFbAudienceImport } from './metrics/meta-fb-audience.js';
import { getMetaTopPosts } from './metrics/meta-top-posts.js';
import { getSocialAudience } from './metrics/social-audience.js';
import { getSocialEnquiries } from './metrics/social-enquiries.js';
import { getLinkedInAnalytics, saveLinkedInImport } from './metrics/linkedin-analytics.js';
import { getEdmReport } from './metrics/edm-report.js';
import { getContentMetrics } from './metrics/content-metrics.js';
import { getMarketingInsight } from './marketingInsight.js';
import { getSocialNextSteps } from './socialNextSteps.js';
import { getSocialJcInsights } from './socialJcInsights.js';
import { getGraphInsight } from './graphInsights.js';
import { getMarketingChannelSummary } from './metrics/marketing-channel-summary.js';
import { getMarketingChannelResults } from './metrics/marketing-channel-results.js';
import { getMarketingChannelItems } from './metrics/marketing-channel-items.js';
import { getAdPlatforms } from './metrics/ad-platforms.js';
import { getWebsiteSearch } from './metrics/marketing-website-search.js';
import { getDbAutomations } from './metrics/db-automations.js';
import { getClaudeRoutines } from './metrics/claude-routines.js';
import { getN8nAutomations } from './metrics/n8n-automations.js';
import { getTickets, createTicket, updateTicket, createCheckin, getTicketComments, addTicketComment } from './metrics/tickets.js';
import {
  syncAndGetMonitoringTickets,
  resolveMonitoringTicket,
  reopenMonitoringTicket,
  updateMonitoringTicketNotes,
} from './metrics/monitoring-tickets.js';
import { sendTicketUpdateEmail } from './lib/mailer.js';
import { ga4AgentRouter } from './ga4Agent.js';
import { roasAssistantRouter } from './roasAssistant.js';
import { roiAssistantRouter } from './roiAssistant.js';
import { cached, clearCache } from './lib/cache.js';
import { normalizeRange } from './lib/range.js';
import { canReviewJc, canReviewAltLeads, canReviewEducLeads, canReviewCollabLeads, canReviewInstaLeads } from './users.js';
import { getAlternateLeads, setAlternateLeadReview } from './metrics/alternate-leads.js';
import { getEducationLeads, setEducationLeadReview } from './metrics/education-leads.js';
import { getCollaborationLeads, setCollaborationLeadReview } from './metrics/collaboration-leads.js';
import { getInstaLeads, setInstaLeadReview } from './metrics/insta-leads.js';
import { q } from './providers/supabase.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 8080;

app.use(express.json({ limit: '20mb' }));

// Health check (useful for Cloud Run / uptime checks).
app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

// Auth routes: /api/request-code, /api/verify-code, /api/me
app.use('/api', authRouter);

// Protected metrics routes. Each area is composed from live data providers,
// cached briefly per (area,range) so repeated loads don't re-hit the APIs.
const composers = { sales: getSales, marketing: getMarketing, operations: getOperations };
const metrics = express.Router();
metrics.use(requireAuth);
metrics.use(requireFullAccess);  // restricted (partner) users can't read area metrics
metrics.get('/:area', async (req, res) => {
  const composer = composers[req.params.area];
  if (!composer) return res.status(404).json({ error: 'Unknown metrics area.' });
  const range = normalizeRange(req.query.range);
  try {
    const payload = await cached(`${req.params.area}:${range}`, () => composer(range));
    res.json(payload);
  } catch (err) {
    console.error(`[metrics:${req.params.area}]`, err);
    res.status(502).json({ error: 'Failed to load metrics from data source.', detail: err.message });
  }
});
app.use('/api/metrics', metrics);

// Sales sub-resources. The LIV pipeline deals table reads a pre-computed
// Supabase cache (public.sales_liv_deals), refreshed Mon–Fri by the
// sales-deals-sync edge function. It's a plain SELECT (no AC calls at request
// time), so a short cache is plenty. The response is always the 2026 window —
// range is ignored.
const sales = express.Router();
sales.use(requireAuth);
sales.use(requireFullAccess);  // restricted (partner) users can't read sales data
sales.get('/deals', async (_req, res) => {
  try {
    const payload = await cached('sales:deals', getLivDeals, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:deals]', err);
    res.status(502).json({ error: 'Failed to load deals from data source.', detail: err.message });
  }
});
// Sales page Top-Line KPIs — a pre-computed Supabase cache (public.sales_topline),
// refreshed weekly (Mon 6am PH) by the sales-topline-sync Claude routine. Plain
// SELECT, so a short cache is plenty.
sales.get('/topline', async (_req, res) => {
  try {
    const payload = await cached('sales:topline', getSalesTopline, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:topline]', err);
    res.status(502).json({ error: 'Failed to load sales metrics from data source.', detail: err.message });
  }
});
// Sales page Top-Line Header cards — aggregates public.ac_deals_ytd for the
// selected date range (?from=YYYY-MM-DD&to=YYYY-MM-DD, both optional, filter on
// deal created date). Cached per range.
sales.get('/topline-cards', async (req, res) => {
  try {
    const from = cleanDate(req.query.from);
    const to = cleanDate(req.query.to);
    const payload = await cached(`sales:topline-cards:${from || ''}:${to || ''}`,
      () => getToplineCards({ from, to }), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:topline-cards]', err);
    res.status(502).json({ error: 'Failed to load top-line cards from data source.', detail: err.message });
  }
});
// AC Deals table reads public.ac_deals_ytd (all deals from July 1, 2024 to present).
// Plain SELECT, cached briefly.
sales.get('/ac-deals', async (_req, res) => {
  try {
    const payload = await cached('sales:ac-deals', getAcDealsTable, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:ac-deals]', err);
    res.status(502).json({ error: 'Failed to load AC deals from data source.', detail: err.message });
  }
});
// Sales › Inbound tab — inbound-enquiry LIV deals across every financial year, from the
// Supabase caches (sales_liv_deals + activecampaign_deals + invoice_tracking). Plain
// SELECT, no AC calls; the frontend filters by FY and aggregates client-side.
sales.get('/inbound', async (_req, res) => {
  try {
    const payload = await cached('sales:inbound', getSalesInbound, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:inbound]', err);
    res.status(502).json({ error: 'Failed to load inbound metrics from data source.', detail: err.message });
  }
});
// Sales › Outbound tab — outbound-outreach LIV deals (cold / social-media / prior) across every
// financial year, from the Supabase caches (sales_liv_deals + activecampaign_deals +
// invoice_tracking). Plain SELECT, no AC calls; the frontend filters by FY and aggregates
// client-side.
sales.get('/outbound', async (_req, res) => {
  try {
    const payload = await cached('sales:outbound', getSalesOutbound, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:outbound]', err);
    res.status(502).json({ error: 'Failed to load outbound metrics from data source.', detail: err.message });
  }
});
// Sales › Post Conference tab — WON LIV conference deals and their post-conference follow-up
// (gift sent + video-package upsell) across every financial year, from the Supabase caches
// (sales_liv_deals + activecampaign_deals + invoice_tracking). Plain SELECT, no AC calls; the
// frontend filters by FY and aggregates client-side.
sales.get('/post-conference', async (_req, res) => {
  try {
    const payload = await cached('sales:post-conference', getSalesPostConference, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:post-conference]', err);
    res.status(502).json({ error: 'Failed to load post-conference metrics from data source.', detail: err.message });
  }
});
// Sales › Trojan Horse tab — JAYCEL's Project Trojan Horse (dealGroup 17) + Executive X
// Master (dealGroup 14) post-conference pipelines in one combined view, across every FY,
// from the Supabase caches (trojan_horse_deals + exec_x_master_deals + invoice_tracking).
// Plain SELECT, no AC calls; the frontend filters by FY and aggregates client-side.
sales.get('/trojan-horse', async (_req, res) => {
  try {
    const payload = await cached('sales:trojan-horse', getSalesTrojanHorse, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:trojan-horse]', err);
    res.status(502).json({ error: 'Failed to load Trojan Horse metrics from data source.', detail: err.message });
  }
});
// Parse a ?fy=<fyEnd> query param (the AU financial-year ending year, e.g. 2027). Returns a
// sane integer or null (→ the metric defaults to the current FY).
function parseFyEnd(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 2015 && n <= 2100 ? n : null;
}
// Sales › Overview — "Sales funnel against FY targets": five LIVE counts (Demo calls,
// Inbound/Outbound/Conferences won, Debrief calls) for the selected FY from the Supabase
// caches, plus four not-yet-wired depth-of-funnel rows (returned needs-setup). One SELECT.
sales.get('/funnel', async (req, res) => {
  try {
    const fy = parseFyEnd(req.query.fy);
    const payload = await cached('sales:funnel:' + (fy || 'cur'), () => getSalesFunnel(fy), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:funnel]', err);
    res.status(502).json({ error: 'Failed to load sales funnel from data source.', detail: err.message });
  }
});
// Sales › Overview — the three income cards (won deal value by pipeline) + the eight tab-preview
// mini-graphs (monthly series), for ?fy=<fyEnd> (default current FY), from the Supabase caches.
// One payload, 10-min cache keyed per FY.
sales.get('/overview', async (req, res) => {
  try {
    const fy = parseFyEnd(req.query.fy);
    const payload = await cached('sales:overview:' + (fy || 'cur'), () => getSalesOverview(fy), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:overview]', err);
    res.status(502).json({ error: 'Failed to load sales overview from data source.', detail: err.message });
  }
});
// Education Sector Outreach — leads, KPI cards, funnel + status breakdown, and the
// per-lead table. Plain SELECTs of the educ_* tables + the status dictionary,
// cached briefly.
sales.get('/education-outreach', async (_req, res) => {
  try {
    const payload = await cached('sales:education-outreach', getEducationOutreach, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:education-outreach]', err);
    res.status(502).json({ error: 'Failed to load education outreach from data source.', detail: err.message });
  }
});
// Education Outreach — AI insights & suggestions (Google Gemini, read-only, cached).
sales.get('/education-insight', async (_req, res) => {
  try {
    const payload = await cached('sales:education-insight', getEducationInsight, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[sales:education-insight]', err);
    res.status(502).json({ error: 'Could not generate AI insights right now.', detail: err.message });
  }
});
// Alternate Leads — Liv's review queue (replaces the old Google Sheet). GET is uncached (tiny
// table, reviewers need fresh state) and tells the client whether THIS user may tag
// (`canReview`: Liv + Julienne only; everyone else is view-only). POST is gated server-side.
sales.get('/alternate-leads', async (req, res) => {
  try {
    const payload = await getAlternateLeads();
    res.json({ ...payload, canReview: canReviewAltLeads(req.user && req.user.email) });
  } catch (err) {
    console.error('[sales:alternate-leads]', err);
    res.status(502).json({ error: 'Failed to load alternate leads from data source.', detail: err.message });
  }
});
sales.post('/alternate-leads/:id/review', async (req, res) => {
  if (!canReviewAltLeads(req.user && req.user.email)) {
    return res.status(403).json({ error: 'Only Liv, Julienne and James can review alternate leads.' });
  }
  const id = Number(req.params.id);
  const decision = req.body && req.body.decision;   // 'send' | 'skip' | null (reset)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid lead id.' });
  if (decision != null && decision !== 'send' && decision !== 'skip') {
    return res.status(400).json({ error: 'decision must be "send", "skip" or null.' });
  }
  try {
    const out = await setAlternateLeadReview(id, decision || null, req.user.email);
    if (!out) return res.status(404).json({ error: 'Lead not found or already processed.' });
    res.json(out);
  } catch (err) {
    console.error('[sales:alternate-leads review]', err);
    res.status(502).json({ error: 'Failed to save the review.', detail: err.message });
  }
});
// Education Leads — Liv's review queue for the org-level education prospects the discovery
// finder scrapes into public.auto_found_educ_leads (replaces the old "Liv's Remark" sheet
// column). GET is uncached (reviewers need fresh state) and tells the client whether THIS
// user may tag (`canReview`: Liv + Julienne only). POST is gated server-side.
sales.get('/education-leads', async (req, res) => {
  try {
    const payload = await getEducationLeads();
    res.json({ ...payload, canReview: canReviewEducLeads(req.user && req.user.email) });
  } catch (err) {
    console.error('[sales:education-leads]', err);
    res.status(502).json({ error: 'Failed to load education leads from data source.', detail: err.message });
  }
});
sales.post('/education-leads/:id/review', async (req, res) => {
  if (!canReviewEducLeads(req.user && req.user.email)) {
    return res.status(403).json({ error: 'Only Liv, Julienne and James can review education leads.' });
  }
  const id = Number(req.params.id);
  const decision = req.body && req.body.decision;   // 'send' | 'skip' | null (reset)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid lead id.' });
  if (decision != null && decision !== 'send' && decision !== 'skip') {
    return res.status(400).json({ error: 'decision must be "send", "skip" or null.' });
  }
  try {
    const out = await setEducationLeadReview(id, decision || null, req.user.email);
    if (!out) return res.status(404).json({ error: 'Lead not found.' });
    res.json(out);
  } catch (err) {
    console.error('[sales:education-leads review]', err);
    res.status(502).json({ error: 'Failed to save the review.', detail: err.message });
  }
});
// Instagram Leads — Sales review queue for AI-extracted speaker Instagram Story leads
// in public.insta_stories (where org IS NOT NULL; pending = sheet_remark IS NULL AND
// outreach_status IS NULL). GET is uncached (reviewers need fresh state) and tells the
// client whether THIS user may tag (`canReview`: Liv + Julienne + James only). POST is
// gated server-side.
sales.get('/insta-leads', async (req, res) => {
  try {
    const payload = await getInstaLeads();
    res.json({ ...payload, canReview: canReviewInstaLeads(req.user && req.user.email) });
  } catch (err) {
    console.error('[sales:insta-leads]', err);
    res.status(502).json({ error: 'Failed to load Instagram leads from data source.', detail: err.message });
  }
});
sales.post('/insta-leads/:id/review', async (req, res) => {
  if (!canReviewInstaLeads(req.user && req.user.email)) {
    return res.status(403).json({ error: 'Only Liv, Julienne and James can review Instagram leads.' });
  }
  const id = Number(req.params.id);
  const decision = req.body && req.body.decision;   // 'send' | 'skip' | null (reset)
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid lead id.' });
  if (decision != null && decision !== 'send' && decision !== 'skip') {
    return res.status(400).json({ error: 'decision must be "send", "skip" or null.' });
  }
  try {
    const out = await setInstaLeadReview(id, decision || null, req.user.email);
    if (!out) return res.status(404).json({ error: 'Lead not found or already processed.' });
    res.json(out);
  } catch (err) {
    console.error('[sales:insta-leads review]', err);
    res.status(502).json({ error: 'Failed to save the review.', detail: err.message });
  }
});
app.use('/api/sales', sales);

// Operations sub-resources. The Buyer Sheet table reads a pre-computed Supabase
// cache (public.mag_buyer_sheet), refreshed Mon–Fri by the buyer-sheet-sync edge
// function. It's a plain SELECT, so a short cache is plenty.
const operations = express.Router();
operations.use(requireAuth);
// Restricted (partner) users are scoped to the Leads & Bookings + ROAS pages. The ROAS
// page reads these two operations endpoints; every other operations resource 403s for them.
const RESTRICTED_OPERATIONS_PATHS = ['/roas', '/roas/deals'];
operations.use((req, res, next) => {
  if (req.user && req.user.role === 'restricted' && !RESTRICTED_OPERATIONS_PATHS.includes(req.path)) {
    return res.status(403).json({ error: 'Your account does not have access to this resource.' });
  }
  return next();
});
operations.get('/buyer-sheet', async (_req, res) => {
  try {
    const payload = await cached('operations:buyer-sheet', getMagBuyerSheet, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:buyer-sheet]', err);
    res.status(502).json({ error: 'Failed to load buyer sheet from data source.', detail: err.message });
  }
});
// Invoice Tracking table reads a pre-computed Supabase cache
// (public.invoice_tracking), refreshed Mon–Fri by the invoice-tracking-sync edge
// function from Xero (read-only). Plain SELECT, so a short cache is plenty.
operations.get('/invoice-tracking', async (_req, res) => {
  try {
    const payload = await cached('operations:invoice-tracking', getInvoiceTracking, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:invoice-tracking]', err);
    res.status(502).json({ error: 'Failed to load invoices from data source.', detail: err.message });
  }
});
// AC Contact Sources table reads a pre-computed Supabase cache
// (public.ga4_ac_contact_source), populated by scripts/map_ga4_ac.py in the
// google_ads_leads_tracking repo. Plain SELECT, so a short cache is plenty.
operations.get('/contact-sources', async (_req, res) => {
  try {
    const payload = await cached('operations:contact-sources', getAcContactSources, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:contact-sources]', err);
    res.status(502).json({ error: 'Failed to load contact sources from data source.', detail: err.message });
  }
});
// Set the JC manual review tag on a contact-sources row. Restricted to James + admins
// (canReviewJc). Durable manual override in public.ga4cs_jc_manual_review (upsert) plus
// an append-only audit row in ...._log. decision '' / null = reviewed, not paid/SEO.
const ALLOWED_JC_TAGS = ['Could be SEO or Paid Ad'];
operations.post('/contact-sources/jc-tag', async (req, res) => {
  if (!canReviewJc(req.user && req.user.email)) {
    return res.status(403).json({ error: 'Not authorised to set the JC review tag.' });
  }
  const contactId = String((req.body && req.body.contactId) || '').trim();
  if (!contactId) {
    return res.status(400).json({ error: 'contactId is required.' });
  }
  const setBy = req.user.email;

  // Reset: selecting "— set tag —" on an already-reviewed row removes the override,
  // so the contact goes back to "for review". Logged as an action='reset' audit row.
  if (req.body && req.body.reset === true) {
    try {
      await q(`delete from public.ga4cs_jc_manual_review where contact_id = $1`, [contactId]);
      await q(
        `insert into public.ga4cs_jc_manual_review_log (contact_id, decision, set_by, action)
         values ($1, null, $2, 'reset')`,
        [contactId, setBy]
      );
      clearCache();
      return res.json({ contactId, jcManualTag: null, jcReviewed: false, jcSetBy: null, jcSetAt: null });
    } catch (err) {
      console.error('[operations:contact-sources:jc-tag reset]', err);
      return res.status(502).json({ error: 'Failed to reset the JC review tag.', detail: err.message });
    }
  }

  let decision = req.body && req.body.decision;
  decision = decision == null ? null : String(decision).trim();
  if (decision === '') decision = null;
  if (decision !== null && !ALLOWED_JC_TAGS.includes(decision)) {
    return res.status(400).json({ error: 'Invalid decision value.' });
  }
  try {
    await q(
      `insert into public.ga4cs_jc_manual_review (contact_id, decision, set_by, updated_at)
       values ($1, $2, $3, now())
       on conflict (contact_id) do update
         set decision = excluded.decision, set_by = excluded.set_by, updated_at = now()`,
      [contactId, decision, setBy]
    );
    await q(
      `insert into public.ga4cs_jc_manual_review_log (contact_id, decision, set_by)
       values ($1, $2, $3)`,
      [contactId, decision, setBy]
    );
    // Drop the cached contact-sources payload so the next load reflects the change.
    clearCache();
    res.json({
      contactId,
      jcManualTag: decision,
      jcReviewed: true,
      jcSetBy: setBy,
      jcSetAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[operations:contact-sources:jc-tag]', err);
    res.status(502).json({ error: 'Failed to save the JC review tag.', detail: err.message });
  }
});
// New Paid Leads table reads a pre-computed Supabase cache (public.ac_new_leads),
// filled Mon–Fri by the new-paid-leads-sync edge function from ActiveCampaign's
// "Src - *" acquisition fields. Plain SELECT, so a short cache is plenty.
operations.get('/new-paid-leads', async (_req, res) => {
  try {
    const payload = await cached('operations:new-paid-leads', getNewPaidLeads, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:new-paid-leads]', err);
    res.status(502).json({ error: 'Failed to load new paid leads from data source.', detail: err.message });
  }
});
// AC Ad Leads Tagging table reads a pre-computed Supabase cache
// (public.ac_ad_leads_tagging), filled Mon–Fri by the ac-ad-leads-sync edge
// function (AC tag 88 contacts + their deals). Plain SELECT, so a short cache is plenty.
operations.get('/ac-ad-leads', async (_req, res) => {
  try {
    const payload = await cached('operations:ac-ad-leads', getAcAdLeads, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:ac-ad-leads]', err);
    res.status(502).json({ error: 'Failed to load AC ad leads from data source.', detail: err.message });
  }
});
// Historical Paid Leads table reads a pre-computed Supabase cache
// (public.mag_paid_google_enquiries): the 39 reconciled "Paid – Google" enquiries,
// anchored to a fixed set of AC deal_ids and refreshed daily from the AC mirror by
// the paid-google-enquiries-sync edge function. Plain SELECT, so a short cache is plenty.
operations.get('/paid-google-enquiries', async (_req, res) => {
  try {
    const payload = await cached('operations:paid-google-enquiries', getPaidGoogleEnquiries, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:paid-google-enquiries]', err);
    res.status(502).json({ error: 'Failed to load paid Google enquiries from data source.', detail: err.message });
  }
});
// ROAS (Return on Ad Spend) table + charts — LIVE by Australian financial year, computed
// at request time from Supabase: FY22–24 from niki_ad_leads_tracking; FY25+ from
// google_ads_campaign_monthly + bing_ads_campaign_monthly + simple_digital_fees_monthly
// × (clover_audited_deals final_gads_tag=Yes ∪ ga4_ac_contact_source channel=cpc). See
// server/metrics/roas.js. Cached briefly per instance.
operations.get('/roas', async (_req, res) => {
  try {
    const payload = await cached('operations:roas', getRoas, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:roas]', err);
    res.status(502).json({ error: 'Failed to load ROAS data from data source.', detail: err.message });
  }
});
// ROAS deals — the per-FY deal list behind the ROAS page's deals table (same FY sourcing
// as /roas). See server/metrics/roas-deals.js. Plain SELECT, cached briefly.
operations.get('/roas/deals', async (_req, res) => {
  try {
    const payload = await cached('operations:roas-deals', getRoasDeals, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:roas-deals]', err);
    res.status(502).json({ error: 'Failed to load ROAS deals from data source.', detail: err.message });
  }
});
// ROAS-counted deals — the canonical deal-grained set behind the GA4 & Ads Leads page's
// "ROAS-counted only" view. Same source (public.roas_counted_deals) as the ROAS tab, so the
// two reconcile. See server/metrics/roas-counted.js. Plain SELECT, cached briefly.
operations.get('/contact-sources/roas-counted', async (_req, res) => {
  try {
    const payload = await cached('operations:roas-counted', getRoasCounted, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:roas-counted]', err);
    res.status(502).json({ error: 'Failed to load ROAS-counted deals from data source.', detail: err.message });
  }
});
// DB Automations — live telemetry, schedules, and last-run notes for all active
// edge functions, pg_cron scheduled jobs, and sync routines.
operations.get('/db-automations', async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getDbAutomations()
      : await cached('operations:db-automations', getDbAutomations, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:db-automations]', err);
    res.status(502).json({ error: 'Failed to load DB automations data.', detail: err.message });
  }
});

// Claude Code Routines — live telemetry, schedules, and last-run notes for all active
// Claude Code scheduled routines, API triggers, and cloud workers.
operations.get('/claude-routines', async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getClaudeRoutines()
      : await cached('operations:claude-routines', getClaudeRoutines, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:claude-routines]', err);
    res.status(502).json({ error: 'Failed to load Claude Code routines data.', detail: err.message });
  }
});

// n8n Automations — live telemetry, schedules, and last-run notes for all active
// n8n workflows triggered via webhooks and Supabase pg_cron.
operations.get('/n8n-automations', async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getN8nAutomations()
      : await cached('operations:n8n-automations', getN8nAutomations, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[operations:n8n-automations]', err);
    res.status(502).json({ error: 'Failed to load n8n automations data.', detail: err.message });
  }
});

app.use('/api/operations', operations);

// Marketing sub-resources. The ROI page (whole-business revenue vs ad spend by Australian
// financial year) is computed live at request time from Supabase — revenue from
// invoice_tracking (Xero), ad spend from the google/bing/simple_digital monthly tables, and
// deals from activecampaign_deals. See server/metrics/marketing-roi.js. Cached briefly.
const marketing = express.Router();
marketing.use(requireAuth);

// Restricted (partner) users are scoped to the Leads & Bookings page, which only
// reads these two endpoints. Every other marketing resource 403s for them.
const RESTRICTED_MARKETING_PATHS = ['/leads-by-source', '/overview'];
marketing.use((req, res, next) => {
  if (req.user && req.user.role === 'restricted' && !RESTRICTED_MARKETING_PATHS.includes(req.path)) {
    return res.status(403).json({ error: 'Your account does not have access to this resource.' });
  }
  return next();
});

// Parse + validate the optional ?from=&to= (YYYY-MM-DD) date-range params shared by the
// range-aware marketing routes (overview / leads-by-source / website-search / nurture-events).
// Returns {from,to} (null when absent/invalid) and a cache-key `suffix` ('' when no range) so a
// range response is cached under its own key and never collides with the default FY payload.
function reqRange(req) {
  const ok = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
  const from = ok(req.query.from), to = ok(req.query.to);
  const suffix = (from || to) ? `:${from || ''}~${to || ''}` : '';
  return { from, to, suffix };
}
marketing.get('/roi', async (_req, res) => {
  try {
    const payload = await cached('marketing:roi', getMarketingRoi, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:roi]', err);
    res.status(502).json({ error: 'Failed to load marketing ROI from data source.', detail: err.message });
  }
});
// Channel Summary — monthly marketing spend stacked by Type/Platform, live from Xero
// (public.marketing_channel_monthly × marketing_channel_vendor_map). See
// server/metrics/marketing-channel-summary.js. Cached briefly.
marketing.get('/channel-summary', async (_req, res) => {
  try {
    const payload = await cached('marketing:channel-summary', getMarketingChannelSummary, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:channel-summary]', err);
    res.status(502).json({ error: 'Failed to load channel summary from data source.', detail: err.message });
  }
});
// Channel results — per-channel results (Paid Ads + Executive X + Bureau/Tailor + Marketing EDM)
// per FY for the "Spend & ROI" tab's Channel results table. Paid Ads from the ROAS metric,
// Executive X from exec_x_revenue. See server/metrics/marketing-channel-results.js.
marketing.get('/channel-results', async (_req, res) => {
  try {
    const payload = await cached('marketing:channel-results', getMarketingChannelResults, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:channel-results]', err);
    res.status(502).json({ error: 'Failed to load channel results from data source.', detail: err.message });
  }
});
// Channel items — the distinct vendors (line items) behind each "Spend by type" bucket,
// for the spend_roi.html drill-down modal. See server/metrics/marketing-channel-items.js.
marketing.get('/channel-items', async (_req, res) => {
  try {
    const payload = await cached('marketing:channel-items', getMarketingChannelItems, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:channel-items]', err);
    res.status(502).json({ error: 'Failed to load channel items from data source.', detail: err.message });
  }
});
// Ad Platforms — raw per-platform performance (GA4 website events, Google Ads campaign
// monthly, Bing Ads campaign monthly), each a plain single-table SELECT the page toggles
// between client-side. See server/metrics/ad-platforms.js. Cached briefly.
marketing.get('/ad-platforms', async (_req, res) => {
  try {
    const payload = await cached('marketing:ad-platforms', getAdPlatforms, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:ad-platforms]', err);
    res.status(502).json({ error: 'Failed to load ad platform data from data source.', detail: err.message });
  }
});
// Overview — live KPI(s) for the Marketing Overview page. Currently the
// "Keynote enquiries" headline: per-FY count of deals created across the four
// deal groups (ads / organic / bureau / tailor), deduped by deal. See
// server/metrics/marketing-overview.js. Cached briefly.
marketing.get('/overview', async (req, res) => {
  const { from, to, suffix } = reqRange(req);
  try {
    const payload = await cached('marketing:overview' + suffix, () => getMarketingOverview({ from, to }), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:overview]', err);
    res.status(502).json({ error: 'Failed to load marketing overview from data source.', detail: err.message });
  }
});
// Leads & Bookings by source — enquiries + bookings split across five fixed lead sources
// (Google/Bing cpc, organic, Tailor, Bureau), per month + per FY, for the stacked chart and
// "By source" table on leads_bookings.html. See server/metrics/marketing-leads-by-source.js.
marketing.get('/leads-by-source', async (req, res) => {
  const { from, to, suffix } = reqRange(req);
  try {
    const payload = await cached('marketing:leads-by-source' + suffix, () => getMarketingLeadsBySource({ from, to }), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:leads-by-source]', err);
    res.status(502).json({ error: 'Failed to load leads by source from data source.', detail: err.message });
  }
});
// Website & Search — live website FORM ENQUIRIES (total + source/medium split) from
// public.ga4_events_staging, a rolling ~60-day GA4 conversion-event window. No session /
// pageview data is retained in Supabase, so the page shows sessions etc. as "pending".
// See server/metrics/marketing-website-search.js. Cached briefly.
marketing.get('/website-search', async (req, res) => {
  const { from, to, suffix } = reqRange(req);
  try {
    const payload = await cached('marketing:website-search' + suffix, () => getWebsiteSearch({ from, to }), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:website-search]', err);
    res.status(502).json({ error: 'Failed to load website & search data from data source.', detail: err.message });
  }
});
// Email & Partners — latest weekly snapshot per FY (email KPIs + partner deal figures)
// behind public/email_partners.html. Plain SELECT of public.email_partner_metrics,
// filled weekly by the email-partners-sync routine (AC MCP + ac_indirect_deals).
// See server/metrics/email-partner-metrics.js. Cached briefly.
marketing.get('/email-partners', async (_req, res) => {
  try {
    const payload = await cached('marketing:email-partners', getEmailPartnerMetrics, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:email-partners]', err);
    res.status(502).json({ error: 'Failed to load email & partner metrics from data source.', detail: err.message });
  }
});
// Indirect Deals — every deal in public.ac_indirect_deals for public/email_partners.html.
// See server/metrics/indirect-deals.js. Cached briefly.
marketing.get('/indirect-deals', async (_req, res) => {
  try {
    const payload = await cached('marketing:indirect-deals', getIndirectDeals, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:indirect-deals]', err);
    res.status(502).json({ error: 'Failed to load indirect deals from data source.', detail: err.message });
  }
});
// Outreach Campaigns — the per-partner campaign calendar (Speaker Bureaus + The Tailor)
// mirrored from the two Monday.com boards into public.outreach_campaigns, for the campaigns
// tables + chart month tooltips on public/email_partners.html. Plain SELECT of the cache,
// filled weekly by the outreach-campaigns-sync routine. See server/metrics/outreach-campaigns.js.
marketing.get('/outreach-campaigns', async (_req, res) => {
  try {
    const payload = await cached('marketing:outreach-campaigns', getOutreachCampaigns, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:outreach-campaigns]', err);
    res.status(502).json({ error: 'Failed to load outreach campaigns from data source.', detail: err.message });
  }
});
// Platforms — latest weekly snapshot per social platform (followers / posts / engagement)
// + week-over-week follower change, for the "Platforms" table on content_social.html.
// Plain SELECT of public.social_platform_stats (filled weekly by apify-platforms-sync).
// See server/metrics/marketing-platforms.js. Cached briefly.
marketing.get('/platforms', async (_req, res) => {
  try {
    const payload = await cached('marketing:platforms', getMarketingPlatforms, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:platforms]', err);
    res.status(502).json({ error: 'Failed to load platform stats from data source.', detail: err.message });
  }
});
// Meta LIVE insights — real MAG Facebook Page + linked Instagram Business metrics
// (FB: followers / 28-day views / new follows / post engagements; IG: followers / 28-day
// reach / posts / recent-media engagement) fetched at request time from the Meta Graph API
// with a non-expiring Page token (META_PAGE_TOKEN, server-side only; the token carries the
// instagram_* scopes). Feeds the live Facebook + Instagram figures on
// public/social_platforms.html; LinkedIn stays sample. Degrades to {facebook:null,
// instagram:null, status:pending} when the token is unset or Meta returns nothing. See
// server/metrics/meta-fb-insights.js. Cached briefly.
marketing.get('/meta-fb', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-fb', getMetaFbInsights, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-fb]', err);
    res.status(502).json({ error: 'Failed to load Facebook insights.', detail: err.message });
  }
});
// Instagram monthly reach + content-interactions trend — plain read of the monthly cache
// public.meta_ig_monthly, which the metric self-refreshes (current + previous month) from the
// Meta Graph API on each cache-miss. Backs the "Instagram — reach & content interactions ·
// trend" chart on social_platforms.html. Instagram only (FB page reach is deprecated). See
// server/metrics/meta-ig-trend.js. Cached briefly.
marketing.get('/meta-ig-trend', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-ig-trend', getMetaIgTrend, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-ig-trend]', err);
    res.status(502).json({ error: 'Failed to load Instagram trend.', detail: err.message });
  }
});
// Facebook monthly net-follower-growth trend — plain read of the monthly cache
// public.meta_fb_monthly (follows vs unfollows), which the metric self-refreshes (current +
// previous month) from the Meta Graph API on each cache-miss. Backs the "Facebook — net follower
// growth" chart on social_platforms.html. Facebook only (IG has no unfollows metric). See
// server/metrics/meta-fb-trend.js. Cached briefly.
marketing.get('/meta-fb-trend', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-fb-trend', getMetaFbTrend, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-fb-trend]', err);
    res.status(502).json({ error: 'Failed to load Facebook follower trend.', detail: err.message });
  }
});
// Facebook main-card 28-day-window metric snapshots — a daily time series of each headline FB
// metric's trailing-28-day value (period=days_28, the proven window), self-refreshed on read, so
// the Meta-style main cards (Followers follows/unfollows/net, Views, Visits, Interactions, Video
// views) grow trend sparklines moving forward. See server/metrics/meta-fb-window.js.
marketing.get('/meta-fb-window', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-fb-window', getMetaFbWindow, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-fb-window]', err);
    res.status(502).json({ error: 'Failed to load Facebook 28-day metric window.', detail: err.message });
  }
});
// Facebook end-of-month ABSOLUTE follower reconstruction — anchors on the live current follower
// count and walks backward through public.meta_fb_monthly's net change (follows − unfollows) to
// rebuild a month-by-month follower history reaching far past the weekly Apify snapshots. Also
// extends the meta_fb_monthly backfill one batch further back on each cache-miss. Backs the
// "Followers per month, by platform" chart's Facebook line on social_platforms.html. Facebook only
// (IG/LinkedIn have no reconstructable history). See server/metrics/meta-fb-followers.js.
marketing.get('/meta-fb-followers', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-fb-followers', getMetaFbFollowers, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-fb-followers]', err);
    res.status(502).json({ error: 'Failed to load Facebook follower reconstruction.', detail: err.message });
  }
});
// All-accounts per-account AI "next step" insights (highlighted at the top of each account
// score card on social_platforms.html). OpenAI primary → Gemini fallback, regenerated at most
// once/day and persisted in public.social_ai_insight_cache; a short in-process cache rides on
// top. ?force=1 bypasses the 24h gate. See server/socialNextSteps.js.
marketing.get('/social-next-steps', async (req, res) => {
  try {
    const force = req.query && (req.query.force === '1' || req.query.force === 'true');
    const payload = force
      ? await getSocialNextSteps({ force: true })
      : await cached('marketing:social-next-steps', getSocialNextSteps, 30 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:social-next-steps]', err);
    res.status(502).json({ error: 'Could not load social next-steps right now.', detail: err.message });
  }
});
// JC's LinkedIn graph "So what?" lines (under the Followers-vs-pace + Engagement-per-month
// graphs on social_platforms.html). OpenAI primary → Gemini fallback, regenerated at most
// once/day and persisted in public.social_ai_insight_cache (cache_key='jc-linkedin-insights');
// a short in-process cache rides on top. ?force=1 bypasses the 24h gate. See server/socialJcInsights.js.
marketing.get('/social-jc-insights', async (req, res) => {
  try {
    const force = req.query && (req.query.force === '1' || req.query.force === 'true');
    const payload = force
      ? await getSocialJcInsights({ force: true })
      : await cached('marketing:social-jc-insights', getSocialJcInsights, 30 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:social-jc-insights]', err);
    res.status(502).json({ error: "Could not load JC's LinkedIn insights right now.", detail: err.message });
  }
});

// Generic per-graph "AI insights" line for any Marketing chart. The browser POSTs the
// chart's { key, title, context, benchmarks?, labels?, data } (the exact series it plots,
// already loaded from the authenticated server APIs); this returns ONE grounded one-liner,
// OpenAI primary → Gemini fallback, regenerated at most once/day and persisted in
// public.graph_ai_insight_cache (cache_key='graph:<key>'). ?force=1 (or body.force)
// bypasses the 24h gate. Read-only — see server/graphInsights.js.
marketing.post('/graph-insight', async (req, res) => {
  try {
    const body = (req.body && typeof req.body === 'object') ? req.body : {};
    const force = (req.query && (req.query.force === '1' || req.query.force === 'true')) || body.force === true;
    const payload = await getGraphInsight(body, { force });
    res.json(payload);
  } catch (err) {
    console.error('[marketing:graph-insight]', err);
    res.status(502).json({ error: 'Could not generate a chart insight right now.', detail: err.message });
  }
});
// Instagram follower demographics — a lifetime snapshot (age×gender + top cities) of the current
// follower base from the Meta Graph API (follower_demographics). Backs the "Audience — age &
// gender" + "Top locations" charts on social_platforms.html. Instagram only (FB demographics are
// deprecated; seniority/industry are LinkedIn-only). See server/metrics/meta-ig-demographics.js.
marketing.get('/meta-ig-demographics', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-ig-demographics', getMetaIgDemographics, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-ig-demographics]', err);
    res.status(502).json({ error: 'Failed to load Instagram demographics.', detail: err.message });
  }
});
// Instagram "What works best, by type" — average per-post reach + engagement by content format.
// Cached to public.meta_ig_by_type and refreshed AT MOST ONCE A DAY inside the metric (per-post
// reach is one Graph call per post). Backs the "What works best, by type — Instagram" card. The
// in-process 1h cache just avoids re-SELECTing; the daily gate lives in the metric. See
// server/metrics/meta-ig-by-type.js.
marketing.get('/meta-ig-by-type', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-ig-by-type', getMetaIgByType, 60 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-ig-by-type]', err);
    res.status(502).json({ error: 'Failed to load Instagram by-type.', detail: err.message });
  }
});
// Facebook Page audience demographics — manual CSV import (Meta Business Suite "Audience" export).
// Facebook Page follower demographics are retired from Meta's Graph API, so the "Audience — who
// follows us" card on the Facebook tab is fed by an uploaded CSV. Reads/writes
// public.meta_fb_audience_import. See server/metrics/meta-fb-audience.js.
marketing.get('/meta-fb-audience', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-fb-audience', getMetaFbAudience, 5 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-fb-audience]', err);
    res.status(502).json({ error: 'Failed to load Facebook audience.', detail: err.message });
  }
});
marketing.post('/meta-fb-audience/import', async (req, res) => {
  const files = req.body && req.body.files;
  try {
    const imported = await saveMetaFbAudienceImport(files, req.user && req.user.email);
    clearCache();
    res.status(201).json({ imported });
  } catch (err) {
    if (err.status === 400 || err.status === 503) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[marketing:meta-fb-audience:import]', err);
    res.status(502).json({ error: 'Failed to import Facebook audience.', detail: err.message });
  }
});
// Top posts — recent Facebook + Instagram posts ranked by engagement (IG rows carry real per-post
// reach; FB post reach is deprecated). Request-time fetch from the Meta Graph API. Backs the "Top
// posts" table on social_platforms.html. LinkedIn posts not included (Apify-only). See
// server/metrics/meta-top-posts.js. Cached briefly.
marketing.get('/meta-top-posts', async (_req, res) => {
  try {
    const payload = await cached('marketing:meta-top-posts', getMetaTopPosts, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:meta-top-posts]', err);
    res.status(502).json({ error: 'Failed to load top posts.', detail: err.message });
  }
});
// Social audience — total followers across all 4 accounts + the net-follower change, from the
// weekly Apify follower snapshots (public.social_platform_stats). Backs the "Total audience" +
// "Net new followers" KPI cards on social_platforms.html. See server/metrics/social-audience.js.
marketing.get('/social-audience', async (_req, res) => {
  try {
    const payload = await cached('marketing:social-audience', getSocialAudience, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:social-audience]', err);
    res.status(502).json({ error: 'Failed to load social audience.', detail: err.message });
  }
});
// Enquiries traced to social — counts of new ActiveCampaign contacts whose UTM source is a
// social channel (linkedin / facebook / instagram), per financial year, from
// public.ac_new_contacts_src. Backs the "Enquiries traced to social" KPI tile on every
// platform tab of social_platforms.html. See server/metrics/social-enquiries.js.
marketing.get('/social-enquiries', async (_req, res) => {
  try {
    const payload = await cached('marketing:social-enquiries', getSocialEnquiries, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:social-enquiries]', err);
    res.status(502).json({ error: 'Failed to load social enquiries.', detail: err.message });
  }
});
// LinkedIn Analytics manual .xlsx imports (James's LinkedIn & MAG LinkedIn).
// Reads/writes public.linkedin_analytics_imports. Backs the Import LinkedIn Analytics
// flow and live LinkedIn views on public/social_platforms.html.
marketing.get('/linkedin-analytics', async (_req, res) => {
  try {
    const payload = await cached('marketing:linkedin-analytics', getLinkedInAnalytics, 5 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:linkedin-analytics]', err);
    res.status(502).json({ error: 'Failed to load LinkedIn analytics.', detail: err.message });
  }
});
marketing.post('/linkedin-analytics/import', async (req, res) => {
  const platformKey = String((req.body && req.body.platformKey) || '').trim();
  const files = req.body && req.body.files;
  try {
    const imported = await saveLinkedInImport(platformKey, files, req.user && req.user.email);
    clearCache();
    res.status(201).json({ imported });
  } catch (err) {
    if (err.status === 400 || err.status === 503) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('[marketing:linkedin-analytics:import]', err);
    res.status(502).json({ error: 'Failed to import LinkedIn analytics.', detail: err.message });
  }
});
// EDM — the ActiveCampaign Contact Performance + All Campaigns Performance reports for
// public/edm.html. Latest daily snapshot (public.edm_report_metrics, filled by the
// edm-sync routine via the AC MCP, with per-window campaign data). See
// server/metrics/edm-report.js. Cached briefly.
marketing.get('/edm', async (_req, res) => {
  try {
    const payload = await cached('marketing:edm', getEdmReport, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:edm]', err);
    res.status(502).json({ error: 'Failed to load EDM report from data source.', detail: err.message });
  }
});
// Content metrics — login-gated figures (LinkedIn newsletter subscribers, article views)
// set manually or by a cookie-authenticated Apify sync. Plain SELECT of
// public.content_social_metrics. See server/metrics/content-metrics.js. Cached briefly.
marketing.get('/content-metrics', async (_req, res) => {
  try {
    const payload = await cached('marketing:content-metrics', getContentMetrics, 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:content-metrics]', err);
    res.status(502).json({ error: 'Failed to load content metrics from data source.', detail: err.message });
  }
});
// Nurture & Events — three live FY-aware cards on nurture_events.html: keynote clients
// (WON pipeline-3 deals from activecampaign_deals) + offsite enquiries (ALL) / offsite
// bookings (WON) in pipeline 17 (public.post_conference_deals). The page computes the 4th
// card, the keynote→offsite ratio, from these. See server/metrics/marketing-nurture-events.js.
marketing.get('/nurture-events', async (req, res) => {
  const { from, to, suffix } = reqRange(req);
  try {
    const payload = await cached('marketing:nurture-events' + suffix, () => getMarketingNurtureEvents({ from, to }), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:nurture-events]', err);
    res.status(502).json({ error: 'Failed to load nurture & events data from data source.', detail: err.message });
  }
});
// Live AI Insight — a one-shot OpenAI insight over the live Overview + ROI figures for the
// selected FY (card on marketing.html). Read-only (context-stuffed, no DB tools). Cached per
// FY so repeated FY switches don't re-bill OpenAI. See server/marketingInsight.js. Needs
// OPENAI_API_KEY; returns a graceful {insight:null,note} (200) when the key isn't set.
marketing.get('/insight', async (req, res) => {
  let fy = String(req.query.fy || 'all').toLowerCase();
  if (fy !== 'all' && !/^fy\d{2}$/.test(fy)) fy = 'all';   // guard the cache key
  try {
    const payload = await cached('marketing:insight:' + fy, () => getMarketingInsight(fy), 10 * 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[marketing:insight]', err);
    res.status(err.status || 502).json({ error: 'Failed to generate insight.', detail: err.message });
  }
});
// Collaboration Leads — Marketing & PR collaboration review queue (Marketing > More tab).
// Populated weekly into public.collaboration_leads by find-collaborators. GET is uncached
// (reviewers need fresh state) and tells the client whether THIS user may tag (`canReview`:
// Cloverly + Julienne + James only; everyone else is view-only). POST is gated server-side.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
marketing.get('/collaboration-leads', async (req, res) => {
  try {
    const payload = await getCollaborationLeads();
    res.json({ ...payload, canReview: canReviewCollabLeads(req.user && req.user.email) });
  } catch (err) {
    console.error('[marketing:collaboration-leads]', err);
    res.status(502).json({ error: 'Failed to load collaboration leads from data source.', detail: err.message });
  }
});
marketing.post('/collaboration-leads/:id/review', async (req, res) => {
  if (!canReviewCollabLeads(req.user && req.user.email)) {
    return res.status(403).json({ error: 'Only Cloverly, Julienne and James can review collaboration leads.' });
  }
  const id = String(req.params.id || '').trim();
  const decision = req.body && req.body.decision;   // 'send' | 'skip' | null (reset)
  if (!UUID_RE.test(id)) return res.status(400).json({ error: 'Invalid lead id.' });
  if (decision != null && decision !== 'send' && decision !== 'skip') {
    return res.status(400).json({ error: 'decision must be "send", "skip" or null.' });
  }
  try {
    const out = await setCollaborationLeadReview(id, decision || null, req.user.email);
    if (!out) return res.status(404).json({ error: 'Lead not found or already in outreach.' });
    res.json(out);
  } catch (err) {
    console.error('[marketing:collaboration-leads review]', err);
    res.status(502).json({ error: 'Failed to save the review.', detail: err.message });
  }
});
app.use('/api/marketing', marketing);

// MAG GA4 Agent — on-demand GA4 reports via the GA4 On-Demand Report Claude routine.
// (requireAuth here so requireFullAccess has req.user before the router's own guard.)
app.use('/api/ga4-agent', requireAuth, requireFullAccess, ga4AgentRouter);

// ROAS tab read-only chat assistant (context-stuffed OpenAI call; no DB tools). See
// server/roasAssistant.js. Needs OPENAI_API_KEY. Not requireFullAccess-gated: restricted
// (partner) users have ROAS-page access, and this only exposes ROAS data they can already see.
app.use('/api/roas-assistant', requireAuth, roasAssistantRouter);

// ROI tab read-only chat assistant (context-stuffed OpenAI call; no DB tools). See
// server/roiAssistant.js. Needs OPENAI_API_KEY (same key as the ROAS assistant).
app.use('/api/roi-assistant', requireAuth, requireFullAccess, roiAssistantRouter);

// DB Automations endpoint alias
app.get('/api/db-automations', requireAuth, requireFullAccess, async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getDbAutomations()
      : await cached('operations:db-automations', getDbAutomations, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[api:db-automations]', err);
    res.status(502).json({ error: 'Failed to load DB automations data.', detail: err.message });
  }
});

// Claude Code Routines endpoint alias
app.get('/api/claude-routines', requireAuth, requireFullAccess, async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getClaudeRoutines()
      : await cached('operations:claude-routines', getClaudeRoutines, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[api:claude-routines]', err);
    res.status(502).json({ error: 'Failed to load Claude Code routines data.', detail: err.message });
  }
});

// n8n Automations endpoint alias
app.get('/api/n8n-automations', requireAuth, requireFullAccess, async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const payload = fresh
      ? await getN8nAutomations()
      : await cached('operations:n8n-automations', getN8nAutomations, 60 * 1000);
    res.json(payload);
  } catch (err) {
    console.error('[api:n8n-automations]', err);
    res.status(502).json({ error: 'Failed to load n8n automations data.', detail: err.message });
  }
});

// Ticketing / feedback board (AI & Automation > Ticketing). Internal team tool,
// so requireFullAccess (restricted partner accounts are blocked). Any full-access
// team member can list + file a ticket; only admins may triage (status/priority/
// assignee/notes). Reads/writes public.dashboard_tickets live over pg — the GET is
// an uncached SELECT so a freshly filed ticket shows immediately.
const tickets = express.Router();
tickets.use(requireAuth);
tickets.use(requireFullAccess);

tickets.get('/', async (_req, res) => {
  try {
    res.json(await getTickets());
  } catch (err) {
    console.error('[tickets:list]', err);
    res.status(502).json({ error: 'Failed to load tickets.', detail: err.message });
  }
});

tickets.post('/', async (req, res) => {
  try {
    const ticket = await createTicket(req.user, req.body);
    res.status(201).json({ ticket });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('[tickets:create]', err);
    res.status(502).json({ error: 'Failed to file the ticket.', detail: err.message });
  }
});

async function notifyTicketRequester(ticket, actor, { changes = [], comment = null } = {}) {
  try {
    const mail = await sendTicketUpdateEmail({
      ticket,
      actorName: actor?.name || actor?.email || 'Admin',
      actorEmail: actor?.email || '',
      changes,
      comment,
    });
    return { emailNotified: Boolean(mail.sent), emailReason: mail.reason || null };
  } catch (err) {
    console.error('[tickets:notify] failed to email requester:', err.message);
    return { emailNotified: false, emailReason: err.message || 'smtp_error' };
  }
}

tickets.post('/:id/update', async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can triage tickets.' });
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    const result = await updateTicket(id, req.body);
    if (!result) return res.status(404).json({ error: 'Ticket not found.' });
    let notify = { emailNotified: false, emailReason: 'no_changes' };
    if (result.changes.length > 0) {
      notify = await notifyTicketRequester(result.ticket, req.user, { changes: result.changes });
    }
    res.json({
      ticket: result.ticket,
      changes: result.changes,
      emailNotified: notify.emailNotified,
      emailReason: notify.emailReason,
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('[tickets:update]', err);
    res.status(502).json({ error: 'Failed to update the ticket.', detail: err.message });
  }
});

tickets.get('/:id/comments', async (req, res) => {
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    res.json(await getTicketComments(id));
  } catch (err) {
    console.error('[tickets:comments:list]', err);
    res.status(502).json({ error: 'Failed to load comments.', detail: err.message });
  }
});

tickets.post('/:id/comments', async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can comment on tickets.' });
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    const result = await addTicketComment(id, req.user, req.body?.body);
    if (!result) return res.status(404).json({ error: 'Ticket not found.' });
    const notify = await notifyTicketRequester(result.ticket, req.user, { comment: result.comment });
    res.status(201).json({
      comment: result.comment,
      ticket: result.ticket,
      emailNotified: notify.emailNotified,
      emailReason: notify.emailReason,
    });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    if (err.status === 503) return res.status(503).json({ error: err.message });
    console.error('[tickets:comments:create]', err);
    res.status(502).json({ error: 'Failed to post comment.', detail: err.message });
  }
});

app.use('/api/tickets', tickets);

// Automated Monitoring issue tickets (AI & Automation > Monitoring, public/monitoring.html).
// Scans live DB Automations, Claude Code Routines, and n8n Workflows, automatically opening
// tickets for failed/warning automations and auto-resolving them once healthy. Admins may
// also manually resolve, reopen, or save triage notes.
const monitoringTickets = express.Router();
monitoringTickets.use(requireAuth);
monitoringTickets.use(requireFullAccess);

monitoringTickets.get('/', async (req, res) => {
  const fresh = req.query.fresh === '1';
  try {
    const [dbRes, claudeRes, n8nRes] = await Promise.all([
      (fresh ? getDbAutomations() : cached('operations:db-automations', getDbAutomations, 60 * 1000))
        .catch((err) => { console.error('[monitoring-tickets:db]', err.message); return { automations: [] }; }),
      (fresh ? getClaudeRoutines() : cached('operations:claude-routines', getClaudeRoutines, 60 * 1000))
        .catch((err) => { console.error('[monitoring-tickets:claude]', err.message); return { routines: [] }; }),
      (fresh ? getN8nAutomations() : cached('operations:n8n-automations', getN8nAutomations, 60 * 1000))
        .catch((err) => { console.error('[monitoring-tickets:n8n]', err.message); return { automations: [] }; }),
    ]);

    const isActive = (it) => (it.active === undefined ? true : Boolean(it.active));
    const payload = await syncAndGetMonitoringTickets({
      db: (dbRes.automations || []).filter(isActive),
      claude: (claudeRes.routines || []).filter(isActive),
      n8n: (n8nRes.automations || []).filter(isActive),
    });
    res.json(payload);
  } catch (err) {
    console.error('[monitoring-tickets:list]', err);
    res.status(502).json({ error: 'Failed to scan monitoring issues.', detail: err.message });
  }
});

monitoringTickets.post('/:id/resolve', async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can resolve monitoring tickets.' });
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    const ticket = await resolveMonitoringTicket(id, req.user, req.body?.notes);
    if (!ticket) return res.status(404).json({ error: 'Monitoring ticket not found.' });
    res.json({ ticket });
  } catch (err) {
    console.error('[monitoring-tickets:resolve]', err);
    res.status(502).json({ error: 'Failed to resolve monitoring ticket.', detail: err.message });
  }
});

monitoringTickets.post('/:id/reopen', async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can reopen monitoring tickets.' });
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    const ticket = await reopenMonitoringTicket(id);
    if (!ticket) return res.status(404).json({ error: 'Monitoring ticket not found.' });
    res.json({ ticket });
  } catch (err) {
    console.error('[monitoring-tickets:reopen]', err);
    res.status(502).json({ error: 'Failed to reopen monitoring ticket.', detail: err.message });
  }
});

monitoringTickets.post('/:id/notes', async (req, res) => {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only admins can update monitoring notes.' });
  }
  const id = Number.parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Invalid ticket id.' });
  try {
    const ticket = await updateMonitoringTicketNotes(id, req.body?.notes);
    if (!ticket) return res.status(404).json({ error: 'Monitoring ticket not found.' });
    res.json({ ticket });
  } catch (err) {
    console.error('[monitoring-tickets:notes]', err);
    res.status(502).json({ error: 'Failed to save notes.', detail: err.message });
  }
});

app.use('/api/monitoring-tickets', monitoringTickets);

// AI & Automation Team Check-in form (AI & Automation > Team Check-in, public/checkin.html).
// A signed-in, full-access team member submits the pulse-check form; we file it as a
// `check_in` ticket on the same board, ATTRIBUTED to the submitter — createCheckin()
// stamps the verified JWT identity (req.user), never the request body. requireAuth keeps
// it internal-team-only (restricted partner accounts are 403'd by requireFullAccess).
app.post('/api/checkin', requireAuth, requireFullAccess, async (req, res) => {
  try {
    const ticket = await createCheckin(req.user, req.body);
    res.status(201).json({ ticket });
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error('[checkin:create]', err);
    res.status(502).json({ error: 'Failed to log the check-in.', detail: err.message });
  }
});

// Return JSON (not HTML) for any unhandled /api error (e.g., 413 payload too large, malformed JSON).
app.use('/api', (err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  console.error('[api:error]', err.message || err);
  res.status(status).json({ error: err.message || 'Server error.' });
});

// Serve the plain HTML/CSS/JS pages from public/.
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

// Root -> the dashboard homepage (which bounces to login if not signed in).
app.get('/', (_req, res) => res.redirect('/home.html'));

app.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`);
});
