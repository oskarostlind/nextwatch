/**
 * Miljön för E2E-sviten.
 *
 * Sviten kör mot en DEPLOYAD sajt (Vercel-preview på PR), inte mot en lokal
 * server: appen behöver TMDB, Postgres och hela env-uppsättningen, och det är
 * just den byggda previewn vi vill veta att den fungerar.
 *
 * OBS: Vercels previews delar databas med produktionen. Därför skapar sviten
 * EN gäst per körning, gör sina ändringar på den och raderar den i
 * teardown (POST /api/user/delete → cascade). Analys-/trattanrop blockeras
 * (se fixtures.ts) så att testkörningar inte syns i /admin.
 */

export const BASE_URL = (process.env.E2E_BASE_URL || "").replace(/\/+$/, "");

/** Vercels "Protection Bypass for Automation" — krävs för SSO-skyddade previews. */
export const BYPASS_SECRET = process.env.VERCEL_AUTOMATION_BYPASS_SECRET || "";

export const GUEST_STATE = "e2e/.auth/guest.json";

export function requireBaseUrl(): string {
  if (!BASE_URL) {
    throw new Error(
      "[e2e] E2E_BASE_URL saknas. Exempel: E2E_BASE_URL=https://nextwatch-git-<branch>-oskar-ostlinds-projects.vercel.app npm run test:e2e",
    );
  }
  return BASE_URL;
}
