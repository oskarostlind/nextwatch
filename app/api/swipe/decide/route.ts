// app/api/swipe/decide/route.ts
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "../../../../lib/prisma";
import { getSwipeAllowance, swipeLimitPayload } from "../../../../lib/swipeLimit";
import { scheduleSwipeGenres } from "../../../../lib/genreStats";
import { finishDislike, noteDislike } from "@/lib/dislikeMemory";
import { apiMsg } from "@/lib/apiMessages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Decision = "like" | "dislike";

type Body = {
  tmdbId: number;
  mediaType: "movie" | "tv";
  decision: Decision;
};

export async function POST(req: NextRequest) {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) {
    return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });
  }

  const body = (await req.json()) as Body;
  const { tmdbId, mediaType, decision } = body;

  if (!tmdbId || !mediaType || (decision !== "like" && decision !== "dislike")) {
    return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
  }

  // Daglig swipegräns för gratisanvändare (premium = obegränsat).
  const allowance = await getSwipeAllowance(uid);
  if (!allowance.allowed) {
    return NextResponse.json(await swipeLimitPayload(allowance), { status: 429 });
  }

  // Spara beslutet (upsert så upprepade swipes inte kraschar). rating rörs INTE:
  // att nolla den här raderade nysatta betyg i sett-flödet (race mot
  // /api/ratings/save) — betyget ägs av betygsflödena, svepet bara beslutet.
  // "Aldrig" kontra "inte nu" (lib/dislikeMemory.ts) — räknas FÖRE upserten.
  if (decision === "dislike") await noteDislike({ userId: uid, tmdbId, mediaType });
  await prisma.rating.upsert({
    where: { userId_tmdbId_mediaType: { userId: uid, tmdbId, mediaType } },
    update: { decision, decidedAt: new Date() },
    create: {
      id: crypto.randomUUID(),
      userId: uid,
      tmdbId,
      mediaType,
      decision,
    },
  });
  if (decision === "dislike") await finishDislike({ userId: uid, tmdbId, mediaType });

  // Beteendebaserad genrestatistik (lib/genreStats.ts) — fire-and-forget,
  // får aldrig blockera svepet.
  scheduleSwipeGenres({ userId: uid, tmdbId, mediaType, decision });

  // Lägg till i watchlist vid "like"
  if (decision === "like") {
    await prisma.watchlist.upsert({
      where: { userId_tmdbId_mediaType: { userId: uid, tmdbId, mediaType } },
      update: {},
      create: {
        id: crypto.randomUUID(),
        userId: uid,
        tmdbId,
        mediaType,
      },
    });
  }

  return NextResponse.json({ ok: true });
}
