// lib/inviteUrl.ts
//
// Den publika inbjudningslänken till en grupp: https://www.nextwatch.se/g/<KOD>.
// Import-fri med flit (samma skäl som lib/cookies.ts) så att den kan användas
// både i API-routerna (POST /api/group/presets/[id]/start svarar med den) och
// i klienten ("Skicka länk" i Grupp-fliken) utan att dra in server-moduler.
//
// Alltid den kanoniska domänen — inte location.origin — så att en länk som
// skickas från iOS-appen (WebView mot www.nextwatch.se) eller en förhandsvisning
// ser likadan ut och öppnar appen via universal links.

export const INVITE_ORIGIN = "https://www.nextwatch.se";

export function inviteUrl(code: string): string {
  return `${INVITE_ORIGIN}/g/${encodeURIComponent(code.trim().toUpperCase())}`;
}
