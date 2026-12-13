// lib/tmdbPeople.ts
//
// Skådespelare/regissör: rollista per titel, personsök och "titlar med de här
// personerna". Delas av /api/tmdb/credits, /api/tmdb/person-search och
// /api/tmdb/discover (with_people). Alla anrop går genom tmdbFetch (tak + retry).

import { tmdbFetch } from "@/lib/tmdbClient";

const TMDB_BASE = "https://api.themoviedb.org/3";

export async function tmdbGet<T>(path: string, revalidate = 3600): Promise<T> {
  const v4 = process.env.TMDB_V4_TOKEN ?? process.env.TMDB_v4_TOKEN;
  const v3 = process.env.TMDB_API_KEY;
  const headers: Record<string, string> = {};
  let url = `${TMDB_BASE}${path}`;
  if (v4) headers.Authorization = `Bearer ${v4}`;
  else if (v3) url += `${path.includes("?") ? "&" : "?"}api_key=${v3}`;
  else throw new Error("TMDB credentials missing");
  const res = await tmdbFetch(url, { headers, next: { revalidate } });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return (await res.json()) as T;
}

export type PersonRef = {
  id: number;
  name: string;
  /** Full bild-URL (w185) eller null. */
  profile: string | null;
  /** Vald via "Regi"/"Skapad av": filtrera bara på titlar personen regisserat/skapat. */
  role?: "directing";
};

export type CastMember = PersonRef & { character: string | null };

export type TitleCredits = {
  /** Film: regissör(er). Serie: skapare. */
  directors: PersonRef[];
  cast: CastMember[];
};

export type PersonHit = PersonRef & {
  department: "directing" | "acting" | "other";
  knownFor: string[];
};

export function profileUrl(p: string | null | undefined): string | null {
  return p ? `https://image.tmdb.org/t/p/w185${p}` : null;
}

type RawCast = { id: number; name: string; character?: string | null; profile_path?: string | null; order?: number };
type RawCrew = { id: number; name: string; job?: string; profile_path?: string | null };

/** Antologier (Paris je t'aime m.fl.) kan ha 20 regissörer: taket skyddar
 *  bara mot det. Fyra eller fem är vanligt (Four Rooms, Sin City) och ALLA
 *  ska med — annars syns titeln i Discover under en regissör som saknas på
 *  kortet. Kortet fäller ihop långa listor själv (TitleCreditsBlock). */
const MAX_DIRECTORS = 12;

export async function getTitleCredits(id: number, type: "movie" | "tv", language: string): Promise<TitleCredits> {
  if (type === "movie") {
    const d = await tmdbGet<{ cast?: RawCast[]; crew?: RawCrew[] }>(
      `/movie/${id}/credits?language=${encodeURIComponent(language)}`
    );
    const seen = new Set<number>();
    const directors = (d.crew ?? [])
      .filter((c) => c.job === "Director" && !seen.has(c.id) && seen.add(c.id))
      .slice(0, MAX_DIRECTORS)
      .map((c) => ({ id: c.id, name: c.name, profile: profileUrl(c.profile_path) }));
    return { directors, cast: topCast(d.cast ?? []) };
  }
  // Serie: aggregate_credits ger rollistan över alla säsonger (credits bara senaste).
  const [show, agg] = await Promise.all([
    tmdbGet<{ created_by?: { id: number; name: string; profile_path?: string | null }[] }>(
      `/tv/${id}?language=${encodeURIComponent(language)}`
    ),
    tmdbGet<{ cast?: (RawCast & { roles?: { character?: string }[] })[] }>(
      `/tv/${id}/aggregate_credits?language=${encodeURIComponent(language)}`
    ),
  ]);
  const directors = (show.created_by ?? [])
    .slice(0, MAX_DIRECTORS)
    .map((c) => ({ id: c.id, name: c.name, profile: profileUrl(c.profile_path) }));
  const cast = (agg.cast ?? []).map((c) => ({ ...c, character: c.roles?.[0]?.character ?? null }));
  return { directors, cast: topCast(cast) };
}

function topCast(cast: RawCast[]): CastMember[] {
  return [...cast]
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .slice(0, 5)
    .map((c) => ({ id: c.id, name: c.name, character: c.character || null, profile: profileUrl(c.profile_path) }));
}

type RawPerson = {
  id: number;
  name: string;
  profile_path?: string | null;
  known_for_department?: string;
  popularity?: number;
  known_for?: { title?: string; name?: string }[];
};

export async function searchPeople(q: string, language: string): Promise<PersonHit[]> {
  const d = await tmdbGet<{ results?: RawPerson[] }>(
    `/search/person?query=${encodeURIComponent(q)}&include_adult=false&language=${encodeURIComponent(language)}&page=1`,
    600
  );
  return (d.results ?? [])
    .filter((p) => p.known_for_department === "Acting" || p.known_for_department === "Directing" || (p.popularity ?? 0) > 2)
    .slice(0, 8)
    .map((p) => ({
      id: p.id,
      name: p.name,
      profile: profileUrl(p.profile_path),
      department:
        p.known_for_department === "Directing" ? "directing" : p.known_for_department === "Acting" ? "acting" : "other",
      knownFor: (p.known_for ?? [])
        .map((k) => k.title ?? k.name ?? "")
        .filter(Boolean)
        .slice(0, 2),
    }));
}

// ── Titlar med vissa personer ───────────────────────────────────────────────
// TMDB:s /discover/tv saknar with_people, och /discover/movie räknar ALLA
// crew-jobb (Nolan som producent på Man of Steel). Därför tas titlarna från
// personernas egna credits, filtreras på roller som gör titeln till "deras",
// och snittas (alla valda personer måste vara med).

type RawCredit = {
  id: number;
  title?: string;
  name?: string;
  poster_path?: string | null;
  release_date?: string | null;
  first_air_date?: string | null;
  vote_average?: number | null;
  vote_count?: number | null;
  popularity?: number | null;
  genre_ids?: number[];
  episode_count?: number;
  character?: string | null;
  job?: string;
};

/** Pratshow, nyheter, reality: gästframträdanden hör inte hemma i en filmografi. */
const TV_NOISE_GENRES = new Set([10767, 10763, 10764]);
/** Roller där personen spelar sig själv (dokumentärer, galor). */
const SELF_ROLE = /^(self|himself|herself|themselves|narrator)\b/i;
const MOVIE_CREW_JOBS = new Set(["Director", "Screenplay", "Writer", "Story"]);
const TV_CREW_JOBS = new Set(["Creator", "Director", "Executive Producer"]);

export type PersonTitle = {
  id: number;
  title: string;
  poster_path: string | null;
  date: string | null;
  vote_average: number | null;
  vote_count: number | null;
  popularity: number;
  genre_ids: number[];
};

const DIRECTING_JOBS = { movie: new Set(["Director"]), tv: new Set(["Creator", "Director"]) };

export async function titlesWithPeople(
  personIds: number[],
  type: "movie" | "tv",
  language: string,
  /** Personer valda som regissör: bara deras regi räknas, inte roller eller manus. */
  directingIds: ReadonlySet<number> = new Set()
): Promise<PersonTitle[]> {
  const path = type === "tv" ? "tv_credits" : "movie_credits";
  const lists = await Promise.all(
    personIds.map((pid) =>
      tmdbGet<{ cast?: RawCredit[]; crew?: RawCredit[] }>(
        `/person/${pid}/${path}?language=${encodeURIComponent(language)}`
      )
    )
  );
  const jobs = type === "tv" ? TV_CREW_JOBS : MOVIE_CREW_JOBS;
  const perPerson = lists.map((l, i) => {
    const m = new Map<number, RawCredit>();
    if (directingIds.has(personIds[i])) {
      for (const c of l.crew ?? []) {
        if (c.job && DIRECTING_JOBS[type].has(c.job)) m.set(c.id, c);
      }
      return m;
    }
    for (const c of l.cast ?? []) {
      if (c.character && SELF_ROLE.test(c.character.trim())) continue;
      // En enstaka gästroll i en serie räknas inte.
      if (type === "tv" && (c.episode_count ?? 0) < 2) continue;
      m.set(c.id, c);
    }
    for (const c of l.crew ?? []) {
      if (c.job && jobs.has(c.job)) m.set(c.id, c);
    }
    return m;
  });
  const [first, ...rest] = perPerson;
  if (!first) return [];
  const out: PersonTitle[] = [];
  for (const [id, c] of first) {
    if (!rest.every((m) => m.has(id))) continue;
    const genres = c.genre_ids ?? [];
    if (type === "tv" && genres.some((g) => TV_NOISE_GENRES.has(g))) continue;
    out.push({
      id,
      title: (type === "tv" ? c.name : c.title) ?? c.title ?? c.name ?? "",
      poster_path: c.poster_path ?? null,
      date: (type === "tv" ? c.first_air_date : c.release_date) || null,
      vote_average: c.vote_average ?? null,
      vote_count: c.vote_count ?? null,
      popularity: c.popularity ?? 0,
      genre_ids: genres,
    });
  }
  return out;
}
