// app/page.tsx
import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "../lib/prisma";
import { jitterFor } from "@/lib/deckVisuals";
import { CURATED, type HeroCard } from "@/lib/curatedHero";
import HeroDeck from "./components/landing/HeroDeck";
import AuthGate from "./components/client/AuthGate";
import LandingFooter from "./components/landing/LandingFooter";
import { mayBeNativeApp } from "@/lib/nativeUserAgent";
import { SITE_URL, appStoreUrl, playStoreUrl } from "@/lib/seo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Titel och beskrivning kommer från app/layout.tsx.
export const metadata: Metadata = {
  alternates: { canonical: "/" },
};

type TmdbMovie = {
  id: number;
  title?: string;
  release_date?: string;
  poster_path: string | null;
};

// TMDB-konventionen matchar app/api/tmdb/landing-posters/route.ts (kodbasen är
// inkonsekvent — lib/tmdb.ts läser andra env-namn).
//
// tmdbId hårdkodas i den kurerade listan men poster_path hämtas här: filnamnen
// hos TMDB kan rotera, och en hårdkodad path som 404:ar ger ett trasigt hero.
// Cachas ett dygn — listan är statisk, så inget behöver vara färskare än så.
async function fetchTitle(tmdbId: number): Promise<TmdbMovie | null> {
  const apiKey = process.env.TMDB_API_KEY;
  const v4 = process.env.TMDB_V4_TOKEN ?? process.env.TMDB_v4_TOKEN;

  const usp = new URLSearchParams({ language: "sv-SE" });
  if (apiKey) usp.set("api_key", apiKey);

  try {
    const res = await fetch(`https://api.themoviedb.org/3/movie/${tmdbId}?${usp.toString()}`, {
      headers: v4 ? { Authorization: `Bearer ${v4}` } : undefined,
      next: { revalidate: 60 * 60 * 24 },
    });
    if (!res.ok) return null;
    return (await res.json()) as TmdbMovie;
  } catch {
    return null;
  }
}

// Strukturerad data för startsidan — sidan som leder till installation. Bara
// fakta som redan står på sajten (gratis app, iOS och Android); inga betyg.
const HOME_JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: "NextWatch",
      url: SITE_URL,
      inLanguage: "sv-SE",
    },
    {
      "@type": "MobileApplication",
      name: "NextWatch",
      url: SITE_URL,
      operatingSystem: "iOS, Android",
      applicationCategory: "EntertainmentApplication",
      description:
        "Swipa tillsammans och se bara det ni är överens om. NextWatch filtrerar på era streamingtjänster – Netflix, Viaplay, Disney+, Max och fler. Gratis svensk app.",
      downloadUrl: [appStoreUrl("schema"), playStoreUrl("schema")],
      offers: { "@type": "Offer", price: "0", priceCurrency: "SEK" },
    },
  ],
};

export default async function HomePage() {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;

  // Har redan en profil → rakt till swipen, hoppa över heron (viktigt för
  // iOS/Capacitor). Gäller ALLA med profil: konto, gäst och konto med
  // overifierad e-post. Förr krävdes verifierat konto, så en gäst som öppnade
  // appen igen nästa dag landade på startsidan med "Logga in" och demokorten —
  // det såg ut som att allt var borta, fast profilen och watchlisten fanns kvar
  // (tratten 2026-10-12: ~hälften av nya användare väljer gäst).
  if (uid) {
    const user = await prisma.user.findUnique({
      where: { id: uid },
      select: { profile: { select: { userId: true } } },
    });
    if (user?.profile) {
      redirect("/swipe");
    }
  }

  const fetched = await Promise.all(CURATED.map((c) => fetchTitle(c.tmdbId)));

  const cards: HeroCard[] = CURATED.map((c, i) => {
    const m = fetched[i];
    return {
      id: c.tmdbId,
      title: m?.title || c.expect,
      year: (m?.release_date ?? "").slice(0, 4),
      poster: m?.poster_path ? `https://image.tmdb.org/t/p/w500${m.poster_path}` : null,
      accent: c.accent,
      jitter: jitterFor(i),
    };
  });

  // Webben får landningen direkt i HTML:en; apparna behåller laddningsvyn tills
  // sessionskollen svarat. Se AuthGate.tsx.
  const mayBeNative = mayBeNativeApp((await headers()).get("user-agent") ?? "");

  return (
    <>
      <AuthGate mayBeNative={mayBeNative}>
        <HeroDeck cards={cards} />
      </AuthGate>
      {/* UTANFÖR AuthGate med flit. Foten är serverrenderat marknadsinnehåll:
          rubriker, brödtext, App Store-länk och länkarna till guidesidorna.
          Inuti gaten hamnar den bara i RSC-payloaden när AuthGate håller kvar
          laddningsvyn (förr alltid, sedan 2026-12-21 bara i apparna) — serverns
          HTML innehöll då noll <h2>, noll apps.apple.com och noll interna
          länkar (uppmätt på produktion 2026-09-24).

          Att den ligger utanför är ofarligt för det gaten skyddar: inloggade
          med verifierad profil redirectas redan server-side ovan, och under
          den korta "checking"-vyn ligger foten under vikningen. */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(HOME_JSON_LD) }}
      />
      <LandingFooter />
    </>
  );
}
