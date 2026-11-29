// lib/groupPresetTypes.ts
//
// Delat kontrakt för "Snabbstart" (sparade gäng) — se docs/snabbstart.md.
// Import-fri med flit (bara typer + konstanter) så den kan användas av både
// API-routerna och klientkomponenterna.

import type { GroupSettings } from "@/lib/groupSettings";

/** Inbjudningar som skickas av en snabbstart lever så här länge (manuella: 5 min som förut). */
export const PRESET_INVITE_TTL_MS = 2 * 60 * 60 * 1000;
/** Max antal snabbstarter per användare (missbrukstak, inte en premiumgräns). */
export const PRESET_MAX_PER_USER = 20;
export const PRESET_NAME_MAX = 30;

export type PresetMember = {
  id: string;
  username: string | null;
  displayName: string | null;
  avatarId: string | null;
  /**
   * Kan nås med push: har minst en push-token OCH har inte stängt av
   * gruppinbjudningar (profiles.notify_group_invites). false → UI:t erbjuder
   * "Skicka länk" i stället.
   */
  reachable: boolean;
};

export type PresetDto = {
  id: string;
  name: string;
  members: PresetMember[];
  settings: GroupSettings;
  /** Gruppstorlek vid start = du + alla medlemmar. */
  size: number;
  /** true när size > ägarens medlemstak (lib/groupLimits) → kortet visar "kräver Premium". */
  locked: boolean;
  lastStartedAt: string | null;
};

/** GET /api/group/presets */
export type PresetListResp =
  | { ok: true; presets: PresetDto[]; cap: number; premiumCap: number }
  | { ok: false; message: string };

/** POST /api/group/presets — spara ett gäng. Samma namn (skiftlägesokänsligt) uppdaterar befintlig. */
export type PresetSaveBody = {
  name: string;
  memberIds: string[];
  /** Kopiera inställningarna från den här gruppen (anroparen måste vara medlem). */
  fromGroupCode?: string;
};
export type PresetSaveResp =
  | { ok: true; preset: PresetDto; updated: boolean }
  | { ok: false; code?: "account_required" | "limit" | "invalid"; message: string };

/** PATCH /api/group/presets/[id] — alla fält valfria. */
export type PresetPatchBody = {
  name?: string;
  memberIds?: string[];
  settings?: Partial<GroupSettings>;
};

/** POST /api/group/presets/[id]/start */
export type PresetStartBody = {
  /** Vilka av snabbstartens medlemmar som bjuds in den här gången. Utelämnad = alla. */
  memberIds?: string[];
};
export type PresetStartInvitee = {
  id: string;
  displayName: string | null;
  username: string | null;
  /** true om en push faktiskt gick iväg. */
  pushed: boolean;
};
export type PresetStartResp =
  | { ok: true; code: string; url: string; name: string; invited: PresetStartInvitee[] }
  | { ok: false; code?: "active_group" | "cap" | "empty" | "not_found"; message: string };

/** Tillägg i GET /api/group/invite/list (bakåtkompatibla, alla valfria). */
export type InviteGroupInfo = {
  /** Gruppens namn om den startades från en snabbstart, annars null. */
  name: string | null;
  settings: GroupSettings;
  /** Visningsnamn på övriga som är med eller inbjudna (utan avsändaren och mottagaren). */
  others: string[];
};

/** GET /api/group/pending?code= — väntande inbjudningar i en grupp (bara medlemmar får läsa). */
export type GroupPendingResp =
  | {
      ok: true;
      name: string | null;
      /** Snabbstarten gruppen startades från, om den är anroparens egen. */
      ownPresetId: string | null;
      /** true om anroparen redan har en snabbstart med gruppens namn eller ownPresetId. */
      saved: boolean;
      pending: Array<PresetMember & { inviteId: string; expiresAt: string | null }>;
    }
  | { ok: false; message: string };
