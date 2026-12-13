// lib/unifiedRecs.ts
//
// Delad rekommendationsmotor bakom app/api/recs/unified/route.ts.
// Extraherad så att både den cookie-baserade routen och det schemalagda
// dagliga rekommendations-jobbet (app/api/cron/daily-recs) kan återanvända
// exakt samma scoring/MMR-pipeline utan att duplicera logik.

import { apiMsg } from "@/lib/apiMessages";
import { prisma, withDbRetry } from "@/lib/prisma";
import { parseProvidersJson } from "@/lib/groupSettings";
import {
  SWIPE_REASONS_SHOW_RATE,
  TOPMATCH_MIN_EVIDENCE,
  TOPMATCH_MIN_TASTE_SCORE,
} from "@/lib/tasteFeature";
import {
  ANIMATION_GENRE_ID,
  buildMatchEvidence,
  buildSeeds,
  buildTasteMaps,
  fetchFeatures,
  genreScoreNames,
  hasAnimeMarker,
  resolveGenreSets,
  resolveMaxCert,
  resolveProviderStrings,
  shouldShowSwipeReasons,
  tmdbGet,
  type MatchEvidence,
  type MediaType,
} from "@/lib/tasteModel";
import { normalizeSwipeMediaFilter, type SwipeMediaFilter } from "@/lib/swipeMediaFilter";
import {
  behaviorBlend,
  behavioralGenreScore,
  loadGenreStats,
  loadGenreStatsForUsers,
  type GenreStats,
  behavioralLanguageScore,
  rejectedPatterns,
  sharedRejectedPatterns,
  loadGenreStatsPerUser,
  matchesRejectedPattern,
  topRelativeGenres,
  type RejectedPatterns,
} from "@/lib/genreStats";
import { fillMissingRatings } from "@/lib/omdbRating";
import { loadNeverKeys } from "@/lib/dislikeMemory";
import { pendingGroupLikeKeys, type PendingLikeKey } from "@/lib/referral";

export type { MatchEvidence, MediaType, SwipeMediaFilter };

/* ---------- TMDB shared types ---------- */
type TMDBPaged<T> = { page: number; results: T[]; total_pages?: number };
type TMDBListItem = {
  id: number;
  name?: string;
  title?: string;
  genre_ids?: number[];
  poster_path?: string | null;
  vote_average?: number;
  vote_count?: number;
  first_air_date?: string | null;
  release_date?: string | null;
  /** Följer med gratis i discover-svaret; används för anime-klassningen. */
  original_language?: string;
};
type TMDBGenreList = { genres: { id: number; name: string }[] };

/* -------------------------------------- */

export type UnifiedItem = {
  id: number;
  tmdbType: MediaType;
  title: string;
  year?: string;
  poster_path?: string | null;
  vote_average?: number;
  /** Kort förklaring varför titeln matchar (visas ibland i swipe). */
  reasons?: string[];
  /**
   * Satt bara när titeln passerar smaktröskeln i solo — då firar swipen liken
   * med matchrutan. evidence är alltid icke-tom och härledd (person/tema), så
   * det finns något konkret att motivera med.
   */
  topMatch?: { evidence: MatchEvidence[] };
  /**
   * Hela träfflistan (inkl. genre) mot smaken. Sätts BARA när anroparen ber om
   * det via `withEvidence` — push-komposern behöver den för varje titel, inte
   * bara de som slumpen släpper igenom swipe-reasons-grinden.
   */
  evidence?: MatchEvidence[];
};

export type UnifiedRecsOk = {
  ok: true;
  mode: "group" | "individual";
  group: { code: string; strictProviders: boolean } | null;
  language: string;
  region: string;
  usedProviderIds: number[];
  mediaFilter: SwipeMediaFilter;
  items: UnifiedItem[];
  /**
   * TMDB-sidan nästa hämtning ska börja på. Sedan skanningsdjupet blev rörligt
   * (storswipare kan behöva gräva 40 sidor innan något osett dyker upp) går det
   * inte längre att räkna ut startsidan av ett API-sidnummer — klienten skulle
   * antingen hoppa över sidor eller visa dubbletter. Klienten skickar tillbaka
   * värdet som `?from=`.
   */
  nextTmdbPage: number;
  /**
   * Satt när hårda genre-/nyckelordsfilter gjorde katalogen för smal och
   * servern släppte dem för att fylla leken (se POOL_THIN_TARGET nedan).
   * Klienten kan visa det som "vidgade sökningen" åt användaren.
   */
  broadened: { keywords: boolean; genres: boolean };
};

export type UnifiedRecsErr = { ok: false; message: string; status: number };

export type UnifiedRecsResult = UnifiedRecsOk | UnifiedRecsErr;

export type UnifiedRecsParams = {
  uid: string;
  region: string;
  locale: string;
  groupCode: string | null;
  page?: number;
  /**
   * TMDB-sida att börja skanna på, från förra svarets `nextTmdbPage`. Vinner
   * över `page` när den finns. `page` behålls för grupp-däcket och cron-jobbet,
   * som alltid börjar om från början.
   */
  fromTmdbPage?: number;
  /**
   * Solo-däcket: hämta ALLTID både film och serier oavsett profilens
   * swipeMediaFilter, så klienten kan filtrera lokalt utan att kasta leken och
   * köra om pipelinen vid varje film/serie-byte. Det rapporterade `mediaFilter`
   * är fortfarande profilens värde (klientens default-vy). Cron och grupp sätter
   * INTE detta — de ska respektera sitt filter.
   */
  forceAllMedia?: boolean;
  /**
   * Låt varje item bära `evidence` oavsett shouldShowSwipeReasons-slumpen.
   * Opt-in (push-komposern); utan flaggan är svaret oförändrat.
   */
  withEvidence?: boolean;
  /**
   * Nya flödet del 6 ("värdens gillade först"): i en LÄNKGRUPP (rad i
   * referral_links) läggs titlar som andra medlemmar gillat — och som `uid`
   * inte röstat på/betygsatt — först i leken, filtrerade genom samma regler som
   * resten (se fetchLeadCandidates). Bara när `uid` är medlem. Sätts av
   * app/api/recs/unified på första sidan; cron och push sätter den inte.
   */
  leadGroupLikes?: boolean;
};

/* ---------- Provider Mapping ---------- */
const PROVIDER_MAP: Record<string, number> = {
  netflix: 8,
  "prime video": 119,
  "amazon prime video": 119,
  "disney+": 337,
  "apple tv+": 350,
  "apple tv plus": 350,
  viaplay: 73,
  "svt play": 383,
  hbo: 1899,
  max: 1899,
  "hbo max": 1899,
  "tv4 play": 113,
  "c more": 75,
  "discovery+": 415,
  skyshowtime: 1773,
  "tele2 play": 323,
};

function getProviderIds(providerStrings: string[]): number[] {
  const ids = new Set<number>();
  for (const p of providerStrings) {
    const normalized = p.toLowerCase().trim();
    const id = PROVIDER_MAP[normalized];
    if (id) ids.add(id);
  }
  return Array.from(ids);
}

function fail(message: string, status = 200): UnifiedRecsErr {
  return { ok: false, message, status };
}

function pickTitle(x: TMDBListItem): string {
  return (x.title || x.name || "Untitled").trim();
}

function yearFrom(item: TMDBListItem): string | undefined {
  const d = item.release_date || item.first_air_date;
  if (!d) return undefined;
  const y = d.slice(0, 4);
  return /^\d{4}$/.test(y) ? y : undefined;
}

/**
 * Bayesianskt utjämnat kvalitetsmått. Rå vote_average premierade titlar med
 * små men hängivna röstarkårer (nischade serier på 8.5+ med några hundra
 * röster gick före brett hyllade titlar) — snittet dras därför mot en global
 * prior tills röstunderlaget bär. (Benchmark 2026-08-14, fynd 4.)
 */
const QUALITY_PRIOR_MEAN = 6.5;
const QUALITY_PRIOR_WEIGHT = 250;

function qualityScore(voteAvg?: number, voteCount?: number): number {
  if (!voteAvg || !voteCount) return 0;
  const smoothed =
    (voteAvg * voteCount + QUALITY_PRIOR_MEAN * QUALITY_PRIOR_WEIGHT) /
    (voteCount + QUALITY_PRIOR_WEIGHT);
  return smoothed * Math.log10(voteCount + 1);
}

/**
 * Kvalitetsgolv: titlar publiken sågat ska inte in i leken alls, oavsett
 * genrematchning — Velma (3.5) tog sig till leken via Animerat+Komedi+Mysterium.
 * Golvet kräver ett rimligt röstunderlag så små/nya titlar inte drabbas.
 */
const QUALITY_FLOOR_AVG = 5.8;
const QUALITY_FLOOR_MIN_VOTES = 50;

function belowQualityFloor(item: TMDBListItem): boolean {
  const votes = item.vote_count ?? 0;
  const avg = item.vote_average ?? 0;
  return votes >= QUALITY_FLOOR_MIN_VOTES && avg > 0 && avg < QUALITY_FLOOR_AVG;
}

/**
 * Barn-heuristik på kandidatnivå (benchmark 2026-08-14, fynd 5): discover-
 * filtret `without_genres` missar barnserier som inte är taggade med TMDB:s
 * Kids-genre (10762) — Scooby-Doo m.fl. är bara Animation+Family. När
 * showKidsContent är av stoppas därför även Animation∧Family-kombon och allt
 * Family-taggat på film (samma linje som discover-filtret för film).
 */
const TV_KIDS_GENRE_ID = 10762;
const FAMILY_GENRE_ID = 10751;

function isKidsLikely(genreIds: number[] | undefined, type: MediaType): boolean {
  if (!genreIds?.length) return false;
  if (type === "tv" && genreIds.includes(TV_KIDS_GENRE_ID)) return true;
  if (genreIds.includes(FAMILY_GENRE_ID)) {
    if (type === "movie") return true;
    if (genreIds.includes(ANIMATION_GENRE_ID)) return true;
  }
  return false;
}

function recencyBonus(year?: string): number {
  if (!year) return 0;
  const y = Number(year);
  if (!Number.isFinite(y)) return 0;
  const now = new Date().getFullYear();
  const diff = now - y;
  if (diff <= 1) return 1.0;
  if (diff <= 3) return 0.7;
  if (diff <= 5) return 0.4;
  return 0.1;
}

function dedupe(items: { id: number; tmdbType: MediaType; item: TMDBListItem }[]) {
  const seen = new Set<string>();
  const out: { id: number; tmdbType: MediaType; item: TMDBListItem }[] = [];
  for (const it of items) {
    const k = `${it.tmdbType}_${it.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(it);
  }
  return out;
}

/* ---------------- Genre scoring (V1) ---------------- */

function genreScore(
  itemGenreIds: number[] | undefined,
  movieIdToName: Map<number, string>,
  tvIdToName: Map<number, string>,
  type: MediaType,
  liked: Set<string>,
  disliked: Set<string>,
): number {
  if (!itemGenreIds?.length) return 0;
  let score = 0;
  for (const id of itemGenreIds) {
    const name = type === "movie" ? movieIdToName.get(id) : tvIdToName.get(id);
    if (!name) continue;
    if (liked.has(name)) score += 1.0;
    if (disliked.has(name)) score -= 1.3;
  }
  return score;
}

/* ---------------- Similarity (MMR) ---------------- */

function jaccard(a: Set<number>, b: Set<number>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

function isExcludedByRecycle(at: Date, recycleDays: number): boolean {
  if (!Number.isFinite(recycleDays) || recycleDays <= 0) return true;
  const ms = recycleDays * 24 * 60 * 60 * 1000;
  return Date.now() - at.getTime() < ms;
}

/* ---------------- Recycle-straff ----------------
 *
 * Benchmark 2026-08-14, fynd 1 — HUVUDORSAKEN till "beiga" lekar: dislikes
 * utanför recycle-fönstret släpptes tillbaka HELT opåverkade och la sig
 * överst (55 av 100 kort var redan bortsvepta titlar). Återvinning är en
 * medveten funktion (recycleAfterDays är en användarinställning), men ett
 * gammalt nej är fortfarande en signal. Därför:
 *
 *   1. Scorestraff som klingar av långsamt: −RECYCLE_PENALTY_BASE vid
 *      fönstrets slut, halverat efter RECYCLE_PENALTY_HALF_LIFE_DAYS. En
 *      titel man nobbade för två år sedan är nästan "ny" igen; en som
 *      nobbades för en månad sedan är det inte.
 *   2. Andelstak i leken (RECYCLED_SHARE_MAX i MMR-urvalet): även om
 *      återvunna titlar scorar bra får de aldrig dominera — merparten av
 *      leken ska alltid vara genuint osett.
 */
const RECYCLE_PENALTY_BASE = 4; // 2.5 → 4 (2026-12-12): recyclade nej rankade fortfarande i topp 10
const RECYCLE_PENALTY_HALF_LIFE_DAYS = 365;
const RECYCLED_SHARE_MAX = 0.2;

/**
 * Kortaste recycle-fönstret. Profile.recycleAfterDays har default 14 och ingen
 * UI som ändrar det — 14 dagar släppte tillbaka nästan varje nej direkt
 * (benchmark 2026-12-12). ≤ 0 betyder fortsatt "aldrig tillbaka".
 */
const MIN_RECYCLE_DAYS = 90;
function effectiveRecycleDays(days: number | null | undefined): number {
  if (typeof days === "number" && days <= 0) return days;
  return Math.max(days ?? MIN_RECYCLE_DAYS, MIN_RECYCLE_DAYS);
}

/** Kandidater som går vidare till V2/MMR: den visade typen resp. den andra (preferType). */
const TOP_N = 50;
const OTHER_TYPE_N = 15;
/** V1-bonus för titlar som matchar profilens/gruppens valda sub-genrer. */
const KEYWORD_MATCH_BONUS = 0.6;
/** Pass E: så många starka positiva seeds hämtar /recommendations. */
const SEED_RECS_SEEDS = 16;
/** Pass E: så många av de mest utpekade kontrolleras mot tjänster/åldersgräns. */
const SEED_RECS_VERIFY_MAX = 40;
/** V1-bonus för en titel som användarens favoriter pekar på (×1–3 efter antal träffar). */
const SEED_REC_BONUS = 1.0;
/** Smaksignaler (betyg + sparade + favoriter) som räknas som storswipare: djupare hämtning. */
const VETERAN_SIGNALS = 150;
/** Pass E för storswipare: fler seeds, sida 2 av /recommendations och fler kontroller. */
const SEED_RECS_SEEDS_VETERAN = 24;
const SEED_RECS_VERIFY_MAX_VETERAN = 60;
/**
 * Vikt för språkaffinitet (lib/genreStats.ts behavioralLanguageScore, [−1, 1]),
 * skalad med statistikens blend. I klass med genretermen så k-drama/anime inte
 * fyller leken för den som nobbar dem — men aldrig ett hårt filter.
 */
const LANGUAGE_WEIGHT = 2.5;

/** Utforskning: andel av leken och avstånd mellan utforskningskorten. */
const EXPLORE_SHARE = 0.1;
const EXPLORE_EVERY = 10;

/**
 * Storswipare har betat av populärtoppen, så djupskanningen når titlar med
 * en handfull röster. Smaktermerna kan inte skilja en obskyr träff från en
 * bra, så dämpa dem (skalas med smak-konfidensen; nya användare påverkas inte).
 */
function obscurityPenalty(count: number | undefined, type: MediaType): number {
  const c = count ?? 0;
  const [low, mid] = type === "tv" ? [80, 250] : [150, 500];
  return c < low ? 1.2 : c < mid ? 0.5 : 0;
}

/** Pass D: hur många av användarens starkaste personer som söks på. */
const PEOPLE_PASS_MAX = 6;

/**
 * Nya användare (2026-12-12): de första korten avgör om appen känns rätt, och
 * utan smakdata är popularitet en dålig proxy — populärt just nu är ofta nya,
 * splittrande titlar. Den här termen lyfter breda publikfavoriter (högt betyg
 * på MÅNGA röster) och tonas ut med smak-konfidensen, så veteraner påverkas
 * inte. Max ≈ +1.2 för t.ex. 8,5 på 20 000 röster, negativ under 6,3.
 */
function coldStartBonus(avg: number | undefined, count: number | undefined): number {
  if (!avg || !count) return 0;
  const quality = Math.max(-1, Math.min(1, (avg - 6.8) / 1.2));
  const breadth = Math.min(1, Math.log10(Math.max(1, count)) / 4);
  return 1.2 * quality * breadth;
}

function recyclePenalty(ageDays: number): number {
  return RECYCLE_PENALTY_BASE * Math.pow(0.5, ageDays / RECYCLE_PENALTY_HALF_LIFE_DAYS);
}

/* -------- Watchlist-kandidater i gruppläge -------- */

/** Hur många sparade titlar vi som mest slår upp mot TMDB per anrop. */
const WATCHLIST_CANDIDATE_FETCH_MAX = 40;
/** Hur många som som mest får plats i den färdiga leken. */
const WATCHLIST_CANDIDATE_INJECT_MAX = 12;

/** SE-certifikat i stigande ordning; "Btl" = barntillåten. */
const SE_CERT_RANK: Record<string, number> = { Btl: 0, "0": 0, "7": 7, "11": 11, "15": 15 };

type TmdbDetailsLite = TMDBListItem & {
  genres?: { id: number }[];
  "watch/providers"?: {
    results?: Record<string, { flatrate?: { provider_id: number }[] }>;
  };
  release_dates?: {
    results?: { iso_3166_1: string; release_dates?: { certification?: string }[] }[];
  };
};

function seCertificationOf(d: TmdbDetailsLite): string | null {
  const se = d.release_dates?.results?.find((r) => r.iso_3166_1 === "SE");
  for (const rd of se?.release_dates ?? []) {
    const c = rd.certification?.trim();
    if (c) return c;
  }
  return null;
}

/**
 * Slår upp titlar som EN gruppmedlem sparat och filtrerar dem mot gruppens
 * kriterier, så de kan vävas in i gruppleken.
 *
 * Ett anrop per titel med append_to_response ger metadata, tillgänglighet och
 * åldersgräns på samma gång i stället för tre. Anropen går genom
 * concurrency-grinden i lib/tmdbClient och Next Data Cache (force-cache).
 *
 * Genrer hårdfiltreras INTE — ogillade genrer straffas redan av V1-scoringen,
 * precis som för discover-kandidater.
 */
async function fetchGroupWatchlistCandidates(opts: {
  saved: { tmdbId: number; mediaType: MediaType }[];
  locale: string;
  region: string;
  usedProviderIds: number[];
  certMax: string;
  wantMovie: boolean;
  wantTv: boolean;
}): Promise<{ id: number; tmdbType: MediaType; item: TMDBListItem }[]> {
  const { saved, locale, region, usedProviderIds, certMax, wantMovie, wantTv } = opts;

  const wanted = saved
    .filter((s) => (s.mediaType === "movie" ? wantMovie : wantTv))
    .slice(0, WATCHLIST_CANDIDATE_FETCH_MAX);
  if (wanted.length === 0) return [];

  const providerSet = new Set(usedProviderIds);
  const certCap = SE_CERT_RANK[certMax] ?? 15;

  const results = await Promise.all(
    wanted.map(async (s) => {
      const path = s.mediaType === "movie" ? `/movie/${s.tmdbId}` : `/tv/${s.tmdbId}`;
      const d = await tmdbGet<TmdbDetailsLite>(
        path,
        {
          language: locale,
          append_to_response: s.mediaType === "movie" ? "watch/providers,release_dates" : "watch/providers",
        },
        "force-cache",
      ).catch(() => null);
      if (!d) return null;

      // Tillgänglighet: måste finnas på någon av gruppens tjänster i regionen.
      // Samma krav som /discover ställer via with_watch_providers.
      if (providerSet.size > 0) {
        const flat = d["watch/providers"]?.results?.[region]?.flatrate ?? [];
        if (!flat.some((p) => providerSet.has(p.provider_id))) return null;
      }

      // Åldersgräns. /discover/tv saknar certification-filter, så serier kan
      // ändå bara filtreras på film — samma begränsning som i huvudflödet.
      //
      // Saknad SE-klassning: discover skulle ha uteslutit titeln (certification.lte
      // kräver en klassning). Att göra likadant här hade tömt funktionen, eftersom
      // de flesta titlar saknar SE-klassning. Kompromissen är att bara vara
      // tillåtande när taket ändå är vuxenläget — har gruppen en yngre medlem
      // krävs en känd klassning inom taket.
      if (s.mediaType === "movie") {
        const cert = seCertificationOf(d);
        if (cert === null) {
          if (certCap < 15) return null;
        } else {
          const rank = SE_CERT_RANK[cert];
          if (rank === undefined || rank > certCap) return null;
        }
      }

      // Detaljsvaret har `genres`, listsvaret `genre_ids` — normalisera så
      // scoringen nedströms kan behandla dem likadant.
      const item: TMDBListItem = {
        ...d,
        genre_ids: d.genre_ids ?? (d.genres ?? []).map((g) => g.id),
      };
      return { id: s.tmdbId, tmdbType: s.mediaType, item };
    }),
  );

  return results.filter((r): r is { id: number; tmdbType: MediaType; item: TMDBListItem } => r !== null);
}

/* -------- Andra medlemmars gillade först (länkgrupper, nya flödet del 6) -------- */

/** Högst så här länge får förturen hålla svaret, räknat från anropets start. */
const LEAD_BUDGET_MS = 3_500;
/** Högst så många förtursade titlar per lek. */
const LEAD_MAX = 15;

type TmdbLeadDetails = TmdbDetailsLite & {
  content_ratings?: { results?: { iso_3166_1: string; rating?: string }[] };
};

function seTvRatingOf(d: TmdbLeadDetails): string | null {
  const r = d.content_ratings?.results?.find((x) => x.iso_3166_1 === "SE")?.rating?.trim();
  return r ? r : null;
}

/**
 * Slår upp de förtursade titlarna (andra medlemmars LIKE) och släpper bara
 * igenom dem som resten av gruppleken också hade släppt igenom:
 *   - medietyp enligt gruppens film/serie-filter;
 *   - gruppens tjänster i regionen (samma krav som discover/watchlist-
 *     kandidaterna) när gruppen har tjänster;
 *   - SE-åldersgräns för gruppens yngsta medlem (resolveMaxCert) — för film
 *     OCH serie (content_ratings). Saknad klassning godtas bara när taket
 *     ändå är vuxenläget, precis som fetchGroupWatchlistCandidates;
 *   - barnheuristiken (isKidsLikely) när showKidsContent är av;
 *   - kvalitetsgolvet (belowQualityFloor).
 * Saknas data (TMDB-fel, ingen titel) släpps titeln hellre än att visas.
 * Ett anrop per titel med append_to_response, genom concurrency-grinden.
 */
async function fetchLeadCandidates(opts: {
  keys: PendingLikeKey[];
  locale: string;
  region: string;
  usedProviderIds: number[];
  certMax: string;
  wantMovie: boolean;
  wantTv: boolean;
  showKidsContent: boolean;
}): Promise<UnifiedItem[]> {
  const { keys, locale, region, usedProviderIds, certMax, wantMovie, wantTv, showKidsContent } = opts;
  const wanted = keys.filter((k) => (k.mediaType === "movie" ? wantMovie : wantTv)).slice(0, LEAD_MAX);
  if (wanted.length === 0) return [];
  const providerSet = new Set(usedProviderIds);
  const certCap = SE_CERT_RANK[certMax] ?? 15;

  const results = await Promise.all(
    wanted.map(async (k): Promise<UnifiedItem | null> => {
      const path = k.mediaType === "movie" ? `/movie/${k.tmdbId}` : `/tv/${k.tmdbId}`;
      const d = await tmdbGet<TmdbLeadDetails>(
        path,
        {
          language: locale,
          append_to_response:
            k.mediaType === "movie" ? "watch/providers,release_dates" : "watch/providers,content_ratings",
        },
        "force-cache",
      ).catch(() => null);
      if (!d) return null;
      const title = (d.title || d.name || "").trim();
      if (!title) return null;

      if (providerSet.size > 0) {
        const flat = d["watch/providers"]?.results?.[region]?.flatrate ?? [];
        if (!flat.some((p) => providerSet.has(p.provider_id))) return null;
      }

      const cert = k.mediaType === "movie" ? seCertificationOf(d) : seTvRatingOf(d);
      if (cert === null) {
        if (certCap < 15) return null;
      } else {
        const rank = SE_CERT_RANK[cert];
        if (rank === undefined || rank > certCap) return null;
      }

      const item: TMDBListItem = { ...d, genre_ids: d.genre_ids ?? (d.genres ?? []).map((g) => g.id) };
      if (belowQualityFloor(item)) return null;
      if (!showKidsContent && isKidsLikely(item.genre_ids, k.mediaType)) return null;

      return {
        id: k.tmdbId,
        tmdbType: k.mediaType,
        title,
        year: yearFrom(item),
        poster_path: item.poster_path ?? null,
        vote_average: item.vote_average,
      };
    }),
  );
  return results.filter((r): r is UnifiedItem => r !== null);
}

/* ---------------- Core pipeline ---------------- */

export async function computeUnifiedRecs(params: UnifiedRecsParams): Promise<UnifiedRecsResult> {
  const {
    uid,
    region,
    locale,
    groupCode,
    page = 1,
    fromTmdbPage,
    forceAllMedia = false,
    withEvidence = false,
    leadGroupLikes = false,
  } = params;

  try {
    // Förturens DB-fråga (bara nycklar) startas direkt, parallellt med resten
    // av DB-läsningen. Resultatet används först när medlemskapet är bekräftat
    // nedan. pendingGroupLikeKeys kastar aldrig.
    const leadStartedAt = Date.now();
    const leadKeysPromise: Promise<PendingLikeKey[]> =
      groupCode && leadGroupLikes
        ? pendingGroupLikeKeys({ groupCode, uid, limit: LEAD_MAX })
        : Promise.resolve([]);

    // Genre-listorna beror bara på locale — starta dem redan här, parallellt
    // med DB-läsningen, i stället för efter discover-skanningen. .catch-vakten
    // hindrar en obehandlad rejection om något tidigare steg kastar innan
    // promisen inväntas; felet kastas ändå vid await längre ner.
    const genreListsPromise = Promise.all([
      tmdbGet<TMDBGenreList>("/genre/movie/list", { language: locale }, "force-cache"),
      tmdbGet<TMDBGenreList>("/genre/tv/list", { language: locale }, "force-cache"),
    ]);
    genreListsPromise.catch(() => {});

    // 1. Hämta data från databasen direkt via Prisma.
    // withDbRetry: Neon skalar till noll — utan retry blir en kallstart (P1001)
    // "Internt fel vid rekommendation." i stället för en sekunds extra väntan.
    const [profile, ratings, watchlist, groupMembers, groupRow] = await withDbRetry(() =>
      Promise.all([
      prisma.profile.findUnique({ where: { userId: uid } }),
      prisma.rating.findMany({
        where: { userId: uid },
        select: { tmdbId: true, mediaType: true, rating: true, decision: true, decidedAt: true, userId: true },
      }),
      prisma.watchlist.findMany({
        where: { userId: uid },
        select: { tmdbId: true, mediaType: true, addedAt: true },
      }),
      groupCode
        ? prisma.groupMember.findMany({ where: { groupCode }, include: { user: { include: { profile: true } } } })
        : Promise.resolve([]),
      groupCode
        ? prisma.group.findUnique({
            where: { code: groupCode },
            select: {
              favoriteGenres: true,
              dislikedGenres: true,
              favoriteKeywordIds: true,
              providers: true,
              maxCert: true,
              mediaFilter: true,
            },
          })
        : Promise.resolve(null),
      ]),
    );

    if (!profile) return fail(await apiMsg("profileMissing"));

    // Gruppläge kräver minst en laddad medlem (utöver kod).
    const isGroup = !!groupCode && groupMembers.length > 0;
    // Solo läser filtret från profilen (satt under /profile), grupp från Group.mediaFilter.
    const mediaFilter: SwipeMediaFilter = isGroup
      ? normalizeSwipeMediaFilter(groupRow?.mediaFilter)
      : normalizeSwipeMediaFilter(profile.swipeMediaFilter);
    // forceAllMedia (solo-däcket): hämta båda oavsett filter så klienten kan
    // filtrera lokalt. `mediaFilter` ovan rapporteras ändå som profilens värde,
    // så klientens default-vy stämmer. Grupp/cron sätter inte flaggan.
    const effectiveFilter: SwipeMediaFilter = forceAllMedia && !isGroup ? "both" : mediaFilter;
    // Solo-däcket hämtar båda typerna, men klienten VISAR bara profilens typ.
    // Benchmarken 2026-12-12: med Serier-filtret var bara 24 av 100 kort
    // serier, så de få som nådde användaren var de sämsta. preferType styr
    // därför retrieval-djup och urval mot den typ som faktiskt visas; den
    // andra typen får en mindre andel så ett filterbyte inte ger tom lek.
    const preferType: MediaType | null =
      forceAllMedia && !isGroup && (mediaFilter === "movie" || mediaFilter === "tv")
        ? mediaFilter
        : null;
    const wantMovie = effectiveFilter === "both" || effectiveFilter === "movie";
    const wantTv = effectiveFilter === "both" || effectiveFilter === "tv";
    // Alla medlemsprofiler (för providers, genrer, ålder och seeds).
    const memberProfiles = isGroup
      ? groupMembers
          .map((m) => m.user.profile)
          .filter((p): p is NonNullable<typeof p> => Boolean(p))
      : [];

    // Grupp: hämta ALLA medlemmars watchlists + ratings (exkludering + smak).
    const groupMemberIds = isGroup ? groupMembers.map((m) => m.userId) : [];
    const [groupWatchlist, groupRatings] = isGroup
      ? await Promise.all([
          prisma.watchlist.findMany({
            where: { userId: { in: groupMemberIds } },
            select: { tmdbId: true, mediaType: true, addedAt: true, userId: true },
          }),
          prisma.rating.findMany({
            where: { userId: { in: groupMemberIds } },
            select: {
              tmdbId: true,
              mediaType: true,
              rating: true,
              decision: true,
              decidedAt: true,
              userId: true,
            },
          }),
        ])
      : [[], []];

    // Gruppinställningar (kugghjulet): satta värden åsidosätter automatiken,
    // tomma/null faller tillbaka på medlemsaggregeringen nedan.
    const strictProviders = isGroup && (groupRow?.providers != null) &&
      parseProvidersJson(groupRow?.providers).length > 0;

    const tasteInput = {
      isGroup,
      groupCode: isGroup ? groupCode : null,
      locale,
      profile,
      memberProfiles,
      groupRow,
      ratings,
      watchlist,
      groupRatings,
      groupWatchlist,
    };

    // Seeds behöver bara DB-datan ovan — bygg dem direkt och starta
    // smakmodellens TMDB-uppslag NU, så de löper parallellt med
    // discover-skanningen nedan i stället för att lägga sig ovanpå den
    // (samma mönster som watchlistCandidatesPromise). Sparar ungefär en hel
    // TMDB-våg (~0,5–1,5 s kallt) per lek-hämtning.
    const seeds = buildSeeds(tasteInput).filter(
      (s) => effectiveFilter === "both" || s.type === effectiveFilter,
    );
    const tastePromise = buildTasteMaps(seeds, locale);
    tastePromise.catch(() => {}); // vakt mot obehandlad rejection före await

    // Beteendebaserade genrevikter (lib/genreStats.ts) — startas här så
    // läsningen löper parallellt med discover-skanningen. Grupp: summan av
    // alla medlemmars statistik.
    const genreStatsPromise: Promise<GenreStats> = isGroup
      ? loadGenreStatsForUsers(groupMemberIds)
      : loadGenreStats(uid);
    genreStatsPromise.catch(() => {});
    // Permanent bortvalda titlar (två nej, eller "Inte för mig") — lib/dislikeMemory.ts.
    const neverKeysPromise = loadNeverKeys(isGroup ? groupMemberIds : [uid]);

    const providerStringList = resolveProviderStrings(tasteInput);
    const usedProviderIds = getProviderIds(providerStringList);
    const tmdbProviderString = usedProviderIds.length > 0 ? usedProviderIds.join("|") : undefined;
    const certMax = resolveMaxCert(tasteInput);

    const recycleByUser = new Map<string, number>();
    recycleByUser.set(uid, effectiveRecycleDays(profile.recycleAfterDays));
    for (const p of memberProfiles) {
      recycleByUser.set(p.userId, effectiveRecycleDays(p.recycleAfterDays));
    }

    const exclusionRatings = isGroup ? groupRatings : ratings;
    const exclusionWatchlist = isGroup ? groupWatchlist : watchlist;

    // Barn-/familjeinnehåll (TV-Kids-genren) döljs som standard. Solo: användarens
    // egen profilinställning. Grupp: bara PÅ om ALLA medlemmar har det på — annars
    // ska ingen barnkanal slippa in i ett vuxet sällskap.
    const showKidsContent = isGroup
      ? memberProfiles.length > 0 && memberProfiles.every((p) => p.showKidsContent === true)
      : profile.showKidsContent === true;

    // Andra medlemmars gillade först (länkgrupper). Kräver medlemskap — annars
    // skulle vem som helst med en kod kunna läsa gruppens smak. TMDB-uppslagen
    // löper parallellt med discover-skanningen nedan.
    const leadPromise: Promise<UnifiedItem[]> =
      leadGroupLikes && isGroup && groupMemberIds.includes(uid)
        ? leadKeysPromise
            .then((keys) =>
              keys.length > 0
                ? fetchLeadCandidates({
                    keys,
                    locale,
                    region,
                    usedProviderIds,
                    certMax,
                    wantMovie,
                    wantTv,
                    showKidsContent,
                  })
                : [],
            )
            .catch(() => [])
        : Promise.resolve([]);

    // Smak-konfidens: ju mer signaler (betyg, sparade, deklarerade favoriter),
    // desto mer väger smakmodellen och desto mindre väger ren popularitet. Nya
    // användare får populära titlar (ingen tom lek); veteraner får skarp
    // personalisering. Mättar mjukt mot ~1.0 (TAU=12 → ~0.87 vid 25 signaler).
    const declaredFavCount = isGroup
      ? memberProfiles.reduce(
          (n, p) =>
            n + (p.favoriteGenres?.length ?? 0) + (p.favoriteMovie ? 1 : 0) + (p.favoriteShow ? 1 : 0),
          0,
        )
      : (profile.favoriteGenres?.length ?? 0) +
        (profile.favoriteMovie ? 1 : 0) +
        (profile.favoriteShow ? 1 : 0);
    const tasteSignals = exclusionRatings.length + exclusionWatchlist.length + declaredFavCount;
    const TASTE_TAU = 12;
    const tasteConfidence = 1 - Math.exp(-tasteSignals / TASTE_TAU);
    // Popularitet tonas ned för veteraner (kvalitetsvikt 0.60 → 0.15), smaken
    // skruvas upp (1.0 → 2.5). Ett golv (0.75-kapet) gör att kvalitet aldrig helt
    // försvinner, så veteraner slipper obskyra lågkvaltitlar. Trimmas i mät-passet.
    // Golvet höjt 2026-12-12 (0.15 → 0.30): med 0.15 vann obskyra titlar
    // (få röster, smal genreträff) över breda kvalitetstitlar för storswipare.
    const qualityWeight = 0.6 * (1 - 0.5 * tasteConfidence);
    const tasteWeight = 1 + 1.5 * tasteConfidence;

    const watchKeys = new Set<string>(await neverKeysPromise);
    /**
     * Titlar som passerat recycle-fönstret och därmed är TILLÅTNA igen — men
     * med straff (se recyclePenalty ovan). Nyckel → svepets ålder i dagar.
     * Bara negativa/neutrala beslut (dislike/seen) hamnar här; likes utanför
     * fönstret är ofarliga att visa igen och ska inte straffas.
     */
    const recycledAgeDays = new Map<string, number>();
    for (const r of exclusionRatings) {
      const key = `${r.mediaType}_${r.tmdbId}`;
      // Explicit betyg (1–10) = titeln är sedd OCH bedömd → aldrig tillbaka i
      // swipen. Recycle-fönstret är till för rena förbi-svepningar (nope/like
      // utan betyg) som får en ny chans efter ett tag — inte för något man satt
      // en siffra på. Utan det här dök betygsatta filmer upp igen efter 14 dagar.
      if (r.rating != null) {
        watchKeys.add(key);
        continue;
      }
      const recycle = recycleByUser.get(r.userId) ?? MIN_RECYCLE_DAYS;
      if (isExcludedByRecycle(r.decidedAt, recycle)) {
        watchKeys.add(key);
      } else if (r.decision === "dislike" || r.decision === "seen") {
        const ageDays = (Date.now() - r.decidedAt.getTime()) / (24 * 60 * 60 * 1000);
        // Flera medlemmar kan ha nobbat samma titel (grupp) — behåll det
        // FÄRSKASTE nejet, det ger störst straff.
        const prev = recycledAgeDays.get(key);
        if (prev === undefined || ageDays < prev) recycledAgeDays.set(key, ageDays);
      }
    }
    // Watchlist-exkludering.
    //
    // Solo: alltid exkludera medan titeln ligger kvar (avsiktlig sparning).
    //
    // Grupp: den gamla regeln exkluderade UNIONEN av allas watchlists. Med två
    // medlemmar på ~300 sparade titlar var försvann upp till 600 titlar ur
    // gruppleken — och den titel EN medlem redan sagt "den vill jag se" om är
    // rimligen den bästa kandidaten som finns, inte den sämsta. Regeln skalade
    // dessutom åt fel håll: ju mer engagerade medlemmarna var, desto mer av det
    // bästa innehållet blev osynligt.
    //
    // Nu skiljs fallen åt:
    //   ≥2 sparare → fortsatt exkluderad. Ni är redan överens, och titeln ägs av
    //                "Gemensamt i era watchlists" (app/api/group/common-watchlist,
    //                som kräver gte: 2 — samma gräns, med flit).
    //   exakt 1    → med i leken, för ALLA medlemmar. Även spararen: räknas
    //                sparningen inte som en röst (den gör den inte) måste
    //                spararen kunna rösta, annars kan titeln aldrig nå
    //                groupMatchNeed och skulle bli en återvändsgränd.
    const watchlistSaverCount = new Map<string, number>();
    if (isGroup) {
      for (const w of exclusionWatchlist) {
        const key = `${w.mediaType}_${w.tmdbId}`;
        watchlistSaverCount.set(key, (watchlistSaverCount.get(key) ?? 0) + 1);
      }
    }
    /** Titlar exakt en medlem sparat — kandidater att väva in nedan. */
    const soloSaved: { tmdbId: number; mediaType: MediaType; addedAt: Date }[] = [];
    for (const w of exclusionWatchlist) {
      const key = `${w.mediaType}_${w.tmdbId}`;
      if (isGroup && watchlistSaverCount.get(key) === 1) {
        soloSaved.push({
          tmdbId: w.tmdbId,
          mediaType: w.mediaType as MediaType,
          addedAt: w.addedAt,
        });
        continue;
      }
      watchKeys.add(key);
    }
    // Nyast sparat först — färskast avsikt, och taket nedan ska träffa rätt.
    soloSaved.sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime());

    // Genres — startade parallellt med DB-läsningen ovan.
    const [movieGenres, tvGenres] = await genreListsPromise;
    const movieIdToName = new Map(movieGenres.genres.map((g) => [g.id, g.name] as const));
    const tvIdToName = new Map(tvGenres.genres.map((g) => [g.id, g.name] as const));
    const { liked: likedGenres, disliked: dislikedGenres } = resolveGenreSets(tasteInput);

    // Hård genrefiltrering för GRUPPER: bara när gruppen själv (via kugghjulet)
    // satt explicita gillade genrer på Group.favoriteGenres — inte den
    // medlemsaggregerade fallbacken i resolveGenreSets. Detta är gruppens
    // uttryckliga val och ska begränsa TMDB-kandidatpoolen på riktigt (samma
    // sätt som Discover-fliken redan gör), i stället för att bara knuffa
    // rankingen som V1-scoringen (genreScore) gör. Solo/personlig lek berörs
    // inte — där är genren fortfarande bara en mjuk signal.
    const groupExplicitLikedGenreNames = isGroup ? groupRow?.favoriteGenres ?? [] : [];
    const movieNameToId = new Map(movieGenres.genres.map((g) => [g.name, g.id] as const));
    const tvNameToId = new Map(tvGenres.genres.map((g) => [g.name, g.id] as const));
    // Flera valda genrer = ELLER-semantik (TMDB tolkar "|" som OR, "," som AND) —
    // en titel ska räcka att matcha EN av de valda genrerna, inte alla.
    const hardFilterMovieGenres = groupExplicitLikedGenreNames
      .map((n) => movieNameToId.get(n))
      .filter((id): id is number => id != null);
    const hardFilterTvGenres = groupExplicitLikedGenreNames
      .map((n) => tvNameToId.get(n))
      .filter((id): id is number => id != null);
    const withGenresMovie = hardFilterMovieGenres.length > 0 ? hardFilterMovieGenres.join("|") : undefined;
    const withGenresTv = hardFilterTvGenres.length > 0 ? hardFilterTvGenres.join("|") : undefined;

    // Sub-genrer (lib/subgenres.ts): samma HÅRDA-filter-princip som genrerna
    // ovan, fast som TMDB keywords — och till skillnad från genrerna gäller
    // det HÄR även solo: sub-genre-valet i Profil (Profile.favoriteKeywordIds)
    // är precis lika explicit ett användarval som gruppens kugghjul, så det
    // ska begränsa TMDB-kandidatpoolen på riktigt i båda lägena. Tomt (inget
    // valt, varken solo eller grupp) = ingen keyword-filtrering alls.
    const explicitKeywordIds = isGroup
      ? groupRow?.favoriteKeywordIds ?? []
      : profile.favoriteKeywordIds ?? [];
    const withKeywords =
      explicitKeywordIds.length > 0 ? explicitKeywordIds.join("|") : undefined;

    // Startas här och inväntas efter discover-loopen, så uppslagen löper
    // parallellt med sidhämtningen i stället för att lägga sig ovanpå den.
    const watchlistCandidatesPromise =
      isGroup && soloSaved.length > 0
        ? fetchGroupWatchlistCandidates({
            saved: soloSaved,
            locale,
            region,
            usedProviderIds,
            certMax,
            wantMovie,
            wantTv,
          })
        : Promise.resolve([]);

    const pageNum = Math.max(1, page);

    // 3. TMDB Discover med inbyggd provider-filtrering! (Detta löser N+1)
    // "popularity.desc" ger alltid samma topptitlar på sida 1. En användare som
    // redan betygsatt/sparat de populäraste titlarna filtreras då bort helt
    // (baseRaw = 0 → "Slut på förslag"). Vi skannar därför flera TMDB-sidor per
    // API-sida tills vi har tillräckligt med OSEDDA kandidater.
    const CANDIDATE_TARGET = 60;
    /** Normalsteg: hur långt fram nästa API-sida börjar. */
    const PAGES_PER_REQUEST = 8;
    /**
     * Hur djupt vi FÅR gräva när allt filtreras bort. Taket på 8 sidor var en
     * hård gräns: har användaren betygsatt eller sparat de ~160 populäraste
     * titlar som matchar hens tjänster och åldersgräns blev baseRaw tom, och
     * eftersom klienten sätter `hasMore = items.length > 0` (lib/swipeDeckStore)
     * frågade den aldrig efter sida 2. Resultatet blev ett permanent
     * "Slut på förslag nu" trots tiotusentals kvarvarande titlar — värst för
     * den som testat appen mycket, alltså precis tvärtom mot vad man vill.
     *
     * Vi bryter fortfarande så fort CANDIDATE_TARGET är nått, så vanliga
     * anrop kostar lika mycket som förut (2–3 sidor). Djupet används bara när
     * filtreringen faktiskt tömmer sidorna.
     */
    const MAX_PAGES_PER_REQUEST = 40;
    const startTmdbPage =
      fromTmdbPage && fromTmdbPage > 0
        ? Math.min(fromTmdbPage, 500)
        : (pageNum - 1) * PAGES_PER_REQUEST + 1;

    const baseRaw: { id: number; tmdbType: MediaType; item: TMDBListItem }[] = [];
    const seenCandidate = new Set<string>();

    /**
     * Konsekventa nej (2026-12-12): språk/genrer användaren nästan alltid
     * nobbar (lib/genreStats.ts rejectedPatterns) stängs ute redan i
     * hämtningen, så de inte tar platser i poolen eller räknas mot
     * skanningens mål. I grupp bara det som VARJE medlem nobbar (summan av
     * allas statistik är ingen enskild persons mönster). Väntar bara på en
     * liten DB-läsning.
     */
    const rejected: RejectedPatterns | null = isGroup
      ? sharedRejectedPatterns(await loadGenreStatsPerUser(groupMemberIds))
      : rejectedPatterns(await genreStatsPromise.catch(() => ({}) as GenreStats));
    /** Lägger till en kandidat om den inte redan är sedd/vald/utestängd. */
    function pushCandidate(type: MediaType, r: TMDBListItem): boolean {
      const key = `${type}_${r.id}`;
      if (watchKeys.has(key) || seenCandidate.has(key)) return false;
      seenCandidate.add(key);
      if (rejected && matchesRejectedPattern(r, rejected)) return false;
      baseRaw.push({ id: r.id, tmdbType: type, item: r });
      return true;
    }
    /**
     * Osedda kandidater (ej återvunna) av den typ som visas. Skanningens mål
     * räknar BARA dessa: tidigare räknades återvunna dislikes in, så en
     * storswipare nådde målet på en pool som till hälften bestod av titlar
     * hen redan nobbat (benchmark 2026-12-12: 48 % av leken).
     */
    const unseenCount = () =>
      baseRaw.reduce(
        (n, c) =>
          n +
          ((!preferType || c.tmdbType === preferType) &&
          !recycledAgeDays.has(`${c.tmdbType}_${c.id}`)
            ? 1
            : 0),
        0,
      );

    // Sidorna hämtas i klumpar i stället för en i taget: djupet ovan behövs bara
    // för storswipare, men om de 40 sidorna kördes sekventiellt skulle just de
    // användarna få 40 round trips i följd. Med klumpar blir det som mest 10.
    // Concurrency-taket i lib/tmdbClient håller trycket nere.
    const PAGE_CHUNK = 4;

    type DiscoverFilters = {
      withGenresMovie?: string;
      withGenresTv?: string;
      withKeywords?: string;
    };

    async function fetchDiscoverPage(tmdbPage: number, filters: DiscoverFilters) {
      // En trasig sida får inte fälla hela leken. Tidigare bubblade ett kastat
      // discover-anrop (t.ex. TMDB 429) till yttre catch → 500 → "Slut på
      // förslag nu", trots att tidigare sidor redan gett fullt användbara
      // kandidater. Värst för mediaFilter "both", som gör dubbelt så många
      // anrop per varv. Ger ALLA sidor noll träffar landar vi i det befintliga
      // tomma läget nedan, vilket är rätt signal.
      const emptyPage = { page: tmdbPage, results: [] as TMDBListItem[], total_pages: 1 };
      return Promise.all([
        wantMovie
          ? tmdbGet<TMDBPaged<TMDBListItem>>("/discover/movie", {
              language: locale,
              // Inget `region`: det gör TMDB:s release_date regional (Shawshank blev
              // 1995, svensk premiär) och kortets år skilde sig från resten av appen.
              // Tjänstefiltret sköts av watch_region.
              watch_region: region,
              with_watch_providers: tmdbProviderString,
              // Familjefilmer (Vaiana, Kung Fu Panda m.fl.) exkluderas när
              // barn-/familjefiltret är av. TMDB saknar en ren "Kids"-genre för
              // FILM (10762 är TV-only), så Family (10751) är närmaste signal.
              // Träffar även Pixar/Ghibli-familjefilmer — de kommer tillbaka när
              // toggeln slås på.
              without_genres: showKidsContent ? undefined : "10751",
              with_genres: filters.withGenresMovie,
              with_keywords: filters.withKeywords,
              certification_country: "SE",
              "certification.lte": certMax,
              sort_by: "popularity.desc",
              page: tmdbPage,
            }, "force-cache").catch((err) => {
              console.error(`discover/movie sida ${tmdbPage} misslyckades:`, err);
              return emptyPage;
            })
          : Promise.resolve(emptyPage),
        // OBS: TMDB:s /discover/tv saknar certification-filter (endast movie),
        // så åldersgränsen (certMax) kan bara appliceras på filmer.
        wantTv
          ? tmdbGet<TMDBPaged<TMDBListItem>>("/discover/tv", {
              language: locale,
              // Inget `region`: det gör TMDB:s release_date regional (Shawshank blev
              // 1995, svensk premiär) och kortets år skilde sig från resten av appen.
              // Tjänstefiltret sköts av watch_region.
              watch_region: region,
              with_watch_providers: tmdbProviderString,
              // Barn-tv exkluderas om barnfiltret är av. 10762 (Kids) räcker
              // inte ensamt — många barnserier (Scooby-Doo, Dexters
              // laboratorium m.fl.) är bara taggade Animation+Family, så
              // Family (10751) filtreras också. Vuxenserier är i praktiken
              // aldrig Family-taggade hos TMDB, och isKidsLikely() nedan
              // fångar det som ändå slinker förbi via andra kandidatvägar.
              without_genres: showKidsContent ? undefined : "10762,10751",
              with_genres: filters.withGenresTv,
              with_keywords: filters.withKeywords,
              sort_by: "popularity.desc",
              page: tmdbPage,
            }, "force-cache").catch((err) => {
              console.error(`discover/tv sida ${tmdbPage} misslyckades:`, err);
              return emptyPage;
            })
          : Promise.resolve(emptyPage),
      ]);
    }

    /**
     * Skannar TMDB-sidor med givna filter tills `target` kandidater samlats i
     * `baseRaw`, eller `maxPages`/katalogens slut nås. Delad av strikt-passet
     * (gruppens/profilens egna genre-/nyckelordsval) och vidgnings-passen nedan
     * — de skiljer sig bara på filter och startsida, så samma paginering
     * återanvänds i stället för att dupliceras per pass. `localMaxPages` är
     * skopad till just detta anrop eftersom olika filter ger olika
     * TMDB-`total_pages` — ett vidgat pass (färre filter) har en helt annan
     * katalogstorlek än det strikta.
     */
    async function scanDiscoverPages(opts: {
      filters: DiscoverFilters;
      startPage: number;
      maxPages: number;
      target: number;
    }): Promise<number> {
      const { filters, startPage, maxPages, target } = opts;
      let scannedTo = startPage - 1;
      let localMaxPages = 1;
      outer: for (let offset = 0; offset < maxPages; offset += PAGE_CHUNK) {
        const pages: number[] = [];
        for (let i = 0; i < PAGE_CHUNK && offset + i < maxPages; i++) {
          const p = startPage + offset + i;
          if (p > 500) break; // TMDB tillåter max 500 sidor.
          if (p > localMaxPages && offset > 0) break; // Inga fler TMDB-sidor att hämta.
          pages.push(p);
        }
        if (pages.length === 0) break;

        const chunk = await Promise.all(pages.map((p) => fetchDiscoverPage(p, filters)));

        for (let i = 0; i < chunk.length; i++) {
          const [popMovie, popTv] = chunk[i];
          scannedTo = pages[i];
          localMaxPages = Math.max(localMaxPages, popMovie.total_pages ?? 1, popTv.total_pages ?? 1);

          for (const r of popMovie.results) pushCandidate("movie", r);
          for (const r of popTv.results) pushCandidate("tv", r);

          if (unseenCount() >= target) break outer;
        }

        if (scannedTo >= localMaxPages) break; // Inga fler TMDB-sidor att hämta.
      }
      return scannedTo;
    }

    // Solo med sub-genrer: strikt-passet tar halva målet, sedan ett ofiltrerat
    // pass från SAMMA sida (benchmark 2026-12-12: med 15 hårda sub-genrer
    // hittade leken aldrig Adolescence, Narcos: Mexico m.fl. — breda
    // kvalitetstitlar utan just de nyckelorden). Matchande titlar får bonus.
    const soloKeywordSplit = !isGroup && !!withKeywords;
    let scannedTo = await scanDiscoverPages({
      filters: { withGenresMovie, withGenresTv, withKeywords },
      startPage: startTmdbPage,
      maxPages: MAX_PAGES_PER_REQUEST,
      target: soloKeywordSplit ? CANDIDATE_TARGET / 2 : CANDIDATE_TARGET,
    });
    /** Kandidater som matchar ett explicit sub-genre-val (strikt-passet) — får en bonus i V1. */
    const keywordMatchKeys = withKeywords
      ? new Set(baseRaw.map((c) => `${c.tmdbType}_${c.id}`))
      : new Set<string>();
    if (soloKeywordSplit) {
      const unfilteredTo = await scanDiscoverPages({
        filters: {},
        startPage: startTmdbPage,
        maxPages: MAX_PAGES_PER_REQUEST,
        target: CANDIDATE_TARGET,
      });
      scannedTo = Math.max(scannedTo, unfilteredTo);
    }

    /**
     * Vidgning: gruppens hårda genre-/nyckelordsfilter (kugghjulet respektive
     * sub-genre-valet) kan göra TMDB-katalogen så smal att strikt-passet ovan
     * tar slut på sidor långt under CANDIDATE_TARGET — värst i grupp, där båda
     * filtren kan gälla SAMTIDIGT och exkluderingsmängden (allas röster) redan
     * är större än solo. Utan det här tömdes leken och enda vägen tillbaka var
     * att lämna swipen och trycka "Starta gruppswipe" (full omstart från
     * TMDB-sida 1, se lib/swipeDeckStore.ts ensureGroupDeck). Släpp filtren
     * stegvis — nyckelord först, sedan genre — och skanna om från sida 1 (ett
     * annat filter = en annan TMDB-fråga, sidnumren från strikt-passet betyder
     * inget här). `broadened` skickas till klienten så den kan berätta för
     * användaren att sökningen vidgades.
     *
     * Solo vidgas inte här: sedan 2026-12-12 kör solo alltid ett ofiltrerat
     * pass efter strikt-passet (se soloKeywordSplit ovan), och sub-genrerna
     * är en bonus i scoringen i stället för ett hårt filter.
     * Tröskeln räknar osett, inte hela poolen (återvunna fyllde ut den förut).
     */
    const POOL_THIN_TARGET = 30;
    const RELAX_MAX_PAGES = 20;
    const broadened = { keywords: false, genres: false };

    if (isGroup && withKeywords && unseenCount() < POOL_THIN_TARGET) {
      await scanDiscoverPages({
        filters: { withGenresMovie, withGenresTv, withKeywords: undefined },
        startPage: 1,
        maxPages: RELAX_MAX_PAGES,
        target: CANDIDATE_TARGET,
      });
      broadened.keywords = true;
    }
    if (isGroup && (withGenresMovie || withGenresTv) && unseenCount() < POOL_THIN_TARGET) {
      await scanDiscoverPages({
        filters: { withGenresMovie: undefined, withGenresTv: undefined, withKeywords: undefined },
        startPage: 1,
        maxPages: RELAX_MAX_PAGES,
        target: CANDIDATE_TARGET,
      });
      broadened.genres = true;
    }

    /* -------- Smakriktad retrieval (pass B/C) --------
     *
     * Popularitetsskanningen ovan räcker för nya användare, men en storswipare
     * som redan betat av populär-toppen på sina tjänster får en pool som
     * nästan bara består av återvunna dislikes — simuleringen i benchmarken
     * gav 17 osedda av 121 kandidater efter 40 sidor. Recycle-straffet och
     * andelstaket kan inte trolla fram osett innehåll som retrieval aldrig
     * hämtat. När poolen är svulten på osett kör vi därför riktade
     * discover-pass som gräver där användarens smak bor i stället för i
     * popularitetstoppen:
     *
     *   Pass B: användarens bästa BETEENDE-genrer (genre_stats, samma data
     *           som viktningen), sorterade på betyg i stället för popularitet.
     *   Pass C: användarens starkaste smak-keywords (taste-modellen),
     *           sorterade på röstantal.
     *
     * Båda passen behåller provider-/cert-/barnfiltren så kandidaterna är
     * lika giltiga som huvudskanningens. Allt går sedan genom exakt samma
     * scoring/straff/MMR — passen ändrar bara VAD som hittas, inte vad som
     * väljs.
     */
    const TASTE_RETRIEVAL_UNSEEN_MIN = 40;
    const TASTE_RETRIEVAL_PAGES = 2;
    const unseenAfterScan = unseenCount();
    const directedKeywords = broadened.keywords || soloKeywordSplit ? undefined : withKeywords;
    const directedMovie = wantMovie && (!preferType || preferType === "movie");
    const directedTv = wantTv && (!preferType || preferType === "tv");
    // Storswipare (2026-12-13): populärskanningen ger ofta ≥ 40 osedda, men
    // de är generiska (benchmarken: seriesvansen från plats ~40 var Emily in
    // Paris, Top Gear …). Med mycket smakdata körs de riktade passen ändå.
    const veteranRetrieval = tasteSignals >= VETERAN_SIGNALS;
    if (unseenAfterScan < TASTE_RETRIEVAL_UNSEEN_MIN || veteranRetrieval) {
      const [genreStatsEarly, tasteEarly] = await Promise.all([
        genreStatsPromise.catch(() => ({}) as GenreStats),
        tastePromise.catch(() => null),
      ]);

      // Pass B: topp-3 beteendegenrer per typ, relativt användarens snitt
      // (topRelativeGenres) — serier får egna id (Action & Adventure osv.).
      const topBehaviorGenresMovie = topRelativeGenres(genreStatsEarly, "movie", 3);
      const topBehaviorGenresTv = topRelativeGenres(genreStatsEarly, "tv", 3);

      // Pass C: topp-8 positiva smak-keywords. Respektera ett explicit
      // sub-genre-val (withKeywords) — då styr det, inte de härledda.
      const topTasteKeywords = directedKeywords
        ? []
        : Array.from(tasteEarly?.keywordW.entries() ?? [])
            .filter(([, w]) => w > 0)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([id]) => id);

      const directedQueries: { path: string; params: Record<string, string | number | undefined> }[] = [];
      const commonMovie = {
        language: locale,
        // Inget `region`: det gör TMDB:s release_date regional (Shawshank blev
        // 1995, svensk premiär) och kortets år skilde sig från resten av appen.
        // Tjänstefiltret sköts av watch_region.
        watch_region: region,
        with_watch_providers: tmdbProviderString,
        without_genres: showKidsContent ? undefined : "10751",
        certification_country: "SE",
        "certification.lte": certMax,
        "vote_count.gte": 300,
        with_keywords: directedKeywords,
      };
      const commonTv = {
        language: locale,
        // Inget `region`: det gör TMDB:s release_date regional (Shawshank blev
        // 1995, svensk premiär) och kortets år skilde sig från resten av appen.
        // Tjänstefiltret sköts av watch_region.
        watch_region: region,
        with_watch_providers: tmdbProviderString,
        without_genres: showKidsContent ? undefined : "10762,10751",
        "vote_count.gte": 150,
        with_keywords: directedKeywords,
      };
      for (let p = 1; p <= TASTE_RETRIEVAL_PAGES; p++) {
        if (directedMovie)
          for (const gid of topBehaviorGenresMovie)
            directedQueries.push({ path: "/discover/movie", params: { ...commonMovie, with_genres: String(gid), sort_by: "vote_average.desc", page: p } });
        if (directedTv)
          for (const gid of topBehaviorGenresTv)
            directedQueries.push({ path: "/discover/tv", params: { ...commonTv, with_genres: String(gid), sort_by: "vote_average.desc", page: p } });
        if (topTasteKeywords.length > 0) {
          const kw = topTasteKeywords.join("|");
          if (directedMovie)
            directedQueries.push({ path: "/discover/movie", params: { ...commonMovie, with_keywords: kw, sort_by: "vote_count.desc", page: p } });
          if (directedTv)
            directedQueries.push({ path: "/discover/tv", params: { ...commonTv, with_keywords: kw, sort_by: "vote_count.desc", page: p } });
        }
      }

      const directedResults = await Promise.all(
        directedQueries.map((q) =>
          tmdbGet<TMDBPaged<TMDBListItem>>(q.path, q.params, "force-cache").catch(() => ({
            page: 1,
            results: [] as TMDBListItem[],
          })),
        ),
      );
      for (let i = 0; i < directedResults.length; i++) {
        const type: MediaType = directedQueries[i].path === "/discover/movie" ? "movie" : "tv";
        for (const r of directedResults[i].results) pushCandidate(type, r);
      }
    }

    /* -------- Pass D: personer (2026-12-12) --------
     *
     * Regi och skådespelare väger redan i V2 (scoreTaste), men bara på
     * kandidater som RETRIEVAL råkat hitta — benchmarken visade att Fincher
     * (8/8 positiva), Nolan (10/11) och Guy Ritchie (7/8) aldrig kom med
     * eftersom deras titlar inte låg i popularitetstoppen. Ett billigt pass
     * (TMDB:s with_people, ELLER-semantik, cachat) hämtar filmer med de
     * personer användaren oftast gillar. Bara film: /discover/tv saknar
     * personfilter. Körs för alla med tillräcklig smakdata, inte bara svultna.
     */
    if (wantMovie && (!preferType || preferType === "movie")) {
      const tasteForPeople = await tastePromise.catch(() => null);
      const topPeople = Array.from(tasteForPeople?.peopleW.entries() ?? [])
        .filter(([, w]) => w > 0.25)
        .sort((a, b) => b[1] - a[1])
        .slice(0, PEOPLE_PASS_MAX)
        .map(([id]) => id);
      if (topPeople.length >= 3) {
        const res = await tmdbGet<TMDBPaged<TMDBListItem>>("/discover/movie", {
          language: locale,
          // Inget `region`: det gör TMDB:s release_date regional (Shawshank blev
          // 1995, svensk premiär) och kortets år skilde sig från resten av appen.
          // Tjänstefiltret sköts av watch_region.
          watch_region: region,
          with_watch_providers: tmdbProviderString,
          without_genres: showKidsContent ? undefined : "10751",
          certification_country: "SE",
          "certification.lte": certMax,
          "vote_count.gte": 200,
          with_people: topPeople.join("|"),
          sort_by: "vote_count.desc",
          page: 1,
        }, "force-cache").catch(() => ({ page: 1, results: [] as TMDBListItem[] }));
        for (const r of res.results) pushCandidate("movie", r);
      }
    }

    /* -------- Pass E: mer av det du älskat (2026-12-12) --------
     *
     * Popularitetsskanningen hittar det som är populärt på tjänsterna, inte
     * det som liknar det användaren älskar — benchmarken visade en generisk
     * serielek (Emily in Paris, Virgin River) för någon som älskar krim och
     * sitcoms. Här hämtas TMDB:s /recommendations för användarens starkaste
     * positiva seeds (toppbetyg, favoriter, likes). En titel som flera av hens
     * favoriter pekar på är en stark kandidat och får en bonus i V1 som växer
     * med antalet träffar. /recommendations saknar tjänstefilter, så de bästa
     * kontrolleras mot tjänster + åldersgräns med samma uppslag som gruppens
     * watchlist-kandidater (ett cachat anrop per titel). I grupp är seeds
     * hela gruppens favoriter, sparade och betyg (buildSeeds), och
     * kontrollen sker mot gruppens tjänster och yngsta medlems åldersgräns.
     */
    const seedRecHits = new Map<string, number>();
    {
      const positives = seeds
        .filter((sd) => sd.weight >= 0.6 && (!preferType || sd.type === preferType))
        .filter((sd) => (sd.type === "movie" ? wantMovie : wantTv))
        .slice(0, veteranRetrieval ? SEED_RECS_SEEDS_VETERAN : SEED_RECS_SEEDS);
      if (positives.length >= 3) {
        // Storswipare har betat av sida 1 för sina favoriter — sida 2 räknas
        // som en egen träff per seed (samma seed kan inte ge två träffar på
        // en titel, TMDB listar den bara på en sida).
        const pages = veteranRetrieval ? [1, 2] : [1];
        const lists = await Promise.all(
          positives.flatMap((sd) =>
            pages.map((page) =>
              tmdbGet<TMDBPaged<TMDBListItem>>(`/${sd.type}/${sd.id}/recommendations`, { language: locale, page }, "force-cache")
                .then((r) => ({ type: sd.type, results: r.results ?? [] }))
                .catch(() => ({ type: sd.type, results: [] as TMDBListItem[] })),
            ),
          ),
        );
        const hits = new Map<string, { type: MediaType; item: TMDBListItem; n: number }>();
        for (const l of lists) {
          for (const r of l.results) {
            const key = `${l.type}_${r.id}`;
            // Redan nobbade titlar ska inte få favoritbonusen och lyftas tillbaka.
            if (watchKeys.has(key) || recycledAgeDays.has(key)) continue;
            const minVotes = l.type === "tv" ? 100 : 200;
            if ((r.vote_count ?? 0) < minVotes || belowQualityFloor(r)) continue;
            if (!showKidsContent && isKidsLikely(r.genre_ids, l.type)) continue;
            if (rejected && matchesRejectedPattern(r, rejected)) continue;
            const h = hits.get(key);
            if (h) h.n++;
            else hits.set(key, { type: l.type, item: r, n: 1 });
          }
        }
        const ranked = Array.from(hits.entries())
          .sort(
            (a, b) =>
              b[1].n - a[1].n ||
              qualityScore(b[1].item.vote_average, b[1].item.vote_count) -
                qualityScore(a[1].item.vote_average, a[1].item.vote_count),
          )
          .slice(0, veteranRetrieval ? SEED_RECS_VERIFY_MAX_VETERAN : SEED_RECS_VERIFY_MAX);
        const verified = await fetchGroupWatchlistCandidates({
          saved: ranked.map(([, h]) => ({ tmdbId: h.item.id, mediaType: h.type })),
          locale,
          region,
          usedProviderIds,
          certMax,
          wantMovie,
          wantTv,
        }).catch(() => []);
        for (const v of verified) {
          const key = `${v.tmdbType}_${v.id}`;
          seedRecHits.set(key, hits.get(key)?.n ?? 1);
          if (seenCandidate.has(key)) continue; // redan hämtad — får ändå bonusen
          // Detaljsvaret saknar ibland språket i listform — ta det från listan.
          const listItem = hits.get(key)?.item;
          pushCandidate(v.tmdbType, { ...listItem, ...v.item, genre_ids: v.item.genre_ids ?? listItem?.genre_ids } as TMDBListItem);
        }
      }
    }

    // Väv in de titlar exakt en medlem sparat. De läggs till baseRaw och går
    // därmed genom samma V1/V2-scoring och MMR som discover-kandidaterna —
    // ingen gräddfil, de ska förtjäna sin plats. Taket hindrar att en medlem
    // med 300 sparade titlar tar över hela leken; utan det försvinner
    // upptäckten, som är resten av produkten.
    const watchlistCandidates = await watchlistCandidatesPromise;
    let injected = 0;
    for (const c of watchlistCandidates) {
      if (injected >= WATCHLIST_CANDIDATE_INJECT_MAX) break;
      const key = `${c.tmdbType}_${c.id}`;
      if (seenCandidate.has(key)) continue; // discover hann före
      seenCandidate.add(key);
      baseRaw.push(c);
      injected += 1;
    }

    // Dedupe + index
    const uniq = dedupe(baseRaw);

    // Beteendebaserade genrevikter — startade parallellt med discover ovan.
    // Blandningen: ju mer swipe-data, desto mer väger vad användaren GÖR och
    // desto mindre vad hen kryssade i under onboardingen. Benchmarken
    // 2026-08-14 (fynd 3) visade deklarerade genrer med 76–88 % negativ
    // swipe-andel — de får aldrig mer ensamma styra. Deklarationen behåller
    // dock alltid en andel (golv 55 %): den är ett aktivt val och skyddar
    // mot feedback-loopar där statistiken bara ser det den själv valt ut.
    const genreStats = await genreStatsPromise.catch(() => ({}) as GenreStats);
    const statsBlend = behaviorBlend(genreStats);
    const DECLARED_GENRE_WEIGHT = 1.6 * (1 - 0.45 * statsBlend);
    const BEHAVIOR_GENRE_WEIGHT = 2.0 * statsBlend;

    // V1-score
    type Scored = {
      key: string;
      id: number;
      type: MediaType;
      scoreV1: number;
      base: TMDBListItem;
      /** Titeln var bortsvept och har passerat recycle-fönstret (straffad + andelstak i MMR). */
      recycled: boolean;
    };
    const scoredV1: Scored[] = [];
    for (const u of uniq) {
      // Kvalitetsgolv: publikt sågade titlar (Velma-fallet) åker ut direkt.
      if (belowQualityFloor(u.item)) continue;
      // Barn-heuristik: fångar det discover-filtret missar (otaggade
      // barnserier, watchlist-injicerade kandidater i grupp).
      if (!showKidsContent && isKidsLikely(u.item.genre_ids, u.tmdbType)) continue;

      const key = `${u.tmdbType}_${u.id}`;
      const gScore = genreScore(u.item.genre_ids, movieIdToName, tvIdToName, u.tmdbType, likedGenres, dislikedGenres);
      const bScore = behavioralGenreScore(u.item.genre_ids, genreStats);
      const lScore = behavioralLanguageScore(u.item.original_language, genreStats);
      const kwBonus = keywordMatchKeys.has(`${u.tmdbType}_${u.id}`) ? KEYWORD_MATCH_BONUS : 0;
      const seedHits = seedRecHits.get(`${u.tmdbType}_${u.id}`) ?? 0;
      const seedBonus = seedHits > 0 ? SEED_REC_BONUS * Math.min(3, 1 + Math.log2(seedHits)) : 0;
      const cold = coldStartBonus(u.item.vote_average, u.item.vote_count) * (1 - tasteConfidence);
      const obscure = obscurityPenalty(u.item.vote_count, u.tmdbType) * tasteConfidence;
      const qScore = qualityScore(u.item.vote_average, u.item.vote_count);
      const rBonus = recencyBonus(yearFrom(u.item));
      const recycledAge = recycledAgeDays.get(key);
      const rPenalty = recycledAge !== undefined ? recyclePenalty(recycledAge) : 0;
      scoredV1.push({
        key,
        id: u.id,
        type: u.tmdbType,
        scoreV1:
          DECLARED_GENRE_WEIGHT * gScore +
          BEHAVIOR_GENRE_WEIGHT * bScore +
          LANGUAGE_WEIGHT * statsBlend * lScore +
          kwBonus +
          seedBonus +
          cold -
          obscure +
          qualityWeight * qScore +
          0.2 * rBonus -
          rPenalty,
        base: u.item,
        recycled: recycledAge !== undefined,
      });
    }
    scoredV1.sort((a, b) => b.scoreV1 - a.scoreV1);

    // V2 taste — uppslagen startades direkt efter DB-läsningen (tastePromise)
    // och har fått löpa parallellt med discover-skanningen ovan.
    const taste = await tastePromise;
    // Urvalet till V2/MMR: osedda först, återvunna bara upp till andelstaket.
    // Förut togs de 50 bästa V1 rakt av — med en svulten pool var hälften
    // återvunna dislikes, och MMR-taket släppte in dem ändå när osett tog slut.
    // Med preferType (solo, Film- eller Serier-filter) får den visade typen
    // hela djupet och den andra en mindre andel.
    const takeTop = (list: Scored[], n: number): Scored[] => {
      const unseen = list.filter((x) => !x.recycled).slice(0, n);
      const recycled = list
        .filter((x) => x.recycled)
        .slice(0, Math.floor(Math.max(unseen.length, 5) * RECYCLED_SHARE_MAX));
      return [...unseen, ...recycled];
    };
    const topItems = preferType
      ? [
          ...takeTop(scoredV1.filter((x) => x.type === preferType), TOP_N),
          ...takeTop(scoredV1.filter((x) => x.type !== preferType), OTHER_TYPE_N),
        ]
      : takeTop(scoredV1, TOP_N);

    // Utforskning (2026-12-12): en liten andel av leken är titlar UTANFÖR det
    // algoritmen redan tror att användaren gillar — annars lär den sig aldrig
    // något nytt och leken krymper mot samma genrer. Kandidaterna är osedda,
    // hög kvalitet (≥ 7,0 på ≥ 300 röster), utanför toppurvalet och inte i en
    // genre/ett språk användaren tydligt nobbar. De bästa på kvalitet vinner;
    // de vävs in med jämna mellanrum efter MMR (se nedan).
    const topKeySet = new Set(topItems.map((t) => t.key));
    const exploreItems = scoredV1
      .filter(
        (x) =>
          !x.recycled &&
          !topKeySet.has(x.key) &&
          (!preferType || x.type === preferType) &&
          (x.base.vote_average ?? 0) >= 7 &&
          (x.base.vote_count ?? 0) >= 300 &&
          behavioralGenreScore(x.base.genre_ids, genreStats) > -0.45 &&
          behavioralLanguageScore(x.base.original_language, genreStats) > -0.3,
      )
      .sort(
        (a, b) =>
          qualityScore(b.base.vote_average, b.base.vote_count) -
          qualityScore(a.base.vote_average, a.base.vote_count),
      )
      .slice(0, Math.ceil(TOP_N * EXPLORE_SHARE));

    type CachedFeatures = Awaited<ReturnType<typeof fetchFeatures>>;
    const featureCache = new Map<string, CachedFeatures>();
    await Promise.all(
      topItems.map(async (t) => {
        const k = `${t.type}:${t.id}:${locale}`;
        if (!featureCache.has(k)) {
          const f = await fetchFeatures(t.type, t.id, locale).catch(() => ({
            keywords: [],
            directors: [],
            cast: [],
            genres: [],
          }));
          featureCache.set(k, f);
        }
      }),
    );

    function scoreTaste(f: CachedFeatures): number {
      let s = 0;
      for (const kw of f.keywords) {
        const w = taste.keywordW.get(kw.id);
        if (w) s += 1.2 * w;
      }
      for (const p of [...f.directors, ...f.cast]) {
        const w = taste.peopleW.get(p.id);
        if (w) s += 1.4 * w;
      }
      return s;
    }

    /* -------- Franchise-straff (benchmark 2026-08-14, fynd 1/åtgärd 5) --------
     *
     * Har användaren nobbat eller betygsatt ≤6 en del av en filmserie ska inte
     * fler delar ur samma serie rekommenderas — leken hade 5× Apornas planet
     * och 3× Fantastiska vidunder till en användare som svept bort franchiserna.
     * Collection-medlemskapet slås upp per kandidat-collection (force-cache, en
     * gång per franchise totalt) och jämförs mot användarens negativa filmer.
     * Gäller bara film — TMDB har inga collections för TV.
     */
    const FRANCHISE_PENALTY = 1.8;
    const negativeMovieIds = new Set<number>();
    for (const r of exclusionRatings) {
      if (r.mediaType !== "movie") continue;
      if (r.decision === "dislike" || (r.rating != null && r.rating <= 6)) {
        negativeMovieIds.add(r.tmdbId);
      }
    }

    type TMDBCollection = { parts?: { id: number }[] };
    const collectionIds = new Set<number>();
    for (const t of topItems) {
      if (t.type !== "movie") continue;
      const f = featureCache.get(`${t.type}:${t.id}:${locale}`);
      if (f?.collectionId) collectionIds.add(f.collectionId);
    }
    /** Collections där minst en del är nobbad/lågt betygsatt. */
    const taintedCollections = new Set<number>();
    if (negativeMovieIds.size > 0 && collectionIds.size > 0) {
      await Promise.all(
        Array.from(collectionIds).map(async (cid) => {
          const col = await tmdbGet<TMDBCollection>(`/collection/${cid}`, {}, "force-cache").catch(
            () => null,
          );
          if (col?.parts?.some((p) => negativeMovieIds.has(p.id))) {
            taintedCollections.add(cid);
          }
        }),
      );
    }

    // Slutscore V3 (Förenklad! Providers är redan garanterade via TMDB)
    type ScoredFinal = {
      id: number;
      type: MediaType;
      base: TMDBListItem;
      scoreFinal: number;
      /** Enbart smakdelen — grinden för "Toppmatch", se lib/tasteFeature.ts. */
      scoreTasteOnly: number;
      kwSet: Set<number>;
      genSet: Set<number>;
      features: CachedFeatures;
      /** Se Scored.recycled — styr andelstaket i MMR-urvalet nedan. */
      recycled: boolean;
    };

    // Animationsstil: genren "Animation" är EN bucket hos TMDB men två världar i
    // praktiken (Ghibli ≠ Disney). animeAffinity är härledd ur seeds; på animerade
    // kandidater skjuter den anime upp/ner efter smak och västerländskt åt andra
    // hållet (dämpat — att älska anime betyder inte att man hatar Pixar).
    // Vikten 1.5 är i klass med V1:s genreterm (1.6 × ±1), så stilen kan faktiskt
    // vända ordningen mellan två animerade titlar — men inte begrava kvalitet.
    const ANIME_STYLE_WEIGHT = 1.5;
    const WESTERN_COUNTERWEIGHT = -0.6;
    // Vikt för härledda genrer (från betyg). Något under V1:s deklarerade
    // genreterm (1.6) — ett aktivt profilval väger tyngre än en härledd signal —
    // men tydligt nog att "du sätter alltid 9 på thrillers" märks utan att du
    // kryssat i genren.
    const DERIVED_GENRE_WEIGHT = 1.2;
    function styleAdjustment(base: TMDBListItem, f: CachedFeatures): number {
      if (taste.animeAffinity === 0) return 0;
      const animated =
        (base.genre_ids ?? []).includes(ANIMATION_GENRE_ID) ||
        f.genres.some((g) => g.id === ANIMATION_GENRE_ID);
      if (!animated) return 0;
      const isAnime = hasAnimeMarker(f.keywords) || base.original_language === "ja";
      return ANIME_STYLE_WEIGHT * taste.animeAffinity * (isAnime ? 1 : WESTERN_COUNTERWEIGHT);
    }

    const scoredFinal: ScoredFinal[] = [];
    for (const s of topItems) {
      const f = featureCache.get(`${s.type}:${s.id}:${locale}`) ?? {
        keywords: [],
        directors: [],
        cast: [],
        genres: [],
      };
      const tasteOnly = scoreTaste(f);
      const franchisePenalty =
        s.type === "movie" && f.collectionId && taintedCollections.has(f.collectionId)
          ? FRANCHISE_PENALTY
          : 0;

      scoredFinal.push({
        id: s.id,
        type: s.type,
        base: s.base,
        scoreFinal:
          s.scoreV1 +
          tasteWeight * tasteOnly +
          styleAdjustment(s.base, f) +
          // Genrer HÄRLEDDA ur betyg (utöver profilens deklarerade). Rent additivt:
          // taste.genreW är tom utan seeds → 0, så nya användare påverkas inte.
          // Skalas med smak-konfidensen så det växer i takt med att data samlas.
          DERIVED_GENRE_WEIGHT *
            tasteConfidence *
            ((s.base.genre_ids ?? []).reduce((sum, gid) => sum + (taste.genreW.get(gid) ?? 0), 0)) -
          franchisePenalty,
        scoreTasteOnly: tasteOnly,
        kwSet: new Set(f.keywords.map((kw) => kw.id)),
        genSet: new Set((s.base.genre_ids ?? []) as number[]),
        features: f,
        recycled: s.recycled,
      });
    }

    // Diversifiering (MMR) + andelstak för återvunna titlar: högst
    // RECYCLED_SHARE_MAX av leken får vara tidigare bortsvept, oavsett score.
    // Taket är HÅRT sedan 2026-12-12 — förut släpptes återvunna in när osett
    // tog slut, och för en storswipare blev 48 % av leken gamla nej. Hellre en
    // kortare sida (klienten hämtar nästa) än en lek full av titlar man nobbat.
    const lambda = 0.3;
    const K = Math.min(100, scoredFinal.length);
    const recycledMax = Math.ceil(K * RECYCLED_SHARE_MAX);
    let recycledSelected = 0;
    const selected: ScoredFinal[] = [];
    const pool = [...scoredFinal].sort((a, b) => b.scoreFinal - a.scoreFinal);

    while (selected.length < K && pool.length > 0) {
      const recycledCapped = recycledSelected >= recycledMax;
      let bestIdx = -1;
      let bestScore = -Infinity;
      for (let i = 0; i < pool.length; i++) {
        const cand = pool[i];
        if (recycledCapped && cand.recycled) continue;
        let sim = 0;
        for (const s of selected) {
          const a = cand.kwSet.size ? cand.kwSet : cand.genSet;
          const b = s.kwSet.size ? s.kwSet : s.genSet;
          sim = Math.max(sim, jaccard(a, b));
        }
        const mmr = cand.scoreFinal - lambda * sim;
        if (mmr > bestScore) {
          bestScore = mmr;
          bestIdx = i;
        }
      }
      if (bestIdx === -1) break; // bara överkvoterade återvunna kvar
      if (pool[bestIdx].recycled) recycledSelected++;
      selected.push(pool[bestIdx]);
      pool.splice(bestIdx, 1);
    }

    // Väv in utforskningen: var EXPLORE_EVERY:e plats, med start på plats 6
    // (de första korten ska vara säkra träffar).
    if (exploreItems.length > 0) {
      const emptyFeatures = { keywords: [], directors: [], cast: [], genres: [] } as CachedFeatures;
      let pos = 5;
      for (const x of exploreItems) {
        if (pos > selected.length) break;
        selected.splice(pos, 0, {
          id: x.id,
          type: x.type,
          base: x.base,
          scoreFinal: x.scoreV1,
          scoreTasteOnly: 0,
          kwSet: new Set(),
          genSet: new Set((x.base.genre_ids ?? []) as number[]),
          features: emptyFeatures,
          recycled: false,
        });
        pos += EXPLORE_EVERY;
      }
    }

    const genreMaps = { movieIdToName, tvIdToName };
    const items: UnifiedItem[] = selected.map((s) => {
      const genreHits = genreScoreNames(
        s.base.genre_ids,
        s.type,
        genreMaps,
        likedGenres,
        dislikedGenres,
      );
      const evidence = buildMatchEvidence({ taste, features: s.features, genreHits });

      const reasons = shouldShowSwipeReasons(s.id, s.type, SWIPE_REASONS_SHOW_RATE)
        ? evidence.map((e) => e.label)
        : undefined;

      // Toppmatch bara i solo: i grupp betyder "match" att flera gillat samma titel,
      // och två sorters match i samma flöde vore förvirrande.
      // Genreträffar räknas inte som bevis — de är valda i profilen, inte härledda.
      const derivedEvidence = evidence.filter((e) => e.kind !== "genre");
      const isTopMatch =
        !isGroup &&
        s.scoreTasteOnly >= TOPMATCH_MIN_TASTE_SCORE &&
        derivedEvidence.length >= TOPMATCH_MIN_EVIDENCE;

      return {
        id: s.id,
        tmdbType: s.type,
        title: pickTitle(s.base),
        year: yearFrom(s.base),
        poster_path: s.base.poster_path ?? null,
        vote_average: s.base.vote_average,
        ...(reasons && reasons.length > 0 ? { reasons } : {}),
        ...(isTopMatch ? { topMatch: { evidence: derivedEvidence.slice(0, 3) } } : {}),
        ...(withEvidence ? { evidence } : {}),
      };
    });

    // Osynlig IMDb-fallback (lib/omdbRating.ts): fyller i vote_average för de
    // kort där TMDB:s eget saknas/är opålitligt (för få röster). Körs EFTER
    // MMR-urvalet — bara på de ~K titlar som faktiskt hamnar i leken, inte
    // hela kandidatpoolen — och är alltid en no-op utan OMDB_API_KEY. Kommande
    // titlar (lib/upcomingTitles.ts) vävs in senare i app/api/recs/unified/
    // route.ts, EFTER det här steget, så de träffas aldrig här — precis rätt,
    // de saknar rating av en legitim anledning (ännu ej släppta).
    // "items" och "selected" har samma ordning (samma .map ovan), så
    // vote_count kan paras ihop index-för-index.
    const ratingFillCards = items.map((it, i) => ({
      tmdbId: it.id,
      mediaType: it.tmdbType,
      rating: it.vote_average ?? null,
      voteCount: selected[i]?.base.vote_count ?? null,
    }));
    await fillMissingRatings(ratingFillCards);
    for (let i = 0; i < items.length; i++) {
      const filled = ratingFillCards[i].rating;
      if (filled != null) items[i].vote_average = filled;
    }

    // Förturen: väntar högst till LEAD_BUDGET_MS efter anropets start (oftast
    // redan klar, eftersom pipelinen ovan tar längre). För sent = ingen förtur.
    const leadWaitMs = Math.max(0, LEAD_BUDGET_MS - (Date.now() - leadStartedAt));
    const lead = await Promise.race([
      leadPromise,
      new Promise<UnifiedItem[]>((resolve) => setTimeout(() => resolve([]), leadWaitMs)),
    ]);
    let finalItems = items;
    if (lead.length > 0) {
      const leadIds = new Set(lead.map((it) => `${it.tmdbType}_${it.id}`));
      finalItems = [...lead, ...items.filter((it) => !leadIds.has(`${it.tmdbType}_${it.id}`))];
    }

    return {
      ok: true,
      mode: isGroup ? "group" : "individual",
      group: isGroup ? { code: groupCode as string, strictProviders } : null,
      language: locale,
      region,
      usedProviderIds,
      mediaFilter,
      items: finalItems,
      nextTmdbPage: Math.min(scannedTo + 1, 501),
      broadened,
    };
  } catch (err) {
    console.error("computeUnifiedRecs error:", err);
    return fail(await apiMsg("internalError"), 500);
  }
}
