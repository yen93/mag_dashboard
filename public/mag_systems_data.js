/*
 * mag_systems_data.js — Shared MAG Systems taxonomy & mappings.
 * Single source of truth for the Major MAG Systems architecture, the
 * automation -> system/leaf placement map, the dashboard Page links and the
 * iMAG guide links. Loaded by mag_systems.html AND ai_overview.html so the two
 * pages never drift. Defines globals: IMAG_BASE, SYSTEMS, PLACEMENT_MAP,
 * DASHBOARD_PAGES, IMAG_LINKS.
 */
// =========================================================================
// 1. MAJOR MAG SYSTEMS ARCHITECTURE & TAXONOMY
// =========================================================================
var IMAG_BASE = 'https://sites.google.com/myadventuregroup.com.au/imag/technology/aiautomation/workflows/';

var SYSTEMS = [
  {
    id: 'dashboard',
    name: 'Dashboard',
    icon: '📊',
    color: '#2563eb',
    summary: 'Powers MAG Metrics — organised by MAG department (Sales, Marketing, Operations, and AI & Automation).',
    subgroups: [
      { id: 'dash-sales', name: 'Sales', desc: 'ActiveCampaign deals, LIV pipeline, indirect/bureau deals, and conference KPIs.' },
      { id: 'dash-marketing', name: 'Marketing', desc: 'GA4 traffic, Google & Bing Ads spend, Calendly bookings, EDMs, social platforms, and lead tracking.' },
      { id: 'dash-operations', name: 'Operations', desc: 'Xero ad spend, channel ROI, invoice tracking, and buyer analysis sheets.' },
      { id: 'dash-ai-automation', name: 'AI & Automation', desc: 'Daily monitoring health digests and fortnightly team check-in automations.' }
    ]
  },
  {
    id: 'mag-outbound-hub',
    name: 'MAG Outbound Hub',
    icon: '🚀',
    color: '#7c3aed',
    summary: 'End-to-end outbound sales engine combining Lead Scrapers, Batch Mailers, Follow-up Sequences, and Sales Gmail Automations.',
    subgroups: [
      {
        id: 'outbound-lead-scrapers',
        name: 'Lead Scrapers',
        desc: 'Automated prospect discovery across Instagram, LinkedIn, Education Sector, and Cold directories.',
        children: [
          { id: 'scraper-instagram', name: 'Instagram' },
          {
            id: 'scraper-linkedin',
            name: 'LinkedIn Scrapers',
            children: [
              { id: 'li-comments', name: 'LinkedIn Comments Scraper' },
              { id: 'li-corporate', name: 'LinkedIn Corporate Lead Finder' },
              { id: 'li-competitor', name: 'LinkedIn Competitor Leads Scraper' }
            ]
          },
          { id: 'scraper-education', name: 'Education Sector' },
          { id: 'scraper-cold', name: 'Cold' }
        ]
      },
      {
        id: 'outbound-batch-mailers',
        name: 'Batch Mailers',
        desc: 'Prepares personalized first-touch outreach drafts in Gmail across Social Media, Cold, Education Sector, and Bureau leads.',
        children: [
          { id: 'mailer-social', name: 'Social Media' },
          { id: 'mailer-cold', name: 'Cold' },
          { id: 'mailer-education', name: 'Education Sector' },
          { id: 'mailer-bureau', name: 'Bureau' }
        ]
      },
      {
        id: 'outbound-follow-up',
        name: 'Follow-up Sequences',
        desc: 'Multi-step follow-up engines and ActiveCampaign timeline loggers across Social Media, Cold, and Education.',
        children: [
          { id: 'fu-social', name: 'Social Media' },
          { id: 'fu-cold', name: 'Cold' },
          { id: 'fu-education', name: 'Education Sector' }
        ]
      },
      {
        id: 'outbound-sales-gmail',
        name: 'Sales Gmail Automations',
        desc: 'Inbound lead reply classification and bounced-email cleanup across outbound channels.',
        children: [
          {
            id: 'gmail-response-routers',
            name: 'Leads Response Routers',
            children: [
              { id: 'resp-social', name: 'Social Media' },
              { id: 'resp-cold', name: 'Cold' },
              { id: 'resp-education', name: 'Education Sector' }
            ]
          },
          {
            id: 'gmail-bounced-routers',
            name: 'Bounced Email Routers',
            children: [
              { id: 'bounce-social', name: 'Social Media Gmail Label' },
              { id: 'bounce-cold', name: 'Cold Gmail Label' },
              { id: 'bounce-education', name: 'Education Sector Gmail Label' },
              { id: 'bounce-inbox', name: 'Gmail Inbox' }
            ]
          }
        ]
      }
    ]
  },
  {
    id: 'gen-gmail-automations',
    name: 'General Gmail Automations',
    icon: '✉️',
    color: '#e11d48',
    summary: 'AI-assisted email drafting and the Google Workspace Gmail sidebar plugin for generating contextual replies.',
    subgroups: [
      { id: 'gmail-draft-writer', name: 'AI Draft Writer', desc: 'Automatically generates contextual reply drafts in Gmail when new enquiries arrive.' },
      {
        id: 'gmail-draft-plugin',
        name: 'AI Drafting Plugin',
        desc: 'Google Workspace Gmail Add-on allowing the team to generate AI drafts directly inside Gmail.',
        staticNote: 'Live Google Workspace Gmail Add-on (sidebar plugin) — powered by the Draft James Reply AI backend.',
        staticGuideUrl: IMAG_BASE + 'general/mag-gmail-assistant-gw-add-on'
      }
    ]
  },
  {
    id: 'proposal-automations',
    name: 'Proposal Automations',
    icon: '📑',
    color: '#0284c7',
    summary: 'End-to-end AI proposal builders that read demo notes and Fathom transcripts, customize Google Slides decks with client logos, and email the reviewer.',
    subgroups: [
      { id: 'prop-all', name: 'Proposal Pipelines & Router', desc: 'Routes incoming demo notes and builds tailored Keynote, Interactive Keynote, Team Offsite, and Uncharted Ice proposals.' }
    ]
  },
  {
    id: 'others',
    name: 'Others',
    icon: '⚙️',
    color: '#0d9488',
    summary: 'Supporting sales digests, lead re-engagement helpers, internal team operations, and documentation utilities.',
    subgroups: [
      { id: 'others-sales-support', name: 'Sales Support & Re-engagement', desc: 'Daily sales digests, alternate contact discovery, and unresponsive lost-lead re-engagement.' },
      { id: 'others-internal', name: 'Internal & Team Utilities', desc: 'Monitoring health digests, fortnightly team check-ins, Time Doctor sync, and iMAG page builder.' }
    ]
  }
];

// =========================================================================
// 2. EXPLICIT AUTOMATION -> SYSTEM / LEAF-GROUP MAPPING
//    Keyed by "source:slug" (with fallback to "slug") so every automation
//    from db-automations, claude-routines, and n8n-automations lands in
//    the exact right leaf group.
// =========================================================================
var PLACEMENT_MAP = {
  // --- 1. Dashboard: Sales & Pipeline Data ---
  'activecampaign-deals-sync':          { sys: 'dashboard', group: 'dash-sales' },
  'sales-deals-sync':                   { sys: 'dashboard', group: 'dash-sales' },
  'ac-indirect-deals-sync':             { sys: 'dashboard', group: 'dash-sales' },
  'reload_post_conference_deals':       { sys: 'dashboard', group: 'dash-sales' },
  'sales-topline-sync':                 { sys: 'dashboard', group: 'dash-sales' },
  'ac-poc-position-sync':               { sys: 'dashboard', group: 'dash-sales' },
  'ac-account-contact-sync':            { sys: 'dashboard', group: 'dash-sales' },
  'n8n-get-all-ac-accounts':            { sys: 'dashboard', group: 'dash-sales' },
  'n8n-get-all-ac-contacts':            { sys: 'dashboard', group: 'dash-sales' },
  'n8n-get-all-ac-deals':               { sys: 'dashboard', group: 'dash-sales' },

  // --- 1. Dashboard: Marketing, Ads & Attribution ---
  'activecampaign-contacts-sync':       { sys: 'dashboard', group: 'dash-marketing' },
  'new-paid-leads-sync':                { sys: 'dashboard', group: 'dash-marketing' },
  'ac-ad-leads-sync':                   { sys: 'dashboard', group: 'dash-marketing' },
  'contact-sources-sync':               { sys: 'dashboard', group: 'dash-marketing' },
  'paid-google-enquiries-sync':         { sys: 'dashboard', group: 'dash-marketing' },
  'calendly-source-sync':               { sys: 'dashboard', group: 'dash-marketing' },
  'google-ads-campaign-monthly-sync':   { sys: 'dashboard', group: 'dash-marketing' },
  'bing-ads-campaign-monthly-sync':     { sys: 'dashboard', group: 'dash-marketing' },
  'ga4-website-traffic-sync':           { sys: 'dashboard', group: 'dash-marketing' },
  'ga4-click-to-call-sync':             { sys: 'dashboard', group: 'dash-marketing' },
  'ai-source-patterns-sync':            { sys: 'dashboard', group: 'dash-marketing' },
  'ga4-ads-leads-sync':                 { sys: 'dashboard', group: 'dash-marketing' },
  'ga4-ac-custom-fields-sync':          { sys: 'dashboard', group: 'dash-marketing' },
  'ac-google-ads-deals-sync':           { sys: 'dashboard', group: 'dash-marketing' },
  'ac-google-ads-yes-deals-sync':       { sys: 'dashboard', group: 'dash-marketing' },
  'ac-new-contacts-src-sync':           { sys: 'dashboard', group: 'dash-marketing' },
  'update_ga4_contact_deals':           { sys: 'dashboard', group: 'dash-marketing' },
  'reconcile_calendly_booking_channels':{ sys: 'dashboard', group: 'dash-marketing' },
  'edm-sync':                           { sys: 'dashboard', group: 'dash-marketing' },
  'email-partners-sync':                { sys: 'dashboard', group: 'dash-marketing' },
  'ga4-on-demand':                      { sys: 'dashboard', group: 'dash-marketing' },

  // --- 1. Dashboard: Finance & Operations -> Operations ---
  'buyer-sheet-sync':                   { sys: 'dashboard', group: 'dash-operations' },
  'xero-ad-spend-sync':                 { sys: 'dashboard', group: 'dash-operations' },
  'xero-channel-summary-sync':          { sys: 'dashboard', group: 'dash-operations' },
  'db:invoice-tracking-sync':           { sys: 'dashboard', group: 'dash-operations' },
  'claude:invoice-tracking-sync':       { sys: 'dashboard', group: 'dash-operations' },
  'xero-oauth-callback':                { sys: 'dashboard', group: 'dash-operations' },

  // --- 1. Dashboard: Social, Content & Reviews -> Marketing ---
  'apify-platforms-sync':               { sys: 'dashboard', group: 'dash-marketing' },
  'linkedin-newsletter-sync':           { sys: 'dashboard', group: 'dash-marketing' },
  'weekly-reviews-sync':                { sys: 'dashboard', group: 'dash-marketing' },
  'find-collaborators':                 { sys: 'dashboard', group: 'dash-marketing' },
  'td-sync':                            { sys: 'dashboard', group: 'dash-marketing' },
  'td-sync-reminder':                   { sys: 'dashboard', group: 'dash-marketing' },

  // --- 1. Dashboard: AI & Automation ---
  'monitoring-health-digest':           { sys: 'dashboard', group: 'dash-ai-automation' },
  'fortnightly-checkin-email':          { sys: 'dashboard', group: 'dash-ai-automation' },

  // --- 2. MAG Outbound Hub -> Lead Scrapers ---
  'sync-insta-stories':                                 { sys: 'mag-outbound-hub', group: 'scraper-instagram' },
  'analyze-insta-stories':                              { sys: 'mag-outbound-hub', group: 'scraper-instagram' },
  'n8n-insta-story-scraper':                            { sys: 'mag-outbound-hub', group: 'scraper-instagram' },
  'insta-story-scraper-log-to-sheet-and-notify-liv':    { sys: 'mag-outbound-hub', group: 'scraper-instagram' },
  'linkedin_comments_poc_enrichment':                   { sys: 'mag-outbound-hub', group: 'li-comments' },
  'n8n-get-linkedin-posts-to-be-processed':             { sys: 'mag-outbound-hub', group: 'li-comments' },
  'n8n-find-org-of-commentor':                          { sys: 'mag-outbound-hub', group: 'li-comments' },
  'n8n-comments-scraper-email-finder':                  { sys: 'mag-outbound-hub', group: 'li-comments' },
  'n8n-comments-scraper-log-email-to-sheet':            { sys: 'mag-outbound-hub', group: 'li-comments' },
  'n8n-linkedin-company-lead-finder':                   { sys: 'mag-outbound-hub', group: 'li-corporate' },
  'n8n-linkedin-outbound-sales':                        { sys: 'mag-outbound-hub', group: 'li-competitor' },
  'discover-educ-orgs':                                 { sys: 'mag-outbound-hub', group: 'scraper-education' },
  'n8n-cold-leads-scraper':                             { sys: 'mag-outbound-hub', group: 'scraper-cold' },
  'contact-enrichment':                                 { sys: 'mag-outbound-hub', group: 'scraper-cold' },

  // --- 2. MAG Outbound Hub -> Batch Mailers ---
  'n8n-batch-mailer-ai-scraped-soc-med-leads':          { sys: 'mag-outbound-hub', group: 'mailer-social' },
  'n8n-batch-mailer-manually-found-leads':              { sys: 'mag-outbound-hub', group: 'mailer-social' },
  'n8n-batch-mailer-ai-soc-med-alternate-leads':        { sys: 'mag-outbound-hub', group: 'mailer-social' },
  'n8n-batch-mailer-insta-leads':                       { sys: 'mag-outbound-hub', group: 'mailer-social' },
  'n8n-batch-mailer-ai-scraped-cold-leads':             { sys: 'mag-outbound-hub', group: 'mailer-cold' },
  'n8n-batch-mailer-alternate-cold-leads':              { sys: 'mag-outbound-hub', group: 'mailer-cold' },
  'n8n-batch-mailer-auto-found-educ-leads':             { sys: 'mag-outbound-hub', group: 'mailer-education' },
  'n8n-batch-mailer-manually-found-educ-leads':         { sys: 'mag-outbound-hub', group: 'mailer-education' },

  // --- 2. MAG Outbound Hub -> Follow-up Sequences ---
  'n8n-soc-med-follow-up':                              { sys: 'mag-outbound-hub', group: 'fu-social' },
  'n8n-ac-notes-intro':                                 { sys: 'mag-outbound-hub', group: 'fu-social' },
  'n8n-ac-notes-1st-followup':                          { sys: 'mag-outbound-hub', group: 'fu-social' },
  'n8n-ac-notes-2nd-followup':                          { sys: 'mag-outbound-hub', group: 'fu-social' },
  'n8n-ac-notes-3rd-followup':                          { sys: 'mag-outbound-hub', group: 'fu-social' },
  'n8n-cold-leads-follow-up':                           { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'n8n-cold-leads-notes-intro':                         { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'n8n-cold-leads-notes-1st-followup':                  { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'n8n-cold-leads-notes-2nd-followup':                  { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'n8n-cold-leads-notes-3rd-followup':                  { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'n8n-cold-leads-notes-4th-followup':                  { sys: 'mag-outbound-hub', group: 'fu-cold' },
  'educ-auto-draft-followup-1':                         { sys: 'mag-outbound-hub', group: 'fu-education' },
  'educ-draft-followup-1':                              { sys: 'mag-outbound-hub', group: 'fu-education' },
  'educ-draft-followup-2':                              { sys: 'mag-outbound-hub', group: 'fu-education' },
  'educ-draft-followup-3':                              { sys: 'mag-outbound-hub', group: 'fu-education' },
  'educ-send-followup-2':                               { sys: 'mag-outbound-hub', group: 'fu-education' },
  'educ-send-followup-3':                               { sys: 'mag-outbound-hub', group: 'fu-education' },

  // --- 2. MAG Outbound Hub -> Sales Gmail Automations ---
  'soc-med-lead-response-router':                       { sys: 'mag-outbound-hub', group: 'resp-social' },
  'cold-lead-response-router':                          { sys: 'mag-outbound-hub', group: 'resp-cold' },
  'lead-response-router':                               { sys: 'mag-outbound-hub', group: 'resp-cold' },
  'n8n-closed-threads-processing':                      { sys: 'mag-outbound-hub', group: 'resp-cold' },
  'unresponsive-educ-threads-router':                   { sys: 'mag-outbound-hub', group: 'resp-education' },
  'soc-med-bounced-threads-router':                     { sys: 'mag-outbound-hub', group: 'bounce-social' },
  'cold-bounced-threads-router':                        { sys: 'mag-outbound-hub', group: 'bounce-cold' },
  'educ-bounced-threads-router':                        { sys: 'mag-outbound-hub', group: 'bounce-education' },
  'bounced-notif-router':                               { sys: 'mag-outbound-hub', group: 'bounce-inbox' },
  'process-bounced-leads':                              { sys: 'mag-outbound-hub', group: 'bounce-inbox' },

  // --- 3. General Gmail Automations ---
  'draft-james-reply':                                  { sys: 'gen-gmail-automations', group: 'gmail-draft-writer' },
  'renew-gmail-watch':                                  { sys: 'gen-gmail-automations', group: 'gmail-draft-writer' },

  // --- 4. Proposal Automations ---
  'crossing-the-ice-keynote-automation-hourly':         { sys: 'proposal-automations', group: 'prop-all' },
  'interactive-keynote-proposals-automation-hourly':    { sys: 'proposal-automations', group: 'prop-all' },
  'team-offsite-proposal-maker':                        { sys: 'proposal-automations', group: 'prop-all' },
  'uncharted-ice-proposal-maker-v2':                    { sys: 'proposal-automations', group: 'prop-all' },
  'proposal-router-hourly':                             { sys: 'proposal-automations', group: 'prop-all' },

  // --- 5. Others ---
  'n8n-sales-daily-email-notification':                 { sys: 'others', group: 'others-sales-support' },
  'alternate-lead-finder':                              { sys: 'others', group: 'others-sales-support' },
  'process-unresponsive-lost-leads':                    { sys: 'others', group: 'others-sales-support' },
  'referred-leads-chase-1':                             { sys: 'others', group: 'others-sales-support' },
  'imag-page-builder':                                  { sys: 'others', group: 'others-internal' }
};

// Dashboard-only "Page" column mapping (routes directly to the dashboard tab/page using the automation)
var DASHBOARD_PAGES = {
  // Sales
  'activecampaign-deals-sync':           { label: 'Sales Overview',        href: 'sales_overview.html' },
  'sales-deals-sync':                    { label: 'Sales Overview',        href: 'sales_overview.html' },
  'sales-topline-sync':                  { label: 'Sales Overview',        href: 'sales_overview.html' },
  'ac-indirect-deals-sync':              { label: 'Sales Overview',        href: 'sales_overview.html' },
  'reload_post_conference_deals':        { label: 'Nurture & Events',      href: 'nurture_events.html' },
  'ac-poc-position-sync':                { label: 'Sales Overview',        href: 'sales_overview.html' },
  'ac-account-contact-sync':             { label: 'Sales Overview',        href: 'sales_overview.html' },
  'n8n-get-all-ac-accounts':             { label: 'Sales Overview',        href: 'sales_overview.html' },
  // Marketing
  'activecampaign-contacts-sync':        { label: 'Lead Tracker',          href: 'ac_contact_sources.html' },
  'contact-sources-sync':                { label: 'Lead Tracker',          href: 'ac_contact_sources.html' },
  'ga4-ads-leads-sync':                  { label: 'Lead Tracker',          href: 'ac_contact_sources.html' },
  'ga4-ac-custom-fields-sync':           { label: 'Lead Tracker',          href: 'ac_contact_sources.html' },
  'update_ga4_contact_deals':            { label: 'Lead Tracker',          href: 'ac_contact_sources.html' },
  'new-paid-leads-sync':                 { label: 'Calendly-AC Sync',      href: 'new_paid_leads_tracking.html' },
  'ac-new-contacts-src-sync':            { label: 'Calendly-AC Sync',      href: 'new_paid_leads_tracking.html' },
  'calendly-source-sync':                { label: 'Calendly-AC Sync',      href: 'new_paid_leads_tracking.html' },
  'reconcile_calendly_booking_channels': { label: 'Calendly-AC Sync',      href: 'new_paid_leads_tracking.html' },
  'ac-ad-leads-sync':                    { label: 'AC Ad Leads Tagging',   href: 'ac_ad_leads_tagging.html' },
  'paid-google-enquiries-sync':          { label: 'Historical Paid Leads', href: 'historical_paid_leads.html' },
  'google-ads-campaign-monthly-sync':    { label: 'ROAS',                  href: 'roas.html' },
  'bing-ads-campaign-monthly-sync':      { label: 'ROAS',                  href: 'roas.html' },
  'ac-google-ads-deals-sync':            { label: 'ROAS',                  href: 'roas.html' },
  'ac-google-ads-yes-deals-sync':        { label: 'ROAS',                  href: 'roas.html' },
  'ga4-website-traffic-sync':            { label: 'Website & Search',      href: 'website_search.html' },
  'ga4-click-to-call-sync':              { label: 'Website & Search',      href: 'website_search.html' },
  'ai-source-patterns-sync':             { label: 'Website & Search',      href: 'website_search.html' },
  'edm-sync':                            { label: 'EDM',                   href: 'edm.html' },
  'email-partners-sync':                 { label: 'Outreach Partners',     href: 'email_partners.html' },
  'ga4-on-demand':                       { label: 'GA4 Agent',             href: 'ga4_agent.html' },
  'apify-platforms-sync':                { label: 'Social Platforms',      href: 'social_platforms.html' },
  'linkedin-newsletter-sync':            { label: 'Social Platforms',      href: 'social_platforms.html' },
  'weekly-reviews-sync':                 { label: 'Marketing Overview',    href: 'marketing.html' },
  'find-collaborators':                  { label: 'Collaboration Leads',   href: 'collaboration_leads.html' },
  'td-sync':                             { label: 'Time Doctor Sync',      href: 'td_sync.html' },
  'td-sync-reminder':                    { label: 'Time Doctor Sync',      href: 'td_sync.html' },
  // Operations
  'buyer-sheet-sync':                    { label: 'Buyer Analysis',        href: 'mag_buyer_sheet.html' },
  'invoice-tracking-sync':               { label: 'Invoices',              href: 'invoice_tracking.html' },
  'xero-ad-spend-sync':                  { label: 'ROAS',                  href: 'roas.html' },
  'xero-channel-summary-sync':           { label: 'ROI',                   href: 'roi.html' },
  'xero-oauth-callback':                 { label: 'Invoices',              href: 'invoice_tracking.html' },
  // AI & Automation
  'monitoring-health-digest':            { label: 'DB Automations',        href: 'builds_monitoring.html' },
  'fortnightly-checkin-email':           { label: 'Team Check-in',         href: 'checkin.html' }
};

// Unified iMAG guide links (merged from builds_monitoring, claude_routines, n8n_automations)
var IMAG_EDUC_FOLLOWUPS = IMAG_BASE + 'sales/education-sector-follow-ups-1-to-3';
var IMAG_EDUC_WATCHERS = IMAG_BASE + 'sales/education-leads-gmail-label-watchers';
var IMAG_CALENDLY = IMAG_BASE + 'marketing/calendly-to-marketingiq-tracking-webhook';
var IMAG_INSTA = IMAG_BASE + 'sales/instagram-story-scraper';
var IMAG_SOCIAL = IMAG_BASE + 'sales/social-media-scrolling-strategy-automation';
var IMAG_GA4_ADS = IMAG_BASE + 'marketing/ga4-ads-leads-tracking-dashboard-tab';
var IMAG_ROAS = IMAG_BASE + 'marketing/roas-dashboard-tab';
var IMAG_LEAD_SOURCE = IMAG_BASE + 'marketing/lead-source-tracking-dashboard-page';
var IMAG_BOUNCED = IMAG_BASE + 'sales/bounced-leads-ac-automation';
var IMAG_LEAD_RESPONSE = IMAG_BASE + 'sales/outbound-lead-response-automation';
var IMAG_AC_ACCT_JOB = IMAG_BASE + 'sales/activecampaign-account-job-title-sync';
var IMAG_PROPOSAL = IMAG_BASE + 'sales/proposal-automation';
var IMAG_BATCH_MAILER = IMAG_BASE + 'sales/sales-batch-mailer';
var IMAG_EDUC_BATCH_MAILER = IMAG_BASE + 'sales/education-sector-batch-mailer';
var IMAG_AC_NOTES = IMAG_BASE + 'sales/ac-notes-automation-follow-up-sequence';
var IMAG_COLD_FOLLOWUP = IMAG_BASE + 'sales/cold-leads-follow-up-sequence';
var IMAG_COLD_SCRAPER = IMAG_BASE + 'sales/cold-leads-scraper';
var IMAG_LINKEDIN_OUTBOUND = IMAG_BASE + 'sales/linkedin-outbound-sales-automations';
var IMAG_LINKEDIN_COMMENTS = IMAG_BASE + 'sales/linkedin-comments-scraping-poc-enrichment';
var IMAG_DAILY_NOTIF = IMAG_BASE + 'sales/sales-daily-email-notification';
var IMAG_AC_CACHING = IMAG_BASE + 'sales/ac-caching-workflow-guide';

var IMAG_LINKS = {
  // DB Automations
  'bing-ads-campaign-monthly-sync': IMAG_BASE + 'marketing/bing-ads-monthly-reporting-sync',
  'calendly-source-sync': IMAG_CALENDLY,
  'reconcile_calendly_booking_channels': IMAG_CALENDLY,
  'sync-insta-stories': IMAG_INSTA,
  'analyze-insta-stories': IMAG_INSTA,
  'draft-james-reply': IMAG_BASE + 'general/mag-gmail-assistant-gw-add-on',
  'discover-educ-orgs': IMAG_BASE + 'sales/education-sector-lead-finder',
  'educ-auto-draft-followup-1': IMAG_EDUC_FOLLOWUPS,
  'educ-draft-followup-1': IMAG_EDUC_FOLLOWUPS,
  'educ-draft-followup-2': IMAG_EDUC_FOLLOWUPS,
  'educ-draft-followup-3': IMAG_EDUC_FOLLOWUPS,
  'educ-send-followup-2': IMAG_EDUC_FOLLOWUPS,
  'educ-send-followup-3': IMAG_EDUC_FOLLOWUPS,
  'educ-bounced-threads-router': IMAG_EDUC_WATCHERS,
  'unresponsive-educ-threads-router': IMAG_EDUC_WATCHERS,
  'soc-med-lead-response-router': IMAG_SOCIAL,
  'soc-med-bounced-threads-router': IMAG_SOCIAL,
  'sales-deals-sync': IMAG_BASE + 'sales/sales-pipeline-dashboard-table',
  'ac-ad-leads-sync': IMAG_BASE + 'marketing/ac-ad-leads-tagging-dashboard-tab',
  'new-paid-leads-sync': IMAG_LEAD_SOURCE,
  'ac-new-contacts-src-sync': IMAG_LEAD_SOURCE,
  'contact-sources-sync': IMAG_GA4_ADS,
  'ga4-ads-leads-sync': IMAG_GA4_ADS,
  'ga4-ac-custom-fields-sync': IMAG_GA4_ADS,
  'update_ga4_contact_deals': IMAG_GA4_ADS,
  'google-ads-campaign-monthly-sync': IMAG_ROAS,
  'ac-google-ads-deals-sync': IMAG_ROAS,
  'ac-google-ads-yes-deals-sync': IMAG_ROAS,
  'xero-ad-spend-sync': IMAG_ROAS,
  'xero-channel-summary-sync': IMAG_BASE + 'marketing/marketing-roi-dashboard-tab',
  'process-bounced-leads': IMAG_BOUNCED,
  'bounced-notif-router': IMAG_BOUNCED,
  'cold-bounced-threads-router': IMAG_BOUNCED,
  'alternate-lead-finder': IMAG_BASE + 'sales/alternate-lead-finder',
  'process-unresponsive-lost-leads': IMAG_BASE + 'sales/unresponsive-lost-leads-automation',
  'ac-poc-position-sync': IMAG_AC_ACCT_JOB,
  'ac-account-contact-sync': IMAG_AC_ACCT_JOB,
  'lead-response-router': IMAG_LEAD_RESPONSE,
  'cold-lead-response-router': IMAG_LEAD_RESPONSE,
  'linkedin_comments_poc_enrichment': IMAG_LINKEDIN_COMMENTS,
  // Claude Routines
  'ga4-on-demand': IMAG_BASE + 'marketing/mag-ga4-agent',
  'imag-page-builder': IMAG_BASE + 'general/imag-page-builder',
  'team-offsite-proposal-maker': IMAG_PROPOSAL,
  'uncharted-ice-proposal-maker-v2': IMAG_PROPOSAL,
  'proposal-router-hourly': IMAG_PROPOSAL,
  'crossing-the-ice-keynote-automation-hourly': IMAG_PROPOSAL,
  'interactive-keynote-proposals-automation-hourly': IMAG_PROPOSAL,
  // n8n Automations
  'n8n-insta-story-scraper': IMAG_INSTA,
  'insta-story-scraper-log-to-sheet-and-notify-liv': IMAG_INSTA,
  'n8n-soc-med-follow-up': IMAG_SOCIAL,
  'n8n-batch-mailer-ai-scraped-soc-med-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-manually-found-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-ai-soc-med-alternate-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-alternate-cold-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-ai-scraped-cold-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-insta-leads': IMAG_BATCH_MAILER,
  'n8n-batch-mailer-auto-found-educ-leads': IMAG_EDUC_BATCH_MAILER,
  'n8n-batch-mailer-manually-found-educ-leads': IMAG_EDUC_BATCH_MAILER,
  'n8n-ac-notes-intro': IMAG_AC_NOTES,
  'n8n-ac-notes-1st-followup': IMAG_AC_NOTES,
  'n8n-ac-notes-2nd-followup': IMAG_AC_NOTES,
  'n8n-ac-notes-3rd-followup': IMAG_AC_NOTES,
  'n8n-cold-leads-notes-intro': IMAG_AC_NOTES,
  'n8n-cold-leads-notes-1st-followup': IMAG_AC_NOTES,
  'n8n-cold-leads-notes-2nd-followup': IMAG_AC_NOTES,
  'n8n-cold-leads-notes-3rd-followup': IMAG_AC_NOTES,
  'n8n-cold-leads-notes-4th-followup': IMAG_AC_NOTES,
  'n8n-cold-leads-follow-up': IMAG_COLD_FOLLOWUP,
  'n8n-cold-leads-scraper': IMAG_COLD_SCRAPER,
  'n8n-linkedin-outbound-sales': IMAG_LINKEDIN_OUTBOUND,
  'n8n-get-linkedin-posts-to-be-processed': IMAG_LINKEDIN_COMMENTS,
  'n8n-find-org-of-commentor': IMAG_LINKEDIN_COMMENTS,
  'n8n-comments-scraper-email-finder': IMAG_LINKEDIN_COMMENTS,
  'n8n-comments-scraper-log-email-to-sheet': IMAG_LINKEDIN_COMMENTS,
  'n8n-sales-daily-email-notification': IMAG_DAILY_NOTIF,
  'n8n-get-all-ac-accounts': IMAG_AC_CACHING,
  'n8n-get-all-ac-contacts': IMAG_AC_CACHING,
  'n8n-get-all-ac-deals': IMAG_AC_CACHING
};
