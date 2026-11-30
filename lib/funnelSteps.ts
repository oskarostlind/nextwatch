// lib/funnelSteps.ts — stegen i första-besöks-tratten, i den ordning en ny
// användare möter dem, med etiketter för /admin. Namnen skickas av
// funnel(...)-anropen i appen (lib/funnel.ts) — byt aldrig namn på ett steg
// utan att byta här, annars försvinner historiken ur vyn.

export type FunnelStepDef = { name: string; label: string; indent?: boolean };
export type FunnelGroup = { title: string; hint?: string; steps: FunnelStepDef[] };

export const FUNNEL_GROUPS: FunnelGroup[] = [
  {
    title: "Start",
    steps: [
      { name: "first_open", label: "Öppnade appen/sajten första gången" },
      { name: "landing_view", label: "Såg startsidan" },
      { name: "hero_swipe", label: "Swipade på startsidans demokort", indent: true },
      { name: "hero_gate", label: "Nådde ”skapa konto”-kortet", indent: true },
    ],
  },
  {
    title: "Konto & onboarding",
    steps: [
      { name: "cta_signup", label: "Tryckte ”Skapa konto”" },
      { name: "cta_guest", label: "Tryckte ”Fortsätt som gäst”" },
      { name: "guest_created", label: "Gästprofil skapad", indent: true },
      { name: "onboarding_step_1", label: "Onboarding steg 1 (namn, ålder, villkor)" },
      { name: "onboarding_step_2", label: "Onboarding steg 2", indent: true },
      { name: "onboarding_step_3", label: "Onboarding steg 3", indent: true },
      { name: "onboarding_step_4", label: "Onboarding steg 4", indent: true },
      { name: "onboarding_done", label: "Onboarding klar", indent: true },
      { name: "signup_apple", label: "Loggade in med Apple" },
      { name: "signup_email", label: "Registrerade med e-post" },
    ],
  },
  {
    title: "Innan första kortet",
    hint: "Allt som dyker upp mellan att swipen öppnas och att man kan börja swipa.",
    steps: [
      { name: "swipe_view", label: "Kom till swipen" },
      { name: "consent_form", label: "Fick GDPR-samtycket (iOS, AdMob)" },
      { name: "consent_done", label: "…klickade sig igenom", indent: true },
      { name: "att_prompt", label: "Fick ATT-frågan ”Tillåt spårning?” (iOS)" },
      { name: "att_allowed", label: "…tillät", indent: true },
      { name: "att_denied", label: "…nekade", indent: true },
      { name: "push_softask", label: "Fick push-frågan" },
      { name: "push_softask_yes", label: "…tryckte Ja", indent: true },
      { name: "push_softask_later", label: "…tryckte Senare", indent: true },
      { name: "push_granted", label: "…tillät i iOS-dialogen", indent: true },
      { name: "tour_shown", label: "Gestguiden visades" },
      { name: "tour_completed", label: "…gick igenom den", indent: true },
      { name: "tour_skipped", label: "…hoppade över", indent: true },
    ],
  },
  {
    title: "Swipen",
    steps: [
      { name: "deck_ready", label: "Första riktiga kortet visades" },
      { name: "deck_error", label: "Fel när korten laddades", indent: true },
      { name: "deck_empty", label: "Tom kortlek", indent: true },
      { name: "swipe_1", label: "1 swipe" },
      { name: "swipe_3", label: "3 swipes" },
      { name: "swipe_5", label: "5 swipes" },
      { name: "swipe_10", label: "10 swipes" },
      { name: "swipe_25", label: "25 swipes" },
      { name: "swipe_50", label: "50 swipes" },
      { name: "swipe_100", label: "100 swipes" },
      { name: "like_1", label: "Första ”gilla”" },
    ],
  },
  {
    title: "Avbrott under swipen",
    steps: [
      { name: "provider_prompt", label: "Fick frågan om streamingtjänster (props.as = ”card” i nya flödet)" },
      { name: "provider_saved", label: "…valde tjänster", indent: true },
      { name: "provider_dismissed", label: "…stängde", indent: true },
      { name: "signup_nudge_watchlist", label: "Fick ”skapa konto” efter 3 gilla" },
      { name: "signup_nudge_swipes", label: "Fick ”skapa konto” efter 25 swipes" },
      { name: "ad_card", label: "Såg ett annonskort (webb)" },
      { name: "ad_interstitial", label: "Såg en helskärmsannons (iOS)" },
      { name: "limit_wall", label: "Slog i swipe-taket" },
    ],
  },
  {
    title: "Nya flödet",
    hint: "Bara nya enheter sedan 2026-10-15 (docs/nya-flodet.md). Kallstart → leken → AI-valet → spara → betalvägg (A/B) → notiser → bjud in.",
    steps: [
      { name: "guest_autocreated", label: "Gästprofil skapad tyst (appen) / via ”Börja swipa” (webben)" },
      { name: "fs_services_card", label: "Såg tjänstekortet i leken" },
      { name: "fs_age_set", label: "…valde ålder på kortet", indent: true },
      { name: "ai_auto_reveal", label: "AI-valet öppnades av sig självt (10 swipes)" },
      { name: "ai_auto_ok", label: "…fick ett färdigt förslag", indent: true },
      { name: "save_card_shown", label: "Såg ”Spara dina filmer”" },
      { name: "save_card_apple", label: "…sparade med Apple", indent: true },
      { name: "save_card_email", label: "…sparade med e-post", indent: true },
      { name: "save_card_later", label: "…tryckte ”Senare”", indent: true },
      { name: "paywall_view", label: "Såg den mjuka betalväggen (A/B)" },
      { name: "paywall_plan_yearly", label: "…valde årsplanen", indent: true },
      { name: "paywall_plan_monthly", label: "…valde månadsplanen", indent: true },
      { name: "trial_start", label: "…startade provperioden", indent: true },
      { name: "paywall_checkout", label: "…gick till betalning (webb, Stripe)", indent: true },
      { name: "paywall_close", label: "…stängde betalväggen", indent: true },
      { name: "push_ask_shown", label: "Fick notisfrågan med tidsval" },
      { name: "push_time_chosen", label: "…valde en tid", indent: true },
      { name: "push_ask_later", label: "…tryckte ”Senare”", indent: true },
      { name: "push_denied", label: "…nekade i systemdialogen", indent: true },
      { name: "invite_shown", label: "Såg ”Vem tittar du med ikväll?”" },
      { name: "invite_shared", label: "…delade en länk", indent: true },
      { name: "web_swipe", label: "Vän swipade via länken (webben)" },
      { name: "group_match_link", label: "Match via länken" },
      { name: "referral_reward", label: "Fick värvningsbelöningen (5 AI-val)" },
      { name: "web_to_install", label: "Vän gick från webben till appen" },
    ],
  },
  {
    title: "Snabbstart",
    hint: "Sparade gäng i Grupp-fliken sedan 2026-11-29 (docs/snabbstart.md). Bara enheter som fortfarande spåras (nya, ≤ 14 dagar).",
    steps: [
      { name: "qs_save_prompt", label: "Såg ”Spara gänget?” (props.via = button/auto)" },
      { name: "qs_saved", label: "…sparade en snabbstart", indent: true },
      { name: "qs_start_sheet", label: "Öppnade ”Vilka är med ikväll?”" },
      { name: "qs_started", label: "…startade en grupp från snabbstarten (props: invited, unreachable)", indent: true },
      { name: "qs_link_sent", label: "Skickade länk till en inbjuden med notiser av" },
      { name: "qs_invite_joined", label: "Gick med via en snabbstartsinbjudan" },
    ],
  },
  {
    title: "Grupp",
    hint: "Bara nya enheter (≤ 14 dagar spårning). Nyckelmått: andel som når första gruppmatch inom 7 dagar — se rutan överst. Varje steg en gång per enhet; props.via visar hur.",
    steps: [
      { name: "group_created", label: "Skapade en grupp (props.via = group_tab/quickstart/first_session/invite_link)" },
      { name: "group_joined", label: "Gick med i en grupp (props.via = code/invite/link/quickstart)" },
      { name: "group_match_first", label: "Såg sin första gruppmatch (alla vägar)" },
      { name: "entry", label: "Första ingången (props.via = push/link/icon/web)" },
      { name: "entry_push", label: "…kom någon gång in via en push", indent: true },
      { name: "entry_link", label: "…kom någon gång in via en inbjudningslänk", indent: true },
      { name: "entry_icon", label: "…kom någon gång in via appikonen", indent: true },
      { name: "entry_web", label: "…kom någon gång in via webbläsaren", indent: true },
    ],
  },
  {
    title: "Resten av appen",
    steps: [
      { name: "view:watchlist", label: "Öppnade bevakningslistan" },
      { name: "view:group", label: "Öppnade grupper" },
      { name: "view:discover", label: "Öppnade upptäck" },
      { name: "view:profile", label: "Öppnade profilen" },
      { name: "view:premium", label: "Öppnade premium" },
    ],
  },
  {
    title: "Kom tillbaka",
    steps: [{ name: "return_visit", label: "Öppnade appen igen en annan dag" }],
  },
];

const LABELS = new Map(FUNNEL_GROUPS.flatMap((g) => g.steps.map((s) => [s.name, s.label] as const)));

export const ALL_FUNNEL_STEPS = FUNNEL_GROUPS.flatMap((g) => g.steps.map((s) => s.name));

/** Etikett för ett stegnamn (även okända/view:-steg). */
export function funnelLabel(name: string | null | undefined): string {
  if (!name) return "Inget steg alls";
  const l = LABELS.get(name);
  if (l) return l.replace(/^…/, "");
  if (name.startsWith("view:")) return `Öppnade ${name.slice(5)}`;
  if (name.startsWith("onboarding_step_")) return `Onboarding steg ${name.slice(16)}`;
  return name;
}

/** Skärm-etikett för exit-platsen (FunnelTracker.section). */
export function screenLabel(at: string | null | undefined): string {
  switch (at) {
    case "start":
      return "Startsidan";
    case "swipe":
      return "Swipen";
    case "onboarding":
      return "Onboarding";
    case "watchlist":
      return "Bevakningslistan";
    case "profile":
      return "Profilen";
    case "premium":
      return "Premium";
    case null:
    case undefined:
    case "":
      return "Okänt";
    default:
      return at;
  }
}
