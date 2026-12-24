// app/api/user/delete/route.ts
//
// Radering av eget konto inifrån appen. Apple Guideline 5.1.1(v) kräver detta
// när appen kan skapa konton (e-post/lösenord samt Sign in with Apple).
//
// Allt användardata försvinner via cascade: schema.prisma har onDelete:Cascade
// på samtliga relationer till User (profil, ratings, watchlist, köp, push-tokens,
// grupper man skapat, röster, vänner, inbjudningar m.m.), så en enda
// prisma.user.delete räcker.
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { PENDING_UID_COOKIE } from "@/lib/cookies";
import { prisma } from "@/lib/prisma";
import { exchangeAppleAuthCode, revokeAppleToken, verifyAppleIdentityToken } from "@/lib/appleAuth";
import { apiMsg } from "@/lib/apiMessages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bästa försök att säga upp en aktiv Stripe-prenumeration så att kunden inte
 *  fortsätter debiteras efter att kontot raderats. Fel får aldrig blockera
 *  själva raderingen. Apple-IAP-prenumerationer kan inte sägas upp server-side
 *  (hanteras av användaren i App Store) och lämnas därför orörda. */
async function cancelStripeIfAny(stripeCustomerId: string | null): Promise<void> {
  if (!stripeCustomerId) return;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return;
  try {
    const { default: Stripe } = await import("stripe");
    const stripe = new Stripe(key, { apiVersion: "2025-08-27.basil" });
    const subs = await stripe.subscriptions.list({
      customer: stripeCustomerId,
      status: "active",
      limit: 100,
    });
    await Promise.all(subs.data.map((s) => stripe.subscriptions.cancel(s.id)));
  } catch (e) {
    console.warn("[user/delete] Stripe-uppsägning misslyckades (best-effort):", e instanceof Error ? e.message : e);
  }
}

type AppleReauth = { identityToken?: string; authorizationCode?: string };

/** Apple TN3194: raderingen är inte komplett förrän Sign in with Apple-
 *  kopplingen återkallats — annars ligger appen kvar under Inställningar →
 *  Apple-ID → Logga in med Apple. Best-effort: ett fel här får aldrig hindra
 *  användaren från att radera sitt konto. */
async function revokeAppleIfAny(
  user: { appleSub: string | null; appleRefreshToken: string | null },
  fresh: AppleReauth,
): Promise<void> {
  if (!user.appleSub) return;
  try {
    let token = user.appleRefreshToken;
    // Konton som loggade in innan token-utbytet fungerade saknar sparat token.
    // iOS-appen ber dem bekräfta med Apple vid raderingen och skickar koden hit.
    if (!token && fresh.authorizationCode && fresh.identityToken) {
      const claims = await verifyAppleIdentityToken(fresh.identityToken);
      if (claims.sub === user.appleSub) {
        token = await exchangeAppleAuthCode(fresh.authorizationCode);
      }
    }
    if (!token) {
      console.warn("[user/delete] Apple-kopplingen återkallades inte: inget token.");
      return;
    }
    if (await revokeAppleToken(token)) console.log("[user/delete] Apple-kopplingen återkallad.");
  } catch (e) {
    console.warn("[user/delete] Apple-revoke misslyckades (best-effort):", e instanceof Error ? e.message : e);
  }
}

export async function POST(req: Request) {
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const fresh: AppleReauth = {
    identityToken: typeof body.identityToken === "string" ? body.identityToken : undefined,
    authorizationCode: typeof body.authorizationCode === "string" ? body.authorizationCode : undefined,
  };
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) {
    return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });
  }

  try {
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: { id: true, stripeCustomerId: true, appleSub: true, appleRefreshToken: true },
    });
    if (!user) {
      // Kontot finns inte (redan raderat eller enbart anonym cookie). Städa
      // ändå cookies så klienten hamnar i utloggat läge.
      const res = NextResponse.json({ ok: true, alreadyGone: true });
      clearSession(res);
      return res;
    }

    await Promise.all([
      cancelStripeIfAny(user.stripeCustomerId),
      revokeAppleIfAny(user, fresh),
    ]);

    await prisma.user.delete({ where: { id: uid } });

    const res = NextResponse.json({ ok: true });
    clearSession(res);
    return res;
  } catch (e) {
    console.error("[user/delete]", e);
    return NextResponse.json(
      { ok: false, message: await apiMsg("deleteFailed") },
      { status: 500 },
    );
  }
}

function clearSession(res: NextResponse) {
  for (const name of ["nw_uid", "nw_last", "nw_group", PENDING_UID_COOKIE]) {
    res.cookies.set(name, "", { path: "/", maxAge: 0 });
  }
}
