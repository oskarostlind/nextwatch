// lib/admobAds.ts
//
// AdMob för iOS-appen (webben har inga native-annonser; AdSense nekade sajten
// och webbens annonskort visar bara premium-CTA). Två format:
//   - interstitial var NEXT_PUBLIC_AD_EVERY:e swipe (default 15), aldrig
//     tätare än NEXT_PUBLIC_AD_MIN_GAP_SEC (default 180 s, 0 = av) — men den
//     FÖRSTA annonsen kommer tidigast efter NEXT_PUBLIC_AD_FIRST_AFTER swipes
//     totalt på enheten (default 50). Tratten 2026-10-12: hälften av dem som
//     såg en annons vid swipe ~15 swipade aldrig vidare till 25.
//   - rewarded: titta klart på en video → +swipes på dagsgränsen
//     (/api/swipe/bonus). Tidigare gav den 24h annonsfritt — borttaget
//     2026-09-25 (Oskars beslut): att köpa sig fri från annonser med EN annons
//     slog undan både annonsintäkten och premiumargumentet.
// Bannern togs BORT (Oskars beslut 2026-07-18): den låg i vägen för knapparna
// och förstörde upplevelsen oavsett placering — intäkten motiverade den inte.
//
// Gate: bara native-apparna (isNativeStoreApp: iOS + Android), aldrig för premium, aldrig under ett
// aktivt 24h-fönster. Undantag: den FRIVILLIGA belöningsvideon för AI-val
// (watchRewardedForPicks) får även premium se — den initierar bara SDK:t och
// lämnar `eligible` (= interstitials) orört. Samtycke före första annonsen: UMP-formuläret (GDPR)
// när det krävs, sedan ATT. GDPR-valet följer med automatiskt via TCF-strängen
// som UMP sparar, och nekad ATT hanterar SDK:t självt (ingen IDFA). Vi sätter
// alltså INTE npa=1 för nekad ATT — se kommentaren vid `npa` nedan.
//
// NÄR samtycket frågas: först strax före första annonsen (CONSENT_LEAD_SWIPES
// innan AD_FIRST_AFTER), inte när swipen öppnas. Förr kom GDPR-rutan och
// ATT-frågan inom 3 s efter att en ny användare öppnat swipen — innan hen sett
// ett enda kort. initAdMobIfEligible() på mount är därför en no-op för nya
// enheter; registerSwipeForAds() startar init när det är dags.
//
// Annonsenhets-id:n via env med Googles officiella TEST-id:n som fallback, så
// en build utan env aldrig visar skarpa annonser av misstag.

import { isNativeAndroid, isNativeStoreApp } from "@/lib/premiumPurchase";
import { adEveryFromEnv } from "@/lib/ads";
import { funnel } from "@/lib/funnel";
import { claimPickReward } from "@/lib/aiPick/client";
import { adDiag } from "@/lib/adDiag";

const TEST_IDS = {
  interstitial: "ca-app-pub-3940256099942544/4411468910",
  rewarded: "ca-app-pub-3940256099942544/1712485313",
};

/** Googles officiella Android-test-id:n (annonsenheter är per plattform i AdMob). */
const ANDROID_TEST_IDS: Record<keyof typeof TEST_IDS, string> = {
  interstitial: "ca-app-pub-3940256099942544/1033173712",
  rewarded: "ca-app-pub-3940256099942544/5224354917",
};

/**
 * Ett ANNONSENHETS-id ser ut som ca-app-pub-<publisher>/<enhet> (snedstreck).
 * AdMob-appens APP-id ser nästan likadant ut men har tilde: ...~8922574955, och
 * ligger i ios/App/App/Info.plist som GADApplicationIdentifier — inte här.
 *
 * Prefixkollen ensam släppte igenom app-id:t, och då misslyckas varje
 * annonsbegäran tyst för alltid. Kräv snedstrecket och skrik i konsolen i
 * stället, annars är felet praktiskt taget osynligt.
 */
function isAdUnitId(value: string): boolean {
  return value.startsWith("ca-app-pub-") && value.includes("/");
}

function adId(kind: keyof typeof TEST_IDS): string {
  // Android-appen har egna annonsenheter (NextWatch Android i AdMob). iOS-
  // vägen nedan är oförändrad.
  if (isNativeAndroid()) {
    const envA = {
      interstitial: process.env.NEXT_PUBLIC_ADMOB_ANDROID_INTERSTITIAL_ID,
      rewarded: process.env.NEXT_PUBLIC_ADMOB_ANDROID_REWARDED_ID,
    }[kind];
    if (!envA || !isAdUnitId(envA)) return ANDROID_TEST_IDS[kind];
    return envA;
  }
  const env = {
    interstitial: process.env.NEXT_PUBLIC_ADMOB_INTERSTITIAL_ID,
    rewarded: process.env.NEXT_PUBLIC_ADMOB_REWARDED_ID,
  }[kind];
  if (!env) return TEST_IDS[kind];
  if (!isAdUnitId(env)) {
    console.warn(
      `[admob] "${env}" ser inte ut som ett annonsenhets-id (saknar "/"). ` +
        `Ser det ut som ca-app-pub-...~... är det appens app-id — hämta ad unit-id:t ` +
        `under Apps → NextWatch → Ad units i AdMob. Faller tillbaka på test-id.`
    );
    return TEST_IDS[kind];
  }
  return env;
}

/* ---------- 24h annonsfritt (legacy) ----------
 * Beviljas inte längre. Läsningen finns kvar så att fönster som redan delats
 * ut respekteras tills de löper ut (senast 24h efter deployen) — kan tas bort
 * därefter. */

const ADFREE_KEY = "nw_adfree_until";

export function adFreeUntil(): number {
  if (typeof window === "undefined") return 0;
  try {
    return Number(window.localStorage.getItem(ADFREE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function adFreeActive(): boolean {
  return adFreeUntil() > Date.now();
}

/* ---------- Tillstånd ---------- */

const INTERSTITIAL_EVERY = adEveryFromEnv(15);
const INTERSTITIAL_MIN_GAP_MS = (() => {
  const raw = process.env.NEXT_PUBLIC_AD_MIN_GAP_SEC;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return (Number.isFinite(n) && n >= 0 ? Math.floor(n) : 180) * 1000;
})();
/**
 * Efter ett misslyckat försök väntar vi bara så här många swipes innan nästa,
 * i stället för hela INTERSTITIAL_EVERY. "No fill" är ofta övergående (nytt
 * AdMob-konto, opublicerad app), och då vill vi känna av att det lossnat utan
 * att användaren ska behöva swipa 15 gånger till.
 */
const RETRY_AFTER_FAILED_SWIPES = 5;
/**
 * Förladda annonsen så här många swipes INNAN den ska visas — inte vid
 * appstart. Förr laddades en annons direkt vid init; slutade användaren innan
 * 15 swipes (vanligt) brann den inne. 2026-10-10: 363 matchade förfrågningar
 * men bara 118 visningar på 30 d. En laddad interstitial gäller dessutom bara
 * ~1 h, så den förnyas om den blivit för gammal.
 */
const PRELOAD_AHEAD_SWIPES = 5;
const PRELOADED_TTL_MS = 55 * 60 * 1000;

/** Första annonsen tidigast efter så här många swipes totalt på enheten. */
export const AD_FIRST_AFTER = (() => {
  const raw = process.env.NEXT_PUBLIC_AD_FIRST_AFTER;
  const n = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 50;
})();
/** Samtycke + ATT frågas så här många swipes före första annonsen. */
const CONSENT_LEAD_SWIPES = PRELOAD_AHEAD_SWIPES;

/**
 * Räknaren och senaste visningen sparas i localStorage så att de överlever en
 * omstart av appen. Tidigare nollades räknaren vid varje start: en användare
 * som swipar 10 + 10 + 10 i tre sessioner nådde aldrig 15 och såg aldrig en
 * annons. Per enhet, best effort — localStorage kan saknas eller kasta.
 */
const COUNTER_KEY = "nw_ad_swipes";
const LAST_AD_KEY = "nw_ad_last";
/** Swipes totalt på enheten — styr AD_FIRST_AFTER. */
const LIFETIME_KEY = "nw_ad_lifetime";

function loadNumber(key: string): number {
  try {
    return Number(window.localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}
function saveNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* privat läge o.dyl. — räknaren lever då bara i minnet */
  }
}

let initialized = false;
/** Kräver UMP en "ändra samtycke"-ingång i appen? (Sätts vid init.) */
let privacyOptionsRequired = false;
let initInFlight: Promise<boolean> | null = null;
let eligible = false; // native + ej premium — 24h-fönstret kollas per visning
/**
 * npa=1 (icke-personaliserat) skickas BARA om UMP-anropet kraschade eller
 * UMP svarar canRequestAds=false, dvs. när
 * vi inte vet vad användaren valt. Fram till 2026-12-15 sattes den även vid
 * nekad ATT — vilket är ~90 % av våra iOS-användare. Det behövs inte (SDK:t
 * läser ATT själv och använder då ingen IDFA; GDPR-valet går via TCF), men
 * stänger ute alla köpare som kräver personalisering. Fill rate låg på 3–4 %.
 */
let npa = false;
/** Senaste riktiga laddningsfelet från SDK:t (FailedToLoad-eventet). */
type LoadErr = { code?: unknown; message?: unknown } | null;
/** Per format, så en överlappande rewarded-laddning inte skriver över interstitialens fel. */
const lastLoadError: Record<"interstitial" | "rewarded", LoadErr> = { interstitial: null, rewarded: null };
let loadFailListenerBound = false;
let interstitialReady = false;
let interstitialPreparedAt = 0;
let prepareInFlight: Promise<void> | null = null;
let swipesSinceAd = 0;
let lastInterstitialAt = 0;
let lifetimeSwipes = -1;

/**
 * Swipes totalt på enheten. Enheter som redan sett annonser före den här
 * ändringen (räknaren eller senaste visning finns sparad) räknas som klara med
 * startsträckan — annars hade befintliga användare fått 50 annonsfria swipes
 * efter deployen.
 */
function lifetime(): number {
  if (lifetimeSwipes >= 0) return lifetimeSwipes;
  if (typeof window === "undefined") return 0;
  let n = loadNumber(LIFETIME_KEY);
  if (n === 0) {
    try {
      const seenAds = window.localStorage.getItem(COUNTER_KEY) !== null || window.localStorage.getItem(LAST_AD_KEY) !== null;
      if (seenAds) {
        n = AD_FIRST_AFTER;
        saveNumber(LIFETIME_KEY, n);
      }
    } catch {
      /* privat läge */
    }
  }
  lifetimeSwipes = n;
  return n;
}

/** Har enheten swipat klart startsträckan (eller är nära nog för samtycke)? */
function pastStartStretch(lead = 0): boolean {
  return lifetime() >= AD_FIRST_AFTER - lead;
}

function setSwipesSinceAd(n: number): void {
  swipesSinceAd = n;
  saveNumber(COUNTER_KEY, n);
}
/** Hindrar att flera snabba swipes startar parallella visningsförsök. */
let attemptInFlight = false;

/** Backa räknaren så nästa försök sker om RETRY_AFTER_FAILED_SWIPES swipes. */
function retryLater(): void {
  // En under förladdningströskeln, så att nästa swipe förladdar igen och
  // visningen kommer RETRY_AFTER_FAILED_SWIPES swipes senare.
  const preloadAt = INTERSTITIAL_EVERY - Math.min(PRELOAD_AHEAD_SWIPES, RETRY_AFTER_FAILED_SWIPES);
  setSwipesSinceAd(Math.max(0, preloadAt - 1));
}

/** Är det dags att förladda? Nära nästa visning, och tidsgolvet nästan passerat. */
function shouldPreload(): boolean {
  if (!pastStartStretch(PRELOAD_AHEAD_SWIPES)) return false;
  if (swipesSinceAd < INTERSTITIAL_EVERY - PRELOAD_AHEAD_SWIPES && !firstAdDue(PRELOAD_AHEAD_SWIPES)) return false;
  const untilGapOk = INTERSTITIAL_MIN_GAP_MS - (Date.now() - lastInterstitialAt);
  return untilGapOk < 60_000;
}

/** Första annonsen på enheten: dags (inom `lead` swipes) oavsett räknaren. */
function firstAdDue(lead = 0): boolean {
  return lastInterstitialAt === 0 && pastStartStretch(lead);
}

function preparedIsFresh(): boolean {
  return interstitialReady && Date.now() - interstitialPreparedAt < PRELOADED_TTL_MS;
}

/**
 * Felsökning på enheten. iOS-appen är en WebView och console.warn går bara att
 * läsa via Safari Web Inspector — vilket kräver en Mac. Med
 * NEXT_PUBLIC_ADMOB_DEBUG=1 i Vercel visas felen som toast i appen i stället,
 * så annonsproblem går att diagnosticera från en Windows-maskin.
 * Lämna avstängd i skarp drift: texterna är utvecklartext, inte användartext.
 */
function adDebug(message: string): void {
  if (process.env.NEXT_PUBLIC_ADMOB_DEBUG !== "1") return;
  void import("@/app/components/lib/notify")
    .then((m) => m.notify(message))
    .catch(() => {
      /* notify saknas i den här kontexten — strunt samma */
    });
}

async function plugin() {
  // Dynamisk import: modulen får aldrig hamna i webbens bundle-kritiska väg.
  return await import("@capacitor-community/admob");
}

async function fetchIsPremium(): Promise<boolean> {
  try {
    const { getBillingStatus } = await import("@/lib/billingStore");
    return Boolean((await getBillingStatus())?.isPremium);
  } catch {
    return false;
  }
}

/* ---------- SDK + samtycke (delas av interstitial- och rewarded-vägen) ---------- */

/** AdMob.initialize() + UMP + ATT är gjorda (oberoende av premium/eligible). */
let sdkReady = false;
let sdkInFlight: Promise<boolean> | null = null;

/**
 * Startar AdMob-SDK:t och frågar samtycke (UMP + ATT). Rör INTE `eligible` —
 * det är `eligible` som styr interstitials, så den här kan anropas för en
 * premiumanvändare (frivillig belöningsvideo för AI-val) utan att
 * interstitials slås på för hen. Kastar aldrig; false = SDK:t gick inte att
 * starta.
 */
async function initSdkAndConsent(): Promise<boolean> {
  if (sdkReady) return true;
  if (sdkInFlight) return sdkInFlight;

  sdkInFlight = (async () => {
    try {
      const { AdMob } = await plugin();
      await AdMob.initialize();

      // Diagnostik (lib/adDiag.ts): samtyckesläget loggas EN gång per SDK-start.
      // Ändrar inget beteende — bara värden som redan läses nedan.
      const diag: {
        consentStatus?: string;
        formAvailable?: boolean;
        formShown?: boolean;
        canRequestAds?: boolean;
        privacyOptions?: string;
        attStatus?: string;
      } = {};

      // UMP (GDPR): visa formuläret när det krävs. Fel här får aldrig stoppa
      // appen — vi faller tillbaka på npa.
      try {
        // Formuläret kommer från GDPR-meddelandet i AdMob (Integritet och
        // meddelanden → Europeiska förordningar, publicerat 2026-10-10). Innan
        // det fanns var isConsentFormAvailable alltid false, inget TCF-samtycke
        // sparades och Google fick bara visa "begränsade annonser" i EES —
        // fill rate låg runt 30–40 %.
        const consent = await AdMob.requestConsentInfo();
        privacyOptionsRequired = consent.privacyOptionsRequirementStatus === "REQUIRED";
        diag.consentStatus = String(consent.status);
        diag.formAvailable = consent.isConsentFormAvailable;
        let canRequestAds = consent.canRequestAds;
        diag.privacyOptions = String(consent.privacyOptionsRequirementStatus);
        diag.formShown = false;
        if (consent.isConsentFormAvailable && consent.status === "REQUIRED") {
          funnel("consent_form");
          diag.formShown = true;
          const after = await AdMob.showConsentForm();
          // Före formuläret är canRequestAds false för varje ny EES-användare —
          // det är svaret EFTER formuläret som gäller.
          if (typeof after?.canRequestAds === "boolean") canRequestAds = after.canRequestAds;
          funnel("consent_done");
        }
        diag.canRequestAds = canRequestAds;
        // UMP säger fortfarande att vi inte får begära annonser (t.ex. formuläret
        // saknas) → begär bara icke-personaliserat, som före 2026-12-15.
        if (canRequestAds === false) npa = true;
      } catch {
        npa = true;
        diag.consentStatus ??= "ERROR";
        diag.privacyOptions ??= "ERROR";
      }

      // ATT: fråga en gång; allt annat än "authorized" → icke-personaliserat.
      try {
        let att = await AdMob.trackingAuthorizationStatus();
        if (att.status === "notDetermined") {
          funnel("att_prompt");
          await AdMob.requestTrackingAuthorization();
          att = await AdMob.trackingAuthorizationStatus();
          funnel(att.status === "authorized" ? "att_allowed" : "att_denied");
        }
        // npa styrs inte av ATT — se kommentaren vid `npa`.
        diag.attStatus = att.status;
      } catch {
        diag.attStatus = "error";
      }

      adDiag("consent", { ...diag, npa });
      sdkReady = true;
      return true;
    } catch {
      return false;
    } finally {
      sdkInFlight = null;
    }
  })();

  return sdkInFlight;
}

/**
 * Initierar AdMob + samtycke. Idempotent och billig att anropa flera gånger.
 * Returnerar om annonser alls är aktuella (native + ej premium).
 *
 * Utan `force` händer ingenting förrän enheten är nära första annonsen
 * (registerSwipeForAds anropar igen då) — så att GDPR-rutan och ATT-frågan
 * inte möter en ny användare innan första kortet. `force` används när en
 * annons behövs direkt (belöningsvideon i dagsgränsväggen).
 */
export async function initAdMobIfEligible(force = false): Promise<boolean> {
  if (!isNativeStoreApp()) return false;
  if (initialized) return eligible;
  if (!force && !pastStartStretch(CONSENT_LEAD_SWIPES)) return false;
  if (initInFlight) return initInFlight;

  initInFlight = (async () => {
    try {
      if (await fetchIsPremium()) {
        eligible = false;
        initialized = true;
        // Vanligaste förklaringen till "jag ser inga annonser" när allt annat
        // är rätt: testkontot har blivit premium av ett tidigare köp.
        adDebug("AdMob av: kontot är premium");
        return false;
      }

      if (!(await initSdkAndConsent())) {
        eligible = false;
        initialized = true;
        return false;
      }

      swipesSinceAd = loadNumber(COUNTER_KEY);
      lastInterstitialAt = loadNumber(LAST_AD_KEY);
      eligible = true;
      initialized = true;
      // Ingen förladdning här längre — bara om räknaren (sparad från förra
      // sessionen) redan står nära nästa visning.
      if (shouldPreload()) void prepareInterstitial();
      return true;
    } catch {
      eligible = false;
      initialized = true;
      return false;
    } finally {
      initInFlight = null;
    }
  })();

  return initInFlight;
}

/* ---------- Interstitial (var INTERSTITIAL_EVERY:e swipe) ---------- */

let dismissListenerBound = false;

/**
 * Premium-CTA:n ska komma när annonsen är SLUT, inte när den öppnas.
 * showInterstitial() resolvar så fort annonsen visats — så vi hänger på
 * Dismissed-eventet i stället och signalerar därifrån. PremiumUpsellModal
 * lyssnar på "nw:admob-ad-shown" (event i stället för direkt import: modalen
 * importerar den här modulen, så en import åt andra hållet blir cirkulär).
 */
/**
 * Plugin 8.0.0 avvisar prepare*-anropet med en generisk "Loading failed" och
 * lägger SDK:ts riktiga fel (no fill, ogiltig förfrågan, nätverk …) bara i
 * FailedToLoad-eventet. Fånga det så diagnostiken ser orsaken.
 */
async function ensureLoadFailListener(): Promise<void> {
  if (loadFailListenerBound) return;
  loadFailListenerBound = true;
  try {
    const { AdMob, InterstitialAdPluginEvents, RewardAdPluginEvents } = await plugin();
    await AdMob.addListener(InterstitialAdPluginEvents.FailedToLoad, (e: LoadErr) => {
      lastLoadError.interstitial = e ?? null;
    });
    await AdMob.addListener(RewardAdPluginEvents.FailedToLoad, (e: LoadErr) => {
      lastLoadError.rewarded = e ?? null;
    });
  } catch {
    loadFailListenerBound = false;
  }
}

/** Det riktiga SDK-felet om eventet hann komma, annars det avvisade felet. */
function realLoadError(format: "interstitial" | "rewarded", err: unknown): unknown {
  const e = lastLoadError[format];
  lastLoadError[format] = null;
  if (!e?.message) return err;
  return { code: e.code, message: String(e.message) };
}

async function ensureDismissListener(): Promise<void> {
  if (dismissListenerBound) return;
  dismissListenerBound = true;
  try {
    const { AdMob, InterstitialAdPluginEvents } = await plugin();
    await AdMob.addListener(InterstitialAdPluginEvents.Dismissed, () => {
      try {
        window.dispatchEvent(new Event("nw:admob-ad-shown"));
      } catch {
        /* SSR/edge — irrelevant här */
      }
    });
  } catch {
    dismissListenerBound = false;
  }
}

function prepareInterstitial(): Promise<void> {
  if (!eligible || preparedIsFresh()) return Promise.resolve();
  // Delad inflight: förladdningen (swipe ~10) och visningsförsöket (swipe 15)
  // får aldrig skicka två parallella förfrågningar till AdMob.
  if (!prepareInFlight) {
    prepareInFlight = doPrepareInterstitial().finally(() => {
      prepareInFlight = null;
    });
  }
  return prepareInFlight;
}

async function doPrepareInterstitial(): Promise<void> {
  interstitialReady = false;
  try {
    const { AdMob } = await plugin();
    await ensureLoadFailListener();
    lastLoadError.interstitial = null;
    await AdMob.prepareInterstitial({ adId: adId("interstitial"), npa });
    interstitialReady = true;
    interstitialPreparedAt = Date.now();
    adDiag("load_ok", { format: "interstitial", npa });
  } catch (rejected) {
    const err = realLoadError("interstitial", rejected);
    adDiag("load_fail", { format: "interstitial", npa, error: err });
    // Tyst för användaren, men ALDRIG tyst i konsolen: det här är enda stället
    // man ser skillnad på "no fill" (nytt konto/opublicerad app — går över av
    // sig själv) och ett ogiltigt annonsenhets-id (t.ex. att AdMob-appens
    // app-id med ~ råkat användas i stället för ad unit-id:t med /).
    console.warn("[admob] prepareInterstitial misslyckades för", adId("interstitial"), err);
    adDebug(
      `AdMob prepare misslyckades\nid: ${adId("interstitial")}\n${err instanceof Error ? err.message : JSON.stringify(err)}`
    );
  }
}

/**
 * Anropas per genomförd swipe (solo och grupp). Visar interstitial var
 * INTERSTITIAL_EVERY:e swipe med tidsgolv. Fire-and-forget — får aldrig blockera swipeflödet.
 */
export function registerSwipeForAds(): void {
  if (typeof window !== "undefined" && isNativeStoreApp()) {
    lifetimeSwipes = lifetime() + 1;
    saveNumber(LIFETIME_KEY, lifetimeSwipes);
    // Nära första annonsen: dags för samtycke + ATT (init frågar dem).
    if (!initialized && pastStartStretch(CONSENT_LEAD_SWIPES)) void initAdMobIfEligible();
  }
  if (!initialized || !eligible || adFreeActive()) return;
  setSwipesSinceAd(swipesSinceAd + 1);
  if (!pastStartStretch()) {
    if (shouldPreload()) void prepareInterstitial();
    return;
  }
  if (swipesSinceAd < INTERSTITIAL_EVERY && !firstAdDue()) {
    if (shouldPreload()) void prepareInterstitial();
    return;
  }
  if (Date.now() - lastInterstitialAt < INTERSTITIAL_MIN_GAP_MS) {
    if (shouldPreload()) void prepareInterstitial();
    return;
  }

  if (attemptInFlight) return;

  // Räknaren nollställs först när annonsen FAKTISKT visats. Tidigare nollades
  // den här uppe, före det asynkrona försöket — ett misslyckat anrop (no fill,
  // fel ad unit-id) åt alltså upp hela kvoten och användaren fick swipa 15
  // gånger till innan nästa försök, utan ett spår av varför.
  attemptInFlight = true;
  void (async () => {
    try {
      if (!preparedIsFresh()) {
        await prepareInterstitial();
        if (!preparedIsFresh()) {
          retryLater();
          return;
        }
      }
      const { AdMob } = await plugin();
      await ensureDismissListener();
      await AdMob.showInterstitial();
      adDiag("show_ok", { format: "interstitial", npa });
      funnel("ad_interstitial");
      setSwipesSinceAd(0);
      lastInterstitialAt = Date.now();
      saveNumber(LAST_AD_KEY, lastInterstitialAt);
      interstitialReady = false;
      // Ingen direkt omladdning — nästa förladdas vid swipe ~10 (shouldPreload).
    } catch (err) {
      interstitialReady = false;
      adDiag("show_fail", { format: "interstitial", npa, error: err });
      console.warn("[admob] showInterstitial misslyckades", err);
      adDebug(`AdMob show misslyckades\n${err instanceof Error ? err.message : String(err)}`);
      retryLater();
    } finally {
      attemptInFlight = false;
    }
  })();
}

/* ---------- Rewarded ---------- */

/**
 * Init för en FRIVILLIG belöningsvideo som även premium får se (AI-val:
 * premium fyller på efter sina 20/månad). Gratisanvändare går den vanliga
 * vägen (initAdMobIfEligible(true), som också gör dem eligible för
 * interstitials precis som +swipes-videon gjort hela tiden). För premium
 * returnerar initAdMobIfEligible false och `eligible` förblir false — då
 * startas bara SDK:t + samtycket, så interstitials förblir avstängda.
 */
export async function initAdMobForRewarded(): Promise<boolean> {
  if (!isNativeStoreApp()) return false;
  if (await initAdMobIfEligible(true)) return true;
  return initSdkAndConsent();
}

/**
 * Visar en belöningsvideo och resolvar true om användaren tittade klart
 * (Rewarded-eventet fyrade). Belöningar: +swipes (/api/swipe/bonus, erbjuds i
 * dagsgränsväggen och i premium-CTA:n efter en annons) och +AI-val
 * (/api/pick/reward, "Välj åt mig"-arket — `allowPremium`, se
 * initAdMobForRewarded).
 */
async function showRewardedVideo(opts: { allowPremium?: boolean } = {}): Promise<boolean> {
  const ready = opts.allowPremium ? await initAdMobForRewarded() : await initAdMobIfEligible(true);
  if (!ready) return false;
  try {
    const { AdMob, RewardAdPluginEvents } = await plugin();

    // Så FailedToShow-eventet och ett avvisat showRewardVideoAd() inte loggas dubbelt.
    let showFailLogged = false;
    const rewarded = new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (v: boolean) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      void AdMob.addListener(RewardAdPluginEvents.Rewarded, () => done(true));
      void AdMob.addListener(RewardAdPluginEvents.Dismissed, () => done(false));
      void AdMob.addListener(RewardAdPluginEvents.FailedToShow, (e) => {
        if (!showFailLogged) adDiag("show_fail", { format: "rewarded", npa, error: e });
        showFailLogged = true;
        done(false);
      });
    });

    // Diagnostik: vilket steg som föll avgör om det är en laddnings- eller visningsfel.
    let stage: "load" | "show" = "load";
    try {
      await ensureLoadFailListener();
      lastLoadError.rewarded = null;
      await AdMob.prepareRewardVideoAd({ adId: adId("rewarded"), npa });
      adDiag("load_ok", { format: "rewarded", npa });
      stage = "show";
      await AdMob.showRewardVideoAd();
      adDiag("show_ok", { format: "rewarded", npa });
    } catch (err) {
      if (stage === "load") adDiag("load_fail", { format: "rewarded", npa, error: realLoadError("rewarded", err) });
      else if (!showFailLogged) adDiag("show_fail", { format: "rewarded", npa, error: err });
      showFailLogged = true;
      throw err;
    }

    return await rewarded;
  } catch {
    return false;
  }
}

/* ---------- Rewarded: +swipes ---------- */

/**
 * Kan "+swipes"-erbjudandet visas? Native + ej premium. Servern (via
 * /api/swipe/limit rewardedRemaining) avgör om det finns grants kvar idag.
 */
export function canOfferSwipeReward(): boolean {
  return initialized && eligible;
}

/**
 * Visar belöningsvideon och löser in +swipes server-side. Resolvar true när
 * både videon tittats klart OCH /api/swipe/bonus beviljat bonusen — först då
 * släpper 429-spärren i /api/rate m.fl. och väggen kan tas ner.
 */
export async function watchRewardedForSwipes(): Promise<boolean> {
  const ok = await showRewardedVideo();
  if (!ok) return false;
  try {
    const res = await fetch("/api/swipe/bonus", { method: "POST", cache: "no-store" });
    if (!res.ok) {
      adDebug(`Swipe-bonus nekades av servern (${res.status})`);
      return false;
    }
    const j = (await res.json()) as { ok?: boolean };
    return Boolean(j?.ok);
  } catch {
    return false;
  }
}

/* ---------- Rewarded: +AI-val ("Välj åt mig") ---------- */

/**
 * Samma belöningsenhet som +swipes (ingen ny annonsenhet). Löser in
 * +rewardPicks via /api/pick/reward när Rewarded-eventet fyrat. Fungerar även
 * för premium (se initAdMobForRewarded) — det är ett uttryckligt val av
 * användaren, inte en annons vi tvingar på hen. Resolvar true först när servern
 * beviljat valen; anroparen hämtar om kvoten (getPickStatus) efteråt.
 */
export async function watchRewardedForPicks(): Promise<boolean> {
  const ok = await showRewardedVideo({ allowPremium: true });
  if (!ok) return false;
  const res = await claimPickReward();
  if (!res.ok) adDebug(`AI-val-belöning nekades av servern (${res.error ?? "okänt"})`);
  return res.ok;
}

/* ---------- Samtycke: ändra/återkalla (GDPR) ---------- */

/**
 * Google kräver att användare i EES kan ändra eller återkalla sitt
 * annonssamtycke inifrån appen ("privacy options entry point"). Profilen visar
 * en knapp när det här är true. Frågar UMP direkt om init inte hunnit köras.
 */
export async function adPrivacyOptionsRequired(): Promise<boolean> {
  if (!isNativeStoreApp()) return false;
  if (privacyOptionsRequired) return true;
  try {
    const { AdMob } = await plugin();
    const info = await AdMob.requestConsentInfo();
    privacyOptionsRequired = info.privacyOptionsRequirementStatus === "REQUIRED";
    return privacyOptionsRequired;
  } catch {
    return false;
  }
}

/** Öppnar Googles formulär för att ändra annonssamtycket. */
export async function showAdPrivacyOptions(): Promise<boolean> {
  try {
    const { AdMob } = await plugin();
    await AdMob.showPrivacyOptionsForm();
    return true;
  } catch (err) {
    console.warn("[admob] showPrivacyOptionsForm misslyckades", err);
    return false;
  }
}
