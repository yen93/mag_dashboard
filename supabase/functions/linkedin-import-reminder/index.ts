// linkedin-import-reminder -- MONTHLY email nudging the data owner to import LinkedIn
// Analytics into the dashboard. The email carries: the exact date range to pick (computed
// from what's already imported, so there's no gap), step-by-step import instructions, and a
// short "how the data syncs / how to avoid gaps" explainer.
//
// No email address is hard-coded. The monthly recipient comes from the REMINDER_TO secret.
// Test recipients are supplied by the caller in the POST body ({ "to": ["a@x","b@x"] }) or
// the REMINDER_TEST_TO secret.
//
// Invoke:
//   ?send=1  (or bare)  -> send the real reminder to REMINDER_TO
//   ?test=1             -> send a clearly-flagged TEST to the body `to` / REMINDER_TEST_TO
//   ?dry=1              -> build the email + ranges, return them, send nothing
// Secrets: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto), GMAIL_USER, GMAIL_APP_PASSWORD,
//          REMINDER_TO, (optional) REMINDER_TEST_TO, (optional) DASHBOARD_URL.
// Deploy --no-verify-jwt (the pg_cron/pg_net call carries no auth header).

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const GMAIL_USER = Deno.env.get("GMAIL_USER") ?? "";
const GMAIL_APP_PASSWORD = Deno.env.get("GMAIL_APP_PASSWORD") ?? "";

const REMINDER_TO = (Deno.env.get("REMINDER_TO") ?? "").trim();
const REMINDER_TEST_TO = (Deno.env.get("REMINDER_TEST_TO") ?? "").trim();
const DASHBOARD_URL = (Deno.env.get("DASHBOARD_URL") ??
  "https://dashboard-659687081407.australia-southeast1.run.app/social_platforms.html").trim();

const ACCOUNTS = [
  {
    key: "james_linkedin",
    name: "JC's LinkedIn (personal profile)",
    where: "LinkedIn -> your profile -> Analytics -> Export",
    files: "AggregateAnalytics_*.xlsx",
  },
  {
    key: "mag_linkedin",
    name: "MAG LinkedIn (company page)",
    where: "MAG Page -> Analytics -> export each of Followers, Visitors, Content and Competitors",
    files: "followers.xls, visitors.xls, content.xls, competitor_analytics.xlsx",
  },
];

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const todayIso = () => new Date().toISOString().slice(0, 10);
function addDaysIso(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function fmtDate(iso: string): string {
  if (!iso) return "-";
  const p = iso.split("-");
  return `${Number(p[2])} ${MON[Number(p[1]) - 1]} ${p[0]}`;
}
const esc = (s: unknown) =>
  String(s ?? "").replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c] as string));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    },
  });

type Range = { key: string; name: string; where: string; files: string; start: string; end: string; lastEnd: string | null };

// Per-account recommended export range: start on the last day already imported (overlap is
// safe + guarantees no gap), end today. No prior import -> last 365 days.
async function buildRanges(): Promise<Range[]> {
  const today = todayIso();
  const lastEnds: Record<string, string | null> = {};
  try {
    const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const { data } = await db
      .from("linkedin_analytics_imports")
      .select("platform_key, date_end");
    for (const r of (data ?? []) as Array<{ platform_key: string; date_end: string | null }>) {
      lastEnds[r.platform_key] = r.date_end ? String(r.date_end).slice(0, 10) : null;
    }
  } catch (_err) {
    // DB unreachable -> fall back to a 12-month window for every account.
  }
  return ACCOUNTS.map((a) => {
    const lastEnd = lastEnds[a.key] ?? null;
    const start = lastEnd ?? addDaysIso(today, -365);
    return { ...a, start, end: today, lastEnd };
  });
}

function buildHtml(ranges: Range[], isTest: boolean): string {
  const testBanner = isTest
    ? `<div style="background:#fff4d6;border:1px solid #e8c766;border-radius:8px;padding:12px 14px;margin:0 0 18px;color:#7a5b00;font-size:14px">
         <b>THIS IS A TEST</b> &mdash; no action needed. This is a preview of the automated monthly reminder.
       </div>`
    : "";

  const rangeRows = ranges.map((r) => `
    <tr>
      <td style="padding:10px 12px;border-bottom:1px solid #eee;font-weight:600">${esc(r.name)}</td>
      <td style="padding:10px 12px;border-bottom:1px solid #eee">
        <b>${esc(fmtDate(r.start))}</b> &rarr; <b>${esc(fmtDate(r.end))}</b>
        ${r.lastEnd
          ? `<div style="color:#777;font-size:12px;margin-top:3px">starts on the last day already in the dashboard &mdash; overlapping is safe and prevents a gap</div>`
          : `<div style="color:#777;font-size:12px;margin-top:3px">no prior import found &mdash; a full 12-month window</div>`}
      </td>
    </tr>`).join("");

  const fileHints = ranges.map((r) =>
    `<li style="margin:4px 0"><b>${esc(r.name)}:</b> ${esc(r.where)} &mdash; file(s): <code>${esc(r.files)}</code></li>`
  ).join("");

  return `
  <div style="font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;max-width:640px;margin:0 auto;color:#1a1a1a;line-height:1.5">
    ${testBanner}
    <h2 style="margin:0 0 6px;font-size:20px">Time to import LinkedIn Analytics</h2>
    <p style="margin:0 0 16px;color:#444">
      Hi Clover &mdash; this is the monthly nudge to refresh the dashboard's LinkedIn figures.
      <b>Impressions, engagement, top posts, members reached and audience demographics only update
      when you import</b> (followers and newsletter subscribers sync automatically). It takes about 5 minutes.
    </p>

    <h3 style="margin:22px 0 8px;font-size:15px;border-bottom:2px solid #eee;padding-bottom:4px">1 &middot; Pick this date range</h3>
    <p style="margin:0 0 8px;color:#444">When LinkedIn asks for a date range on the export, use:</p>
    <table style="border-collapse:collapse;width:100%;font-size:14px;border:1px solid #eee;border-radius:8px;overflow:hidden">
      <thead>
        <tr style="background:#f7f7f8;text-align:left">
          <th style="padding:10px 12px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666">Account</th>
          <th style="padding:10px 12px;font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:#666">Export date range</th>
        </tr>
      </thead>
      <tbody>${rangeRows}</tbody>
    </table>

    <h3 style="margin:22px 0 8px;font-size:15px;border-bottom:2px solid #eee;padding-bottom:4px">2 &middot; Export from LinkedIn</h3>
    <ul style="margin:0 0 8px;padding-left:20px;color:#333">${fileHints}</ul>
    <p style="margin:0 0 8px;color:#777;font-size:13px">Tip: the exact menu wording changes from time to time &mdash; look for the <b>Export</b> button with a date-range picker on each analytics screen.</p>

    <h3 style="margin:22px 0 8px;font-size:15px;border-bottom:2px solid #eee;padding-bottom:4px">3 &middot; Import into the dashboard</h3>
    <ol style="margin:0 0 8px;padding-left:20px;color:#333">
      <li style="margin:5px 0">Open the <a href="${esc(DASHBOARD_URL)}" style="color:#3b6ef0">Social Platforms tab</a> and sign in.</li>
      <li style="margin:5px 0">Click the <b>JC's LinkedIn</b> (or <b>MAG LinkedIn</b>) platform tab, then the <b>Import LinkedIn Analytics</b> button on the right.</li>
      <li style="margin:5px 0">Pick the account, drag the file(s) in &mdash; you can select multiple at once &mdash; then click <b>Import data</b>.</li>
      <li style="margin:5px 0">Repeat for the other account. The tab updates immediately; check the figures now cover up to ${esc(fmtDate(todayIso()))}.</li>
    </ol>

    <h3 style="margin:22px 0 8px;font-size:15px;border-bottom:2px solid #eee;padding-bottom:4px">Why the range matters (keeping the data gap-free)</h3>
    <ul style="margin:0 0 8px;padding-left:20px;color:#333;font-size:14px">
      <li style="margin:5px 0">The dashboard keeps a continuous <b>daily</b> history. Each import merges in by date, so <b>re-importing overlapping days is safe &mdash; it never duplicates</b>.</li>
      <li style="margin:5px 0">Always <b>start the export on the last day already imported</b> (the dates above do this for you). That one overlapping day guarantees there's no missing gap in the charts.</li>
      <li style="margin:5px 0">Please import <b>at least monthly</b>. If a gap grows longer than LinkedIn's export window, those days can't be recovered.</li>
      <li style="margin:5px 0">Keep the window shape consistent (always ending today) so <b>Members reached</b> stays comparable month to month.</li>
    </ul>

    <p style="margin:18px 0 0;color:#999;font-size:12px">
      Automated monthly reminder from the MAG Metrics Dashboard. Followers &amp; newsletter subscribers are synced automatically &mdash; this reminder is only for the import-only figures above.
    </p>
  </div>`;
}

async function sendMail(to: string[], subject: string, html: string): Promise<void> {
  const client = new SMTPClient({
    connection: { hostname: "smtp.gmail.com", port: 465, tls: true,
      auth: { username: GMAIL_USER, password: GMAIL_APP_PASSWORD } },
  });
  try {
    await client.send({ from: GMAIL_USER, to, subject, content: "auto", html });
  } finally {
    await client.close();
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
  const isTest = url.searchParams.get("test") === "1";

  // Test recipients: POST body { to: [...] } wins, else the REMINDER_TEST_TO secret.
  let bodyTo: string[] = [];
  try {
    if (req.method === "POST") {
      const b = await req.json().catch(() => ({}));
      if (Array.isArray(b?.to)) bodyTo = b.to.map((x: unknown) => String(x).trim()).filter(Boolean);
    }
  } catch (_e) { /* ignore */ }

  try {
    if (!GMAIL_USER || !GMAIL_APP_PASSWORD) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD not set");

    const ranges = await buildRanges();
    const html = buildHtml(ranges, isTest);
    const subject = (isTest ? "[TEST] " : "") +
      "Monthly reminder: import LinkedIn Analytics into the dashboard";

    const recipients = isTest
      ? (bodyTo.length ? bodyTo : (REMINDER_TEST_TO ? REMINDER_TEST_TO.split(",").map((s) => s.trim()).filter(Boolean) : []))
      : (REMINDER_TO ? [REMINDER_TO] : []);

    const summary = {
      fn: "linkedin-import-reminder",
      mode: isTest ? "test" : (dry ? "dry" : "send"),
      recipients,
      ranges: ranges.map((r) => ({ account: r.name, start: r.start, end: r.end, lastEnd: r.lastEnd })),
      sent: false,
    };

    if (dry) return json({ ...summary, html });
    if (!recipients.length) {
      throw new Error(isTest
        ? "No test recipients -- POST { to: [...] } or set REMINDER_TEST_TO."
        : "No recipient -- set the REMINDER_TO secret.");
    }

    await sendMail(recipients, subject, html);
    summary.sent = true;
    return json(summary);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[linkedin-import-reminder] FAILED:", msg);
    return json({ fn: "linkedin-import-reminder", ok: false, error: msg }, 500);
  }
});
