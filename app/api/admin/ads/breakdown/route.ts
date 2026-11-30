// app/api/admin/ads/breakdown/route.ts — GET → AdMob-uppdelning (app/plattform, land, annonsenhet, 30 d)
// + fill rate per dag, för att se VARFÖR och NÄR fill rate föll. Cachas 1 h i lib/admobReport.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { isAdmin } from "@/lib/adminAuth";
import { admobConfigured, getAdmobBreakdown, getAdmobStats } from "@/lib/admobReport";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const uid = (await cookies()).get("nw_uid")?.value ?? null;
  if (!(await isAdmin(uid))) return NextResponse.json({ ok: false, message: "Not found" }, { status: 404 });
  if (!admobConfigured()) return NextResponse.json({ ok: true, configured: false, breakdown: null, fillPerDay: [] });

  const [breakdown, stats] = await Promise.all([getAdmobBreakdown(), getAdmobStats(30)]);
  // Fill rate per dag ur huvudrapporten. Dagar utan förfrågningar → null (glapp, inte 0 %).
  const fillPerDay = (stats?.perDay ?? []).map((d) => ({
    day: d.day,
    requests: d.adRequests,
    matched: d.matchedRequests,
    fillRate: d.adRequests ? d.matchedRequests / d.adRequests : null,
  }));
  return NextResponse.json({ ok: true, configured: true, breakdown, fillPerDay });
}
