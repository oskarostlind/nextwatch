// lib/adDiag.ts — klientsidan av annonsdiagnostiken (POST /api/ads/event).
//
// Registrerar utfallet av annonsladdning/-visning och samtyckesläget så att
// /admin kan skilja "no fill" från "ogiltig förfrågan"/"samtycke saknas". BARA
// loggning: ändrar aldrig annonsfrekvens, samtycke eller något annat beteende.
//
// Fire-and-forget, kastar aldrig, väntas aldrig på. Dygnstak per händelsetyp
// (localStorage) så en enhet skickar högst ~35 anrop per dygn oavsett hur
// många gånger en annons misslyckas — och en trasig annonsenhet kan inte
// översvämma servern. Gäller bara native-apparna (webben har inga native-annonser).

import { isNativeAndroid, isNativeStoreApp } from "@/lib/premiumPurchase";

export type AdDiagEvent = "load_ok" | "load_fail" | "show_ok" | "show_fail" | "consent";

export type AdDiagData = {
  format?: "interstitial" | "rewarded";
  npa?: boolean;
  /** Fel från pluginet (err) — code/message plockas ut här. */
  error?: unknown;
  consentStatus?: string;
  formAvailable?: boolean;
  formShown?: boolean;
  canRequestAds?: boolean;
  privacyOptions?: string;
  attStatus?: string;
};

/** Max antal per händelsetyp och dygn och enhet (summa 35). */
const DAILY_CAP: Record<AdDiagEvent, number> = {
  load_ok: 8,
  load_fail: 10,
  show_ok: 8,
  show_fail: 6,
  consent: 3,
};
const KEY = "nw_ad_diag"; // { d: "YYYY-MM-DD", n: { [event]: antal } }

function allow(event: AdDiagEvent): boolean {
  try {
    const today = new Date().toISOString().slice(0, 10);
    let s: { d: string; n: Record<string, number> } = { d: today, n: {} };
    try {
      const raw = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as typeof s | null;
      if (raw && raw.d === today && raw.n && typeof raw.n === "object") s = raw;
    } catch {
      /* trasig post → börja om */
    }
    const used = Number(s.n[event]) || 0;
    if (used >= DAILY_CAP[event]) return false;
    s.n[event] = used + 1;
    window.localStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    // Utan localStorage går det inte att begränsa per enhet → hellre inget alls.
    return false;
  }
}

function errorParts(err: unknown): { code?: string; message?: string } {
  if (err == null) return {};
  const o = typeof err === "object" ? (err as { code?: unknown; message?: unknown }) : null;
  const code = o?.code != null ? String(o.code).slice(0, 40) : undefined;
  const raw = o?.message != null ? String(o.message) : typeof err === "string" ? err : "";
  return { code, message: raw ? raw.slice(0, 200) : undefined };
}

/** Skicka en diagnostikhändelse. Aldrig await:a — kastar aldrig. */
export function adDiag(event: AdDiagEvent, data: AdDiagData = {}): void {
  try {
    if (typeof window === "undefined" || !isNativeStoreApp()) return;
    if (!allow(event)) return;
    const { code, message } = errorParts(data.error);
    void fetch("/api/ads/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event,
        format: data.format,
        platform: isNativeAndroid() ? "android" : "ios",
        npa: data.npa,
        code,
        message,
        consentStatus: data.consentStatus,
        formAvailable: data.formAvailable,
        formShown: data.formShown,
        canRequestAds: data.canRequestAds,
        privacyOptions: data.privacyOptions,
        attStatus: data.attStatus,
      }),
      keepalive: true,
      cache: "no-store",
    }).catch(() => {
      /* diagnostik — tyst */
    });
  } catch {
    /* diagnostik — tyst */
  }
}
