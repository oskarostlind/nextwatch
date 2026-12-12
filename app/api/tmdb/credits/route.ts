// GET /api/tmdb/credits?id=&type=movie|tv → regissör/skapare + topp 5 i rollistan.
import { NextResponse } from "next/server";
import { tmdbLanguageFromCookies } from "@/lib/tmdbLanguage";
import { getTitleCredits } from "@/lib/tmdbPeople";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = Number(searchParams.get("id"));
  const type = searchParams.get("type");
  if (!Number.isInteger(id) || id <= 0 || (type !== "movie" && type !== "tv")) {
    return NextResponse.json({ ok: false, message: "Missing id or invalid type." }, { status: 400 });
  }
  try {
    const credits = await getTitleCredits(id, type, await tmdbLanguageFromCookies());
    return NextResponse.json({ ok: true, ...credits });
  } catch (e) {
    console.error("[tmdb/credits]", e);
    return NextResponse.json({ ok: true, directors: [], cast: [] });
  }
}
