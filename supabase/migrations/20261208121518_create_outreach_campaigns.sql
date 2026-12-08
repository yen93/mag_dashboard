-- Partner-outreach campaign calendar mirrored from the Monday.com boards
--   Speakers Bureau (18419101508, partner=bureau) + The Tailor (18418138814, partner=tailor).
-- Upsert-only on item_id (never truncate / drop-reload), filled weekly by the
-- outreach-campaigns-sync routine (routines/outreach-campaigns-sync.md; Monday MCP).
-- Backs the campaigns tables + chart month tooltips on public/email_partners.html
-- (/api/marketing/outreach-campaigns -> server/metrics/outreach-campaigns.js).
create table if not exists public.outreach_campaigns (
  item_id        text primary key,
  board_id       text not null,
  partner        text not null check (partner in ('tailor','bureau')),
  campaign_name  text not null,
  target_date    date,
  -- period helpers (Australian FY ends 30 Jun); the sync writes these from target_date
  month          text,              -- 'YYYY-MM'
  fy_end         int,               -- calendar year the FY ends (Jul-Jun)
  material       text,              -- Monday "Asset Type" (1-pager / Deck / Infographic / Multi-pager PDF / Video)
  content_pillar text,
  forwardable    text,
  group_title    text,              -- Monday group (e.g. 2026 / 2027)
  item_url       text,
  synced_at      timestamptz not null default now()
);

comment on table public.outreach_campaigns is
  'Partner-outreach campaign calendar mirrored from the Monday.com boards Speakers Bureau (18419101508, partner=bureau) + The Tailor (18418138814, partner=tailor). Upsert-only on item_id, filled weekly by the outreach-campaigns-sync routine. Backs the campaigns tables on public/email_partners.html.';

create index if not exists outreach_campaigns_partner_date_idx
  on public.outreach_campaigns (partner, target_date desc);

alter table public.outreach_campaigns enable row level security;
-- No policies: service-role (the dashboard's direct pg owner connection) bypasses RLS,
-- consistent with the other dashboard cache tables (email_partner_metrics, ac_indirect_deals).

-- ---- Build-time seed (snapshot of both boards on 2026-12-08) ---------------
-- Upsert-only; the weekly outreach-campaigns-sync routine keeps it current.
with src(item_id, board_id, partner, campaign_name, target_date, material, content_pillar, group_title) as (
  values
  -- Speaker Bureaus (board 18419101508)
  ('11532800147','18419101508','bureau','Design Infogrphic - Leadership Capabilities','2026-07-21'::date,'Deck',null,'2026'),
  ('12697027574','18419101508','bureau','Mini Campaign Material: Cas'' Leadership Workshop','2026-08-19','Deck',null,'2026'),
  ('12697160353','18419101508','bureau','SEP · Virtual & hybrid delivery - the three tiers, priced','2026-09-29','1-pager','Evergreen','2026'),
  ('12992303094','18419101508','bureau','OCT · James''s 2027 calendar - what''s open and how dates lock','2026-10-29','1-pager','Event','2026'),
  ('13485659687','18419101508','bureau','Education Sector Campaign (see campaign board)','2026-11-06','1-pager','Evergreen','2026'),
  ('13485645560','18419101508','bureau','Eight things to settle before you book a speaker','2026-11-06','1-pager','Evergreen','2026'),
  ('13613414738','18419101508','bureau','Nov - James'' AI Twin','2026-11-25','Video / still','Evergreen','2026'),
  ('13613414897','18419101508','bureau','Dec - Christmas message for Speaker Bureaus','2026-11-24','Deck',null,'2026'),
  ('13485672367','18419101508','bureau','JAN · Uncharted Ice - the session nobody expects','2027-01-11','1-pager','Evergreen','2027'),
  ('13486158945','18419101508','bureau','FEB · The hardest slot in the programme','2027-02-01','1-pager','Evergreen','2027'),
  ('13486158946','18419101508','bureau','MAR · Built for school leaders - education and associations','2027-03-01','1-pager','Evergreen','2027'),
  ('13486116953','18419101508','bureau','NOV · Why clients book James Castrission','2026-11-16','1-pager','Client Feedback','2027'),
  ('13486116954','18419101508','bureau','DEC · What you can book him for in 2027','2026-12-07','1-pager','Evergreen','2027'),
  -- The Tailor (board 18418138814)
  ('11532667510','18418138814','tailor','Design infographic - Matching the right client to the right experience','2026-07-06','Deck',null,'2026'),
  ('11532624615','18418138814','tailor','Design PDF - What makes a blue mountains experience exceptional','2026-07-21','Deck',null,'2026'),
  ('11532667268','18418138814','tailor','Design 1-pager - Safety, Comfort, and Adventure','2026-08-27','Deck','Industry Authority','2026'),
  ('12697146011','18418138814','tailor','Mini Campaign Material: How Cas'' Workshops Are Different',null,'Deck',null,'2026'),
  ('12697146010','18418138814','tailor','Mini Campaign Material: Virtual Tiers',null,'Deck',null,'2026'),
  ('12416248463','18418138814','tailor','SEP · Spring season opener - the three Explorer tiers','2026-09-29','Infographic','Industry Authority','2026'),
  ('12416616891','18418138814','tailor','OCT · Canyon season - a Curious Explorer day, start to finish','2026-10-30','Multi-pager PDF','Client Proof & Outcomes','2026'),
  ('13613400160','18418138814','tailor','NOV - AI Twin Introduction','2026-11-30','Deck',null,'2026'),
  ('13613447068','18418138814','tailor','DEC -',null,'Deck',null,'2026'),
  ('12416246794','18418138814','tailor','PARKED · Winter luxury escapes - reuse Jun 2027',null,'Deck','Industry Authority','2027'),
  ('13486158942','18418138814','tailor','JAN · The coolest place in NSW - canyon days in the heat','2027-01-11','1-pager','Offer & Booking Content','2027'),
  ('13486158943','18418138814','tailor','FEB · Autumn is the best season','2027-02-01','1-pager','Offer & Booking Content','2027'),
  ('13486158944','18418138814','tailor','MAR · One day, three abilities - the Easter family group','2027-03-01','1-pager','Offer & Booking Content','2027')
)
insert into public.outreach_campaigns
  (item_id, board_id, partner, campaign_name, target_date, month, fy_end, material, content_pillar, group_title, item_url, synced_at)
select
  s.item_id, s.board_id, s.partner, s.campaign_name, s.target_date,
  to_char(s.target_date, 'YYYY-MM'),
  case when s.target_date is null then null
       else extract(year from s.target_date)::int + case when extract(month from s.target_date) >= 7 then 1 else 0 end end,
  s.material, s.content_pillar, s.group_title,
  'https://myadventuregroup-team.monday.com/boards/' || s.board_id || '/pulses/' || s.item_id,
  now()
from src s
on conflict (item_id) do update set
  board_id = excluded.board_id,
  partner = excluded.partner,
  campaign_name = excluded.campaign_name,
  target_date = excluded.target_date,
  month = excluded.month,
  fy_end = excluded.fy_end,
  material = excluded.material,
  content_pillar = excluded.content_pillar,
  group_title = excluded.group_title,
  item_url = excluded.item_url,
  synced_at = now();
