// GET /api/tmdb/person-search?q= → skådespelare/regissörer att filtrera Discover på.
import { NextResponse } from "next/server";
import { tmdbLanguageFromCookies } from "@/lib/tmdbLanguage";
import { searchPeople } from "@/lib/tmdbPeople";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const q = (new URL(req.url).searchParams.get("q") || "").trim().slice(0, 80);
  if (q.length < 2) return NextResponse.json({ ok: true, results: [] });
  try {
    const results = await searchPeople(q, await tmdbLanguageFromCookies());
    return NextResponse.json({ ok: true, results });
  } catch (e) {
    console.error("[tmdb/person-search]", e);
    return NextResponse.json({ ok: false, results: [] }, { status: 502 });
  }
}
