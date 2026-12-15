// ga4-file-downloads-sync — weekly snapshot of GA4 file_download counts per file.
//
// Pulls per-(month, fileName) `eventCount` for the GA4 `file_download` enhanced-measurement
// event (with fileExtension + the source pagePath) from the GA4 Data API (`runReport` on the
// configured property) using the service-account JWT, tags each row with its Australian
// financial year (Jul–Jun, END-year: FY27 = 2027), and UPSERTS one row per
// (year_month, file_path) into `public.ga4_file_downloads_monthly` via
// `public.reload_ga4_file_downloads_monthly`.
//
// This feeds the "Website downloads" monthly trend (= SUM of downloads over each month's
// files) + the top-files table on website_search.html. A file can be downloaded from several
// pages; we SUM across pages per (month, file) and keep the page that drove the most as a
// representative source page.
//
// UPSERT-ONLY / NEVER TRUNCATE: the current (partial) month updates in place each weekly run;
// prior months/files are never deleted or truncated.
//
// Invoke: ?dry=1 (preview, no write) · ?sync=1 (write inline) · bare (background 202).
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto), GA4_PROPERTY_ID, GA4_SA_JSON_B64
//          (all shared with the other ga4-*-sync functions), plus optional GMAIL_USER /
//          GMAIL_APP_PASSWORD / ALERT_EMAIL for failure alerts.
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

const START_DATE = "2021-07-01";
const MIN_FY_END = 2022;
// Keep at most this many files per month (ranked by downloads). Download cardinality is low,
// so this is a generous bound; the monthly TOTAL is summed before this cap is applied.
const TOP_FILES_PER_MONTH = 50;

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
  const b64 = pem.replace(/-----BEGIN [^-]+-----/, "").replace(/-----END [^-]+-----/, "").replace(/\s+/g, "");
  const bin = atob(b64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function b64url(data: ArrayBuffer | string): string {
  let bin: string;
  if (typeof data === "string") bin = data;
  else { const b = new Uint8Array(data); bin = ""; for (const c of b) bin += String.fromCharCode(c); }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function ga4AccessToken(sa: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claim = { iss: sa.client_email, scope: "https://www.googleapis.com/auth/analytics.readonly", aud: sa.token_uri, iat: now, exp: now + 3600 };
  const toSign = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claim))}`;
  const key = await crypto.subtle.importKey("pkcs8", pemToArrayBuffer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(toSign));
  const jwt = `${toSign}.${b64url(sig)}`;
  const resp = await fetch(sa.token_uri, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) });
  const j = await resp.json();
  if (!j.access_token) throw new Error(`GA4 token error: ${JSON.stringify(j)}`);
  return j.access_token as string;
}

async function ga4RunReport(token: string, body: unknown): Promise<any> {
  const r = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${GA4_PROPERTY_ID}:runReport`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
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

type FileRow = {
  year_month: string;
  file_path: string;
  month_start: string;
  fy_end: number;
  fy_label: string;
  file_extension: string;
  page_path: string;
  downloads: number;
  _topPageCount?: number; // transient: tracks the dominant page's count
};

type Summary = {
  fn: string;
  snapshot_date: string;
  property_id: string;
  rows_built: number;
  upserted_rows: number;
  months_covered: number;
  total_downloads: number;
  dry: boolean;
  duration_ms: number;
  ok: boolean;
  error: string | null;
};

async function sendFailureEmail(summary: Summary, detail: string): Promise<void> {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !ALERT_EMAIL) {
    console.error("[ga4-file-downloads-sync] alert email NOT sent — GMAIL_USER/GMAIL_APP_PASSWORD/ALERT_EMAIL not set");
    return;
  }
  const client = new SMTPClient({ connection: { hostname: "smtp.gmail.com", port: 465, tls: true, auth: { username: GMAIL_USER, password: GMAIL_APP_PASSWORD } } });
  try {
    await client.send({
      from: GMAIL_USER,
      to: ALERT_EMAIL,
      subject: "⚠️ ga4-file-downloads-sync FAILED",
      content: "auto",
      html: `<p>The <b>ga4-file-downloads-sync</b> edge function failed. The
        <code>ga4_file_downloads_monthly</code> table was <b>NOT</b> modified.</p>
        <p><b>Error:</b></p><pre>${detail.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] as string))}</pre>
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
    fn: "ga4-file-downloads-sync", snapshot_date: snapshot, property_id: GA4_PROPERTY_ID,
    rows_built: 0, upserted_rows: 0, months_covered: 0, total_downloads: 0,
    dry, duration_ms: 0, ok: false, error: null,
  };

  try {
    if (!GA4_PROPERTY_ID || !GA4_SA_JSON_B64) throw new Error("Missing GA4_PROPERTY_ID or GA4_SA_JSON_B64 edge secret");
    if (!SUPABASE_URL || !SERVICE_ROLE_KEY) throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");

    const sa = JSON.parse(atob(GA4_SA_JSON_B64));
    const token = await ga4AccessToken(sa);

    // Per-(month, file, page) file_download counts across the full history.
    const report = await ga4RunReport(token, {
      dateRanges: [{ startDate: START_DATE, endDate: "today" }],
      dimensions: [{ name: "yearMonth" }, { name: "fileName" }, { name: "fileExtension" }, { name: "pagePath" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { value: "file_download" } } },
      orderBys: [{ metric: { metricName: "eventCount" }, desc: true }],
      limit: 250000,
    });

    // Aggregate to one row per (month, file_path): SUM downloads across pages, keep the
    // page that drove the most downloads (representative source page).
    const fileAgg = new Map<string, FileRow>(); // key = `${ym}\n${fileName}`
    for (const r of (report.rows ?? [])) {
      const ym = r.dimensionValues?.[0]?.value ?? "";
      const fileName = (r.dimensionValues?.[1]?.value ?? "").trim();
      const fileExt = (r.dimensionValues?.[2]?.value ?? "").trim().toLowerCase();
      const pagePath = (r.dimensionValues?.[3]?.value ?? "").trim();
      const fyEnd = fyEndFromYearMonth(ym);
      if (!fyEnd || fyEnd < MIN_FY_END || !fileName) continue;
      const count = parseInt(r.metricValues?.[0]?.value ?? "0", 10) || 0;
      if (count <= 0) continue;

      const key = `${ym}\n${fileName}`;
      const existing = fileAgg.get(key);
      if (existing) {
        existing.downloads += count;
        if (!existing.file_extension && fileExt) existing.file_extension = fileExt;
        if (count > (existing._topPageCount ?? 0)) { existing.page_path = pagePath; existing._topPageCount = count; }
      } else {
        fileAgg.set(key, {
          year_month: ym, file_path: fileName, month_start: `${ym.slice(0, 4)}-${ym.slice(4, 6)}-01`,
          fy_end: fyEnd, fy_label: "FY" + String(fyEnd - 2000).padStart(2, "0"),
          file_extension: fileExt, page_path: pagePath, downloads: count, _topPageCount: count,
        });
      }
    }

    // Group per month, keep the per-month total (before capping), then cap to top N files.
    const byMonthFiles = new Map<string, FileRow[]>();
    const monthTotals = new Map<string, number>();
    for (const row of fileAgg.values()) {
      monthTotals.set(row.year_month, (monthTotals.get(row.year_month) ?? 0) + row.downloads);
      const arr = byMonthFiles.get(row.year_month) ?? [];
      arr.push(row);
      byMonthFiles.set(row.year_month, arr);
    }
    const rows: FileRow[] = [];
    for (const arr of byMonthFiles.values()) {
      arr.sort((a, b) => b.downloads - a.downloads);
      for (const row of arr.slice(0, TOP_FILES_PER_MONTH)) {
        delete row._topPageCount;
        rows.push(row);
      }
    }

    const totalDownloads = [...monthTotals.values()].reduce((a, s) => a + s, 0);
    summary.rows_built = rows.length;
    summary.months_covered = byMonthFiles.size;
    summary.total_downloads = totalDownloads;

    if (rows.length === 0 || totalDownloads === 0) {
      throw new Error("GA4 returned 0 file_download events — refusing to write empty snapshot");
    }

    if (dry) {
      summary.ok = true;
      summary.duration_ms = Date.now() - started;
      console.log("[ga4-file-downloads-sync] DRY:", JSON.stringify(summary));
      return summary;
    }

    const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data, error } = await db.rpc("reload_ga4_file_downloads_monthly", { _rows: rows });
    if (error) throw new Error(`reload_ga4_file_downloads_monthly failed: ${error.message}`);
    summary.upserted_rows = typeof data === "number" ? data : rows.length;

    summary.ok = true;
    summary.duration_ms = Date.now() - started;
    console.log("[ga4-file-downloads-sync] done:", JSON.stringify(summary));
    return summary;
  } catch (err) {
    summary.ok = false;
    summary.error = err instanceof Error ? err.message : String(err);
    summary.duration_ms = Date.now() - started;
    console.error("[ga4-file-downloads-sync] FAILED:", summary.error);
    if (!dry) {
      try { await sendFailureEmail(summary, summary.error); }
      catch (mailErr) { console.error("[ga4-file-downloads-sync] failed to send alert email:", mailErr); }
    }
    return summary;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" } });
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
    return json({ message: "ga4-file-downloads-sync started in background", timestamp: new Date().toISOString() }, 202);
  }
  const res = await run(false);
  return json(res, res.ok ? 200 : 500);
});
