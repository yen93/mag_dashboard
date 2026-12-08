// sales-deals-sync — fills public.sales_liv_deals, the cache table behind the
// dashboard Sales page (GET /api/sales/deals). Runs Mon–Fri 06:00 PH via
// pg_cron. Mirrors the buyer-sheet-sync pattern: one wide cache table, UPSERTed
// (never truncated) on deal_id, so the Node/Express dashboard does a plain
// SELECT and makes zero ActiveCampaign calls at request time.
//
// Scope (daily): the LIV pipeline "Keynotes // Workshops // Immersive" =
// activecampaign_deals."group" = '3', deals CREATED in 2026.
//
// Base columns come from the Supabase AC mirror (date, account, contact,
// replied-from-stage, status, demo date, proposal sent, owner id) PLUS three deal
// custom-field dropdowns, each pulled from ONE bulk field-data feed sweep (not
// per-deal reads):
//   * direct_or_indirect    — "Deal Source?" (field 6): Direct / Indirect / raw / null
//   * lead_type             — "Inbound/ Outbound?" (field 14): the option label / null
//   * demo_organised        — "Demo organised?" (field 13): Yes / No / null
//   * post_event_gift_sent  — "Post conference gift sent?" (field 51): Yes / No / null
//   * post_event_vids_sold  — "Upsell: Post conference video series" (field 52): Yes / No / null
//   * debrief_is_organized  — "Debrief call organised?" (field 29, checkbox): Yes / No / null
//   * debrief_fathom_link   — "Debrief Call Fathom Link" (field 43, text): Fathom URL / null
// stage_id mirrors activecampaign_deals.stage (the deal's pipeline stage id, e.g.
// "71" = CONTACT MADE – NO REPLY) as text, kept consistent with the other id cols.
// A dedicated set-based step (4b) refreshes stage_id for EVERY row in the cache on
// each daily run — the pre-2026 backfill rows included — not just the in-scope batch.
// The remaining enriched columns (job title, last note + date, owner NAME, Magalog)
// live only in ActiveCampaign and are filled by the per-deal enrichment pass.
// Enrichment is best-effort and incremental: bounded by ?limit=N and a wall-clock
// budget, it drains new/changed deals over successive daily runs.
//
// Backfill mode: GET/POST ?backfill=1 (optional &from=YYYY-MM-DD, default
// 2021-01-01) loads EVERY group-3 deal created on/after `from` — base columns +
// direct_or_indirect — upserted on deal_id. 2026 deals stay in_scope=true (the
// dashboard window); earlier deals are written in_scope=false so they populate
// the direct/indirect history WITHOUT showing on the Sales page. It never touches
// enriched_at/enrichment_attempts, so daily-enriched 2026 rows keep enrichment.
//
// Full source also versioned in the dashboard repo at
// supabase/functions/sales-deals-sync/index.ts.
import { createClient, SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const AC_API_URL = (Deno.env.get("AC_API_URL") ?? "").replace(/\/+$/, "");
const AC_API_TOKEN = Deno.env.get("AC_API_TOKEN") ?? "";
const MAX_ENRICH_ATTEMPTS = parseInt(Deno.env.get("MAX_ENRICH_ATTEMPTS") ?? "2", 10);

const DEFAULT_LIMIT = 50;
const WALL_CLOCK_MS = parseInt(Deno.env.get("WALL_CLOCK_MS") ?? "150000", 10);
const PER_DEAL_RESERVE_MS = parseInt(Deno.env.get("PER_DEAL_RESERVE_MS") ?? "4000", 10);

const GROUP_ID = "3";
const YEAR_START = "2026-01-01";
const YEAR_END = "2027-01-01";

// "Replied back to us" = Yes for any reply or downstream stage; No only for
// 71 (CONTACT MADE – NO REPLY) and any pre-contact/foreign/unknown stage.
const YES_STAGES = new Set(["70", "69", "58", "59", "15", "121", "113", "12"]);

// AC CONTACT custom field id 35 = "Magalog sent?", a fallback for the magalog
// column when the DEAL-level field is empty. (lead_type is now a base field sweep
// of deal field 14, not a contact-field enrichment fallback.)
const MAGALOG_CONTACT_FIELD = "35";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface DealRow {
  id: string; title: string | null; account: string | null; contact: string | null;
  owner: string | null; stage: string | null; status: number | null;
  cdate: string | null; mdate: string | null;
}
interface BaseRecord {
  deal_id: string; date_created: string | null; account: string | null; account_id: string | null;
  contact: string | null; contact_id: string | null; replied: string; status: string;
  demo_date: string | null; proposal_sent: string | null; owner: string | null;
  deal_mdate: string | null; deal_group: string; in_scope: boolean;
  stage_id: string | null;
  direct_or_indirect: string | null;
  lead_type: string | null; demo_organised: string | null;
  post_event_gift_sent: string | null; post_event_vids_sold: string | null;
  debrief_is_organized: string | null; debrief_fathom_link: string | null;
  base_synced_at: string; updated_at: string;
  enriched_at?: string | null; enrichment_attempts?: number;
}

// AC multi-select values are wrapped/joined with "||"; normalise to a plain string.
const cleanValue = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/\|+/g, ", ").replace(/^,\s*|,\s*$/g, "").trim();
  return s || null;
};
const stripHtml = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  return s || null;
};
const fullName = (f?: string | null, l?: string | null): string | null => {
  const n = [f ?? "", l ?? ""].map((x) => x.trim()).filter(Boolean).join(" ").trim();
  return n || null;
};
const statusLabel = (s: number | null): string =>
  s === 0 ? "open" : s === 1 ? "won" : s === 2 ? "lost" : "other";

function pickLatestNote(notes: any[]): any | null {
  if (!Array.isArray(notes) || !notes.length) return null;
  return notes
    .filter((n) => n && n.note != null)
    .sort((a, b) => new Date(b.cdate || b.mdate || 0).getTime() - new Date(a.cdate || a.mdate || 0).getTime())[0] || null;
}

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
async function acPaginate(path: string, key: string, params: Record<string, string> = {}, max = 20000): Promise<any[]> {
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

interface FieldIds {
  leadType: string | null; jobTitle: string | null; magalog: string | null;
  dealSource: string | null; demoOrganised: string | null;
  postGift: string | null; postVids: string | null;
  debriefOrg: string | null; debriefFathom: string | null;
}
function matchFields(meta: any[]): FieldIds {
  const out: FieldIds = { leadType: null, jobTitle: null, magalog: null, dealSource: null, demoOrganised: null, postGift: null, postVids: null, debriefOrg: null, debriefFathom: null };
  for (const m of meta) {
    const label = String(m.fieldLabel || m.label || "").toLowerCase();
    const id = String(m.id);
    if (!out.leadType && (label.includes("inbound") || label.includes("outbound"))) out.leadType = id;
    if (!out.jobTitle && label.includes("job title")) out.jobTitle = id;
    if (!out.magalog && label.includes("magalog")) out.magalog = id;
    if (!out.dealSource && label.includes("deal source")) out.dealSource = id;
    if (!out.demoOrganised && label.includes("demo organised")) out.demoOrganised = id;
    // "Post conference gift sent?" — "gift" is unique to this deal field.
    if (!out.postGift && label.includes("gift")) out.postGift = id;
    // "Upsell: Post conference video series" — "video series" is unique to this field.
    if (!out.postVids && label.includes("video series")) out.postVids = id;
    // "Debrief call organised?" — needs both "debrief" and "organis" so it never
    // collides with "Post Executive X debrief call?" or "Debrief Call Fathom Link".
    if (!out.debriefOrg && label.includes("debrief") && label.includes("organis")) out.debriefOrg = id;
    // "Debrief Call Fathom Link" — "fathom" is also on "Briefing Call Fathom Link",
    // so require "debrief" too to pick the debrief one only.
    if (!out.debriefFathom && label.includes("debrief") && label.includes("fathom")) out.debriefFathom = id;
  }
  return out;
}

// Deal custom-field id fallbacks (used if the label lookup above fails):
//   6 = "Deal Source?", 14 = "Inbound/ Outbound?", 13 = "Demo organised?".
const DEAL_SOURCE_FALLBACK_ID = "6";
const INBOUND_FALLBACK_ID = "14";
const DEMO_ORGANISED_FALLBACK_ID = "13";
const POST_GIFT_FALLBACK_ID = "51";   // "Post conference gift sent?"
const POST_VIDS_FALLBACK_ID = "52";   // "Upsell: Post conference video series"
const DEBRIEF_ORG_FALLBACK_ID = "29";    // "Debrief call organised?" (checkbox Yes/No)
const DEBRIEF_FATHOM_FALLBACK_ID = "43"; // "Debrief Call Fathom Link" (text / URL)
// AC stores the option LABEL for the Deal Source dropdown. Normalise to Direct /
// Indirect; keep any other option label (e.g. "Post-Conference") verbatim; null unset.
function mapDealSource(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.toLowerCase();
  if (s.startsWith("indirect")) return "Indirect";
  if (s.startsWith("direct")) return "Direct";
  return raw;
}
// ONE bulk sweep of a whole deal custom-field data feed (every deal's value for
// `fieldId` in a single paginated feed — NOT per-deal reads), filtered to the deals
// we want. The nested feed returns rows under the key `dealCustomFieldMeta`, each
// carrying dealId + fieldValue (same shape ac-indirect-deals-sync consumes). Returns
// the cleaned raw value; callers map it (e.g. mapDealSource) as needed.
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

// Latest ac_custom_fields (demo_date / proposal_sent) per deal_id.
async function fetchCustomFields(db: SupabaseClient, dealIds: string[]): Promise<Map<string, { demo_date: string | null; proposal_sent: string | null }>> {
  const map = new Map<string, { demo_date: string | null; proposal_sent: string | null; created_at: string | null }>();
  const uniq = Array.from(new Set(dealIds.filter(Boolean)));
  const CHUNK = 200;
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const slice = uniq.slice(i, i + CHUNK);
    const { data, error } = await db.from("ac_custom_fields")
      .select("deal_id, demo_date, proposal_sent, created_at").in("deal_id", slice);
    if (error) { console.warn(`ac_custom_fields lookup: ${error.message}`); continue; }
    for (const r of (data ?? []) as any[]) {
      const k = String(r.deal_id);
      const prev = map.get(k);
      if (!prev || String(r.created_at ?? "") > String(prev.created_at ?? "")) map.set(k, r);
    }
  }
  const out = new Map<string, { demo_date: string | null; proposal_sent: string | null }>();
  for (const [k, v] of map) out.set(k, { demo_date: v.demo_date ?? null, proposal_sent: v.proposal_sent ?? null });
  return out;
}

type Summary = {
  fn: string; limit: number; scope_deals: number; base_upserted: number;
  reconciled_out_of_scope: number; candidates: number; ac_enriched: number;
  di_set: number; lead_type_set: number; demo_org_set: number;
  post_gift_set: number; post_vids_set: number;
  debrief_org_set: number; debrief_fathom_set: number; stage_updated: number;
  stopped_early: boolean; errors: string[];
};

async function run(limit: number): Promise<Summary> {
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const started = Date.now();
  const now = () => new Date().toISOString();
  const s: Summary = { fn: "sales-deals-sync", limit, scope_deals: 0, base_upserted: 0, reconciled_out_of_scope: 0, candidates: 0, ac_enriched: 0, di_set: 0, lead_type_set: 0, demo_org_set: 0, post_gift_set: 0, post_vids_set: 0, debrief_org_set: 0, debrief_fathom_set: 0, stage_updated: 0, stopped_early: false, errors: [] };

  // 1. In-scope deals from the AC mirror (group 3, created in 2026).
  const { data: dealData, error: dealErr } = await db.from("activecampaign_deals")
    .select("id, title, account, contact, owner, stage, status, cdate, mdate")
    .eq("group", GROUP_ID).gte("cdate", YEAR_START).lt("cdate", YEAR_END);
  if (dealErr) { s.errors.push(`scope deals: ${dealErr.message}`); return s; }
  const dealMap = new Map<string, DealRow>();
  for (const r of (dealData ?? []) as unknown as DealRow[]) dealMap.set(String(r.id), r);
  const deals = Array.from(dealMap.values());
  s.scope_deals = deals.length;
  if (!deals.length) return s;

  // 2. Resolve related entities.
  const accounts = await fetchByIds<{ id: string; name: string | null }>(db, "activecampaign_accounts", "id, name", deals.map((d) => d.account ?? "").filter(Boolean));
  const contacts = await fetchByIds<{ id: string; firstName: string | null; lastName: string | null }>(db, "activecampaign_contacts", "id, firstName, lastName", deals.map((d) => d.contact ?? "").filter(Boolean));
  const customFields = await fetchCustomFields(db, deals.map((d) => String(d.id)));

  // Owner id -> name (one AC call for all deals). Best-effort.
  // Also resolve the deal custom-field ids once, and sweep five deal dropdowns in
  // single feeds → the base columns direct_or_indirect (field 6), lead_type
  // (field 14 "Inbound/ Outbound?"), demo_organised (field 13 "Demo organised?"),
  // post_event_gift_sent (field 51 "Post conference gift sent?"),
  // post_event_vids_sold (field 52 "Upsell: Post conference video series"),
  // debrief_is_organized (field 29 "Debrief call organised?") and
  // debrief_fathom_link (field 43 "Debrief Call Fathom Link").
  const ownerMap: Record<string, string> = {};
  let dealFieldIds: FieldIds = { leadType: null, jobTitle: null, magalog: null, dealSource: null, demoOrganised: null, postGift: null, postVids: null, debriefOrg: null, debriefFathom: null };
  let dealSourceById = new Map<string, string | null>();
  let leadTypeById = new Map<string, string | null>();
  let demoOrgById = new Map<string, string | null>();
  let postGiftById = new Map<string, string | null>();
  let postVidsById = new Map<string, string | null>();
  let debriefOrgById = new Map<string, string | null>();
  let debriefFathomById = new Map<string, string | null>();
  if (AC_API_URL && AC_API_TOKEN) {
    const users = await acPaginate("users", "users", {}, 2000);
    for (const u of users) ownerMap[String(u.id)] = fullName(u.firstName, u.lastName) || u.username || u.email || String(u.id);
    const meta = await acPaginate("dealCustomFieldMeta", "dealCustomFieldMeta", {}, 2000);
    dealFieldIds = matchFields(meta);
    const ids = deals.map((d) => String(d.id));
    const rawDS = await fetchDealFieldMap(dealFieldIds.dealSource ?? DEAL_SOURCE_FALLBACK_ID, ids);
    for (const [k, v] of rawDS) dealSourceById.set(k, mapDealSource(v));
    leadTypeById = await fetchDealFieldMap(dealFieldIds.leadType ?? INBOUND_FALLBACK_ID, ids);
    demoOrgById = await fetchDealFieldMap(dealFieldIds.demoOrganised ?? DEMO_ORGANISED_FALLBACK_ID, ids);
    postGiftById = await fetchDealFieldMap(dealFieldIds.postGift ?? POST_GIFT_FALLBACK_ID, ids);
    postVidsById = await fetchDealFieldMap(dealFieldIds.postVids ?? POST_VIDS_FALLBACK_ID, ids);
    debriefOrgById = await fetchDealFieldMap(dealFieldIds.debriefOrg ?? DEBRIEF_ORG_FALLBACK_ID, ids);
    debriefFathomById = await fetchDealFieldMap(dealFieldIds.debriefFathom ?? DEBRIEF_FATHOM_FALLBACK_ID, ids);
  }

  // 3. Existing cache rows for the in-scope deals (change-detection). Filtered to
  //    the scope ids so the 1000-row PostgREST cap can't truncate it now that the
  //    table also holds the pre-2026 backfill history.
  const existing = new Map<string, { deal_mdate: string | null; enriched_at: string | null; enrichment_attempts: number | null }>();
  const scopeIdList = deals.map((d) => String(d.id));
  for (let i = 0; i < scopeIdList.length; i += 200) {
    const { data: existData } = await db.from("sales_liv_deals")
      .select("deal_id, deal_mdate, enriched_at, enrichment_attempts")
      .in("deal_id", scopeIdList.slice(i, i + 200));
    for (const r of (existData ?? []) as any[]) existing.set(String(r.deal_id), r);
  }

  // 4. Build + upsert base records (never truncate).
  const baseRecords: BaseRecord[] = deals.map((d) => {
    const acc = d.account ? accounts.get(String(d.account)) : undefined;
    const con = d.contact ? contacts.get(String(d.contact)) : undefined;
    const cf = customFields.get(String(d.id));
    const account = cleanValue(acc?.name) || cleanValue((d.title ?? "").split("//")[0]);
    const prev = existing.get(String(d.id));
    const changed = !prev || String(prev.deal_mdate ?? "") !== String(d.mdate ?? "");
    const rec: BaseRecord = {
      deal_id: String(d.id), date_created: d.cdate, account, account_id: d.account ? String(d.account) : null,
      contact: fullName(con?.firstName, con?.lastName), contact_id: d.contact ? String(d.contact) : null,
      replied: d.stage != null && YES_STAGES.has(String(d.stage)) ? "Yes" : "No",
      status: statusLabel(d.status), demo_date: cf?.demo_date ?? null, proposal_sent: cf?.proposal_sent ?? null,
      owner: d.owner ? (ownerMap[String(d.owner)] ?? String(d.owner)) : null,
      deal_mdate: d.mdate, deal_group: GROUP_ID, in_scope: true,
      stage_id: d.stage != null ? String(d.stage) : null,
      direct_or_indirect: dealSourceById.get(String(d.id)) ?? null,
      lead_type: leadTypeById.get(String(d.id)) ?? null,
      demo_organised: demoOrgById.get(String(d.id)) ?? null,
      post_event_gift_sent: postGiftById.get(String(d.id)) ?? null,
      post_event_vids_sold: postVidsById.get(String(d.id)) ?? null,
      debrief_is_organized: debriefOrgById.get(String(d.id)) ?? null,
      debrief_fathom_link: debriefFathomById.get(String(d.id)) ?? null,
      base_synced_at: now(), updated_at: now(),
    };
    // Re-enrich from scratch when the deal changed (or is new).
    if (changed) { rec.enriched_at = null; rec.enrichment_attempts = 0; }
    return rec;
  });
  s.di_set = baseRecords.filter((r) => r.direct_or_indirect != null).length;
  s.lead_type_set = baseRecords.filter((r) => r.lead_type != null).length;
  s.demo_org_set = baseRecords.filter((r) => r.demo_organised != null).length;
  s.post_gift_set = baseRecords.filter((r) => r.post_event_gift_sent != null).length;
  s.post_vids_set = baseRecords.filter((r) => r.post_event_vids_sold != null).length;
  s.debrief_org_set = baseRecords.filter((r) => r.debrief_is_organized != null).length;
  s.debrief_fathom_set = baseRecords.filter((r) => r.debrief_fathom_link != null).length;
  const CHUNK = 100;
  for (let i = 0; i < baseRecords.length; i += CHUNK) {
    const slice = baseRecords.slice(i, i + CHUNK);
    const { error } = await db.from("sales_liv_deals").upsert(slice, { onConflict: "deal_id" });
    if (error) s.errors.push(`base upsert: ${error.message}`); else s.base_upserted += slice.length;
  }

  // 4b. Stage refresh for EVERY row in the cache (not just the daily in-scope
  //     batch): mirror activecampaign_deals.stage -> sales_liv_deals.stage_id for
  //     all group-3 deals, including the pre-2026 backfill rows the daily pass
  //     above never rebuilds. Set-based and bounded: one AC-mirror sweep + one
  //     cache sweep, then at most (#distinct stages x 200-id chunks) UPDATEs,
  //     grouped by target stage. UPDATE-only — it never inserts, so it can't
  //     create phantom rows for deals absent from the cache.
  try {
    const PAGE = 1000;
    // (a) deal_id -> stage from the AC mirror (all group-3 deals, all years).
    const stageByDeal = new Map<string, string | null>();
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await db.from("activecampaign_deals")
        .select("id, stage").eq("group", GROUP_ID)
        .order("id", { ascending: true }).range(offset, offset + PAGE - 1);
      if (error) { s.errors.push(`stage mirror @${offset}: ${error.message}`); break; }
      for (const r of (data ?? []) as any[]) stageByDeal.set(String(r.id), r.stage != null ? String(r.stage) : null);
      if (!data || data.length < PAGE) break;
    }
    // (b) sweep the cache; bucket rows whose stage_id is stale by desired value
    //     ("" key = NULL target). Rows with no mirror match are left untouched.
    const buckets = new Map<string, string[]>();
    for (let offset = 0; ; offset += PAGE) {
      const { data, error } = await db.from("sales_liv_deals")
        .select("deal_id, stage_id").order("deal_id", { ascending: true }).range(offset, offset + PAGE - 1);
      if (error) { s.errors.push(`stage cache @${offset}: ${error.message}`); break; }
      for (const r of (data ?? []) as any[]) {
        const id = String(r.deal_id);
        if (!stageByDeal.has(id)) continue;
        const desired = stageByDeal.get(id) ?? null;
        const current = (r.stage_id ?? null) as string | null;
        if (desired === current) continue;
        const key = desired ?? "";
        let arr = buckets.get(key);
        if (!arr) { arr = []; buckets.set(key, arr); }
        arr.push(id);
      }
      if (!data || data.length < PAGE) break;
    }
    // (c) apply: one UPDATE per (distinct stage x 200-id chunk).
    for (const [key, ids] of buckets) {
      const val = key === "" ? null : key;
      for (let i = 0; i < ids.length; i += 200) {
        const slice = ids.slice(i, i + 200);
        const { error } = await db.from("sales_liv_deals")
          .update({ stage_id: val, updated_at: now() }).in("deal_id", slice);
        if (error) s.errors.push(`stage update (${key || "null"}): ${error.message}`);
        else s.stage_updated += slice.length;
      }
    }
  } catch (err) {
    s.errors.push(`stage refresh: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 5. Reconcile cache rows whose deal left scope — tag in_scope=false, never delete.
  //    Only in_scope=true rows can need flipping (and they're only the ~2026 window),
  //    so filter on that — keeps this under the 1000-row cap despite the backfill rows.
  const scopeIds = new Set(deals.map((d) => String(d.id)));
  const { data: allCache } = await db.from("sales_liv_deals").select("deal_id, in_scope").eq("in_scope", true);
  const dropped = ((allCache ?? []) as any[]).filter((r) => !scopeIds.has(String(r.deal_id)));
  for (const r of dropped) {
    const { error } = await db.from("sales_liv_deals").update({ in_scope: false, updated_at: now() }).eq("deal_id", r.deal_id);
    if (error) s.errors.push(`reconcile ${r.deal_id}: ${error.message}`); else s.reconciled_out_of_scope++;
  }

  // 6. Enrichment pass (bounded): fill the 6 AC-only columns for new/changed rows.
  if (!AC_API_URL || !AC_API_TOKEN) { console.log("sales-deals-sync (no AC creds):", JSON.stringify(s)); return s; }
  const candidates = baseRecords
    .filter((r) => {
      const prev = existing.get(r.deal_id);
      const enrichedAt = r.enriched_at === null ? null : prev?.enriched_at ?? null; // null after a change reset
      const attempts = r.enrichment_attempts ?? prev?.enrichment_attempts ?? 0;
      return !enrichedAt && attempts < MAX_ENRICH_ATTEMPTS;
    })
    .sort((a, b) => String(b.deal_mdate ?? "").localeCompare(String(a.deal_mdate ?? "")))
    .slice(0, limit);
  s.candidates = candidates.length;
  if (!candidates.length) { console.log("sales-deals-sync summary:", JSON.stringify(s)); return s; }

  // Deal custom-field ids were resolved once up top (dealFieldIds).
  const fieldId = dealFieldIds;

  for (const rec of candidates) {
    if (Date.now() - started > WALL_CLOCK_MS - PER_DEAL_RESERVE_MS) { s.stopped_early = true; break; }
    const update: Record<string, unknown> = { updated_at: now() };
    try {
      // Deal-level custom fields: lead type / job title / Magalog.
      const cdRes = await acGet(`deals/${rec.deal_id}/dealCustomFieldData?limit=100`);
      const cfd = cdRes && Array.isArray(cdRes.dealCustomFieldData) ? cdRes.dealCustomFieldData : [];
      const byField: Record<string, unknown> = {};
      for (const v of cfd) { const k = String(v.customFieldId ?? v.dealCustomFieldMetumId ?? v.custom_field_id ?? ""); if (k) byField[k] = v.fieldValue; }
      let jobTitle = fieldId.jobTitle ? cleanValue(byField[fieldId.jobTitle]) : null;
      let magalog = fieldId.magalog ? cleanValue(byField[fieldId.magalog]) : null;

      // Latest note.
      const nRes = await acGet(`deals/${rec.deal_id}/notes`);
      const latest = pickLatestNote(nRes && Array.isArray(nRes.notes) ? nRes.notes : []);
      if (latest) { update.last_note = stripHtml(latest.note); update.last_note_date = latest.cdate || latest.mdate || null; }

      // Contact-level fallbacks for lead type / Magalog, and job title via accountContacts.
      if (rec.contact_id) {
        const fvRes = await acGet(`contacts/${rec.contact_id}/fieldValues?limit=100`);
        const fvals = fvRes && Array.isArray(fvRes.fieldValues) ? fvRes.fieldValues : [];
        const byFieldC: Record<string, unknown> = {};
        for (const fv of fvals) byFieldC[String(fv.field)] = fv.value;
        if (magalog == null) magalog = cleanValue(byFieldC[MAGALOG_CONTACT_FIELD]);

        if (jobTitle == null) {
          const acRes = await acGet(`contacts/${rec.contact_id}/accountContacts`);
          const links = acRes && Array.isArray(acRes.accountContacts) ? acRes.accountContacts : [];
          let anyTitle: string | null = null;
          for (const l of links) {
            const t = cleanValue(l.jobTitle); if (!t) continue;
            if (rec.account_id && String(l.account) === String(rec.account_id)) { jobTitle = t; break; }
            if (!anyTitle) anyTitle = t;
          }
          if (jobTitle == null) jobTitle = anyTitle;
        }
      }

      if (jobTitle != null) update.job_title = jobTitle;
      if (magalog != null) update.magalog_sent = magalog;
      update.enriched_at = now();
      s.ac_enriched++;

      const { error } = await db.from("sales_liv_deals").update(update).eq("deal_id", rec.deal_id);
      if (error) s.errors.push(`${rec.deal_id} update: ${error.message}`);
    } catch (err) {
      const prevAttempts = existing.get(rec.deal_id)?.enrichment_attempts ?? 0;
      await db.from("sales_liv_deals").update({ enrichment_attempts: prevAttempts + 1, updated_at: now() }).eq("deal_id", rec.deal_id);
      s.errors.push(`${rec.deal_id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  console.log("sales-deals-sync summary:", JSON.stringify(s));
  return s;
}

// ---- One-shot backfill: all group-3 deals created on/after `from` -----------
type BackfillSummary = {
  fn: string; mode: string; from: string; scope_deals: number; upserted: number;
  in_scope_rows: number; hidden_rows: number;
  di_direct: number; di_indirect: number; di_other: number; di_unset: number;
  lead_type_set: number; lead_inbound: number; demo_org_set: number; demo_org_yes: number;
  post_gift_set: number; post_vids_set: number;
  debrief_org_set: number; debrief_fathom_set: number;
  duration_ms: number; errors: string[];
};

async function runBackfill(fromDate: string): Promise<BackfillSummary> {
  const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const started = Date.now();
  const now = () => new Date().toISOString();
  const s: BackfillSummary = {
    fn: "sales-deals-sync", mode: "backfill", from: fromDate, scope_deals: 0, upserted: 0,
    in_scope_rows: 0, hidden_rows: 0, di_direct: 0, di_indirect: 0, di_other: 0, di_unset: 0,
    lead_type_set: 0, lead_inbound: 0, demo_org_set: 0, demo_org_yes: 0,
    post_gift_set: 0, post_vids_set: 0, debrief_org_set: 0, debrief_fathom_set: 0,
    duration_ms: 0, errors: [],
  };
  if (!AC_API_URL || !AC_API_TOKEN) { s.errors.push("Missing AC creds — backfill needs the field-6 sweep"); return s; }

  // 1. Every group-3 deal created on/after `fromDate` (all years, no upper bound).
  //    PostgREST caps a select at 1000 rows, so page through with .range() — the
  //    full group-3 history is ~2.8k deals, well over one page.
  const dealMap = new Map<string, DealRow>();
  const PAGE = 1000;
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await db.from("activecampaign_deals")
      .select("id, title, account, contact, owner, stage, status, cdate, mdate")
      .eq("group", GROUP_ID).gte("cdate", fromDate)
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) { s.errors.push(`scope deals @${offset}: ${error.message}`); return s; }
    for (const r of (data ?? []) as unknown as DealRow[]) dealMap.set(String(r.id), r);
    if (!data || data.length < PAGE) break;
  }
  const deals = Array.from(dealMap.values());
  s.scope_deals = deals.length;
  if (!deals.length) { s.duration_ms = Date.now() - started; return s; }

  // 2. Resolve related entities + owners (same derivation as the daily base pass).
  const accounts = await fetchByIds<{ id: string; name: string | null }>(db, "activecampaign_accounts", "id, name", deals.map((d) => d.account ?? "").filter(Boolean));
  const contacts = await fetchByIds<{ id: string; firstName: string | null; lastName: string | null }>(db, "activecampaign_contacts", "id, firstName, lastName", deals.map((d) => d.contact ?? "").filter(Boolean));
  const customFields = await fetchCustomFields(db, deals.map((d) => String(d.id)));
  const ownerMap: Record<string, string> = {};
  const users = await acPaginate("users", "users", {}, 2000);
  for (const u of users) ownerMap[String(u.id)] = fullName(u.firstName, u.lastName) || u.username || u.email || String(u.id);

  // 3. Bulk sweeps → Direct/Indirect (field 6), lead_type (field 14),
  //    demo_organised (field 13), post_event_gift_sent (field 51),
  //    post_event_vids_sold (field 52), debrief_is_organized (field 29) and
  //    debrief_fathom_link (field 43) for every deal in range, one feed each.
  const meta = await acPaginate("dealCustomFieldMeta", "dealCustomFieldMeta", {}, 2000);
  const fids = matchFields(meta);
  const ids = deals.map((d) => String(d.id));
  const dealSourceById = new Map<string, string | null>();
  for (const [k, v] of await fetchDealFieldMap(fids.dealSource ?? DEAL_SOURCE_FALLBACK_ID, ids)) dealSourceById.set(k, mapDealSource(v));
  const leadTypeById = await fetchDealFieldMap(fids.leadType ?? INBOUND_FALLBACK_ID, ids);
  const demoOrgById = await fetchDealFieldMap(fids.demoOrganised ?? DEMO_ORGANISED_FALLBACK_ID, ids);
  const postGiftById = await fetchDealFieldMap(fids.postGift ?? POST_GIFT_FALLBACK_ID, ids);
  const postVidsById = await fetchDealFieldMap(fids.postVids ?? POST_VIDS_FALLBACK_ID, ids);
  const debriefOrgById = await fetchDealFieldMap(fids.debriefOrg ?? DEBRIEF_ORG_FALLBACK_ID, ids);
  const debriefFathomById = await fetchDealFieldMap(fids.debriefFathom ?? DEBRIEF_FATHOM_FALLBACK_ID, ids);

  // 4. Build rows. 2026 deals keep in_scope=true (the dashboard window); earlier
  //    deals are hidden (in_scope=false) — present only for the direct/indirect
  //    history. We DON'T include enriched_at/enrichment_attempts, so a daily-enriched
  //    2026 row keeps its enrichment through this upsert.
  const records = deals.map((d) => {
    const acc = d.account ? accounts.get(String(d.account)) : undefined;
    const con = d.contact ? contacts.get(String(d.contact)) : undefined;
    const cf = customFields.get(String(d.id));
    const account = cleanValue(acc?.name) || cleanValue((d.title ?? "").split("//")[0]);
    const di = dealSourceById.get(String(d.id)) ?? null;
    const leadType = leadTypeById.get(String(d.id)) ?? null;
    const demoOrg = demoOrgById.get(String(d.id)) ?? null;
    const postGift = postGiftById.get(String(d.id)) ?? null;
    const postVids = postVidsById.get(String(d.id)) ?? null;
    const debriefOrg = debriefOrgById.get(String(d.id)) ?? null;
    const debriefFathom = debriefFathomById.get(String(d.id)) ?? null;
    const inScope = String(d.cdate ?? "") >= YEAR_START && String(d.cdate ?? "") < YEAR_END;
    if (inScope) s.in_scope_rows++; else s.hidden_rows++;
    if (di === "Direct") s.di_direct++;
    else if (di === "Indirect") s.di_indirect++;
    else if (di) s.di_other++;
    else s.di_unset++;
    if (leadType) { s.lead_type_set++; if (leadType.toLowerCase().startsWith("inbound")) s.lead_inbound++; }
    if (demoOrg) { s.demo_org_set++; if (demoOrg.toLowerCase() === "yes") s.demo_org_yes++; }
    if (postGift) s.post_gift_set++;
    if (postVids) s.post_vids_set++;
    if (debriefOrg) s.debrief_org_set++;
    if (debriefFathom) s.debrief_fathom_set++;
    return {
      deal_id: String(d.id), date_created: d.cdate, account, account_id: d.account ? String(d.account) : null,
      contact: fullName(con?.firstName, con?.lastName), contact_id: d.contact ? String(d.contact) : null,
      replied: d.stage != null && YES_STAGES.has(String(d.stage)) ? "Yes" : "No",
      status: statusLabel(d.status), demo_date: cf?.demo_date ?? null, proposal_sent: cf?.proposal_sent ?? null,
      owner: d.owner ? (ownerMap[String(d.owner)] ?? String(d.owner)) : null,
      deal_mdate: d.mdate, deal_group: GROUP_ID, in_scope: inScope,
      stage_id: d.stage != null ? String(d.stage) : null,
      direct_or_indirect: di, lead_type: leadType, demo_organised: demoOrg,
      post_event_gift_sent: postGift, post_event_vids_sold: postVids,
      debrief_is_organized: debriefOrg, debrief_fathom_link: debriefFathom,
      base_synced_at: now(), updated_at: now(),
    };
  });

  const CHUNK = 100;
  for (let i = 0; i < records.length; i += CHUNK) {
    const slice = records.slice(i, i + CHUNK);
    const { error } = await db.from("sales_liv_deals").upsert(slice, { onConflict: "deal_id" });
    if (error) s.errors.push(`backfill upsert @${i}: ${error.message}`); else s.upserted += slice.length;
  }
  s.duration_ms = Date.now() - started;
  console.log("sales-deals-sync backfill summary:", JSON.stringify(s));
  return s;
}

Deno.serve(async (req: Request) => {
  const params = new URL(req.url).searchParams;
  const sync = params.get("sync") === "1" || params.get("sync") === "true";
  const backfill = params.get("backfill") === "1" || params.get("backfill") === "true";

  if (backfill) {
    const from = params.get("from") || "2021-01-01";
    if (sync) { const summary = await runBackfill(from); return json({ mode: "backfill-sync", ...summary }); }
    const work = runBackfill(from).catch((e) => console.error("backfill failed:", e instanceof Error ? e.message : String(e)));
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
    return json({ mode: "backfill-async", status: "accepted", from }, 202);
  }

  const limitParam = params.get("limit");
  let limit = limitParam ? parseInt(limitParam, 10) : DEFAULT_LIMIT;
  if (!Number.isFinite(limit) || limit <= 0) limit = DEFAULT_LIMIT;
  if (sync) { const summary = await run(limit); return json({ mode: "sync", ...summary }); }
  const work = run(limit).catch((e) => console.error("run failed:", e instanceof Error ? e.message : String(e)));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  return json({ mode: "async", status: "accepted", limit }, 202);
});
