// jaycel-deals-sync — fills two cache tables behind JAYCEL's post-conference
// pipelines, each UPSERTed on deal_id (never truncated):
//
//   public.trojan_horse_deals   <- AC dealGroup 17
//       "PROJECT TROJAN HORSE: POST CONFERENCE (JAYCEL)"
//       fields: 29 "Debrief call organised?", deal status, 43 "Debrief Call Fathom Link"
//   public.exec_x_master_deals  <- AC dealGroup 14
//       "EXECUTIVE X MASTER (JAYCEL)"
//       fields: 30 "Invited to Executive X?", 9 "Executive X Participant",
//               53 "Post Executive X debrief call?"
//
// Base deal columns (title/value/currency/status/stage/account/contact/owner/
// dates) come from the Supabase AC mirror (activecampaign_deals + accounts/
// contacts), refreshed daily at 05:00 PH by activecampaign-deals-sync. The
// per-pipeline custom-field values come from ONE bulk dealCustomFieldData feed
// sweep per field (every deal's value for that field in a single paginated feed,
// NOT per-deal reads), filtered to the pipeline's deal ids. Owner id -> name via
// one AC users sweep. value is written in DOLLARS (mirror cents / 100), currency
// lower-cased, status as a label (open/won/lost/other).
//
// Runs Mon-Fri 05:30 PH via pg_cron (?sync=1). GET/POST ?sync=1 runs inline and
// returns the summary; otherwise it runs in the background and returns 202.
//
// Full source also versioned in the dashboard repo at
// supabase/functions/jaycel-deals-sync/index.ts.
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AC_API_URL = (Deno.env.get("AC_API_URL") ?? "").replace(/\/+$/, "");
const AC_API_TOKEN = Deno.env.get("AC_API_TOKEN") ?? "";

// AC dealGroup (pipeline) ids.
const TROJAN_GROUP = "17"; // PROJECT TROJAN HORSE: POST CONFERENCE (JAYCEL)
const EXECX_GROUP = "14";  // EXECUTIVE X MASTER (JAYCEL)

// Deal custom-field ids.
const F_DEBRIEF_ORG = "29";        // "Debrief call organised?"   (checkbox Yes/No)
const F_DEBRIEF_FATHOM = "43";     // "Debrief Call Fathom Link"  (text)
const F_INVITED_EXECX = "30";      // "Invited to Executive X?"   (checkbox Yes/No)
const F_EXECX_PARTICIPANT = "9";   // "Executive X Participant"   (text)
const F_POST_EXECX_DEBRIEF = "53"; // "Post Executive X debrief call?" (dropdown Yes/No)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface DealRow {
  id: string; title: string | null; account: string | null; contact: string | null;
  owner: string | null; stage: string | null; status: number | null;
  value: number | string | null; currency: string | null;
  cdate: string | null; mdate: string | null;
}

// AC multi-select / checkbox values are wrapped/joined with "||"; normalise.
const cleanValue = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/\|+/g, ", ").replace(/^,\s*|,\s*$/g, "").trim();
  return s || null;
};
const fullName = (f?: string | null, l?: string | null): string | null => {
  const n = [f ?? "", l ?? ""].map((x) => x.trim()).filter(Boolean).join(" ").trim();
  return n || null;
};
const statusLabel = (s: number | null): string =>
  s === 0 ? "open" : s === 1 ? "won" : s === 2 ? "lost" : "other";
// Mirror value is in CENTS -> dollars; null-safe.
const toDollars = (v: number | string | null): number | null => {
  if (v == null) return null;
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n / 100 : null;
};

// ---- ActiveCampaign REST v3 ----------------------------------------------
const acHeaders = { "Api-Token": AC_API_TOKEN, "Content-Type": "application/json" };
async function acGet(path: string): Promise<any | null> {
  try {
    const r = await fetch(`${AC_API_URL}/api/3/${path}`, { headers: acHeaders });
    if (!r.ok) { if (r.status === 429) { await sleep(1500); return acGet(path); } console.warn(`AC ${r.status} for ${path}`); return null; }
    return await r.json();
  } catch (err) { console.warn(`AC fetch failed for ${path}: ${err}`); return null; }
}
// Paginate an AC collection by offset. `key` is the array property on the body.
async function acPaginate(path: string, key: string, params: Record<string, string> = {}, max = 200000): Promise<any[]> {
  const out: any[] = [];
  const pageSize = 100;
  for (let offset = 0; offset < max; offset += pageSize) {
    const qs = new URLSearchParams({ ...params, limit: String(pageSize), offset: String(offset) }).toString();
    const d = await acGet(`${path}?${qs}`);
    const arr = d && Array.isArray(d[key]) ? d[key] : [];
    out.push(...arr);
    if (arr.length < pageSize) break;
  }
  return out;
}
// ONE bulk sweep of a whole deal custom-field data feed, filtered to `scopeIds`.
// The nested feed returns rows under the key `dealCustomFieldMeta`, each carrying
// dealId + fieldValue. Returns the cleaned string value per deal.
async function fetchDealFieldMap(fieldId: string, scopeIds: string[]): Promise<Map<string, string | null>> {
  const want = new Set(scopeIds.map(String));
  const out = new Map<string, string | null>();
  const rows = await acPaginate(`dealCustomFieldMeta/${fieldId}/dealCustomFieldData`, "dealCustomFieldMeta", {}, 200000);
  for (const it of rows) {
    const dealId = String(it.dealId ?? it.deal ?? "");
    if (!dealId || !want.has(dealId)) continue;
    out.set(dealId, cleanValue(it.fieldValue));
  }
  return out;
}

async function fetchByIds<T extends { id: string }>(db: SupabaseClient, table: string, cols: string, ids: string[]): Promise<Map<string, T>> {
  const map = new Map<string, T>();
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  const CHUNK = 200;
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const slice = uniq.slice(i, i + CHUNK);
    const { data, error } = await db.from(table).select(cols).in("id", slice);
    if (error) { console.warn(`${table} lookup: ${error.message}`); continue; }
    for (const row of (data ?? []) as unknown as T[]) map.set(String(row.id), row);
  }
  return map;
}

// Every deal in a pipeline (group), paged past the 1000-row PostgREST cap.
async function fetchPipelineDeals(db: SupabaseClient, group: string): Promise<DealRow[]> {
  const dealMap = new Map<string, DealRow>();
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db.from("activecampaign_deals")
      .select("id, title, account, organization, contact, owner, stage, status, value, currency, cdate, mdate")
      .eq("group", group)
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`scope deals (group ${group}) @${offset}: ${error.message}`);
    for (const r of (data ?? []) as any[]) {
      dealMap.set(String(r.id), {
        id: String(r.id), title: r.title ?? null,
        account: r.account != null ? String(r.account) : (r.organization != null ? String(r.organization) : null),
        contact: r.contact != null ? String(r.contact) : null,
        owner: r.owner != null ? String(r.owner) : null,
        stage: r.stage != null ? String(r.stage) : null,
        status: r.status as number | null,
        value: r.value as number | string | null, currency: r.currency ?? null,
        cdate: r.cdate ?? null, mdate: r.mdate ?? null,
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return Array.from(dealMap.values());
}

interface PipelineSummary {
  group: string; table: string; scope_deals: number; upserted: number;
  field_counts: Record<string, number>; errors: string[];
}

// Resolve account/contact names (mirror) + owner names (AC users), shared across
// both pipelines so the owner sweep runs once.
async function resolveNames(
  db: SupabaseClient, deals: DealRow[], ownerMap: Record<string, string>,
) {
  const accounts = await fetchByIds<{ id: string; name: string | null }>(
    db, "activecampaign_accounts", "id, name", deals.map((d) => d.account ?? "").filter(Boolean));
  const contacts = await fetchByIds<{ id: string; firstName: string | null; lastName: string | null }>(
    db, "activecampaign_contacts", "id, firstName, lastName", deals.map((d) => d.contact ?? "").filter(Boolean));
  return { accounts, contacts, ownerMap };
}

async function syncPipeline(
  db: SupabaseClient, now: () => string,
  opts: {
    group: string; table: string;
    fieldIds: string[];                      // custom-field ids to sweep
    buildExtra: (fieldVals: Record<string, Map<string, string | null>>, dealId: string) => Record<string, unknown>;
    ownerMap: Record<string, string>;
  },
): Promise<PipelineSummary> {
  const s: PipelineSummary = { group: opts.group, table: opts.table, scope_deals: 0, upserted: 0, field_counts: {}, errors: [] };
  let deals: DealRow[];
  try { deals = await fetchPipelineDeals(db, opts.group); }
  catch (err) { s.errors.push(err instanceof Error ? err.message : String(err)); return s; }
  s.scope_deals = deals.length;
  if (!deals.length) return s;

  const { accounts, contacts } = await resolveNames(db, deals, opts.ownerMap);

  // Bulk-sweep each custom field for this pipeline's deal ids.
  const ids = deals.map((d) => String(d.id));
  const fieldVals: Record<string, Map<string, string | null>> = {};
  if (AC_API_URL && AC_API_TOKEN) {
    for (const fid of opts.fieldIds) {
      fieldVals[fid] = await fetchDealFieldMap(fid, ids);
      s.field_counts[fid] = Array.from(fieldVals[fid].values()).filter((v) => v != null).length;
    }
  }

  const records = deals.map((d) => {
    const acc = d.account ? accounts.get(String(d.account)) : undefined;
    const con = d.contact ? contacts.get(String(d.contact)) : undefined;
    const account = cleanValue(acc?.name) || cleanValue((d.title ?? "").split("//")[0]);
    return {
      deal_id: String(d.id), title: cleanValue(d.title),
      value: toDollars(d.value), currency: d.currency ? String(d.currency).toLowerCase() : null,
      status: statusLabel(d.status), stage_id: d.stage,
      date_created: d.cdate, deal_mdate: d.mdate,
      account, account_id: d.account ? String(d.account) : null,
      contact: fullName(con?.firstName, con?.lastName), contact_id: d.contact ? String(d.contact) : null,
      owner: d.owner ? (opts.ownerMap[String(d.owner)] ?? String(d.owner)) : null,
      owner_id: d.owner ? String(d.owner) : null,
      ...opts.buildExtra(fieldVals, String(d.id)),
      synced_at: now(), updated_at: now(),
    };
  });

  const CHUNK = 100;
  for (let i = 0; i < records.length; i += CHUNK) {
    const slice = records.slice(i, i + CHUNK);
    const { error } = await db.from(opts.table).upsert(slice, { onConflict: "deal_id" });
    if (error) s.errors.push(`upsert @${i}: ${error.message}`); else s.upserted += slice.length;
  }
  return s;
}

type RunSummary = { fn: string; duration_ms: number; pipelines: PipelineSummary[]; errors: string[] };

async function run(): Promise<RunSummary> {
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const started = Date.now();
  const now = () => new Date().toISOString();
  const s: RunSummary = { fn: "jaycel-deals-sync", duration_ms: 0, pipelines: [], errors: [] };

  // Owner id -> name (one AC users sweep, shared by both pipelines). Best-effort.
  const ownerMap: Record<string, string> = {};
  if (AC_API_URL && AC_API_TOKEN) {
    const users = await acPaginate("users", "users", {}, 2000);
    for (const u of users) ownerMap[String(u.id)] = fullName(u.firstName, u.lastName) || u.username || u.email || String(u.id);
  } else {
    s.errors.push("Missing AC creds (AC_API_URL/AC_API_TOKEN) — custom-field columns left null");
  }

  // 1 + 2. Trojan Horse pipeline -> trojan_horse_deals.
  s.pipelines.push(await syncPipeline(db, now, {
    group: TROJAN_GROUP, table: "trojan_horse_deals",
    fieldIds: [F_DEBRIEF_ORG, F_DEBRIEF_FATHOM], ownerMap,
    buildExtra: (fv, id) => ({
      debrief_call_organised: fv[F_DEBRIEF_ORG]?.get(id) ?? null,
      debrief_call_fathom_link: fv[F_DEBRIEF_FATHOM]?.get(id) ?? null,
    }),
  }));

  // 3 + 4. Executive X Master pipeline -> exec_x_master_deals.
  s.pipelines.push(await syncPipeline(db, now, {
    group: EXECX_GROUP, table: "exec_x_master_deals",
    fieldIds: [F_INVITED_EXECX, F_EXECX_PARTICIPANT, F_POST_EXECX_DEBRIEF], ownerMap,
    buildExtra: (fv, id) => ({
      invited_to_executive_x: fv[F_INVITED_EXECX]?.get(id) ?? null,
      executive_x_participant: fv[F_EXECX_PARTICIPANT]?.get(id) ?? null,
      post_executive_x_debrief_call: fv[F_POST_EXECX_DEBRIEF]?.get(id) ?? null,
    }),
  }));

  s.duration_ms = Date.now() - started;
  console.log("jaycel-deals-sync summary:", JSON.stringify(s));
  return s;
}

Deno.serve(async (req: Request) => {
  const params = new URL(req.url).searchParams;
  const sync = params.get("sync") === "1" || params.get("sync") === "true";
  if (sync) { const summary = await run(); return json({ mode: "sync", ...summary }); }
  const work = run().catch((e) => console.error("run failed:", e instanceof Error ? e.message : String(e)));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  return json({ mode: "async", status: "accepted" }, 202);
});
