// ga4-page-engagement-sync — weekly snapshot of GA4 user-engagement TIME per page.
//
// Pulls per-(month, pagePath) `userEngagementDuration` (seconds) + `screenPageViews`
// from the GA4 Data API (`runReport` on the configured property) using the
// service-account JWT, tags each row with its Australian financial year (Jul–Jun,
// END-year: FY27 = 2027), and UPSERTS one row per (year_month, page_path) into
// `public.ga4_page_engagement_monthly` via `public.reload_ga4_page_engagement_monthly`.
//
// This feeds the "Time spent on the website" monthly trend (= SUM of engagement_seconds
// over each month's pages) and its click-to-drill top-pages table on website_search.html.
//
// UPSERT-ONLY / NEVER TRUNCATE:
//   Each weekly run re-pulls the full GA4 history and UPSERTs every (month, page) in
//   place. The current (partial) month updates in place; prior months/pages are never
//   truncated or deleted.
//
// Invoke: ?dry=1 (preview, no write) · ?sync=1 (write inline) · bare (background 202).
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto), GA4_PROPERTY_ID,
//          GA4_SA_JSON_B64 (all shared with ga4-website-traffic-sync), plus optional
//          GMAIL_USER / GMAIL_APP_PASSWORD / ALERT_EMAIL for failure alerts.
// Deploy: Supabase MCP deploy_edge_function, verify_jwt:false (cron POSTs with no auth header).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GA4_PROPERTY_ID = (Deno.env.get("GA4_PROPERTY_ID") ?? "363754280").trim();
const GA4_SA_JSON_B64 = (Deno.env.get("GA4_SA_JSON_B64") ?? "").trim();

const GMAIL_USER = Deno.env.get("GMAIL_USER") ?? "";
const GMAIL_APP_PASSWORD = Deno.env.get("GMAIL_APP_PASSWORD") ?? "";
// No hard-coded personal recipient: fall back to the sending mailbox, else skip the alert.
const ALERT_EMAIL = (Deno.env.get("ALERT_EMAIL") ?? GMAIL_USER ?? "").trim();

// Start of FY22 (Australian FY: 1 July 2021). GA4 only has data from site go-live.
const START_DATE = "2021-07-01";
const MIN_FY_END = 2022;

// Keep at most this many pages per month (ranked by engagement time) so the table stays
// bounded. The monthly TOTAL is still summed from every page BEFORE this cap is applied.
const TOP_PAGES_PER_MONTH = 40;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    },
  });

// ---- GA4 service-account auth (JWT -> access token) -----------------------
function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function b64url(data: ArrayBuffer | string): string {
  let bin: string;
  if (typeof data === "string") bin = data;
  else {
    const b = new Uint8Array(data);
    bin = "";
    for (const c of b) bin += String.fromCharCode(c);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function ga4AccessToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claim = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/analytics.readonly",
    aud: sa.token_uri,
    iat: now,
    exp: now + 3600,
  };
  const toSign = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(sa.private_key),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(toSign));
  const jwt = `${toSign}.${b64url(sig)}`;
  const resp = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const j = await resp.json();
  if (!j.access_token) throw new Error(`GA4 token error: ${JSON.stringify(j)}`);
  return j.access_token as string;
}

// ---- GA4 Data API: runReport ----------------------------------------------
async function ga4RunReport(token: string, body: unknown): Promise<any> {
  const r = await fetch(
    `https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY_ID}:runReport`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
  const j = await r.json();
  if (!r.ok) throw new Error(`GA4 runReport error (${r.status}): ${JSON.stringify(j)}`);
  return j;
}

function fyEndFromYearMonth(ym: string): number | null {
  if (!ym || ym.length !== 6) return null;
  const yr = parseInt(ym.slice(0, 4), 10);
  const mo = parseInt(ym.slice(4, 6), 10);
  if (!Number.isFinite(yr) || !Number.isFinite(mo)) return null;
  return yr + (mo >= 7 ? 1 : 0);
}

type PageRow = {
  year_month: string;
  page_path: string;
  month_start: string;
  fy_end: number;
  fy_label: string;
  page_title: string;
  engagement_seconds: number;
  page_views: number;
};

type Summary = {
  fn: string;
  snapshot_date: string;
  property_id: string;
  rows_built: number;
  upserted_rows: number;
  months_covered: number;
  total_engagement_hours: number;
  dry: boolean;
  duration_ms: number;
  ok: boolean;
  error: string | null;
};

async function sendFailureEmail(summary: Summary, detail: string): Promise<void> {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !ALERT_EMAIL) {
    console.error("[ga4-page-engagement-sync] alert email NOT sent — GMAIL_USER/GMAIL_APP_PASSWORD/ALERT_EMAIL not set");
    return;
  }
  const client = new SMTPClient({
    connection: {
      hostname: "smtp.gmail.com",
      port: 465,
      tls: true,
      auth: { username: GMAIL_USER, password: GMAIL_APP_PASSWORD },
    },
  });
  try {
    await client.send({
      from: GMAIL_USER,
      to: ALERT_EMAIL,
      subject: "⚠️ ga4-page-engagement-sync FAILED",
      content: "auto",
      html: `<p>The <b>ga4-page-engagement-sync</b> edge function failed. The
        <code>ga4_page_engagement_monthly</code> table was <b>NOT</b> modified.</p>
        <p><b>Error:</b></p><pre>${detail.replace(/[<>&]/g, (c) =>
          ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] as string))}</pre>
        <p><b>Summary:</b></p><pre>${JSON.stringify(summary, null, 2)}</pre>
        <p>Ran at ${new Date().toISOString()}</p>`,
    });
  } finally {
    await client.close();
  }
}

async function run(dry: boolean): Promise<Summary> {
  const started = Date.now();
  const snapshot = new Date().toISOString().slice(0, 10);
  const summary: Summary = {
    fn: "ga4-page-engagement-sync",
    snapshot_date: snapshot,
    property_id: GA4_PROPERTY_ID,
    rows_built: 0,
    upserted_rows: 0,
    months_covered: 0,
    total_engagement_hours: 0,
    dry,
    duration_ms: 0,
    ok: false,
    error: null,
  };

  try {
    if (!GA4_PROPERTY_ID || !GA4_SA_JSON_B64) {
      throw new Error("Missing GA4_PROPERTY_ID or GA4_SA_JSON_B64 edge secret");
    }
    if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
      throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
    }

    const sa = JSON.parse(atob(GA4_SA_JSON_B64));
    const token = await ga4AccessToken(sa);

    // Per-(month, page) engagement time + views across the full history.
    const report = await ga4RunReport(token, {
      dateRanges: [{ startDate: START_DATE, endDate: "today" }],
      dimensions: [{ name: "yearMonth" }, { name: "pagePath" }, { name: "pageTitle" }],
      metrics: [{ name: "userEngagementDuration" }, { name: "screenPageViews" }],
      orderBys: [{ metric: { metricName: "userEngagementDuration" }, desc: true }],
      limit: 250000,
    });

    // Aggregate to one row per (month, page_path). GA4 can return the same pagePath
    // under several pageTitle values for the same month (e.g. the page's title changed),
    // which would collide on our (year_month, page_path) primary key — so we SUM those
    // here. Rows are ordered by engagement desc, so the FIRST title seen for a path is
    // its biggest-engagement title; we keep that one.
    const pageAgg = new Map<string, PageRow>(); // key = `${ym}\n${pagePath}`

    for (const r of (report.rows ?? [])) {
      const ym = r.dimensionValues?.[0]?.value ?? "";
      const pagePath = (r.dimensionValues?.[1]?.value ?? "").trim();
      const pageTitle = (r.dimensionValues?.[2]?.value ?? "").trim();
      const fyEnd = fyEndFromYearMonth(ym);
      if (!fyEnd || fyEnd < MIN_FY_END || !pagePath) continue;
      const seconds = Math.round(parseFloat(r.metricValues?.[0]?.value ?? "0")) || 0;
      const views = parseInt(r.metricValues?.[1]?.value ?? "0", 10) || 0;
      if (seconds <= 0 && views <= 0) continue;

      const key = `${ym}\n${pagePath}`;
      const existing = pageAgg.get(key);
      if (existing) {
        existing.engagement_seconds += seconds;
        existing.page_views += views;
        if (!existing.page_title && pageTitle) existing.page_title = pageTitle;
      } else {
        pageAgg.set(key, {
          year_month: ym,
          page_path: pagePath,
          month_start: `${ym.slice(0, 4)}-${ym.slice(4, 6)}-01`,
          fy_end: fyEnd,
          fy_label: "FY" + String(fyEnd - 2000).padStart(2, "0"),
          page_title: pageTitle,
          engagement_seconds: seconds,
          page_views: views,
        });
      }
    }

    // Group merged rows per month, keep the per-month total (before capping), then cap.
    const byMonthPages = new Map<string, PageRow[]>();
    const monthTotals = new Map<string, number>();
    for (const row of pageAgg.values()) {
      monthTotals.set(row.year_month, (monthTotals.get(row.year_month) ?? 0) + row.engagement_seconds);
      const arr = byMonthPages.get(row.year_month) ?? [];
      arr.push(row);
      byMonthPages.set(row.year_month, arr);
    }

    // Keep the top N pages (by engagement time) per month.
    const rows: PageRow[] = [];
    for (const arr of byMonthPages.values()) {
      arr.sort((a, b) => b.engagement_seconds - a.engagement_seconds || b.page_views - a.page_views);
      for (const row of arr.slice(0, TOP_PAGES_PER_MONTH)) rows.push(row);
    }

    const totalSeconds = [...monthTotals.values()].reduce((a, s) => a + s, 0);
    summary.rows_built = rows.length;
    summary.months_covered = byMonthPages.size;
    summary.total_engagement_hours = Math.round((totalSeconds / 3600) * 10) / 10;

    if (rows.length === 0 || totalSeconds === 0) {
      throw new Error("GA4 returned 0 page-engagement time — refusing to write empty snapshot");
    }

    if (dry) {
      summary.ok = true;
      summary.duration_ms = Date.now() - started;
      console.log("[ga4-page-engagement-sync] DRY:", JSON.stringify(summary));
      return summary;
    }

    const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data, error } = await db.rpc("reload_ga4_page_engagement_monthly", { _rows: rows });
    if (error) throw new Error(`reload_ga4_page_engagement_monthly failed: ${error.message}`);
    summary.upserted_rows = typeof data === "number" ? data : rows.length;

    summary.ok = true;
    summary.duration_ms = Date.now() - started;
    console.log("[ga4-page-engagement-sync] done:", JSON.stringify(summary));
    return summary;
  } catch (err) {
    summary.ok = false;
    summary.error = err instanceof Error ? err.message : String(err);
    summary.duration_ms = Date.now() - started;
    console.error("[ga4-page-engagement-sync] FAILED:", summary.error);
    if (!dry) {
      try {
        await sendFailureEmail(summary, summary.error);
      } catch (mailErr) {
        console.error("[ga4-page-engagement-sync] failed to send alert email:", mailErr);
      }
    }
    return summary;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      },
    });
  }
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const sync = url.searchParams.get("sync") === "1";
  if (dry || sync) {
    const res = await run(dry);
    return json(res, res.ok ? 200 : 500);
  }
  if (EdgeRuntime && typeof EdgeRuntime.waitUntil === "function") {
    EdgeRuntime.waitUntil(run(false));
    return json(
      { message: "ga4-page-engagement-sync started in background", timestamp: new Date().toISOString() },
      202,
    );
  }
  const res = await run(false);
  return json(res, res.ok ? 200 : 500);
});
