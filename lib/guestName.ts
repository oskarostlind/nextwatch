// Gästprofiler skapas tyst med visningsnamnet "Gäst" (app/api/profile/guest).
// Det är en platshållare, inte ett namn — så den visas på användarens språk
// ("Guest" på engelska) och fylls aldrig i som om användaren skrivit den.
// Import-fri med flit: används både på server och klient.

const PLACEHOLDERS = new Set(["gäst", "guest"]);

export function isGuestPlaceholderName(name: string | null | undefined): boolean {
  return PLACEHOLDERS.has((name ?? "").trim().toLowerCase());
}

/** Namnet att visa: platshållaren byts mot `guestLabel` (t("common.guest")). */
export function displayNameOrGuest(name: string | null | undefined, guestLabel: string): string | null {
  if (!name) return null;
  return isGuestPlaceholderName(name) ? guestLabel : name;
}

/**
 * Gästens födelsedatum är en platshållare (25 år, 15 juni — vuxen standard för
 * åldersgränsen). Känns igen så att profilen inte visar ett påhittat datum som
 * om det vore användarens eget.
 */
export function isGuestPlaceholderDob(dob: string | null | undefined, now = new Date()): boolean {
  const m = /^(\d{4})-06-15/.exec(dob ?? "");
  if (!m) return false;
  const age = now.getFullYear() - Number(m[1]);
  return age >= 24 && age <= 26;
}
