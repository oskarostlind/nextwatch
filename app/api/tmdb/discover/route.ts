import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "../../../../lib/prisma";
import { tmdbLanguageFromCookies } from "@/lib/tmdbLanguage";
import { fillMissingRatings } from "@/lib/omdbRating";
import { titlesWithPeople, tmdbGet } from "@/lib/tmdbPeople";
import { SERVICE_MONETIZATION, isOnServices, parseServices, serviceProviderIds } from "@/lib/discoverServices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Item = {
  id: number;
  title: string;
  posterPath: string | null;
  year: string | null;
  voteAverage: number | null;
  mediaType: "movie" | "tv";
};

type TMDBResult = {
  id: number;
  title?: string;
  name?: string;
  poster_path?: string | null;
  release_date?: string | null;
  first_air_date?: string | null;
  vote_average?: number | null;
  vote_count?: number | null;
};

type TMDBResp = {
  page?: number;
  total_pages?: number;
  results?: TMDBResult[];
};

const TMDB = "https://api.themoviedb.org/3";
const H = { Authorization: `Bearer ${process.env.TMDB_V4_TOKEN!}` };

// IMDb-style Bayesian weighted rating so a single 10.0 vote can't outrank a
// classic with thousands of votes. m/C are TMDB-scale (not IMDb's own
// m=25000, which assumes IMDb's much larger vote counts).
const RANK_MIN_VOTES = Number(process.env.NW_RANK_MIN_VOTES) || 300;
const RANK_MEAN = Number(process.env.NW_RANK_MEAN) || 6.9;

function weightedRating(voteCount: number, voteAverage: number): number {
  const v = voteCount;
  const m = RANK_MIN_VOTES;
  return (v / (v + m)) * voteAverage + (m / (v + m)) * RANK_MEAN;
}

function yearFrom(d: string | null | undefined): string | null {
  if (!d) return null;
  const y = d.slice(0, 4);
  return /^\d{4}$/.test(y) ? y : null;
}

export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const type = (url.searchParams.get("type") || "movie").toLowerCase() as "movie" | "tv";
    const page = Math.max(1, Number(url.searchParams.get("page") || "1"));
    const sortBy = url.searchParams.get("sort_by") || "popularity.desc";
    const withGenres = url.searchParams.get("with_genres") || "";
    // Sub-genre-filtrering (lib/subgenres.ts): TMDB keyword-id:n, kommatecknade
    // från klienten men OR-semantik (pipe) i TMDB:s eget API, precis som genrer.
    const withKeywords = (url.searchParams.get("with_keywords") || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join("|");
    // Streamingtjänster (nycklar ur lib/providers.ts). Flera = någon av dem.
    const services = parseServices(url.searchParams.get("services"));
    // Personfilter (skådis/regi): TMDB person-id:n, max 3. Alla måste vara med.
    const withPeople = (url.searchParams.get("with_people") || "")
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 3);
    // Personer valda via "Regi": bara deras regi räknas (inte roller/manus).
    const directing = new Set(
      (url.searchParams.get("directing") || "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => withPeople.includes(n))
    );

    // Default region/language; override från cookies (i första hand) eller profil
    let region = "SE";

    const c = await cookies();
    const uid = c.get("nw_uid")?.value;
    // Cookie-först: middleware.ts stämplar nw_locale/nw_region på VARJE
    // request, så Prisma-uppslaget behövs bara när cookies saknas (t.ex. en
    // gammal klient). Sparar en Neon-rundresa per discover-sida.
    const cookieRegion = c.get("nw_region")?.value || "";
    // Språket följer gränssnittsvalet; regionen förblir geografisk.
    const language = await tmdbLanguageFromCookies();
    if (cookieRegion) region = cookieRegion;
    if (uid && !cookieRegion) {
      const p = await prisma.profile.findUnique({
        where: { userId: uid },
        select: { region: true },
      });
      if (!cookieRegion && p?.region) region = p.region;
    }

    const providerIds = services.length ? await serviceProviderIds(services, type, region) : null;

    if (withPeople.length > 0) {
      return NextResponse.json(await peoplePage(withPeople, directing, type, language, sortBy, withGenres, withKeywords, page, region, providerIds));
    }

    const qs = new URLSearchParams({
      include_adult: "false",
      language,
      region,
      sort_by: sortBy,
      page: String(page),
      with_genres: withGenres,
      with_watch_monetization_types: providerIds ? SERVICE_MONETIZATION.join("|") : "flatrate",
      watch_region: region,
    });
    if (withKeywords) qs.set("with_keywords", withKeywords);
    // "Nyast" ska vara det som kommit ut, inte titlar med premiär om flera
    // år (de saknar betyg och tjänst och toppade listan).
    if (sortBy === "primary_release_date.desc" || sortBy === "first_air_date.desc") {
      const today = new Date().toISOString().slice(0, 10);
      qs.set(type === "tv" ? "first_air_date.lte" : "primary_release_date.lte", today);
    }
    const isHighestRated = sortBy === "vote_average.desc";
    if (isHighestRated) {
      // Hard eligibility floor: excludes near-zero-vote titles from TMDB's
      // result set entirely, so they never even occupy a page slot.
      qs.set("vote_count.gte", String(RANK_MIN_VOTES));
    }
    if (providerIds) qs.set("with_watch_providers", [...providerIds].join("|"));

    const r = await fetch(`${TMDB}/discover/${type}?${qs.toString()}`, { headers: H, next: { revalidate: 60 } });
    if (!r.ok) {
      const txt = await r.text();
      return NextResponse.json({ ok: false, error: `TMDb error ${r.status}: ${txt}` }, { status: 500 });
    }

    const d = (await r.json()) as TMDBResp;
    let results = d.results || [];
    if (isHighestRated) {
      // Re-rank this page by the weighted score; the raw vote_average is
      // still what gets displayed on the card (see fmtRating in the client).
      results = [...results].sort(
        (a, b) =>
          weightedRating(b.vote_count ?? 0, b.vote_average ?? 0) -
          weightedRating(a.vote_count ?? 0, a.vote_average ?? 0)
      );
    }
    const items: Item[] = results.map((it): Item => ({
      id: it.id,
      mediaType: type,
      title: it.title ?? it.name ?? "",
      posterPath: it.poster_path ?? null,
      year: type === "movie" ? yearFrom(it.release_date) : yearFrom(it.first_air_date),
      voteAverage: it.vote_average ?? null,
    }));

    // Osynlig IMDb-fallback (lib/omdbRating.ts): fyller i voteAverage för kort
    // där TMDB:s eget saknas/är opålitligt (för få röster). No-op utan
    // OMDB_API_KEY, kastar aldrig. "items" och "results" har samma ordning
    // (samma .map ovan), så vote_count kan paras ihop index-för-index.
    const ratingFillCards = items.map((it, i) => ({
      tmdbId: it.id,
      mediaType: type,
      rating: it.voteAverage,
      voteCount: results[i]?.vote_count ?? null,
    }));
    await Promise.all([fillMissingRatings(ratingFillCards), latinTitles(items, type)]);
    for (let i = 0; i < items.length; i++) {
      const filled = ratingFillCards[i].rating;
      if (filled != null) items[i].voteAverage = filled;
    }

    return NextResponse.json({
      ok: true,
      page: d.page ?? 1,
      totalPages: d.total_pages ?? 1,
      items,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}

const PAGE_SIZE = 20;

/**
 * TMDB faller tillbaka på originaltiteln när en översättning saknas — för t.ex.
 * tamilska filmer blir det en titel ingen här kan läsa. Sådana hämtas om på
 * engelska (högst 6 per sida, cachat ett dygn); misslyckas det står originalet kvar.
 */
const LATIN = /[A-Za-zÀ-ɏ0-9]/;
async function latinTitles(items: { id: number; title: string }[], type: "movie" | "tv") {
  const todo = items.filter((it) => it.title && !LATIN.test(it.title)).slice(0, 6);
  await Promise.all(
    todo.map(async (it) => {
      try {
        const r = await fetch(`${TMDB}/${type}/${it.id}?language=en-US`, { headers: H, next: { revalidate: 86400 } });
        if (!r.ok) return;
        const d = (await r.json()) as { title?: string; name?: string };
        const en = (type === "tv" ? d.name : d.title) ?? "";
        if (en && LATIN.test(en)) it.title = en;
      } catch {
        /* originaltiteln står kvar */
      }
    })
  );
}

/**
 * Titlar med valda personer, ur personernas egna credits (lib/tmdbPeople.ts).
 * Hela filmografin visas, inte bara det som streamas: den som filtrerar på en
 * person vill se allt hen gjort, kortet visar var det finns. Väljs även
 * tjänster begränsas listan till dem.
 */
async function peoplePage(
  personIds: number[],
  directing: ReadonlySet<number>,
  type: "movie" | "tv",
  language: string,
  sortBy: string,
  withGenres: string,
  withKeywords: string,
  page: number,
  region: string,
  providerIds: ReadonlySet<number> | null
) {
  const genres = withGenres
    .split(",")
    .map((g) => Number(g))
    .filter((n) => Number.isInteger(n) && n > 0);
  let list = await titlesWithPeople(personIds, type, language, directing);
  if (genres.length) list = list.filter((t) => genres.every((g) => t.genre_ids.includes(g)));
  // Sub-genrer (TMDB-nyckelord, ELLER som i discover): credits saknar nyckelord,
  // så de hämtas per titel. En personfilmografi är liten; taket skyddar ändå.
  const keywords = new Set(withKeywords.split("|").map(Number).filter((n) => Number.isInteger(n) && n > 0));
  if (keywords.size) {
    const pool = [...list].sort((a, b) => b.popularity - a.popularity).slice(0, 80);
    const hits = await Promise.all(
      pool.map(async (t) => {
        try {
          const d = await tmdbGet<{ keywords?: { id: number }[]; results?: { id: number }[] }>(
            `/${type}/${t.id}/keywords`,
            86400
          );
          return (d.keywords ?? d.results ?? []).some((k) => keywords.has(k.id)) ? t : null;
        } catch {
          return null;
        }
      })
    );
    list = hits.filter((t): t is NonNullable<typeof t> => t !== null);
  }
  // Credits säger inget om var titeln finns — slås upp per titel, samma tak som ovan.
  if (providerIds) {
    const pool = [...list].sort((a, b) => b.popularity - a.popularity).slice(0, 80);
    const on = await Promise.all(pool.map((t) => isOnServices(type, t.id, region, providerIds).catch(() => false)));
    list = pool.filter((_, i) => on[i]);
  }
  if (sortBy === "vote_average.desc") {
    // Samma tanke som golvet i vanliga discover, fast lägre: en filmografi är
    // kort, och 300 röster skulle tömma listan för mindre kända personer.
    list = list.filter((t) => (t.vote_count ?? 0) >= 50);
    list.sort(
      (a, b) =>
        weightedRating(b.vote_count ?? 0, b.vote_average ?? 0) - weightedRating(a.vote_count ?? 0, a.vote_average ?? 0)
    );
  } else if (sortBy.startsWith("first_air_date") || sortBy.startsWith("primary_release_date")) {
    list.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  } else {
    list.sort((a, b) => b.popularity - a.popularity);
  }
  const totalPages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const items: Item[] = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((t) => ({
    id: t.id,
    mediaType: type,
    title: t.title,
    posterPath: t.poster_path,
    year: yearFrom(t.date),
    voteAverage: (t.vote_count ?? 0) > 0 ? t.vote_average : null,
  }));
  return { ok: true, page, totalPages, items };
}
