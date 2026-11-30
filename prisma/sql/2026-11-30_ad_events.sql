-- Annonsdiagnostik 2026-11-30: utfall av annonsladdning/visning och samtyckesläge
-- från appens klient (lib/adDiag.ts → POST /api/ads/event). Syftet är att skilja
-- "no fill" från "ogiltig förfrågan"/"samtycke saknas" när AdMobs fill rate är låg.
-- Additiv och idempotent. RÅ SQL med flit, ingen Prisma-modell (samma skäl som
-- group_presets). Samma DDL körs av ensureAdEventsSchema() i lib/adEventsDb.ts vid
-- första anropet, så deployen är ofarlig i vilken ordning som helst — den här
-- filen är för den som vill köra den för hand i förväg.
--
-- Kaskadraderas från users (kontoradering behöver inget extra). Rader äldre än
-- 90 dagar städas av /api/cron/cleanup.

CREATE TABLE IF NOT EXISTS ad_events (
  id              bigserial PRIMARY KEY,
  user_id         text REFERENCES users(id) ON DELETE CASCADE,
  event           text NOT NULL,          -- load_ok | load_fail | show_ok | show_fail | consent
  format          text,                   -- interstitial | rewarded
  platform        text,                   -- ios | android
  npa             boolean,                -- icke-personaliserad förfrågan
  code            text,                   -- felkod (load_fail/show_fail)
  message         text,                   -- felmeddelande, max ~200 tecken
  consent_status  text,                   -- UMP: NOT_REQUIRED | OBTAINED | REQUIRED | UNKNOWN | ERROR
  form_available  boolean,                -- isConsentFormAvailable
  form_shown      boolean,                -- visades formuläret vid den här starten
  can_request_ads boolean,                -- UMP canRequestAds
  privacy_options text,                   -- privacyOptionsRequirementStatus
  att_status      text,                   -- authorized | denied | notDetermined | restricted | error
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ad_events_created ON ad_events (created_at);
CREATE INDEX IF NOT EXISTS idx_ad_events_event_created ON ad_events (event, created_at);
