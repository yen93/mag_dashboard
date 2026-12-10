-- Schedule linkedin-import-reminder MONTHLY — 1st of each month 01:00 UTC (09:00 PH).
-- Emails the data owner (REMINDER_TO edge secret) a reminder to import LinkedIn Analytics,
-- with the exact date range to pick (computed from what's already imported so there's no
-- gap), step-by-step instructions, and a data-sync explainer. The function is deployed
-- --no-verify-jwt, so this pg_net call carries no Authorization header.

select cron.schedule(
  'linkedin-import-reminder-monthly',
  '0 1 1 * *',
  $$
  select net.http_post(
    url := 'https://aivitcomiywiysrfwqxt.supabase.co/functions/v1/linkedin-import-reminder?send=1',
    headers := jsonb_build_object('Content-Type','application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
