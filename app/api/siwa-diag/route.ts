// TILLFÄLLIG: tas bort före merge. Returnerar bara Apples felkoder och booleans.
import { NextResponse } from "next/server";
import * as jose from "jose";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUNDLE = "com.nextwatch.app";
const KID = "987DVYF8D8";
const TEAM = "YB37882LDC";

async function probe(pem: string, kid: string, iss: string, sub: string) {
  try {
    const key = await jose.importPKCS8(pem, "ES256");
    const now = Math.floor(Date.now() / 1000);
    const secret = await new jose.SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid })
      .setIssuer(iss)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .setAudience("https://appleid.apple.com")
      .setSubject(sub)
      .sign(key);
    const res = await fetch("https://appleid.apple.com/auth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: sub, client_secret: secret, code: "invalid", grant_type: "authorization_code" }),
    });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    return `${res.status} ${j.error ?? "?"}`;
  } catch (e) {
    return `kastade ${e instanceof Error ? e.name : "?"}`;
  }
}

export async function GET() {
  if (process.env.VERCEL_ENV !== "preview") return new NextResponse(null, { status: 404 });
  const e = process.env;
  const pem = (e.APPLE_SIWA_PRIVATE_KEY || "").replace(/\\n/g, "\n").trim();
  const client = e.APPLE_CLIENT_ID || "";
  const kid = e.APPLE_SIWA_KEY_ID || "";
  const team = e.APPLE_TEAM_ID || "";
  return NextResponse.json({
    match: {
      client: client === BUNDLE, clientTrimmed: client.trim() === BUNDLE,
      kid: kid === KID, kidTrimmed: kid.trim() === KID,
      team: team === TEAM, teamTrimmed: team.trim() === TEAM,
      apnsTeam: (e.APNS_TEAM_ID || "").trim() === TEAM,
      kidIsApns: kid.trim() === (e.APNS_KEY_ID || "").trim(),
    },
    shape: { len: client.length, prefix: client.startsWith(BUNDLE), url: client.includes("/"), dots: client.split(".").length },
    ctrlClient: await probe(pem, KID, TEAM, "com.nextwatch.finns-inte"),
    ctrlKid: await probe(pem, "AAAAAAAAAA", TEAM, BUNDLE),
    asIs: await probe(pem, kid, team, client),
    bundle: await probe(pem, kid, team, BUNDLE),
    trimmed: await probe(pem, kid.trim(), team.trim(), client.trim()),
    known: await probe(pem, KID, TEAM, BUNDLE),
  });
}
