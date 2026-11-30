// app/api/ads/event/route.ts
//
// POST /api/ads/event → 204. Annonsdiagnostik från appens klient (lib/adDiag.ts):
// utfall av laddning/visning + samtyckesläge, för /admin → Annonser. Syftet är
// att skilja "no fill" från "ogiltig förfrågan"/"samtycke saknas".
//
// Svarar ALLTID 204 — statistik får aldrig störa UI:t. Strikt vitlista på
// händelsenamn/format/plattform, korta strängar, liten kropp, rate limit per
// användare. En anonym cookie utan users-rad loggas inte (se insertAdEvent).
// Ändrar inget i annonsflödet: bara loggning.

import { cookies } from "next/headers";
import { z } from "zod";
import { AD_EVENT_NAMES, insertAdEvent } from "@/lib/adEventsDb";
import { getRateLimitKey, rateLimitAllow } from "@/lib/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noContent = () => new Response(null, { status: 204 });

/** Största tillåtna kropp (byte). Riktiga händelser är < 500 B. */
const MAX_BODY = 2048;

const short = (n: number) => z.string().max(n).optional();

const schema = z.object({
  event: z.enum(AD_EVENT_NAMES),
  format: z.enum(["interstitial", "rewarded"]).optional(),
  platform: z.enum(["ios", "android"]).optional(),
  npa: z.boolean().optional(),
  code: short(40),
  message: short(200),
  consentStatus: z.enum(["NOT_REQUIRED", "OBTAINED", "REQUIRED", "UNKNOWN", "ERROR"]).optional(),
  formAvailable: z.boolean().optional(),
  formShown: z.boolean().optional(),
  canRequestAds: z.boolean().optional(),
  privacyOptions: z.enum(["NOT_REQUIRED", "REQUIRED", "UNKNOWN", "ERROR"]).optional(),
  attStatus: z.enum(["authorized", "denied", "notDetermined", "restricted", "error"]).optional(),
});

export async function POST(req: Request) {
  const uid = (await cookies()).get("nw_uid")?.value ?? null;
  if (!uid) return noContent();
  // Klienten skickar högst några dussin per dygn; 20/min är gott om marginal.
  if (!rateLimitAllow(getRateLimitKey(req, uid), "ads-event", { limit: 20 })) return noContent();

  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return noContent();
    const parsed = schema.safeParse(JSON.parse(text));
    if (!parsed.success) return noContent();
    const d = parsed.data;
    await insertAdEvent(uid, {
      event: d.event,
      format: d.format,
      platform: d.platform,
      npa: d.npa,
      // Kontrolltecken ut och trunkera igen — det här är text från en klient vi inte litar på.
      code: d.code?.replace(/[\u0000-\u001f]/g, " "),
      message: d.message?.replace(/[\u0000-\u001f]/g, " ").slice(0, 200),
      consentStatus: d.consentStatus,
      formAvailable: d.formAvailable,
      formShown: d.formShown,
      canRequestAds: d.canRequestAds,
      privacyOptions: d.privacyOptions,
      attStatus: d.attStatus,
    });
  } catch {
    // Trasig kropp eller DB-fel — tyst.
  }
  return noContent();
}
