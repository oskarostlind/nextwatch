// middleware.ts
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { signUid, verifyUid } from "@/lib/session";
import { LANG_COOKIE, localeFromAcceptLanguage } from "@/lib/i18nConfig";
import { mayBeNativeApp } from "@/lib/nativeUserAgent";
import { PENDING_UID_COOKIE } from "@/lib/cookies";
import { ACQ_COOKIE, ACQ_COOKIE_MAX_AGE, ACQ_NEW_FLAG, classifyVisit, encodeAcquisition } from "@/lib/acquisition";

function makeUid(): string {
  const c = crypto as Crypto & { randomUUID?: () => string };
  return typeof c.randomUUID === "function"
    ? c.randomUUID()
    : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}
function pickLocale(acceptLang: string | null, region: string): string {
  const first = (acceptLang ?? "").split(",")[0]?.trim() ?? "";
  if (/^[a-z]{2}(-[A-Z]{2})?$/.test(first)) return first.includes("-") ? first : `${first}-${region}`;
  return "sv-SE";
}

// nw_uid sätts httpOnly:false eftersom klienten (userGuide.hasAuthCookie) bara
// kollar att cookien FINNS, aldrig läser id:t. Signaturen — inte httpOnly —
// är det som stoppar förfalskning.
const UID_COOKIE = { path: "/", httpOnly: false, sameSite: "lax" as const, secure: true, maxAge: 60 * 60 * 24 * 365 };
const FLAG_COOKIE = { path: "/", httpOnly: false, sameSite: "lax" as const, secure: true, maxAge: 60 * 60 * 24 * 365 };

// Appen (WKWebView) skickar inte alltid cookies på själva DOKUMENT-requesten vid
// kallstart/omladdning, fast de finns i storen. Myntade vi då en ny nw_uid skrev
// svaret över den riktiga sessionen → "ingen profil" → onboardingen
// (2026-12-22). På dokument i appen läggs den nya identiteten därför i en
// väntecookie i stället. Första fetchen (som bär cookies pålitligt) avgör: finns
// nw_uid gäller den och väntecookien slängs, annars befordras väntecookien. Alla
// samtidiga fetchar vid en äkta förstastart får då dessutom samma id.
const PENDING_UID_OPTS = { path: "/", httpOnly: true, sameSite: "lax" as const, secure: true, maxAge: 60 * 10 };

let warnedNoSecret = false;

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // 0) Debug-routes får aldrig svara i produktion. De läcker env/tokens, kör
  //    DDL mot databasen (debug/db?fix=1) och SMTP-verifieringar. Sätt
  //    ENABLE_DEBUG_ROUTES=1 om de behövs tillfälligt i ett prod-liknande läge.
  if (
    pathname.startsWith("/api/debug") &&
    process.env.NODE_ENV === "production" &&
    process.env.ENABLE_DEBUG_ROUTES !== "1"
  ) {
    return NextResponse.json({ ok: false, message: "Not found" }, { status: 404 });
  }

  // 1) Verifiera identitetscookien. Giltig signatur → lita på uid. Saknad,
  //    osignerad (gammal cookie) eller förfalskad → mynta en ny anonym identitet.
  const rawUid = req.cookies.get("nw_uid")?.value ?? null;
  let uid = await verifyUid(rawUid);
  let signedToSet: string | null = null;
  const pendingRaw = req.cookies.get(PENDING_UID_COOKIE)?.value ?? null;
  // Giltig session → väntecookien är förbrukad (får aldrig väcka ett utloggat konto).
  const dropPending = Boolean(uid && pendingRaw);
  // Rullande förnyelse: en giltig cookie fick tidigare ALDRIG ny maxAge — dess
  // klocka frystes vid inloggningen. Re-stampa samma signerade värde med färsk
  // livslängd, throttlat via nw_last (5 min maxAge) så vi inte skickar
  // Set-Cookie på varje request.
  let renewValid = false;
  if (uid && rawUid && !req.cookies.get("nw_last")) {
    renewValid = true;
  }
  if (!uid) {
    const pendingUid = await verifyUid(pendingRaw);
    uid = pendingUid ?? makeUid();
    try {
      signedToSet = pendingUid && pendingRaw ? pendingRaw : await signUid(uid);
    } catch {
      // Felkonfigurerad hemlighet: degradera till osignerat värde så att sajten
      // fortsätter fungera i stället för att 500:a varje request. Loggas en gång.
      if (!warnedNoSecret) {
        warnedNoSecret = true;
        console.warn("[middleware] Kan inte signera session – SESSION_SECRET/NEXTAUTH_SECRET saknas.");
      }
      signedToSet = uid;
    }
  }

  // Normalisera det som nedströms route handlers/server components läser via
  // cookies(): de ska alltid se det verifierade bare-uid:t, aldrig "<uid>.<sig>".
  req.cookies.set("nw_uid", uid);

  // Router-prefetch (Link prefetch / <Link> vid idle): prefetch-svar ska inte
  // rotera cookies — de kan komma i bursts och racea med riktiga navigeringar.
  // Verifiering/normalisering ovan och signedToSet nedan körs alltid ändå.
  const isPrefetch =
    req.headers.get("next-router-prefetch") === "1" || req.headers.get("purpose") === "prefetch";

  const headerRegion = req.headers.get("x-vercel-ip-country") ?? "";
  const region = /^[A-Z]{2}$/.test(headerRegion) ? headerRegion : "SE";
  const locale = pickLocale(req.headers.get("accept-language"), region);
  const mustSetRegion = !req.cookies.get("nw_region");
  const mustSetLocale = !req.cookies.get("nw_locale");

  // Gränssnittsspråket (nw_lang) är skilt från nw_locale: nw_locale beskriver
  // var användaren är (SE, formatering, TMDB-region), nw_lang vilket språk
  // appen ska tala. Vi gissar bara en gång, från Accept-Language — därefter
  // äger profilens språkväljare cookien och middleware rör den aldrig igen.
  const uiLang = localeFromAcceptLanguage(req.headers.get("accept-language"));
  const mustSetLang = !req.cookies.get(LANG_COOKIE);
  if (mustSetLang) {
    // Sätts på request-cookies också, så att i18n/request.ts ser rätt språk
    // redan under den här renderingen i stället för först vid nästa navigering.
    req.cookies.set(LANG_COOKIE, uiLang);
  }

  // Backcompat: rewrite /api/profile/get -> /api/profile (med normaliserade cookies).
  const res =
    pathname === "/api/profile/get"
      ? NextResponse.rewrite(new URL("/api/profile", req.nextUrl), { request: { headers: req.headers } })
      : NextResponse.next({ request: { headers: req.headers } });

  // Dokument-request från appen utan någon nw_uid alls: rör inte nw_uid, se PENDING_UID_OPTS.
  const isDocument =
    req.method === "GET" &&
    !pathname.startsWith("/api/") &&
    !isPrefetch &&
    !req.headers.get("rsc") &&
    !req.nextUrl.searchParams.has("_rsc");
  const deferUid = !rawUid && isDocument && mayBeNativeApp(req.headers.get("user-agent") ?? "");

  if (signedToSet && deferUid) {
    res.cookies.set(PENDING_UID_COOKIE, signedToSet, PENDING_UID_OPTS);
  } else if (signedToSet) {
    res.cookies.set("nw_uid", signedToSet, UID_COOKIE);
    // Sätt nw_last även vid myntning — annars blir besökarens nästa request(s)
    // direkt en "förnyelse" av en cookie som just utfärdats.
    if (!isPrefetch) {
      res.cookies.set("nw_last", String(Date.now()), { ...UID_COOKIE, httpOnly: true, maxAge: 60 * 5 });
    }
  } else if (renewValid && rawUid && !isPrefetch) {
    // Samma redan-signerade värde, bara färsk maxAge. UID_COOKIE:s
    // httpOnly:false med flit (samma resonemang som för anonyma, rad 18-20):
    // hasAuthCookie() behöver se att cookien finns, och signaturen — inte
    // httpOnly — är förfalskningsskyddet.
    res.cookies.set("nw_uid", rawUid, UID_COOKIE);
    res.cookies.set("nw_last", String(Date.now()), { ...UID_COOKIE, httpOnly: true, maxAge: 60 * 5 });
  }
  if (dropPending && !isPrefetch) {
    res.cookies.set(PENDING_UID_COOKIE, "", { ...PENDING_UID_OPTS, maxAge: 0 });
  }
  if (mustSetRegion && !isPrefetch) {
    res.cookies.set("nw_region", region, FLAG_COOKIE);
  }
  if (mustSetLocale && !isPrefetch) {
    res.cookies.set("nw_locale", locale, FLAG_COOKIE);
  }
  if (mustSetLang && !isPrefetch) {
    res.cookies.set(LANG_COOKIE, uiLang, FLAG_COOKIE);
  }

  // Källa (första beröring): bara på riktiga sidvisningar — inte API-anrop,
  // prefetch eller RSC-hämtningar, där varken URL-parametrar eller referrer
  // speglar varifrån besökaren kom. Se lib/acquisition.ts.
  if (isDocument && !req.cookies.get(ACQ_COOKIE)) {
    const acq = classifyVisit({
      url: req.nextUrl,
      referrer: req.headers.get("referer"),
      userAgent: req.headers.get("user-agent") ?? "",
    });
    res.cookies.set(ACQ_COOKIE, encodeAcquisition(acq), {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      maxAge: ACQ_COOKIE_MAX_AGE,
    });
    // Läsbar för AcquisitionBeacon, som registrerar besöket och sedan tar bort den.
    res.cookies.set(ACQ_NEW_FLAG, "1", { path: "/", httpOnly: false, sameSite: "lax", secure: true, maxAge: 60 * 60 * 24 });
  }

  // MÅSTE ligga sist, efter alla res.cookies.set (varje set skriver om headern).
  hideSignedUidFromDownstream(res, uid);
  return res;
}

// res.cookies.set skriver, förutom Set-Cookie till webbläsaren, ALLA svarscookies
// till den interna headern x-middleware-set-cookie. Next lägger den över
// request-cookies när server components/server actions läser cookies()
// (mergeMiddlewareCookies i next/dist/server/async-storage/request-store.js).
// På requests där vi myntar eller förnyar nw_uid såg nedströms koden därför det
// SIGNERADE "<uid>.<sig>" trots req.cookies.set ovan. Skriv om den interna
// headern så att nw_uid där bär bare-uid:t. Set-Cookie till webbläsaren rörs
// inte (Next skickar aldrig x-middleware-set-cookie till klienten). Övriga
// cookies (nw_lang m.fl.) ska fortsatt synas nedströms i samma rendering.
function hideSignedUidFromDownstream(res: NextResponse, uid: string) {
  const header = "x-middleware-set-cookie";
  if (!res.headers.has(header)) return;
  // Bygg från getAll() i stället för att splitta strängen — Expires innehåller kommatecken.
  const entries = res.cookies.getAll().map((c) => {
    const value = c.name === "nw_uid" ? uid : c.value;
    // Bara namn=värde behövs nedströms (RequestCookies bryr sig inte om attribut).
    return `${c.name}=${encodeURIComponent(value)}`;
  });
  if (entries.length === 0) {
    res.headers.delete(header);
  } else {
    res.headers.set(header, entries.join(","));
  }
}

// session/restore undantas likt session/init: när cookien är helt borta skulle
// middleware annars mynta en anonym nw_uid på SAMMA svar som restore sätter den
// återställda — två Set-Cookie för samma namn, och fel kan vinna.
// api/stats (Mission Control, Bearer-token) är maskin-till-maskin och ska varken
// få cookies eller anonyma identiteter.
// Statiska assets (bilder/ikoner/manifest m.m.) behöver ingen cookie-logik —
// hoppa över dem via filändelse så middleware inte kör på varje asset-request.
export const config = {
  matcher: [
    "/((?!_next/|api/session/init|api/session/restore|api/stats|favicon.ico|.*\\.(?:png|jpg|jpeg|svg|ico|webmanifest|txt|xml|html)$).*)",
  ],
};
