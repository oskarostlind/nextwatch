// app/api/admin/recs-health/route.ts — /admin → Rekommendationer.
// Andel ja per vecka (alla svep + nya användares första vecka) ur ratings, och
// de senaste veckokontrollerna ur recs_health (lib/recsHealth.ts). Rå SQL.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { isAdmin } from "@/lib/adminAuth";
import { ensureRecsHealthSchema } from "@/lib/recsHealth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const num = (v: bigint | number | null | undefined) => (v == null ? 0 : Number(v));

export async function GET() {
  const uid = (await cookies()).get("nw_uid")?.value ?? null;
  if (!(await isAdmin(uid))) {
    return NextResponse.json({ ok: false, message: "Not found" }, { status: 404 });
  }

  // Andel ja per vecka. pos = like eller betyg ≥ 7, neg = dislike eller betyg ≤ 5.
  // OBS: decided_at skrivs om när en titel sveps igen, så äldre veckor kan
  // tappa några svep — trenden är det intressanta, inte exakta tal.
  const weekly = await prisma.$queryRaw<
    { week: Date; pos: bigint; neg: bigint; new_pos: bigint; new_neg: bigint }[]
  >`
    SELECT date_trunc('week', r.decided_at) AS week,
      count(*) FILTER (WHERE r.decision = 'like' OR r.rating >= 7) AS pos,
      count(*) FILTER (WHERE r.decision = 'dislike' OR r.rating <= 5) AS neg,
      count(*) FILTER (WHERE (r.decision = 'like' OR r.rating >= 7)
                        AND r.decided_at < u.created_at + interval '7 days') AS new_pos,
      count(*) FILTER (WHERE (r.decision = 'dislike' OR r.rating <= 5)
                        AND r.decided_at < u.created_at + interval '7 days') AS new_neg
    FROM ratings r JOIN users u ON u.id = r.user_id
    WHERE r.decided_at > now() - interval '12 weeks'
    GROUP BY 1 ORDER BY 1
  `;

  let runs: {
    run_id: string;
    run_at: Date;
    users: bigint;
    deck: bigint;
    visible_min: number;
    recycled: bigint;
    like_rate: number | null;
  }[] = [];
  let latest: {
    user_id: string;
    name: string | null;
    media_filter: string;
    deck: number;
    visible: number;
    recycled: number;
    like_rate: number | null;
    swipes_14d: number;
  }[] = [];
  if (await ensureRecsHealthSchema()) {
    runs = await prisma.$queryRaw`
      SELECT run_id, min(run_at) AS run_at, count(*) AS users, sum(deck) AS deck,
             min(visible) AS visible_min, sum(recycled) AS recycled, avg(like_rate)::real AS like_rate
      FROM recs_health GROUP BY run_id ORDER BY min(run_at) DESC LIMIT 12
    `;
    if (runs[0]) {
      latest = await prisma.$queryRaw`
        SELECT h.user_id, COALESCE(p.display_name, u.username) AS name, h.media_filter,
               h.deck, h.visible, h.recycled, h.like_rate, h.swipes_14d
        FROM recs_health h
        JOIN users u ON u.id = h.user_id
        LEFT JOIN profiles p ON p.user_id = h.user_id
        WHERE h.run_id = ${runs[0].run_id}
        ORDER BY h.swipes_14d DESC
      `;
    }
  }

  return NextResponse.json({
    ok: true,
    weekly: weekly.map((w) => ({
      week: w.week.toISOString().slice(0, 10),
      pos: num(w.pos),
      neg: num(w.neg),
      newPos: num(w.new_pos),
      newNeg: num(w.new_neg),
    })),
    runs: runs.map((r) => ({
      runId: r.run_id,
      runAt: new Date(r.run_at).toISOString(),
      users: num(r.users),
      recycledShare: num(r.deck) > 0 ? num(r.recycled) / num(r.deck) : null,
      minVisible: r.visible_min,
      likeRate: r.like_rate,
    })),
    latest: latest.map((l) => ({
      name: l.name,
      mediaFilter: l.media_filter,
      deck: l.deck,
      visible: l.visible,
      recycled: l.recycled,
      likeRate: l.like_rate,
      swipes14d: l.swipes_14d,
    })),
  });
}
