// lib/recsHealth.ts — veckovis hälsokontroll av rekommendationerna (2026-12-12).
//
// Augusti-fixen (55 % återvunna dislikes → 10 %) gick sönder utan att någon
// märkte det; i december var det 48 % igen. Den här modulen kör den riktiga
// pipelinen (computeUnifiedRecs, samma anrop som solo-leken) för de mest
// aktiva användarna en gång i veckan och sparar enkla, AI-fria mått:
//   - andel av leken som är titlar användaren redan svept nej på
//   - hur många kort av den typ användaren faktiskt visar (Film/Serier-filtret)
//   - användarens andel ja de senaste 14 dagarna (facit från verkligheten)
// Överskrids ett larmvärde får admin en push. Läses av /admin → Rekommendationer.
//
// Tabellen är rå SQL (ingen Prisma-modell), skapas idempotent här och städas
// via kaskad från users.

import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { computeUnifiedRecs } from "@/lib/unifiedRecs";
import { sendPushToUser } from "@/lib/push";

/** Larm: andel redan nej-svepta titlar i leken (snitt över körningen). */
export const RECYCLED_ALERT_SHARE = 0.25;
/** Larm: färre synliga kort än så här på första sidan för någon användare. */
export const VISIBLE_ALERT_MIN = 15;
const MAX_USERS = 15;
const MIN_SWIPES_30D = 30;

let ddl: Promise<boolean> | null = null;
export function ensureRecsHealthSchema(): Promise<boolean> {
  if (ddl) return ddl;
  ddl = (async () => {
    try {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS recs_health (
          id          bigserial PRIMARY KEY,
          run_id      text        NOT NULL,
          run_at      timestamptz NOT NULL DEFAULT now(),
          user_id     text        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          media_filter text       NOT NULL,
          deck        integer     NOT NULL,
          visible     integer     NOT NULL,
          recycled    integer     NOT NULL,
          like_rate   real,
          swipes_14d  integer     NOT NULL DEFAULT 0
        )`);
      await prisma.$executeRawUnsafe(
        `CREATE INDEX IF NOT EXISTS recs_health_run_at_idx ON recs_health (run_at DESC)`,
      );
      return true;
    } catch (err) {
      console.warn("[recsHealth] DDL misslyckades:", err);
      ddl = null;
      return false;
    }
  })();
  return ddl;
}

export type RecsHealthRow = {
  userId: string;
  mediaFilter: string;
  deck: number;
  visible: number;
  recycled: number;
  likeRate: number | null;
  swipes14d: number;
};

export type RecsHealthSummary = {
  runId: string;
  users: number;
  recycledShare: number | null;
  minVisible: number | null;
  likeRate: number | null;
  alerts: string[];
};

async function measureUser(userId: string, deadline: number): Promise<RecsHealthRow | null> {
  if (Date.now() > deadline) return null;
  const profile = await prisma.profile.findUnique({
    where: { userId },
    select: { region: true, locale: true, swipeMediaFilter: true },
  });
  if (!profile) return null;
  const res = await computeUnifiedRecs({
    uid: userId,
    region: profile.region ?? "SE",
    locale: profile.locale ?? "sv-SE",
    groupCode: null,
    forceAllMedia: true,
  });
  if (!res.ok) return null;

  const dislikes = await prisma.rating.findMany({
    where: { userId, decision: "dislike" },
    select: { tmdbId: true, mediaType: true },
  });
  const dislikeKeys = new Set(dislikes.map((d) => `${d.mediaType}_${d.tmdbId}`));
  const filter = profile.swipeMediaFilter ?? "both";
  const visibleItems = res.items.filter(
    (it) => filter !== "movie" && filter !== "tv" ? true : it.tmdbType === filter,
  );
  const recycled = res.items.filter((it) => dislikeKeys.has(`${it.tmdbType}_${it.id}`)).length;

  const [rate] = await prisma.$queryRaw<{ pos: bigint; neg: bigint }[]>`
    SELECT
      count(*) FILTER (WHERE decision = 'like' OR rating >= 7) AS pos,
      count(*) FILTER (WHERE decision = 'dislike' OR rating <= 5) AS neg
    FROM ratings
    WHERE user_id = ${userId} AND decided_at > now() - interval '14 days'
  `;
  const pos = Number(rate?.pos ?? 0);
  const neg = Number(rate?.neg ?? 0);

  return {
    userId,
    mediaFilter: filter,
    deck: res.items.length,
    visible: visibleItems.length,
    recycled,
    likeRate: pos + neg >= 10 ? pos / (pos + neg) : null,
    swipes14d: pos + neg,
  };
}

/** Kör kontrollen, sparar raderna och larmar admin. Kastar aldrig. */
export async function runRecsHealth(opts: { budgetMs?: number; notify?: boolean } = {}): Promise<
  RecsHealthSummary | { error: string }
> {
  const deadline = Date.now() + (opts.budgetMs ?? 240_000);
  if (!(await ensureRecsHealthSchema())) return { error: "schema" };

  const users = await prisma.$queryRaw<{ user_id: string }[]>`
    SELECT r.user_id
    FROM ratings r JOIN profiles p ON p.user_id = r.user_id
    WHERE r.decided_at > now() - interval '30 days'
    GROUP BY r.user_id
    HAVING count(*) >= ${MIN_SWIPES_30D}
    ORDER BY count(*) DESC
    LIMIT ${MAX_USERS}
  `;

  const runId = new Date().toISOString();
  const rows: RecsHealthRow[] = [];
  for (const u of users) {
    try {
      const row = await measureUser(u.user_id, deadline);
      if (row) rows.push(row);
    } catch (err) {
      console.warn("[recsHealth] mätning misslyckades:", err);
    }
  }

  if (rows.length > 0) {
    await prisma.$executeRaw`
      INSERT INTO recs_health (run_id, user_id, media_filter, deck, visible, recycled, like_rate, swipes_14d)
      VALUES ${Prisma.join(
        rows.map(
          (r) =>
            Prisma.sql`(${runId}, ${r.userId}, ${r.mediaFilter}, ${r.deck}, ${r.visible}, ${r.recycled}, ${r.likeRate}, ${r.swipes14d})`,
        ),
      )}
    `;
  }

  const deckSum = rows.reduce((n, r) => n + r.deck, 0);
  const recycledShare = deckSum > 0 ? rows.reduce((n, r) => n + r.recycled, 0) / deckSum : null;
  const minVisible = rows.length > 0 ? Math.min(...rows.map((r) => r.visible)) : null;
  const rated = rows.filter((r) => r.likeRate != null);
  const likeRate =
    rated.length > 0 ? rated.reduce((n, r) => n + (r.likeRate as number), 0) / rated.length : null;

  const alerts: string[] = [];
  if (recycledShare != null && recycledShare > RECYCLED_ALERT_SHARE) {
    alerts.push(`${Math.round(recycledShare * 100)} % av lekarna är redan nej-svepta titlar`);
  }
  if (minVisible != null && minVisible < VISIBLE_ALERT_MIN) {
    alerts.push(`minst en användare ser bara ${minVisible} kort på första sidan`);
  }

  if (alerts.length > 0 && opts.notify !== false) {
    const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    if (adminEmail) {
      const admin = await prisma.user.findFirst({
        where: { email: { equals: adminEmail, mode: "insensitive" } },
        select: { id: true },
      });
      if (admin) {
        await sendPushToUser(admin.id, {
          title: "Rekommendationerna har försämrats",
          body: alerts.join(". ").slice(0, 160),
          data: { type: "admin_recs_health" },
          threadId: "admin-recs",
        });
      }
    }
  }

  return { runId, users: rows.length, recycledShare, minVisible, likeRate, alerts };
}
