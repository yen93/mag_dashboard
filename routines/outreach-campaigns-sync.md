# outreach-campaigns-sync — weekly partner campaign calendar mirror

Populates `public.outreach_campaigns`, the **upsert-only** cache behind the
campaigns tables + chart month-tooltips on the Marketing **Outreach Campaign**
page (`email_partners.html` → `/api/marketing/outreach-campaigns` →
`server/metrics/outreach-campaigns.js`). Same model as `email-partners-sync`: a
scheduled cloud agent writes a Supabase cache; the dashboard only ever `SELECT`s it.

- **Where it runs:** a Claude Code scheduled routine (cloud agent) with the
  **monday.com MCP** + **Supabase MCP** — *not* a Supabase edge function (Monday
  has no token on Cloud Run; only the MCP connector can read the boards).
- **Schedule:** weekly, **Monday 06:00 Asia/Manila** (`0 6 * * 1` Manila) — same
  cadence as the other weekly syncs.
- **Supabase project:** `aivitcomiywiysrfwqxt` (MAGTestProject). Writes via the
  Supabase MCP `execute_sql` (service role).
- **UPSERT-ONLY** (data-safety rule): each run **INSERTs … ON CONFLICT (item_id)
  DO UPDATE**. Never `TRUNCATE`, drop-reload, or bulk `DELETE`. A Monday item that
  is later removed simply stops updating — we keep the last-known row.

## Source boards (Monday.com, workspace MARKETING)
| Partner | Board | `partner` value |
|---|---|---|
| Speaker Bureaus | `18419101508` ("Speakers Bureau") | `bureau` |
| The Tailor | `18418138814` ("The Tailor") | `tailor` |

One item = one monthly outreach asset. **Exclude the `PINNED / IMPORTANT` group**
(the "Content Pillars" reference item is not a campaign); keep every other group
(2026, 2027, …).

### Column map (ids differ per board)
| Cache column | Monday column | Speaker Bureau id | The Tailor id |
|---|---|---|---|
| `campaign_name` | item **Name** | `name` | `name` |
| `target_date` | **Target Date** | `date` | `date` |
| `status` | **Status** | `status5` | `status5` |
| `material` | **Asset Type** | `color_mm7018w8` | `color_mm70dfaf` |
| `content_pillar` | **Content Pillar** | `label_1` | `label_1` |
| `forwardable` | **Forwardable?** | `color_mm70z67a` | `color_mm70xaw7` |
| `group_title` | item **group.title** | — | — |

`month` = `to_char(target_date,'YYYY-MM')`, `fy_end` = AU FY end-year
(`year + (month>=7 ? 1 : 0)`); both NULL when the item has no Target Date.
`item_url` = `https://myadventuregroup-team.monday.com/boards/<board>/pulses/<item_id>`.

## Step 1 — read each board (monday.com MCP)
Use `all_api_read` with one GraphQL call (or `get_board_items_page` +
`column_values`). Pull id, name, group.title and the column ids above:

```graphql
query {
  boards(ids: [18419101508, 18418138814]) {
    id
    items_page(limit: 200) {
      items {
        id name group { title }
        column_values(ids: ["date","status5","color_mm7018w8","color_mm70dfaf","label_1",
                            "color_mm70z67a","color_mm70xaw7"]) { id text }
      }
    }
  }
}
```
Take the Target-Date `text` date part only (values can be `"2026-07-21 10:00"` →
`2026-07-21`); an empty string → NULL date. Asset-Type `text` may read `"Deck"`
as an unset default — store it verbatim regardless. **Status** = the `status5`
label `text` (e.g. `"Sent"`, `"Posted"`, `"To Do"`, `"For Approval"`,
`"Ready To Schedule"`); an empty string → NULL. Powers the Outreach Campaigns
table's **Status** column.

## Step 2 — upsert the snapshot (Supabase MCP `execute_sql`)
Build one `VALUES` tuple per kept item and run a single upsert. Derive `month` /
`fy_end` in SQL from `target_date` (see the seed in migration
`20261208xxxxxx_create_outreach_campaigns`):

```sql
insert into public.outreach_campaigns
  (item_id, board_id, partner, campaign_name, target_date, month, fy_end,
   status, material, content_pillar, forwardable, group_title, item_url, synced_at)
select item_id, board_id, partner, campaign_name, target_date,
       to_char(target_date,'YYYY-MM'),
       case when target_date is null then null
            else extract(year from target_date)::int
                 + case when extract(month from target_date) >= 7 then 1 else 0 end end,
       status, material, content_pillar, forwardable, group_title, item_url, now()
from (values
  -- ('item_id','board_id','partner','name', date|null, 'status','material','pillar','forwardable','group','url')
  ...
) as s(item_id, board_id, partner, campaign_name, target_date, status, material, content_pillar, forwardable, group_title, item_url)
on conflict (item_id) do update set
  board_id=excluded.board_id, partner=excluded.partner,
  campaign_name=excluded.campaign_name, target_date=excluded.target_date,
  month=excluded.month, fy_end=excluded.fy_end, status=excluded.status,
  material=excluded.material, content_pillar=excluded.content_pillar,
  forwardable=excluded.forwardable, group_title=excluded.group_title,
  item_url=excluded.item_url, synced_at=now();
```

## Verify
```sql
select partner, count(*) n, count(target_date) dated,
       min(target_date) earliest, max(target_date) latest, max(synced_at) last_run
from public.outreach_campaigns group by partner order by partner;
```

## Notes & gotchas
- **Upsert, never truncate** — the global data-safety rule. Deduplicate on
  `item_id`.
- The dashboard only `SELECT`s this cache, so a *data* refresh here needs **no
  redeploy** (the new route + page shipped once with the Outreach Campaign update).
- The "Content Pillars" pinned item and genuinely undated/parked items are kept out
  of any FY/period view automatically (NULL `fy_end`/`month`); undated items appear
  only under the "All years" filter.
