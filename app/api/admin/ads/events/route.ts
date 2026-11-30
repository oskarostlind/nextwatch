// app/api/admin/ads/events/route.ts — GET ?days=7|30 → aggregat av klientens annonshändelser
// (lib/adEventsDb.ts, tabellen ad_events). Bara admin.
import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isAdmin } from "@/lib/adminAuth";
import { getAdEventStats } from "@/lib/adEventsDb";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const uid = (await cookies()).get("nw_uid")?.value ?? null;
  if (!(await isAdmin(uid))) return NextResponse.json({ ok: false, message: "Not found" }, { status: 404 });
  const days = Number(new URL(req.url).searchParams.get("days")) === 7 ? 7 : 30;
  return NextResponse.json({ ok: true, stats: await getAdEventStats(days) });
}
