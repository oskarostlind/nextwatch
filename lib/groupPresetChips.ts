// lib/groupPresetChips.ts
//
// Regeln för inställningschipsen som visas på snabbstartskorten, i Starta-
// och Spara-arken, på det aktiva gruppkortet och på inbjudningskortet
// (docs/snabbstart.md, "Gemensam hjälpare för inställningschips"):
//
//   tjänster (var för sig) → Film/Serier (utelämnas vid "both") → gillade
//   genrer → åldersgräns ("Från 11 år", "0" = Barntillåten) → "Match: N av M"
//   när tröskeln är satt och storleken är känd. Max 7, sedan "+N".
//   Inget satt → ett chip "Automatiska inställningar".
//
// Klientsäker: bara typer från lib/groupSettings + den rena groupMatchNeed.
// Översättningen görs av komponenten som renderar (SettingsChips) — här byggs
// bara en lista med beskrivningar, så samma regel kan användas var som helst.
// Allt är defensivt mot halva/äldre inställningsobjekt (Partial, null).

import { groupMatchNeed, type GroupSettings } from "@/lib/groupSettings";

export const PRESET_CHIPS_MAX = 7;

export type PresetChip =
  | { kind: "provider"; label: string }
  | { kind: "media"; value: "movie" | "tv" }
  /** `genre` är den svenska identitetssträngen (GROUP_GENRES) — översätts vid rendering. */
  | { kind: "genre"; genre: string }
  /** "0" = barntillåten, annars åldersgränsen i år. */
  | { kind: "age"; cert: string }
  | { kind: "match"; need: number; of: number }
  | { kind: "more"; count: number }
  | { kind: "auto" };

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s.length > 0) : [];
}

/**
 * @param settings gruppens/snabbstartens inställningar (kan saknas helt)
 * @param size gruppstorlek (du + övriga) om den är känd, annars null
 */
export function presetChips(
  settings: Partial<GroupSettings> | null | undefined,
  size: number | null | undefined,
  max: number = PRESET_CHIPS_MAX,
): PresetChip[] {
  const s = settings ?? {};
  const all: PresetChip[] = [];

  for (const p of strings(s.providers)) all.push({ kind: "provider", label: p });

  if (s.mediaFilter === "movie" || s.mediaFilter === "tv") all.push({ kind: "media", value: s.mediaFilter });

  for (const g of strings(s.favoriteGenres)) all.push({ kind: "genre", genre: g });

  if (typeof s.maxCert === "string" && s.maxCert.length > 0) all.push({ kind: "age", cert: s.maxCert });

  const known = typeof size === "number" && Number.isFinite(size) && size > 0;
  if (typeof s.matchThreshold === "number" && known) {
    all.push({ kind: "match", need: groupMatchNeed(size, s.matchThreshold), of: size });
  }

  if (all.length === 0) return [{ kind: "auto" }];
  if (all.length <= max) return all;
  return [...all.slice(0, max), { kind: "more", count: all.length - max }];
}
