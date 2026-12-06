-- Schedule the jaycel-deals-sync edge function. Runs Mon-Fri 05:30 AM Philippine
-- Time (21:30 UTC, cron '30 21 * * 0-4' where UTC DOW 0-4 = Sun-Thu) — 30 minutes
-- AFTER activecampaign-deals-sync (05:00 PH / 21:00 UTC, ~40s) so the AC mirror is
-- fully refreshed before this sync reads deal base columns from it.
--
-- Called with ?sync=1 and a 120s pg_net timeout so both pipeline passes
-- (trojan_horse_deals + exec_x_master_deals) run to completion inline. Both are
-- UPSERT-ONLY on deal_id, so a partial/failed run never truncates existing rows.
-- Deployed with verify_jwt=false, so the POST carries no Authorization header.

select cron.schedule(
  'jaycel-deals-sync-weekday',
  '30 21 * * 0-4',
  $$
  select net.http_post(
    url := 'https://aivitcomiywiysrfwqxt.supabase.co/functions/v1/jaycel-deals-sync?sync=1',
    headers := jsonb_build_object('Content-Type','application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
