// app/app-valja-film-tillsammans/page.tsx
//
// Svarar på "app för att välja film tillsammans". Till skillnad från guiderna i
// lib/guides/content.ts handlar sidan om appen, inte om filmtips, så den har
// ingen titellista och använder inte GuideArticle.
//
// Fakta om NextWatch är belagda i koden: gruppstorlek i lib/groupLimits.ts,
// swipes i lib/swipeLimit.ts, inbjudningslänken i app/g/[code]. Ändras de ska
// sidan ändras. Uppgifterna om andra tjänster är lästa på deras egna sidor den
// dag som står i CHECKED_AT.
import type { Metadata } from "next";
import Link from "next/link";
import GuideShell from "@/app/components/guide/GuideShell";
import AppStoreLink from "@/app/components/landing/AppStoreLink";
import { APP_GUIDE_PATH, SITE_URL } from "@/lib/seo";

const TITLE = "App för att välja film tillsammans";
const DESCRIPTION =
  "Swipa på samma filmer var för sig och se vad ni är överens om. Gratis svensk app, och vännerna kan vara med direkt i webbläsaren.";
const CHECKED_AT = "2026-12-29";
const CAMPAIGN = "web-app-tillsammans";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: APP_GUIDE_PATH },
  openGraph: { type: "article", url: APP_GUIDE_PATH, title: TITLE, description: DESCRIPTION },
};

const STEPS = [
  "Skapa en grupp i NextWatch och välj vilka streamingtjänster ni har.",
  "Skicka länken till de andra. De kan swipa direkt i webbläsaren, utan app och utan konto.",
  "Swipa var för sig: ja eller nej på samma titlar. Ingen ser vad de andra svarar.",
  "När tillräckligt många har sagt ja till samma film blir det match. Sätt på popcornen.",
];

const COMPARISON = [
  {
    name: "NextWatch",
    where: "iPhone, Android och webbläsare",
    group: "3 personer gratis, upp till 20 med Premium",
    cost: "Gratis med annonser. Premium är valfritt",
  },
  {
    name: "Swaipen",
    where: "iPhone. Vänner kan gå med i webbläsaren",
    group: "Grupp via kod",
    cost: "Gratis med annonser. Plus är valfritt",
  },
  {
    name: "MatchaFilm",
    where: "Webbplats, ingen nedladdning",
    group: "2 personer",
    cost: "Gratis",
  },
];

const SOURCES = [
  { label: "Swaipen", url: "https://swaipen.com/" },
  { label: "MatchaFilm", url: "https://matchafilm.app/" },
];

const FAQ = [
  {
    q: "Finns det en app där man väljer film tillsammans?",
    a: "Ja. I NextWatch swipar alla i sällskapet på samma filmer och serier, och appen visar vilka ni är överens om. Den är svensk, gratis och finns för iPhone och Android.",
  },
  {
    q: "Måste alla ladda ner appen?",
    a: "Nej. Den som får en inbjudningslänk kan swipa direkt i webbläsaren utan konto. Med appen kan man spara gruppen och få en notis vid nästa match.",
  },
  {
    q: "Hur många kan vara med?",
    a: "Tre personer i gratisversionen. Har den som skapar gruppen Premium kan ni vara upp till 20.",
  },
  {
    q: "Fungerar det om vi har olika streamingtjänster?",
    a: "Ja. Appen slår ihop gruppens tjänster, till exempel Netflix, Viaplay, Disney+, Max och SVT Play, och föreslår titlar som finns på någon av dem.",
  },
  {
    q: "Kan man välja serier också?",
    a: "Ja. Både filmer och serier finns med.",
  },
];

const H2 = "text-2xl font-bold tracking-tight text-white";
const BODY = "mt-4 space-y-4 text-[15px] leading-relaxed text-neutral-300";
const LINK = "text-cyan-300 underline-offset-4 transition hover:underline";

export default function AppGuidePage() {
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "Start", item: SITE_URL },
          { "@type": "ListItem", position: 2, name: TITLE, item: `${SITE_URL}${APP_GUIDE_PATH}` },
        ],
      },
      {
        "@type": "FAQPage",
        mainEntity: FAQ.map((f) => ({
          "@type": "Question",
          name: f.q,
          acceptedAnswer: { "@type": "Answer", text: f.a },
        })),
      },
    ],
  };

  return (
    <GuideShell>
      <article lang="sv" className="mx-auto w-full max-w-3xl px-4 pb-20 pt-9 sm:px-6">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

        <nav aria-label="Brödsmulor" className="mb-6 text-xs text-neutral-500">
          <Link href="/" className="transition hover:text-neutral-300">Start</Link>
          <span className="mx-1.5">/</span>
          <span className="text-neutral-400">{TITLE}</span>
        </nav>

        <h1 className="text-3xl font-extrabold leading-tight tracking-tight text-white sm:text-4xl">
          En app för att välja film tillsammans
        </h1>

        <div className="mt-7 space-y-4 text-[15px] leading-relaxed text-neutral-300">
          <p>
            Med NextWatch swipar alla i sällskapet på samma filmer, var och en på sin egen telefon.
            Ingen ser vad de andra svarar. När ni gillar samma film blir det match, och kvällens
            film är vald.
          </p>
          <p>
            Appen är svensk och gratis. Dina vänner behöver inte ladda ner den, de kan vara med via
            en länk i webbläsaren.
          </p>
        </div>

        <div className="mt-7">
          <AppStoreLink campaign={CAMPAIGN} />
        </div>

        <section className="mt-12">
          <h2 className={H2}>Så väljer ni film på fyra steg</h2>
          <ol className="mt-4 list-decimal space-y-3 pl-5 text-[15px] leading-relaxed text-neutral-300 marker:font-semibold marker:text-cyan-300">
            {STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>

        <section className="mt-12">
          <h2 className={H2}>Varför inte bara fråga vad de andra vill se?</h2>
          <div className={BODY}>
            <p>
              För att svaret är &quot;det spelar ingen roll&quot;, ända tills någon föreslår något. Sedan
              spelar det plötsligt stor roll. Efter tre nej vill ingen föreslå mer, och ni scrollar
              tills maten är kall.
            </p>
            <p>
              När alla svarar samtidigt behöver ingen vara den som föreslår. Ett nej syns inte och ett
              ja är ärligt menat. Kvar blir filmerna ni faktiskt har gemensamt.
            </p>
          </div>
        </section>

        <section className="mt-12">
          <h2 className={H2}>Vad är gratis?</h2>
          <div className={BODY}>
            <p>
              Ni kan vara tre personer i en grupp och swipa 100 titlar var per dygn. Annonser
              förekommer. Filter på era streamingtjänster ingår.
            </p>
            <p>
              <Link href="/premium" className={LINK}>Premium</Link> tar bort annonserna och
              swipegränsen, och låter er vara upp till 20 i gruppen. Det räcker att den som skapar
              gruppen har det för att taket ska höjas.
            </p>
          </div>
        </section>

        <section className="mt-12">
          <h2 className={H2}>Vilken app passar er?</h2>
          <p className="mt-2 text-sm leading-relaxed text-neutral-400">
            Det finns fler som löser samma problem. Vi gör NextWatch, så läs jämförelsen med det i
            åtanke.
          </p>
          <div
            role="region"
            aria-label="Jämförelse av appar"
            tabIndex={0}
            className="-mx-4 mt-5 overflow-x-auto px-4 sm:mx-0 sm:px-0"
          >
            <table className="w-full min-w-[38rem] border-collapse text-left text-sm">
              <caption className="sr-only">NextWatch, Swaipen och MatchaFilm jämförda</caption>
              <thead>
                <tr className="border-b border-white/15 text-xs uppercase tracking-wide text-neutral-400">
                  <th scope="col" className="py-3 pr-4 font-semibold">Tjänst</th>
                  <th scope="col" className="py-3 pr-4 font-semibold">Finns på</th>
                  <th scope="col" className="py-3 pr-4 font-semibold">Antal</th>
                  <th scope="col" className="py-3 font-semibold">Pris</th>
                </tr>
              </thead>
              <tbody>
                {COMPARISON.map((row) => (
                  <tr key={row.name} className="border-b border-white/5 align-top text-neutral-300">
                    <th scope="row" className="py-3 pr-4 font-medium text-white">{row.name}</th>
                    <td className="py-3 pr-4">{row.where}</td>
                    <td className="py-3 pr-4">{row.group}</td>
                    <td className="py-3">{row.cost}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={BODY}>
            <p>
              Är ni två som inte vill installera något alls är MatchaFilm enkelt. Vill ni ha en svensk
              app som finns för både iPhone och Android, välj NextWatch.
            </p>
            <p className="text-xs text-neutral-500">
              Uppgifterna om de andra tjänsterna kommer från deras egna sidor, kontrollerade{" "}
              <time dateTime={CHECKED_AT}>29 december 2026</time>:{" "}
              {SOURCES.map((s, i) => (
                <span key={s.url}>
                  {i > 0 && ", "}
                  <a href={s.url} target="_blank" rel="noopener nofollow" className="underline underline-offset-4 hover:text-neutral-300">
                    {s.label}
                  </a>
                </span>
              ))}
              .
            </p>
          </div>
        </section>

        <section className="mt-12">
          <h2 className={H2}>Vanliga frågor</h2>
          <dl className="mt-5 divide-y divide-white/10 border-y border-white/10">
            {FAQ.map((f) => (
              <div key={f.q} className="py-5">
                <dt className="font-semibold text-white">{f.q}</dt>
                <dd className="mt-2 text-[15px] leading-relaxed text-neutral-300">{f.a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mt-12">
          <h2 className="text-lg font-bold tracking-tight text-white">Behöver ni filmtips först?</h2>
          <ul className="mt-4 space-y-2">
            <li><Link href="/vilken-film-ska-vi-se" className={LINK}>Vilken film ska vi se?</Link></li>
            <li><Link href="/film-for/tva" className={LINK}>Film för två</Link></li>
            <li><Link href="/film-for/kompisar" className={LINK}>Film att se med kompisar</Link></li>
          </ul>
        </section>
      </article>
    </GuideShell>
  );
}
