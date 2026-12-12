// lib/dislikeMemory.ts — skiljer "aldrig" från "inte nu" bland nej-svepen.
//
// Benchmark 2026-12-12: återvunna nej var 48 % av en storswipares lek. Recycle
// finns för att ett förhastat nej ska få en ny chans — men en titel man nobbat
// TVÅ gånger (eller nobbat med "Inte för mig" från en push) har fått sin chans.
// Den kommer aldrig tillbaka.
//
// Lagring: ratings.dislike_count (rå SQL, nullbar — se
// prisma/sql/2026-12-12_dislike_count.sql). Effektivt antal nej =
// COALESCE(dislike_count, decision = 'dislike' ? 1 : 0), så befintliga rader
// behöver ingen backfill. Räknaren skrivs FÖRE upserten av beslutet, medan
// raden fortfarande har sitt gamla beslut.

import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";

/** Antal nej som gör ett nej permanent. */
export const NEVER_AFTER_DISLIKES = 2;

let ddl: Promise<boolean> | null = null;
let failedAt = 0;

export function ensureDislikeCountColumn(): Promise<boolean> {
  if (ddl) return ddl;
  if (failedAt && Date.now() - failedAt < 60_000) return Promise.resolve(false);
  ddl = prisma
    .$executeRawUnsafe("ALTER TABLE ratings ADD COLUMN IF NOT EXISTS dislike_count integer")
    .then(() => true)
    .catch((err) => {
      console.warn("[dislikeMemory] DDL misslyckades:", err);
      ddl = null;
      failedAt = Date.now();
      return false;
    });
  return ddl;
}

/**
 * Räknar upp nej-räknaren inför ett nytt nej. `strong` (t.ex. "Inte för mig" i
 * en push) gör nejet permanent direkt. Anropas FÖRE beslutets upsert. Kastar
 * aldrig — ett misslyckande får inte fälla svepet.
 */
export async function noteDislike(opts: {
  userId: string;
  tmdbId: number;
  mediaType: string;
  strong?: boolean;
}): Promise<void> {
  try {
    if (!(await ensureDislikeCountColumn())) return;
    if (opts.strong) {
      // Raden kan saknas ännu (upserten kommer efter) — skriv då efteråt.
      const n = await prisma.$executeRaw`
        UPDATE ratings SET dislike_count = GREATEST(COALESCE(dislike_count, 0), ${NEVER_AFTER_DISLIKES}::int)
        WHERE user_id = ${opts.userId} AND tmdb_id = ${opts.tmdbId} AND media_type = ${opts.mediaType}
      `;
      if (n === 0) pendingStrong.add(`${opts.userId}:${opts.mediaType}_${opts.tmdbId}`);
      return;
    }
    await prisma.$executeRaw`
      UPDATE ratings
      SET dislike_count = COALESCE(dislike_count, CASE WHEN decision = 'dislike' THEN 1 ELSE 0 END) + 1
      WHERE user_id = ${opts.userId} AND tmdb_id = ${opts.tmdbId} AND media_type = ${opts.mediaType}
    `;
  } catch (err) {
    console.warn("[dislikeMemory] uppräkning misslyckades:", err);
  }
}

const pendingStrong = new Set<string>();

/**
 * Efter upserten. Ett starkt nej på en titel som saknade rad sätts till
 * "aldrig"; annars får ett första nej (raden fanns inte före upserten) sin
 * etta direkt, så räkningen överlever om beslutet senare skrivs om (t.ex.
 * till RATED) — kodgranskning PR 88.
 */
export async function finishDislike(opts: {
  userId: string;
  tmdbId: number;
  mediaType: string;
}): Promise<void> {
  const key = `${opts.userId}:${opts.mediaType}_${opts.tmdbId}`;
  const strong = pendingStrong.delete(key);
  try {
    if (!(await ensureDislikeCountColumn())) return;
    if (strong) {
      await prisma.$executeRaw`
        UPDATE ratings SET dislike_count = ${NEVER_AFTER_DISLIKES}::int
        WHERE user_id = ${opts.userId} AND tmdb_id = ${opts.tmdbId} AND media_type = ${opts.mediaType}
      `;
      return;
    }
    await prisma.$executeRaw`
      UPDATE ratings SET dislike_count = 1
      WHERE user_id = ${opts.userId} AND tmdb_id = ${opts.tmdbId} AND media_type = ${opts.mediaType}
        AND dislike_count IS NULL AND decision = 'dislike'
    `;
  } catch (err) {
    console.warn("[dislikeMemory] efterskrivning misslyckades:", err);
  }
}

/**
 * Titlar ("movie_123") som är permanent bortvalda för någon av användarna.
 * Tom mängd om kolumnen saknas eller läsningen fallerar — då gäller vanlig
 * recycle, aldrig ett fel.
 */
export async function loadNeverKeys(userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  try {
    if (!(await ensureDislikeCountColumn())) return new Set();
    const rows = await prisma.$queryRaw<{ tmdb_id: number; media_type: string }[]>`
      SELECT tmdb_id, media_type FROM ratings
      WHERE user_id IN (${Prisma.join(userIds)})
        AND decision = 'dislike'
        AND COALESCE(dislike_count, 1) >= ${NEVER_AFTER_DISLIKES}::int
    `;
    return new Set(rows.map((r) => `${r.media_type}_${r.tmdb_id}`));
  } catch (err) {
    console.warn("[dislikeMemory] läsning misslyckades:", err);
    return new Set();
  }
}
