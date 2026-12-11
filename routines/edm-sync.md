# edm-sync — daily EDM (ActiveCampaign) snapshot

Populates `public.edm_report_metrics`, the snapshot cache behind the Marketing
**EDM** page (`/api/marketing/edm` → `server/metrics/edm-report.js`). Same model
as `email-partners-sync`: a scheduled job writes a Supabase cache; the dashboard
only ever `SELECT`s the latest row.

- **Where it runs:** a Claude Code scheduled routine (cloud agent) with the
  **ActiveCampaign MCP** + **Supabase MCP** — *not* a Supabase edge function (the
  contact/campaign figures come from the AC MCP, which only Claude can call).
- **Schedule:** daily, **06:00 Asia/Manila** (`0 22 * * *` UTC).
- **Supabase project:** `aivitcomiywiysrfwqxt` (MAGTestProject). Writes via the
  Supabase MCP `execute_sql` (service role).
- **APPEND-ONLY:** each run **INSERTs ONE row**. Never UPDATE, DELETE or TRUNCATE —
  the server reads the most recent `captured_at`.

## What feeds each piece (ActiveCampaign MCP)
| Field(s) | Source |
|---|---|
| `total_contacts` | `list_contacts { limit:1, status:-1 }` → `meta.total` (ANY status) |
| `active_contacts` | `list_contacts { limit:1, status:1 }` → `meta.total` (ACTIVE) |
| `nonactive_contacts` | `total_contacts − active_contacts` |
| `top_lists` (List health) | `list_lists { limit:100 }` → **EVERY list** (the account has ~23), sorted by **`non_deleted_subscribers` (total) DESC**, each as `{name, active, total, engaged, quiet, dormant, notTagged}` where `active`=`active_subscribers`, `total`=`non_deleted_subscribers`, and the four bands are the per-list engagement split (see **Step 1c**) that sum to `active`. **Store all lists** (the List-health dropdown is a multi-select over all of them). Band-count the **largest lists first** (aim for the top ~8–10 by `active`); **omit the four band keys** (leave them out) for a list you couldn't band-count this run — the page shows it in the dropdown and renders a subscribed-vs-total fallback bar for it. (The column name stays `top_lists` for backward compatibility; it is no longer top-5 only.) |
| `segmentation` | `list_tags { limit:100 }` + `{ limit:100, offset:100 }`; pick the three engagement tags by exact name (below) and read each `subscriber_count` → `[{key,label,count,tag,desc}]`. These are **account-wide** band totals (also the All-lists bar on List health). |
| `camp_*` summary | all-time `run_campaign_performance_report` → `summaryData` (see Step 1a) |
| `campaigns` | **the FULL last-12-month set** — every campaign from the `12m` windowed report `data[]` (see Step 1b), one object per campaign (see shape), **persisted in full with NO top-N trim**. This column feeds the rolling-12-month **EDM engagement trend** chart, which buckets each campaign by its `lastSent` month, so a missing campaign = a blank month. It is NOT the all-time list. |

> `list_contacts` is capped at **one call per turn** by the MCP — run the two
> status counts across two turns. Statuses: ANY=-1, UNCONFIRMED=0, ACTIVE=1,
> UNSUBSCRIBED=2, BOUNCED=3. **`top_tags` is unused** (leave it `'[]'`).

> **`list_tags` GOTCHA (seen 2026-11-25):** the MCP ignores `limit`/`offset`/filters
> and always returns the FIRST 20 of ~192 tags, so the three engagement tags can't
> be found by paging. **Fallback (do this instead of skipping the run):** try
> `list_tags` once; if none of the three names appear, **carry forward the previous
> snapshot's `segmentation`** with
> `select segmentation from public.edm_report_metrics order by captured_at desc limit 1`
> and reuse it verbatim (counts are slightly stale, which beats no snapshot). Never
> invent counts. Once a tag id is known, `get_tag { id }` returns its
> `subscriber_count` directly - record the ids here when found.

### Engagement segmentation tags (fixed)
Build `segmentation` as exactly these three, in order, reading each tag's
`subscriber_count` (0 is valid):
```
{ "key":"active",  "label":"Engaged", "tag":"[MARKETING] engagement: active",
  "desc":"Opened something in the last 90 days" }
{ "key":"quiet",   "label":"Quiet",   "tag":"[MARKETING] engagement: quiet 90d",
  "desc":"No open 90-180 days (re-engagement flow audience)" }
{ "key":"dormant", "label":"Dormant", "tag":"[MARKETING] engagement: dormant 180d",
  "desc":"No open 180+ days (reduced cadence)" }
```

### Step 1c — per-list engagement bands (List health 4-way)
Store **every** list in `top_lists` (name/active/total), then for the **largest lists
by `active` (aim for the top ~8–10)**, split its **subscribed** contacts (status ACTIVE)
into the three engagement bands plus "not tagged". Store the split on that list's
object in `top_lists` as `engaged` / `quiet` / `dormant` / `notTagged`. Lists you don't
band-count still go in `top_lists` (so they appear in the dropdown) — just omit the four
band keys; the page renders them as a subscribed-vs-total fallback bar.

Per list `L` (id `listid_L`) and each engagement tag `T` (id `tagid_T`), count the
intersection with `list_contacts` filtered by **both** list and tag, ACTIVE only:
```
list_contacts { listid: <listid_L>, tagid: <tagid_T>, status: 1, limit: 1 } → meta.total
```
Then:
- `engaged`   = count for tag `[MARKETING] engagement: active`
- `quiet`     = count for tag `[MARKETING] engagement: quiet 90d`
- `dormant`   = count for tag `[MARKETING] engagement: dormant 180d`
- `notTagged` = `active` (the list's `active_subscribers`) − engaged − quiet − dormant (floor at 0)

> **Call budget:** 3 `list_contacts` calls per band-counted list, and `list_contacts`
> is capped at **one call per turn**, so band-counting is the expensive part. Band-count
> the **largest lists first** (top ~8–10 by `active` ≈ 24–30 calls, one per turn) and
> simply omit the four band keys for any smaller list you didn't reach — the page still
> lists it in the dropdown and renders a subscribed-vs-total fallback bar, so a partial
> run always ships. (The ~13 smallest lists have <40 active each, so their bands barely
> move the picture — prioritise the big lists.)

> **Finding the tag ids (once):** the `list_tags` MCP gotcha (below) means you may
> not see the three engagement tags in the first 20. Resolve each id **once** and
> record it here, then reuse it every run via `get_tag { id }` (which also gives the
> account-wide `subscriber_count` for `segmentation`, fixing stale quiet/dormant):
> **`active` (Engaged) tag id = `178`, `quiet 90d` = `179`, `dormant 180d` = `180`**
> (resolved 2026-12-10; `list_tags { filters[search]:{contains:"engagement"} }` returns
> exactly these three, so the "first-20" gotcha doesn't bite when you search by name).
> `list_lists` already returns each list's `id` for `listid`. Largest list ids as of
> 2026-12-11 (band-count these first): POST KEYNOTE=`6`, C-Suite/Senior Leaders=`10`,
> CORPORATE (PRIMARY)=`14`, MARKETING GENERAL=`1`, PREVIOUS MAG PARTICIPANT=`8`,
> NEW MAG PREVIOUS PARTICIPANT=`46`, WEBSITE DEMO ENQUIRY=`9`, SALES OUTBOUND LEADS=`29`,
> SPEAKERS BUREAUS=`3`, EXECUTIVE X - SIGNED UP=`19` (re-derive each run — they can change).

## Step 1 — campaign report (ActiveCampaign MCP)

### 1a — all-time report (backward-compatible, feeds the camp_* columns)
ONE call, **all-time** (no date params — `summaryData` then covers every sent
campaign):

```
run_campaign_performance_report({
  module: "campaigns",
  explore: "all_campaigns_performance",
  columns: ["campaign_id","campaign_name","campaign_type","last_sent_date",
            "total_sends","unique_total_opens","open_rate",
            "unique_subscriber_clicks","click_rate","click_to_open_rate",
            "total_bounces","bounce_rate","total_unsubscribes","unsubscribe_rate"],
  sorts: [{ column: "total_sends", order: "DESC" }],
  limit: 400
})
```

From `summaryData` (feeds the `camp_*` columns only): `number_of_campaigns`→`camp_count`,
`total_sends`, `open_rate`, `click_rate`, `click_to_open_rate`, `bounce_rate`,
`unsubscribe_rate`, `total_unique_opens`, `total_unique_clicks`, `total_bounces`,
`total_unsubscribes`.

The all-time `data[]` feeds **only** the `campaign_windows.all` key (keep its top 50 by
sends — see Step 1b). It does **NOT** feed the legacy `campaigns` column: that column is
now the full last-12-month set from the `12m` window (Step 1b).

**Campaign object shape** (used for every `data[]` → stored campaign; keep these keys
exactly — the page reads them): `{ id, name, type, lastSent, sends, uOpens, openRate,
uClicks, clickRate, cto, bounces, bounceRate, unsubs, unsubRate }` (`lastSent` =
`last_sent_date` truncated to `YYYY-MM-DD`; `uOpens`=unique_total_opens,
`uClicks`=unique_subscriber_clicks, `cto`=click_to_open_rate; the rest map by name).
When a windowed call drops the rate columns to save payload (Step 1b), derive them:
`openRate = uOpens/sends·100`, `clickRate = uClicks/sends·100`, `cto = uClicks/uOpens·100`,
`bounceRate = bounces/sends·100`, `unsubRate = unsubs/sends·100` (round to 2 dp; null when
the denominator is 0).

### 1b — per-window reports (feeds campaign_windows JSONB)
Run `run_campaign_performance_report` **once per window** with `params` to get
AC's own date-scoped `summaryData` and `data[]` for each. Use the same `columns`,
`sorts`, `limit: 400` as above, but add:

```
params: {
  view_distinct_campaigns_event_date_start: "<YYYY-MM-DD>",
  view_distinct_campaigns_event_date_end:   "<YYYY-MM-DD>"
}
```

Windows to compute (all dates use the routine run date as "today"):

| Key   | Start date          | End date              |
|-------|--------------------|-----------------------|
| `all` | *(skip — use 1a)*  | *(skip — use 1a)*     |
| `fy22`| `2021-07-01`       | `2022-06-30`          |
| `fy23`| `2022-07-01`       | `2023-06-30`          |
| `fy24`| `2023-07-01`       | `2024-06-30`          |
| `fy25`| `2024-07-01`       | `2025-06-30`          |
| `fy26`| `2025-07-01`       | `2026-06-30`          |
| `fy27`| `2026-07-01`       | today                 |
| `qtd` | first day of the current calendar quarter (e.g. 2026-10-01) | today |
| `30d` | today − 30 days    | today                 |
| `90d` | today − 90 days    | today                 |
| `12m` | today − 365 days   | today                 | ← **persist ALL campaigns** (no trim) |

For each window, from the response extract:
- `summaryData` → `summary` object with these keys: `{ count, totalSends,
  openRate, clickRate, clickToOpenRate, bounceRate, unsubscribeRate,
  totalUniqueOpens, totalUniqueClicks, totalBounces, totalUnsubscribes }`
  (map `number_of_campaigns` → `count`, the rest by name).
- `data[]` → `campaigns` array, same shape as step 1a.
- Store each as `{ summary, campaigns, from: "<start>", to: "<end>" }`.

**The `12m` window is special — persist EVERY campaign it returns (no top-N trim).** Use
`limit: 200` on the `12m` call (an account sends ~100/year, so this captures them all). Then
**copy the full `12m` `campaigns` array into the legacy `campaigns` column** (the same rows,
not a trimmed subset). That column is what the rolling-12-month EDM engagement trend chart
reads, so every month in the last year must be represented — a dropped campaign shows up as a
blank month on the chart. All OTHER windows (`fy22`–`fy26`, `qtd`, `30d`, `90d`, `all`) stay
trimmed to the top 50 by sends.

Build a JSON object keyed by window name. Also insert the `all` key using the
all-time `summaryData`/`data[]` from step 1a:
```json
{
  "all":  { "summary": {…}, "campaigns": [{…}], "from": null, "to": null },
  "fy22": { "summary": {…}, "campaigns": [{…}], "from": "2021-07-01", "to": "2022-06-30" },
  ...
  "30d":  { "summary": {…}, "campaigns": [{…}], "from": "2026-10-26", "to": "2026-11-25" }
}
```

> **Payload size (MANDATORY - a full run failed on this 2026-11-25):** inline
> reports of 300+ campaigns can't be retyped into one SQL string. Keep the JSON small
> with only these columns on every WINDOWED call:
> `campaign_id, campaign_name, campaign_type, last_sent_date, total_sends,
> unique_total_opens, unique_subscriber_clicks, total_bounces, total_unsubscribes`
> (derive the five rates per the Step 1a formulas, or drop them). `summaryData` is
> always account-level for the whole window, so the KPIs stay exact even when a
> `campaigns[]` array is trimmed. Then:
> - **`12m` window + the legacy `campaigns` column — keep EVERY campaign (no trim).**
>   ~100 rows of the 9 minimal columns is a few KB of compact JSON, well within one
>   INSERT. This is the one array that must stay complete (the engagement-trend chart
>   needs an unbroken 12 months). NEVER sort-and-cap it.
> - **All other windows** (`all`, `fy22`–`fy26`, `qtd`, `30d`, `90d`) — keep only the
>   **top 50 by `total_sends`** (`sorts: [{column:"total_sends", order:"DESC"}]`).
>
> Build the INSERT from **compact JSON** (no whitespace). If the combined statement is
> still too large, shed payload from the historical windows FIRST (drop `campaigns[]`
> for `fy22`–`fy24`, keeping their `summary`) — **never** at the expense of the `12m`
> array or the `campaigns` column, which must stay complete.

> **Rate limit:** AC MCP allows ~5 req/s. Run at most 2–3 window calls per turn
> to stay safe. This means spreading the 9 windowed calls across 3–5 turns.

## Step 2 — insert the snapshot (Supabase MCP `execute_sql`)
ONE statement. Pass `top_lists` / `segmentation` / `campaigns` /
`campaign_windows` as JSON literals cast to `jsonb`.
**No `ON CONFLICT`, never UPDATE/DELETE.**

```sql
insert into public.edm_report_metrics (
  run_id, total_contacts, active_contacts, nonactive_contacts, top_lists, segmentation,
  camp_count, camp_total_sends, camp_open_rate, camp_click_rate, camp_click_to_open_rate,
  camp_bounce_rate, camp_unsubscribe_rate, camp_total_unique_opens, camp_total_unique_clicks,
  camp_total_bounces, camp_total_unsubscribes, campaigns, campaign_windows, note
) values (
  gen_random_uuid(), <TOTAL>, <ACTIVE>, <NONACTIVE>,
  '<TOP_LISTS_JSON>'::jsonb, '<SEGMENTATION_JSON>'::jsonb,
  <CAMP_COUNT>, <TOTAL_SENDS>, <OPEN_RATE>, <CLICK_RATE>, <CTO_RATE>,
  <BOUNCE_RATE>, <UNSUB_RATE>, <UNIQUE_OPENS>, <UNIQUE_CLICKS>,
  <TOTAL_BOUNCES>, <TOTAL_UNSUBS>, '<CAMPAIGNS_JSON>'::jsonb,
  '<CAMPAIGN_WINDOWS_JSON>'::jsonb, 'daily edm-sync'
);
```

## Verify
```sql
select total_contacts, active_contacts, nonactive_contacts,
       jsonb_array_length(top_lists)    as n_lists,
       jsonb_array_length(segmentation) as n_seg,
       camp_count, camp_total_sends, camp_open_rate,
       jsonb_array_length(campaigns)    as n_campaigns,
       jsonb_object_keys(campaign_windows) as window_keys,
       captured_at
from public.edm_report_metrics
order by captured_at desc limit 1;
```

Also verify a specific window matches AC:
```sql
select campaign_windows->'fy27'->'summary' as fy27_summary,
       jsonb_array_length(campaign_windows->'fy27'->'campaigns') as fy27_n
from public.edm_report_metrics
order by captured_at desc limit 1;
```

**Completeness check (the whole point of the full-12m change) — these three must agree.**
`n_campaigns` and `twelve_m_rows` must each equal the `12m` summary `count` (every last-12-month
campaign persisted, nothing trimmed). If `campaigns` is short, the engagement-trend chart will
have blank months:
```sql
select jsonb_array_length(campaigns)                              as n_campaigns,
       (campaign_windows->'12m'->'summary'->>'count')::int        as twelve_m_count,
       jsonb_array_length(campaign_windows->'12m'->'campaigns')   as twelve_m_rows
from public.edm_report_metrics
order by captured_at desc limit 1;
-- expect: n_campaigns = twelve_m_count = twelve_m_rows
```

## Notes & gotchas
- **Schedule is DAILY** (`0 22 * * *` UTC = 06:00 Manila every day) so rolling
  windows (30d/90d/12m) stay fresh and campaigns sent today appear tomorrow.
- **AC MCP aggregates:** `run_campaign_performance_report` IS the sanctioned
  aggregate tool — its `summaryData` is account-level for the window. The `params`
  `view_distinct_campaigns_event_date_start` / `view_distinct_campaigns_event_date_end`
  scope both `summaryData` and `data[]` to the window (the same way the AC UI's
  "Campaigns Performance" date filter works). Do **not** sum `list_campaigns` rows
  by hand (the MCP rejects that).
- **campaign_windows is the primary data path** for the KPI cards and campaign tables
  (the page reads the matching window). The `camp_*` columns stay for backward
  compatibility. **The `campaigns` JSONB column is NOT all-time** — since 2026-12-11 it
  holds the full last-12-month set (= `campaign_windows.12m.campaigns`), because the
  rolling EDM engagement-trend chart reads that column directly and needs an unbroken 12
  months. Do not revert it to a top-50 all-time list.
- **List health** stores **all** lists (dropdown is a multi-select over every list) with
  each list's **total** (`non_deleted_subscribers`), which `list_lists` can't sort by —
  fetch all (~23) and sort client-side by total DESC. Band-count the largest ~8–10 by
  `active`; the rest ship without bands (fallback bar) and get band-counted on later runs.
- **Segmentation tags may read 0** (quiet/dormant) when the AC engagement
  automation hasn't tagged anyone in that band — that's a real value, keep it.
- **Open rate is inflated** by Apple Mail privacy — stored as reported; the page
  notes the caveat, clicks are the reliable signal.
- Frontend/server for this page ship with the dashboard — a *data* refresh here
  needs **no redeploy** (the server only SELECTs the cache).
```
