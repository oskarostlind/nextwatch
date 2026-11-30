// lib/funnelEntry.ts — HUR kom enheten in? push | link | icon | web (tratten, lib/funnel.ts).
//
// funnel() skickar varje stegnamn en gång per enhet (PK device_id+name i
// funnel_events). Därför två nivåer, utan att röra lib/funnel.ts eller servern:
//   - `entry` (props.via)      = det FÖRSTA sättet enheten kom in på. Skickas en gång.
//   - `entry_push|link|icon|web` = första gången enheten kom in på just det sättet.
//     created_at visar NÄR, så en enhet som först kom via ikonen (entry.via=icon)
//     och dag 3 via en push syns som entry_push med senare tidsstämpel —
//     "återvändande ingångar" utan ny tabell, ny endpoint eller ändrad dedup.
// Räknar man enheter per `entry_*` får man "hur många har NÅGON GÅNG kommit in via X";
// `entry` ger attributionen av första besöket.
//
// Avgörs en gång per session (sessionStorage; en session = en app-start eller
// flik), efter en kort fördröjning så att en push-tryckning vid kallstart hinner
// anmäla sig själv (recordEntryPush) innan vi gissar "ikon". Aldrig någon
// beteendeändring — bara mätning, och tyst om något saknas.

import { funnel } from "@/lib/funnel";

export type EntryVia = "push" | "link" | "icon" | "web";

const SESSION_KEY = "nw_entry_done";
/** Så länge väntar detektorn på att en push-tryckning ska anmäla sig (kallstart). */
const PUSH_GRACE_MS = 3000;

function isNative(): boolean {
  try {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    return Boolean(cap?.isNativePlatform?.());
  } catch {
    return false;
  }
}

function sessionDone(): boolean {
  try {
    return sessionStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function markSessionDone(): void {
  try {
    sessionStorage.setItem(SESSION_KEY, "1");
  } catch {
    /* privat läge — då kan det bli en extra mätning, dedup:en är serverns */
  }
}

function record(via: EntryVia): void {
  funnel("entry", { via });
  funnel(`entry_${via}`);
}

/**
 * Anropas av PushRegistration när en notis tryckts på. Räknas alltid (varje
 * push-tryckning är en riktig ingång, även mitt i en session) och stänger
 * sessionens detektering så den inte också gissar "ikon".
 */
export function recordEntryPush(): void {
  try {
    markSessionDone();
    record("push");
  } catch {
    /* mätning — tyst */
  }
}

/** Anropas en gång av FunnelTracker vid start. Idempotent per session. */
export function detectEntry(): () => void {
  if (typeof window === "undefined" || sessionDone()) return () => {};
  const timer = window.setTimeout(() => {
    try {
      if (sessionDone()) return; // push hann anmäla sig
      markSessionDone();
      const path = location.pathname;
      // Inbjudningslänken /g/<kod> (i dag alltid på webben — universal links
      // öppnar inte appen, se app/g/[code]/page.tsx).
      if (path === "/g" || path.startsWith("/g/")) return record("link");
      record(isNative() ? "icon" : "web");
    } catch {
      /* mätning — tyst */
    }
  }, PUSH_GRACE_MS);
  return () => window.clearTimeout(timer);
}
