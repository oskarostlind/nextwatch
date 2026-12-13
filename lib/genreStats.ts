// lib/genreStats.ts — beteendebaserade genrevikter för rekommendationerna.
//
// BAKGRUND (benchmark 2026-08-14, docs/recs-benchmark-2026-08-14.md):
// Profilens deklarerade favorite_genres kan motsäga det faktiska beteendet
// grovt — en användare hade kryssat i Äventyr/Animerat/Familj men svepte bort
// 76–88 % av titlarna i just de genrerna. Den här modulen räknar därför
// löpande statistik per TMDB-genre ur verkliga swipes/betyg och låter
// lib/unifiedRecs.ts vikta om genretermen efter vad användaren GÖR, inte vad
// hen SA under onboardingen.
//
// Lagring: Profile.genre_stats (jsonb, nullable) som
//   { "<tmdb-genre-id>": { "p": antal positiva, "n": antal negativa } }
//
// ⚠️ RÅ SQL MED FLIT: kolumnen lades till efter senaste `prisma generate`, och
// klienten i node_modules får inte omgenereras från den här miljön (Linux-
// sandbox skulle byta ut Windows-query-engine och knäcka lokal dev). All
// åtkomst går därför via $queryRaw/$executeRaw tills klienten är omgenererad —
// då KAN läsningen flyttas till typad Prisma, men rå SQL fortsätter fungera
// och behöver inte migreras.
//
// Språk (sedan 2026-12-12): samma jsonb håller även originalspråk som
// "lang:<iso-639-1>" → { p, n }. Benchmarken 2026-12-12 visade att TMDB:s
// fandom-höga betyg för k-drama/anime fyllde serieleken hos en användare som
// nobbar 85–87 % av dem. Språknycklarna räknas INTE in i genrernas underlag.
//
// Skrivningen är ATOMISK (en enda UPDATE som räknar upp i jsonb). Den gamla
// read-modify-write-varianten tappade räkningar vid snabba svep och — värre —
// skrev över HELA statistiken med ett enda svep när läsningen misslyckades
// (loadGenreStats ger {} vid fel). Benchmarken 2026-12-12 hittade 103
// observationer kvar av ~1 700 svep. Anropen schemaläggs med `after()` så
// Vercel inte fryser funktionen innan skrivningen hunnit köras.

import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { after } from "next/server";
import { tmdbGet } from "@/lib/tasteModel";

export type GenreStat = { p: number; n: number };
export type GenreStats = Record<string, GenreStat>;

/** Under så här många observationer per genre ger genren ingen signal alls. */
const MIN_SAMPLE_PER_GENRE = 5;
/** Laplace-utjämning: drar små stickprov mot 0 så enstaka swipes inte styr. */
const SMOOTHING = 4;
/**
 * Vid så här många totala observationer litar pipelinen fullt på beteendet
 * (blend = 1). Under det fasas beteendevikten in linjärt och de deklarerade
 * genrerna behåller motsvarande andel — nya användare påverkas alltså inte.
 */
export const GENRE_STATS_FULL_TRUST_SAMPLE = 150;

const LANG_PREFIX = "lang:";
function isGenreKey(k: string): boolean {
  return /^\d+$/.test(k);
}
function isLangKey(k: string): boolean {
  return /^lang:[a-z]{2,3}$/.test(k);
}
export function langKey(lang: string | null | undefined): string | null {
  const l = (lang ?? "").trim().toLowerCase();
  return /^[a-z]{2,3}$/.test(l) ? LANG_PREFIX + l : null;
}

export function normalizeGenreStats(json: unknown): GenreStats {
  if (!json || typeof json !== "object" || Array.isArray(json)) return {};
  const out: GenreStats = {};
  for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
    if (!(isGenreKey(k) || isLangKey(k)) || !v || typeof v !== "object") continue;
    const p = Number((v as Record<string, unknown>).p);
    const n = Number((v as Record<string, unknown>).n);
    if (Number.isFinite(p) && Number.isFinite(n) && p >= 0 && n >= 0) {
      out[k] = { p: Math.floor(p), n: Math.floor(n) };
    }
  }
  return out;
}

/** Summerar flera användares statistik (gruppläge). */
export function mergeGenreStats(list: GenreStats[]): GenreStats {
  const out: GenreStats = {};
  for (const stats of list) {
    for (const [k, v] of Object.entries(stats)) {
      const prev = out[k] ?? { p: 0, n: 0 };
      out[k] = { p: prev.p + v.p, n: prev.n + v.n };
    }
  }
  return out;
}

/** Filmgenre → seriegenre på TMDB (serier saknar t.ex. Action, Sci-Fi och Thriller som egna id). */
const MOVIE_TO_TV_GENRE: Record<number, number> = { 28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768 };
const TV_GENRE_IDS = new Set([10759, 16, 35, 80, 99, 18, 10751, 10762, 9648, 10763, 10764, 10765, 10766, 10767, 10768, 37]);
const MOVIE_GENRE_IDS = new Set([28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 10770, 53, 10752, 37]);

/**
 * Användarens starkaste genrer för riktade discover-pass, RELATIVT hens snitt
 * (som språkpoängen). Förut sorterades på (ja − nej), och för en storswipare
 * som nobbar två tredjedelar av allt blev nästan ingen genre positiv — Oskar
 * fick bara Historia, som inte ens finns för serier. För serier slås
 * filmgenrer ihop till seriernas id (Action+Äventyr → Action & Adventure).
 */
export function topRelativeGenres(stats: GenreStats, type: "movie" | "tv", n: number): number[] {
  let p = 0;
  let t = 0;
  const merged = new Map<number, { p: number; n: number }>();
  for (const [k, v] of Object.entries(stats)) {
    if (!isGenreKey(k)) continue;
    p += v.p;
    t += v.p + v.n;
    let id = Number(k);
    if (type === "tv") {
      id = MOVIE_TO_TV_GENRE[id] ?? id;
      if (!TV_GENRE_IDS.has(id)) continue;
    } else if (!MOVIE_GENRE_IDS.has(id)) continue; // TV-id (News, Reality …) ger tomma /discover/movie
    const prev = merged.get(id) ?? { p: 0, n: 0 };
    merged.set(id, { p: prev.p + v.p, n: prev.n + v.n });
  }
  if (t === 0) return [];
  const base = p / t;
  return Array.from(merged.entries())
    .map(([id, v]) => {
      const total = v.p + v.n;
      return { id, total, score: ((v.p - base * total) / (total + 4)) * Math.log10(total + 1) };
    })
    .filter((g) => g.total >= 20 && g.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map((g) => g.id);
}

export function genreStatsSampleSize(stats: GenreStats): number {
  let total = 0;
  for (const [k, v] of Object.entries(stats)) if (isGenreKey(k)) total += v.p + v.n;
  return total;
}

/**
 * Poäng i [−1, 1] för en kandidats genrer utifrån beteendet. Per genre:
 * (p − n) / (p + n + SMOOTHING); genrer med för litet underlag hoppar över.
 * Snittet över kandidatens genrer med signal returneras — 0 om ingen genre
 * har underlag, så termen är rent additiv och ofarlig för nya användare.
 */
export function behavioralGenreScore(
  genreIds: number[] | undefined,
  stats: GenreStats,
): number {
  if (!genreIds?.length) return 0;
  let sum = 0;
  let counted = 0;
  for (const id of genreIds) {
    const s = stats[String(id)];
    if (!s) continue;
    const total = s.p + s.n;
    if (total < MIN_SAMPLE_PER_GENRE) continue;
    sum += (s.p - s.n) / (total + SMOOTHING);
    counted++;
  }
  if (counted === 0) return 0;
  return Math.max(-1, Math.min(1, sum / counted));
}

/**
 * Hur mycket beteendet ska väga relativt deklarerade genrer, i [0, 1].
 * 0 vid ingen data, 1 vid GENRE_STATS_FULL_TRUST_SAMPLE observationer.
 */
export function behaviorBlend(stats: GenreStats): number {
  return Math.min(1, genreStatsSampleSize(stats) / GENRE_STATS_FULL_TRUST_SAMPLE);
}

/** Under så här många observationer för ett språk ger språket ingen signal. */
const MIN_SAMPLE_PER_LANG = 12;
/** Utjämning mot användarens snittandel positiva (pseudo-observationer). */
const LANG_SMOOTHING = 10;

/**
 * Språkaffinitet i [−1, 1]: hur mycket användarens andel positiva för
 * kandidatens originalspråk avviker från hens snitt över alla språk.
 * RELATIVT snittet med flit — en storswipare som nobbar 70 % av allt ska inte
 * få ett negativt värde på alla språk, bara på dem hen nobbar MER än vanligt.
 * 0 när underlaget saknas, så nya användare påverkas inte.
 */
export function behavioralLanguageScore(
  lang: string | null | undefined,
  stats: GenreStats,
): number {
  const key = langKey(lang);
  if (!key) return 0;
  let p = 0;
  let t = 0;
  let mainKey = "";
  let mainT = -1;
  for (const [k, v] of Object.entries(stats)) {
    if (!isLangKey(k)) continue;
    p += v.p;
    t += v.p + v.n;
    if (v.p + v.n > mainT) {
      mainT = v.p + v.n;
      mainKey = k;
    }
  }
  if (t < 50) return 0;
  const base = p / t;
  // För tunt underlag för just det här språket → använd summan av alla språk
  // utom huvudspråket ("övriga"), så t.ex. kinesiska ärver signalen från
  // koreanska/japanska hos den som nobbar icke-engelskt i stort.
  let s = stats[key];
  if ((!s || s.p + s.n < MIN_SAMPLE_PER_LANG) && key !== mainKey) {
    const other = { p: 0, n: 0 };
    for (const [k, v] of Object.entries(stats)) {
      if (!isLangKey(k) || k === mainKey) continue;
      other.p += v.p;
      other.n += v.n;
    }
    s = other;
  }
  if (!s || s.p + s.n < MIN_SAMPLE_PER_LANG) return 0;
  const rate = (s.p + LANG_SMOOTHING * base) / (s.p + s.n + LANG_SMOOTHING);
  const rel = (rate - base) / Math.max(0.15, Math.min(base, 1 - base));
  return Math.max(-1, Math.min(1, rel));
}

/* ---------------- Konsekventa nej (2026-12-12) ---------------- */

/** Minsta underlag för att ett språk/en genre ska kunna stängas ute. */
const REJECT_MIN_SAMPLE = 25;
/** Språk ute när andelen ja ≤ så här mycket av användarens snitt. */
const REJECT_LANG_FACTOR = 0.6;
/** Genre ute när andelen ja ≤ så här mycket av användarens snitt. */
const REJECT_GENRE_FACTOR = 0.5;
/**
 * Entydigt nej: minst så här många svep och inte ett enda ja räcker även
 * under REJECT_MIN_SAMPLE (13 japanska titlar, 0 ja = vill inte ha japanskt).
 */
const REJECT_ALL_NO_MIN = 10;

export type RejectedPatterns = {
  langs: Set<string>;
  genres: Set<number>;
  /** Genrer användaren gillar minst lika ofta som snittet — räddar en titel. */
  goodGenres: Set<number>;
};

/**
 * Språk och genrer användaren konsekvent nobbar (t.ex. 30 nej på k-drama).
 * Används för att stänga ute kandidater redan i hämtningen i stället för att
 * bara straffa dem. Tomt för nya användare (< 150 observationer).
 */
export function rejectedPatterns(stats: GenreStats): RejectedPatterns {
  const out: RejectedPatterns = { langs: new Set(), genres: new Set(), goodGenres: new Set() };
  let lp = 0, lt = 0, gp = 0, gt = 0;
  for (const [k, v] of Object.entries(stats)) {
    if (isLangKey(k)) { lp += v.p; lt += v.p + v.n; }
    else if (isGenreKey(k)) { gp += v.p; gt += v.p + v.n; }
  }
  if (lt >= 150) {
    const base = lp / lt;
    for (const [k, v] of Object.entries(stats)) {
      if (!isLangKey(k)) continue;
      const t = v.p + v.n;
      if (
        (t >= REJECT_MIN_SAMPLE && v.p / t <= REJECT_LANG_FACTOR * base) ||
        (t >= REJECT_ALL_NO_MIN && v.p === 0)
      ) out.langs.add(k.slice(5));
    }
  }
  if (gt >= 150) {
    const base = gp / gt;
    for (const [k, v] of Object.entries(stats)) {
      if (!isGenreKey(k)) continue;
      const t = v.p + v.n;
      if (
        (t >= REJECT_MIN_SAMPLE && v.p / t <= REJECT_GENRE_FACTOR * base) ||
        (t >= REJECT_ALL_NO_MIN && v.p === 0)
      ) out.genres.add(Number(k));
      else if (t >= REJECT_MIN_SAMPLE && v.p / t >= base) out.goodGenres.add(Number(k));
    }
  }
  return out;
}

/**
 * Sant om titeln faller i ett mönster användaren konsekvent nobbar: språket,
 * eller en nobbad genre utan någon genre hen gillar som väger upp (en
 * skräckthriller räddas av thriller, ren skräck gör det inte).
 */
export function matchesRejectedPattern(
  item: { original_language?: string | null; genre_ids?: number[] },
  r: RejectedPatterns,
): boolean {
  const lang = (item.original_language ?? "").toLowerCase();
  if (lang && r.langs.has(lang)) return true;
  const g = item.genre_ids ?? [];
  if (r.genres.size === 0 || g.length === 0) return false;
  return g.some((id) => r.genres.has(id)) && !g.some((id) => r.goodGenres.has(id));
}

/* ---------------- Läsning (rå SQL, se filhuvudet) ---------------- */

export async function loadGenreStats(userId: string): Promise<GenreStats> {
  try {
    const rows = await prisma.$queryRaw<{ genre_stats: unknown }[]>`
      SELECT genre_stats FROM profiles WHERE user_id = ${userId}
    `;
    return normalizeGenreStats(rows[0]?.genre_stats);
  } catch (err) {
    console.warn("[genreStats] läsning misslyckades:", err);
    return {};
  }
}

export async function loadGenreStatsForUsers(userIds: string[]): Promise<GenreStats> {
  if (userIds.length === 0) return {};
  try {
    const rows = await prisma.$queryRaw<{ genre_stats: unknown }[]>`
      SELECT genre_stats FROM profiles WHERE user_id IN (${Prisma.join(userIds)})
    `;
    return mergeGenreStats(rows.map((r) => normalizeGenreStats(r.genre_stats)));
  } catch (err) {
    console.warn("[genreStats] gruppläsning misslyckades:", err);
    return {};
  }
}

/** Varje medlems egen statistik (för grupper: mönster som ALLA delar). */
export async function loadGenreStatsPerUser(userIds: string[]): Promise<GenreStats[]> {
  if (userIds.length === 0) return [];
  try {
    const rows = await prisma.$queryRaw<{ genre_stats: unknown }[]>`
      SELECT genre_stats FROM profiles WHERE user_id IN (${Prisma.join(userIds)})
    `;
    const stats = rows.map((r) => normalizeGenreStats(r.genre_stats));
    // Medlem utan profilrad = inga nej. Utan tom post skulle snittet bara
    // räknas på de andra och stänga ute det hen kanske gillar.
    while (stats.length < userIds.length) stats.push({});
    return stats;
  } catch (err) {
    console.warn("[genreStats] medlemsläsning misslyckades:", err);
    return [];
  }
}

/**
 * Gruppens konsekventa nej: bara språk/genrer som VARJE medlem nobbar. En
 * medlem utan tillräcklig data har inga nej, så då stängs inget ute — en ny
 * medlem kan gilla precis det de andra nobbar.
 */
export function sharedRejectedPatterns(perMember: GenreStats[]): RejectedPatterns {
  const all = perMember.map(rejectedPatterns);
  const out: RejectedPatterns = { langs: new Set(), genres: new Set(), goodGenres: new Set() };
  if (all.length === 0) return out;
  for (const l of all[0].langs) if (all.every((r) => r.langs.has(l))) out.langs.add(l);
  for (const g of all[0].genres) if (all.every((r) => r.genres.has(g))) out.genres.add(g);
  // En genre som ALLA nobbar räddas bara av en genre som ALLA gillar —
  // annars räddade t.ex. en actionfilm för en medlem en familjefilm som
  // ingen i gruppen ville ha (Turtles i benchmarken 2026-12-12).
  for (const g of all[0].goodGenres) if (all.every((r) => r.goodGenres.has(g))) out.goodGenres.add(g);
  return out;
}

/* ---------------- Skrivning vid swipe/betyg ---------------- */

/**
 * Klassar ett svep/betyg som positiv eller negativ observation.
 * RATED 7–10 → positiv, RATED 1–5 → negativ, RATED 6 → neutral (ingen).
 * like → positiv, dislike → negativ. seen/skip → neutral: de säger att titeln
 * är känd, inte om den föll i smaken.
 */
export function verdictFromSwipe(
  decision: string,
  rating: number | null | undefined,
): "pos" | "neg" | null {
  if (typeof rating === "number" && Number.isFinite(rating)) {
    if (rating >= 7) return "pos";
    if (rating <= 5) return "neg";
    return null;
  }
  if (decision === "like") return "pos";
  if (decision === "dislike") return "neg";
  return null;
}

type TMDBGenresOnly = { genres?: { id: number }[]; original_language?: string };

type SwipeGenreInput = {
  userId: string;
  tmdbId: number;
  mediaType: "movie" | "tv";
  decision: string;
  rating?: number | null;
};

/**
 * Registrerar ett sveps genrer + originalspråk i användarens statistik. BEST
 * EFFORT — ett misslyckat TMDB-uppslag eller en misslyckad skrivning får ALDRIG
 * blockera eller fälla själva svepet. Genreuppslaget går mot Next Data Cache
 * (force-cache), så det kostar ett nätverksanrop bara första gången någon
 * sveper titeln. Anropa helst via scheduleSwipeGenres (efter svaret).
 */
export async function recordSwipeGenres(opts: SwipeGenreInput): Promise<void> {
  const verdict = verdictFromSwipe(opts.decision, opts.rating);
  if (!verdict) return;
  try {
    const d = await tmdbGet<TMDBGenresOnly>(
      opts.mediaType === "movie" ? `/movie/${opts.tmdbId}` : `/tv/${opts.tmdbId}`,
      { language: "en-US" },
      "force-cache",
    );
    const keys = (d.genres ?? [])
      .map((g) => g.id)
      .filter((id) => Number.isFinite(id))
      .map(String);
    const lk = langKey(d.original_language);
    if (lk) keys.push(lk);
    if (keys.length === 0) return;
    await incrementGenreStats(opts.userId, keys, verdict);
  } catch (err) {
    console.warn("[genreStats] uppdatering misslyckades:", err);
  }
}

/**
 * Räknar upp p eller n för varje nyckel i EN atomisk UPDATE. Underfrågan läser
 * radens aktuella genre_stats inom samma UPDATE, och Postgres omvärderar den
 * mot den senaste radversionen om ett parallellt svep hann före (READ
 * COMMITTED) — inga tappade räkningar, och ett läsfel kan aldrig skriva över
 * historiken.
 */
async function incrementGenreStats(
  userId: string,
  keys: string[],
  verdict: "pos" | "neg",
): Promise<void> {
  const dp = verdict === "pos" ? 1 : 0;
  const dn = verdict === "neg" ? 1 : 0;
  await prisma.$executeRaw`
    UPDATE profiles
    SET genre_stats = COALESCE(genre_stats, '{}'::jsonb) || (
      SELECT jsonb_object_agg(
        k,
        jsonb_build_object(
          'p', COALESCE((genre_stats -> k ->> 'p')::int, 0) + ${dp}::int,
          'n', COALESCE((genre_stats -> k ->> 'n')::int, 0) + ${dn}::int
        )
      )
      FROM unnest(${keys}::text[]) AS k
    )
    WHERE user_id = ${userId}
  `;
}

/**
 * Schemalägger recordSwipeGenres att köras EFTER svaret med Next `after()`,
 * så serverless-funktionen hålls vid liv tills skrivningen är klar (en ren
 * `void promise` kunde frysas mitt i och tappas). Utanför en request (script,
 * tester) faller den tillbaka på fire-and-forget.
 */
export function scheduleSwipeGenres(opts: SwipeGenreInput): void {
  try {
    after(() => recordSwipeGenres(opts));
  } catch {
    void recordSwipeGenres(opts);
  }
}
