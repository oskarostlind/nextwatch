// lib/activeGroupSeed.ts
//
// "Förhandsdata" för en grupp man precis startat eller gått med i
// (docs/snabbstart.md). Klienten vet redan namnet, inställningarna och — vid
// en snabbstart — vilka som bjöds in, långt innan /api/group/settings,
// /api/group/pending och social-pollen hunnit svara. Grupp-fliken visar
// fröet direkt och ersätter det fält för fält när serverns svar kommer, så
// vyn aldrig blinkar till "Grupp" / "1 av 1".
//
// Modul-singleton + useSyncExternalStore (samma mönster som lib/socialStore).
// Delas mellan Grupp-fliken (Starta) och inbjudningskortet (Gå med), som är
// syskon i GroupClient. Bara ett frö åt gången; det gäller bara sin egen kod.

import type { GroupSettings } from "@/lib/groupSettings";
import type { PresetMember } from "@/lib/groupPresetTypes";

export type SeedPending = PresetMember & { inviteId: string; expiresAt: string | null };

export type ActiveGroupSeed = {
  code: string;
  name: string | null;
  settings: Partial<GroupSettings> | null;
  /** Den som startade en snabbstart är gruppens skapare (kugghjulet). */
  isCreator: boolean;
  /** Inbjudna vid start (tom vid "Gå med" — där finns bara namnen). */
  pending: SeedPending[];
  /** Startad från min egen snabbstart → redan sparad. null = okänt. */
  saved: boolean | null;
  at: number;
};

let seed: ActiveGroupSeed | null = null;
const listeners = new Set<() => void>();

export function subscribeGroupSeed(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function getGroupSeed(): ActiveGroupSeed | null {
  return seed;
}

export function setGroupSeed(next: Omit<ActiveGroupSeed, "at"> | null): void {
  seed = next ? { ...next, at: Date.now() } : null;
  listeners.forEach((l) => l());
}
