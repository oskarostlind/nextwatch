// app/api/cron/recs-health/route.ts — veckovis hälsokontroll av rekommendationerna
// (lib/recsHealth.ts). Vercel Cron måndagar 05:00 UTC, se vercel.json.
// ?notify=0 för en manuell körning utan larm-push.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

import { NextResponse } from "next/server";
import { runRecsHealth } from "@/lib/recsHealth";

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret) return false;
  const header = req.headers.get("x-cron-secret") ?? "";
  const authHeader = req.headers.get("authorization") ?? "";
  return header === secret || authHeader === `Bearer ${secret}`;
}

export async function GET(req: Request) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ ok: false, message: "Unauthorized" }, { status: 401 });
  }
  const notify = new URL(req.url).searchParams.get("notify") !== "0";
  const result = await runRecsHealth({ budgetMs: 270_000, notify });
  return NextResponse.json({ ok: !("error" in result), ...result });
}
