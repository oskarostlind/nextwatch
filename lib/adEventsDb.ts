// lib/adEventsDb.ts — serversidan av annonsdiagnostiken (tabellen ad_events).
//
// RÅ SQL, ingen Prisma-modell: ägaren applicerar schemat för hand och en
// Prisma-modell som pekar på en saknad tabell fäller inte bara sina egna frågor.
// ensureAdEventsSchema() skapar tabellen idempotent vid första anropet
// (samma mönster som lib/groupPresets.ts); DDL:en motsvarar
// prisma/sql/2026-11-30_ad_events.sql. Inget här kastar — diagnostik får aldrig
// störa något annat. All indata går som parametrar.

import prisma from "@/lib/prisma";

export const AD_EVENT_NAMES = ["load_ok", "load_fail", "show_ok", "show_fail", "consent"] as const;
export type AdEventName = (typeof AD_EVENT_NAMES)[number];

export type AdEventInput = {
  event: AdEventName;
  format?: string | null;
  platform?: string | null;
  npa?: boolean | null;
  code?: string | null;
  message?: string | null;
  consentStatus?: string | null;
  formAvailable?: boolean | null;
  formShown?: boolean | null;
  canRequestAds?: boolean | null;
  privacyOptions?: string | null;
  attStatus?: string | null;
};

const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS ad_events (
    id              bigserial PRIMARY KEY,
    user_id         text REFERENCES users(id) ON DELETE CASCADE,
    event           text NOT NULL,
    format          text,
    platform        text,
    npa             boolean,
    code            text,
    message         text,
    consent_status  text,
    form_available  boolean,
    form_shown      boolean,
    can_request_ads boolean,
    privacy_options text,
    att_status      text,
    created_at      timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_ad_events_created ON ad_events (created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_ad_events_event_created ON ad_events (event, created_at)`,
];

const RETRY_AFTER_MS = 60_000;
let schemaPromise: Promise<boolean> | null = null;
let failedAt = 0;
let warned = false;

async function runDdl(): Promise<boolean> {
  try {
    // En sats per anrop: Prisma kör parametriserade frågor som prepared statements.
    for (const stmt of DDL_STATEMENTS) await prisma.$executeRawUnsafe(stmt);
    return true;
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn(
        "[adEvents] kunde inte säkra schemat — kör prisma/sql/2026-11-30_ad_events.sql. Annonsdiagnostiken är avstängd tills dess.",
        e instanceof Error ? e.message : e,
      );
    }
    return false;
  }
}

/** Säkrar tabellen (idempotent, memoiserad per instans, omförsök först efter en minut). Kastar aldrig. */
export function ensureAdEventsSchema(): Promise<boolean> {
  if (schemaPromise) return schemaPromise;
  if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(false);
  const p = runDdl().then((ok) => {
    if (!ok) {
      schemaPromise = null;
      failedAt = Date.now();
    } else {
      failedAt = 0;
    }
    return ok;
  });
  schemaPromise = p;
  return p;
}

/**
 * Skriver en rad. En okänd användare (anonym cookie utan users-rad) loggas inte —
 * INSERT … SELECT … WHERE EXISTS ger då 0 rader i stället för ett FK-fel, och
 * kontoradering kaskaderar. Kastar aldrig; true = rad skriven.
 */
export async function insertAdEvent(uid: string, e: AdEventInput): Promise<boolean> {
  try {
    if (!(await ensureAdEventsSchema())) return false;
    const n = await prisma.$executeRaw`
      INSERT INTO ad_events
        (user_id, event, format, platform, npa, code, message,
         consent_status, form_available, form_shown, can_request_ads, privacy_options, att_status)
      SELECT u.id, ${e.event}, ${e.format ?? null}, ${e.platform ?? null}, ${e.npa ?? null},
             ${e.code ?? null}, ${e.message ?? null},
             ${e.consentStatus ?? null}, ${e.formAvailable ?? null}, ${e.formShown ?? null},
             ${e.canRequestAds ?? null}, ${e.privacyOptions ?? null}, ${e.attStatus ?? null}
      FROM users u WHERE u.id = ${uid}
    `;
    return n > 0;
  } catch {
    return false;
  }
}

/** Städar rader äldre än `days` dagar (anropas av /api/cron/cleanup). Kastar aldrig. */
export async function pruneAdEvents(days = 90): Promise<number> {
  try {
    if (!(await ensureAdEventsSchema())) return 0;
    return await prisma.$executeRaw`DELETE FROM ad_events WHERE created_at < now() - make_interval(days => ${days}::int)`;
  } catch {
    return 0;
  }
}

/* ---------- Aggregat för /admin ---------- */

export type AdEventCount = { event: string; platform: string; format: string; n: number; devices: number };
export type AdEventError = { event: string; platform: string; format: string; code: string; message: string; n: number };
export type AdEventDist = { platform: string; value: string; n: number };

export type AdEventStats = {
  days: number;
  /** false = tabellen finns inte (och gick inte att skapa). */
  available: boolean;
  counts: AdEventCount[];
  topErrors: AdEventError[];
  consentStatus: AdEventDist[];
  canRequestAds: AdEventDist[];
  privacyOptions: AdEventDist[];
  attStatus: AdEventDist[];
  /** Antal consent-händelser per plattform i fönstret. */
  consentEvents: { platform: string; n: number }[];
};

const empty = (days: number, available: boolean): AdEventStats => ({
  days,
  available,
  counts: [],
  topErrors: [],
  consentStatus: [],
  canRequestAds: [],
  privacyOptions: [],
  attStatus: [],
  consentEvents: [],
});

/** Aggregat över de senaste `days` dagarna. Alla frågor är begränsade (LIMIT) och tidsavgränsade. Kastar aldrig. */
export async function getAdEventStats(days: 7 | 30): Promise<AdEventStats> {
  try {
    if (!(await ensureAdEventsSchema())) return empty(days, false);
    const since = new Date(Date.now() - days * 86_400_000);

    const [counts, topErrors, consentStatus, canRequestAds, privacyOptions, attStatus, consentEvents] = await Promise.all([
      prisma.$queryRaw<{ event: string; platform: string; format: string; n: bigint; devices: bigint }[]>`
        SELECT event, COALESCE(platform, '?') AS platform, COALESCE(format, '-') AS format,
               COUNT(*)::bigint AS n, COUNT(DISTINCT user_id)::bigint AS devices
        FROM ad_events WHERE created_at >= ${since}
        GROUP BY 1, 2, 3 ORDER BY n DESC LIMIT 60`,
      prisma.$queryRaw<{ event: string; platform: string; format: string; code: string; message: string; n: bigint }[]>`
        SELECT event, COALESCE(platform, '?') AS platform, COALESCE(format, '-') AS format,
               COALESCE(code, '') AS code, COALESCE(message, '') AS message, COUNT(*)::bigint AS n
        FROM ad_events
        WHERE created_at >= ${since} AND event IN ('load_fail', 'show_fail')
        GROUP BY 1, 2, 3, 4, 5 ORDER BY n DESC LIMIT 12`,
      distribution("consent_status", since),
      distribution("can_request_ads", since),
      distribution("privacy_options", since),
      distribution("att_status", since),
      prisma.$queryRaw<{ platform: string; n: bigint }[]>`
        SELECT COALESCE(platform, '?') AS platform, COUNT(*)::bigint AS n
        FROM ad_events WHERE created_at >= ${since} AND event = 'consent'
        GROUP BY 1 ORDER BY n DESC LIMIT 4`,
    ]);

    return {
      days,
      available: true,
      counts: counts.map((r) => ({ ...r, n: Number(r.n), devices: Number(r.devices) })),
      topErrors: topErrors.map((r) => ({ ...r, n: Number(r.n) })),
      consentStatus,
      canRequestAds,
      privacyOptions,
      attStatus,
      consentEvents: consentEvents.map((r) => ({ platform: r.platform, n: Number(r.n) })),
    };
  } catch (e) {
    console.warn("[adEvents] stats failed:", e instanceof Error ? e.message : e);
    return empty(days, false);
  }
}

// Kolumnnamnet kommer ur en sluten lista (aldrig användardata) — därför får det
// gå in i SQL-strängen; själva datumet är en parameter.
const DIST_COLUMNS = ["consent_status", "can_request_ads", "privacy_options", "att_status"] as const;

async function distribution(column: (typeof DIST_COLUMNS)[number], since: Date): Promise<AdEventDist[]> {
  if (!DIST_COLUMNS.includes(column)) return [];
  const rows = await prisma.$queryRawUnsafe<{ platform: string; value: string; n: bigint }[]>(
    `SELECT COALESCE(platform, '?') AS platform, COALESCE(${column}::text, 'saknas') AS value, COUNT(*)::bigint AS n
     FROM ad_events WHERE created_at >= $1 AND event = 'consent'
     GROUP BY 1, 2 ORDER BY n DESC LIMIT 20`,
    since,
  );
  return rows.map((r) => ({ ...r, n: Number(r.n) }));
}
