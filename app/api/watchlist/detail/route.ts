export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';

import { tmdbLanguageFromCookies } from "@/lib/tmdbLanguage";
import { pickTrailer, VIDEO_APPEND_PARAMS, VIDEO_LANGUAGE_PARAM, type TmdbVideo } from "@/lib/tmdbVideos";

const TMDB_BASE = 'https://api.themoviedb.org/3';

async function tmdbGet<T>(path: string, query: string): Promise<T> {
  const v4 = process.env.TMDB_V4_TOKEN ?? process.env.TMDB_v4_TOKEN;
  const v3 = process.env.TMDB_API_KEY;
  const headersObj: Record<string, string> = {};
  const sep = path.includes('?') ? '&' : '?';
  let url = `${TMDB_BASE}${path}${sep}${query}`;
  if (v4) headersObj.Authorization = `Bearer ${v4}`;
  if (!v4 && v3) url += `${sep.includes('?') ? '' : ''}${query ? '&' : ''}api_key=${v3}`;
  if (!v4 && !v3) throw new Error('TMDB credentials missing');
  const res = await fetch(url, { headers: headersObj, cache: 'no-store' });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return (await res.json()) as T;
}

type Common = {
  genres?: { id: number; name: string }[];
  backdrop_path?: string | null;
  videos?: { results?: TmdbVideo[] };
};

type MovieDetail = Common & {
  overview?: string;
  vote_average?: number;
  vote_count?: number;
  runtime?: number;
};

type TvDetail = Common & {
  overview?: string;
  vote_average?: number;
  vote_count?: number;
  episode_run_time?: number[];
};

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const type = searchParams.get('type'); // movie|tv
    if (!id || (type !== 'movie' && type !== 'tv')) {
      return NextResponse.json({ ok: false, message: 'Missing id or invalid type.' }, { status: 400 });
    }

    const language = await tmdbLanguageFromCookies();

    // 1) Försök på användarens språk. Videor följer med (filmkortets trailer)
    //    — include_video_language, annars filtreras de på språket och svenska
    //    trailers är sällsynta.
    const extra = `append_to_response=${VIDEO_APPEND_PARAMS}&include_video_language=${encodeURIComponent(VIDEO_LANGUAGE_PARAM)}`;
    const first = await tmdbGet<MovieDetail | TvDetail>(`/${type}/${id}`, `language=${encodeURIComponent(language)}&${extra}`);
    let data = first;
    let overview = data?.overview;

    // 2) Fallback till engelska om saknas
    if (!overview) {
      data = await tmdbGet<MovieDetail | TvDetail>(`/${type}/${id}`, `language=en-US`);
      overview = data?.overview;
    }
    const genres = (first?.genres ?? []).map((g) => g.name).filter(Boolean);
    const backdropPath = first?.backdrop_path ?? null;
    const trailer = pickTrailer(first?.videos?.results);

    const runtime = type === 'movie' ? (data as MovieDetail)?.runtime : undefined;
    const episode_run_time = type === 'tv' ? (data as TvDetail)?.episode_run_time : undefined;

    const voteAverage =
      typeof data?.vote_average === 'number' && (data.vote_count ?? 0) > 0 ? data.vote_average : null;

    return NextResponse.json(
      { overview, runtime, episode_run_time, voteAverage, genres, backdropPath, trailer },
      { status: 200 }
    );
  } catch (e) {
    console.error('[detail GET] ', e);
    return NextResponse.json({}, { status: 200 });
  }
}
