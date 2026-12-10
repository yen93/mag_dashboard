// Marketing — Content & Social manual/login-gated metrics.
//
// Plain SELECT of public.content_social_metrics — a small key/value store for figures
// that can't be scraped anonymously (LinkedIn newsletter subscriber count, article
// views). Each is set manually (read off the LinkedIn UI) or by a cookie-authenticated
// Apify sync; both upsert the same metric_key. Backs the side cards on content_social.html.

import { q, supabaseConfigured } from '../providers/supabase.js';

const SRC =
  'Live (Supabase): content_social_metrics — login-gated content figures (e.g. LinkedIn ' +
  'newsletter subscribers) set manually or by a cookie-authenticated Apify actor.';

export async function getContentMetrics() {
  if (!supabaseConfigured()) {
    return { data: {}, meta: { status: 'pending', source: SRC, note: 'Supabase not configured.' } };
  }
  const rows = await q(
    `SELECT metric_key, label, value::float8 AS value, unit, source,
            to_char(as_of, 'YYYY-MM-DD') AS as_of
     FROM public.content_social_metrics`
  );
  const data = {};
  for (const r of rows) {
    data[r.metric_key] = {
      label: r.label,
      value: r.value == null ? null : Number(r.value),
      unit: r.unit,
      source: r.source,
      asOf: r.as_of,
    };
  }

  // Dated history per metric_key (append-only), so callers can show a period-over-period
  // delta. Guarded: if the history table isn't created yet, just return an empty map.
  const history = {};
  try {
    const hrows = await q(
      `SELECT metric_key, to_char(as_of, 'YYYY-MM-DD') AS as_of, value::float8 AS value
         FROM public.content_social_metrics_history
        WHERE value IS NOT NULL
        ORDER BY metric_key, as_of ASC`
    );
    for (const r of hrows) {
      (history[r.metric_key] = history[r.metric_key] || []).push({ asOf: r.as_of, value: Number(r.value) });
    }
  } catch (err) {
    if (!err || err.code !== '42P01') throw err; // 42P01 = table not created yet → empty history
  }

  return { data, history, meta: { status: 'live', source: SRC, note: `${rows.length} metrics` } };
}
