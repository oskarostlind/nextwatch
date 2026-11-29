// lib/groupPresets.ts
//
// Dataåtkomst för "Snabbstart" (sparade gäng) — se docs/snabbstart.md.
//
// RÅ SQL med flit, inga Prisma-modeller: en Prisma-kolumn som saknas i
// databasen fäller ALLA prisma.group-frågor, så groups.name / groups.preset_id
// står inte i schema.prisma. Med rå SQL + ensurePresetSchema() är deployen
// ofarlig i vilken ordning som helst (samma tanke som lib/referral.ts). Allt
// som läser tål att tabellen/kolumnen saknas och svarar då "inga snabbstarter"
// / "inget namn". All användardata går som parametrar — aldrig i SQL-strängen.

import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { apiMsg, type ApiMsgKey } from "@/lib/apiMessages";
import { isPremiumUser } from "@/lib/entitlements";
import { FREE_GROUP_MAX_MEMBERS, PREMIUM_GROUP_MAX_MEMBERS } from "@/lib/groupLimits";
import {
  isValidCert,
  isValidThreshold,
  parseProvidersJson,
  sanitizeGenres,
  sanitizeKeywordIds,
  type GroupSettings,
} from "@/lib/groupSettings";
import { isValidSwipeMediaFilter } from "@/lib/swipeMediaFilter";
import {
  PRESET_MAX_PER_USER,
  PRESET_NAME_MAX,
  type PresetDto,
  type PresetMember,
} from "@/lib/groupPresetTypes";

/* ------------------------------------------------------------------ */
/* Meddelanden                                                         */
/* ------------------------------------------------------------------ */

/**
 * Nya nycklar under "api" i messages/*.json. Typen ApiMsgKey är härledd ur
 * sv.json, så nycklar som ännu inte lagts dit castas här — på ETT ställe — i
 * stället för i varje route. Läggs nycklarna till är castet harmlöst.
 */
export type PresetMsgKey =
  | "presetAccountRequired"
  | "presetLimit"
  | "presetInvalidName"
  | "presetNoMembers"
  | "presetNotFound"
  | "presetNameTaken"
  | "presetActiveGroup";

export function presetMsg(key: PresetMsgKey, values?: Record<string, string | number>): Promise<string> {
  return apiMsg(key as ApiMsgKey, values);
}

/* ------------------------------------------------------------------ */
/* Schema                                                              */
/* ------------------------------------------------------------------ */

// Samma DDL som prisma/sql/2026-11-29_group_presets.sql. En sats per element:
// Prisma kör parametriserade frågor som prepared statements, som bara tar en
// sats i taget.
const DDL_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS group_presets (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            text NOT NULL,
    settings        jsonb NOT NULL DEFAULT '{}',
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    last_started_at timestamptz
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_group_presets_owner_name ON group_presets (owner_id, lower(name))`,
  `CREATE TABLE IF NOT EXISTS group_preset_members (
    preset_id uuid NOT NULL REFERENCES group_presets(id) ON DELETE CASCADE,
    user_id   text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (preset_id, user_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_group_preset_members_user ON group_preset_members (user_id)`,
];
const ALTER_NAME = `ALTER TABLE groups ADD COLUMN IF NOT EXISTS name text`;
const ALTER_PRESET_ID = `ALTER TABLE groups ADD COLUMN IF NOT EXISTS preset_id uuid`;

const RETRY_AFTER_MS = 60_000;
let schemaPromise: Promise<boolean> | null = null;
let failedAt = 0;
let warned = false;

async function runDdl(): Promise<boolean> {
  try {
    for (const stmt of DDL_STATEMENTS) await prisma.$executeRawUnsafe(stmt);

    // ALTER TABLE även med IF NOT EXISTS tar ett kort ACCESS EXCLUSIVE-lås på
    // groups, och den tabellen läses av alla pollande klienter. Kolla därför
    // katalogen först och ALTER:a bara när kolumnen faktiskt saknas — annars
    // tog varje kall instans låset i onödan.
    const cols = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'groups'
        AND column_name IN ('name', 'preset_id')
    `;
    const have = new Set(cols.map((c) => c.column_name));
    if (!have.has("name")) await prisma.$executeRawUnsafe(ALTER_NAME);
    if (!have.has("preset_id")) await prisma.$executeRawUnsafe(ALTER_PRESET_ID);
    return true;
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn(
        "[groupPresets] kunde inte säkra schemat — kör prisma/sql/2026-11-29_group_presets.sql. Snabbstart är avstängd tills dess.",
        e instanceof Error ? e.message : e
      );
    }
    return false;
  }
}

/**
 * Säkrar tabeller/kolumner (idempotent). Memoiserad per instans: lyckas den är
 * den gratis efteråt; misslyckas den försöker vi igen först efter en minut så
 * en trasig DDL inte slår i databasen på varje poll. Kastar aldrig — false
 * betyder "svara som om inga snabbstarter finns".
 */
export function ensurePresetSchema(): Promise<boolean> {
  if (schemaPromise) return schemaPromise;
  if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return Promise.resolve(false);
  const p = runDdl().then((ok) => {
    if (!ok) {
      schemaPromise = null;
      failedAt = Date.now();
    } else {
      failedAt = 0;
    }
    return ok;
  });
  schemaPromise = p;
  return p;
}

/* ------------------------------------------------------------------ */
/* Validering                                                          */
/* ------------------------------------------------------------------ */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v);
}

/** Trimmar, viker ihop blanksteg, tar bort kontrolltecken. null = ogiltigt (tomt eller för långt). */
export function normalizePresetName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if ([...s].length > PRESET_NAME_MAX) return null;
  return s;
}

/** Användar-id:n i en lista: bara strängar, rimlig längd, unika, max 50. null = inte en lista. */
export function parseIdList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const id = v.trim();
    if (id && id.length <= 64 && !out.includes(id)) out.push(id);
    if (out.length >= 50) break;
  }
  return out;
}

export const EMPTY_SETTINGS: GroupSettings = {
  favoriteGenres: [],
  dislikedGenres: [],
  favoriteKeywordIds: [],
  providers: [],
  maxCert: null,
  matchThreshold: null,
  mediaFilter: "both",
};

function sanitizeProviders(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const p of v) {
    if (typeof p !== "string") return null;
    const s = p.trim();
    if (s && s.length <= 40 && !out.includes(s)) out.push(s);
  }
  return out.length <= 40 ? out : null;
}

/** jsonb → GroupSettings. Defensivt: kolumnen ägs av oss men gamla/ofullständiga värden ska aldrig kasta. */
export function normalizeSettings(raw: unknown): GroupSettings {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    favoriteGenres: sanitizeGenres(o.favoriteGenres) ?? [],
    dislikedGenres: sanitizeGenres(o.dislikedGenres) ?? [],
    favoriteKeywordIds: sanitizeKeywordIds(o.favoriteKeywordIds) ?? [],
    providers: sanitizeProviders(parseProvidersJson(o.providers)) ?? [],
    maxCert: isValidCert(o.maxCert) ? o.maxCert : null,
    matchThreshold: isValidThreshold(o.matchThreshold) ? o.matchThreshold : null,
    mediaFilter: isValidSwipeMediaFilter(o.mediaFilter) ? o.mediaFilter : "both",
  };
}

/** Lägger en (delvis) inställningsändring ovanpå `base`. null = något fält var ogiltigt. */
export function applySettingsPatch(base: GroupSettings, patch: unknown): GroupSettings | null {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const p = patch as Record<string, unknown>;
  const next: GroupSettings = { ...base };
  if ("favoriteGenres" in p) {
    const g = sanitizeGenres(p.favoriteGenres);
    if (g === null) return null;
    next.favoriteGenres = g;
  }
  if ("dislikedGenres" in p) {
    const g = sanitizeGenres(p.dislikedGenres);
    if (g === null) return null;
    next.dislikedGenres = g;
  }
  if ("favoriteKeywordIds" in p) {
    const k = sanitizeKeywordIds(p.favoriteKeywordIds);
    if (k === null) return null;
    next.favoriteKeywordIds = k;
  }
  if ("providers" in p) {
    const pr = sanitizeProviders(p.providers);
    if (pr === null) return null;
    next.providers = pr;
  }
  if ("maxCert" in p) {
    if (p.maxCert !== null && !isValidCert(p.maxCert)) return null;
    next.maxCert = p.maxCert as GroupSettings["maxCert"];
  }
  if ("matchThreshold" in p) {
    if (p.matchThreshold !== null && !isValidThreshold(p.matchThreshold)) return null;
    next.matchThreshold = p.matchThreshold as number | null;
  }
  if ("mediaFilter" in p) {
    if (!isValidSwipeMediaFilter(p.mediaFilter)) return null;
    next.mediaFilter = p.mediaFilter;
  }
  return next;
}

/** Gruppens nuvarande inställningar (Prisma-kolumnerna finns alltid). null = gruppen finns inte. */
export async function readGroupSettings(code: string): Promise<GroupSettings | null> {
  const g = await prisma.group.findUnique({
    where: { code },
    select: {
      favoriteGenres: true,
      dislikedGenres: true,
      favoriteKeywordIds: true,
      providers: true,
      maxCert: true,
      matchThreshold: true,
      mediaFilter: true,
    },
  });
  if (!g) return null;
  return normalizeSettings({
    favoriteGenres: g.favoriteGenres,
    dislikedGenres: g.dislikedGenres,
    favoriteKeywordIds: g.favoriteKeywordIds,
    providers: g.providers,
    maxCert: g.maxCert,
    matchThreshold: g.matchThreshold,
    mediaFilter: g.mediaFilter,
  });
}

/* ------------------------------------------------------------------ */
/* Konto, tak, vänner, blockeringar                                    */
/* ------------------------------------------------------------------ */

/**
 * Gäst = saknar både e-post och Apple-koppling. Samma signatur som
 * cron/cleanup använder för övergivna gäster (email IS NULL AND apple_sub IS
 * NULL). null = användaren finns inte.
 */
export async function isGuestUser(uid: string): Promise<boolean | null> {
  const u = await prisma.user.findUnique({ where: { id: uid }, select: { email: true, appleSub: true } });
  if (!u) return null;
  return !u.email && !u.appleSub;
}

/** Ägarens eget medlemstak (premium eller ej) — snabbstartens "locked" och start-routens tak. */
export async function getOwnerCap(uid: string): Promise<{ cap: number; premiumCap: number; isPremium: boolean }> {
  const isPremium = await isPremiumUser(uid);
  return {
    cap: isPremium ? PREMIUM_GROUP_MAX_MEMBERS : FREE_GROUP_MAX_MEMBERS,
    premiumCap: PREMIUM_GROUP_MAX_MEMBERS,
    isPremium,
  };
}

/** Vilka av `ids` är vänner med `me`? (friendships lagras kanoniskt, så båda riktningar.) */
export async function friendIdsAmong(me: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.friendship.findMany({
    where: { OR: [{ userId: me, friendId: { in: ids } }, { friendId: me, userId: { in: ids } }] },
    select: { userId: true, friendId: true },
    take: 200,
  });
  return new Set(rows.map((r) => (r.userId === me ? r.friendId : r.userId)));
}

/** Vilka av `ids` har blockerat mig, eller är blockerade av mig? (friend_requests.status = 'blocked', se friends/block.) */
export async function blockedAmong(me: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.friendRequest.findMany({
    where: {
      status: "blocked",
      OR: [
        { fromUserId: me, toUserId: { in: ids } },
        { toUserId: me, fromUserId: { in: ids } },
      ],
    },
    select: { fromUserId: true, toUserId: true },
    take: 200,
  });
  return new Set(rows.map((r) => (r.fromUserId === me ? r.toUserId : r.fromUserId)));
}

/** Medlemmar i en grupp (utom `except`). */
export async function groupMemberIds(code: string, except: string): Promise<string[]> {
  const rows = await prisma.groupMember.findMany({
    where: { groupCode: code, userId: { not: except } },
    select: { userId: true },
    take: 100,
  });
  return rows.map((r) => r.userId);
}

/* ------------------------------------------------------------------ */
/* Användare → PresetMember                                            */
/* ------------------------------------------------------------------ */

// "Kan nås med push": minst en push-token OCH gruppinbjudningar inte avstängda
// (TYPE_TO_PREF_COLUMN: group_invite → notifyGroupInvites). Saknad profil =
// standardvärdet (på), precis som userAllowsNotification i lib/push.ts.
const REACHABLE_SQL = Prisma.sql`(
  COALESCE(p.notify_group_invites, true)
  AND EXISTS (SELECT 1 FROM push_tokens t WHERE t.user_id = u.id)
)`;

type MemberRow = {
  id: string;
  username: string | null;
  display_name: string | null;
  avatar_id: string | null;
  reachable: boolean;
};

function toMember(r: MemberRow): PresetMember {
  return {
    id: r.id,
    username: r.username,
    displayName: r.display_name,
    avatarId: r.avatar_id,
    reachable: Boolean(r.reachable),
  };
}

/** Publika fält + reachable för givna användare (som finns). Ordning: namn, sedan id. */
export async function loadMembers(ids: string[]): Promise<PresetMember[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.$queryRaw<MemberRow[]>`
    SELECT u.id, u.username, p.display_name, p.avatar_id, ${REACHABLE_SQL} AS reachable
    FROM users u
    LEFT JOIN profiles p ON p.user_id = u.id
    WHERE u.id = ANY(${ids}::text[])
    ORDER BY lower(COALESCE(p.display_name, u.username, '')), u.id
  `;
  return rows.map(toMember);
}

/* ------------------------------------------------------------------ */
/* Snabbstarter: läsa                                                  */
/* ------------------------------------------------------------------ */

type PresetRow = {
  id: string;
  name: string;
  settings: unknown;
  last_started_at: Date | null;
};

/**
 * Ägarens snabbstarter (senast startad/skapad först). [] när schemat saknas.
 * `onlyId` hämtar en enda (och då även en utan medlemmar kvar — start/PATCH
 * vill ge ett riktigt svar); listan döljer snabbstarter utan medlemmar.
 */
async function loadPresets(
  ownerId: string,
  cap: { cap: number },
  opts: { onlyId?: string }
): Promise<PresetDto[]> {
  if (!(await ensurePresetSchema())) return [];
  try {
    const only = opts.onlyId ? Prisma.sql`AND id = ${opts.onlyId}::uuid` : Prisma.empty;
    const rows = await prisma.$queryRaw<PresetRow[]>`
      SELECT id, name, settings, last_started_at
      FROM group_presets
      WHERE owner_id = ${ownerId} ${only}
      ORDER BY COALESCE(last_started_at, created_at) DESC, created_at DESC
      LIMIT ${PRESET_MAX_PER_USER + 5}
    `;
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const memberRows = await prisma.$queryRaw<(MemberRow & { preset_id: string })[]>`
      SELECT m.preset_id, u.id, u.username, p.display_name, p.avatar_id, ${REACHABLE_SQL} AS reachable
      FROM group_preset_members m
      JOIN users u ON u.id = m.user_id
      LEFT JOIN profiles p ON p.user_id = u.id
      WHERE m.preset_id = ANY(${ids}::uuid[])
      ORDER BY lower(COALESCE(p.display_name, u.username, '')), u.id
    `;
    const byPreset = new Map<string, PresetMember[]>();
    for (const r of memberRows) {
      const list = byPreset.get(r.preset_id) ?? [];
      list.push(toMember(r));
      byPreset.set(r.preset_id, list);
    }
    const out: PresetDto[] = [];
    for (const r of rows) {
      const members = byPreset.get(r.id) ?? [];
      if (members.length === 0 && !opts.onlyId) continue;
      const size = 1 + members.length;
      out.push({
        id: r.id,
        name: r.name,
        members,
        settings: normalizeSettings(r.settings),
        size,
        locked: size > cap.cap,
        lastStartedAt: r.last_started_at ? r.last_started_at.toISOString() : null,
      });
    }
    return out;
  } catch (e) {
    console.warn("[groupPresets] loadPresets:", e instanceof Error ? e.message : e);
    return [];
  }
}

export function listPresets(ownerId: string, cap: { cap: number }): Promise<PresetDto[]> {
  return loadPresets(ownerId, cap, {});
}

/** Ägarens egen snabbstart, eller null (finns inte / är någon annans / schemat saknas). */
export async function getPreset(ownerId: string, id: string, cap: { cap: number }): Promise<PresetDto | null> {
  if (!isUuid(id)) return null;
  const list = await loadPresets(ownerId, cap, { onlyId: id });
  return list[0] ?? null;
}

/* ------------------------------------------------------------------ */
/* Snabbstarter: skriva                                                */
/* ------------------------------------------------------------------ */

async function replaceMembers(tx: Prisma.TransactionClient, presetId: string, memberIds: string[]): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM group_preset_members
    WHERE preset_id = ${presetId}::uuid AND NOT (user_id = ANY(${memberIds}::text[]))
  `;
  await tx.$executeRaw`
    INSERT INTO group_preset_members (preset_id, user_id)
    SELECT ${presetId}::uuid, x FROM unnest(${memberIds}::text[]) AS x
    ON CONFLICT DO NOTHING
  `;
}

/** Ett lås per ägare: samtidiga sparningar kan varken passera taket eller krocka på namn-indexet. */
async function lockOwner(tx: Prisma.TransactionClient, ownerId: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 AS ok FROM pg_advisory_xact_lock(hashtext(${`preset:${ownerId}`}))`;
}

export type SaveResult =
  | { ok: true; id: string; updated: boolean }
  | { ok: false; reason: "limit" | "unavailable" };

/**
 * Sparar ett gäng. Samma namn (skiftlägesokänsligt) → uppdaterar den
 * befintliga: medlemmarna ersätts, inställningarna också om `settings` ges.
 */
export async function savePresetByName(
  ownerId: string,
  name: string,
  memberIds: string[],
  settings: GroupSettings | null
): Promise<SaveResult> {
  if (!(await ensurePresetSchema())) return { ok: false, reason: "unavailable" };
  const json = settings ? JSON.stringify(settings) : null;
  return prisma.$transaction(async (tx): Promise<SaveResult> => {
    await lockOwner(tx, ownerId);
    const ex = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM group_presets WHERE owner_id = ${ownerId} AND lower(name) = lower(${name}) LIMIT 1
    `;
    if (ex[0]) {
      const settingsSet = json ? Prisma.sql`, settings = ${json}::jsonb` : Prisma.empty;
      await tx.$executeRaw`
        UPDATE group_presets SET name = ${name}, updated_at = now() ${settingsSet}
        WHERE id = ${ex[0].id}::uuid
      `;
      await replaceMembers(tx, ex[0].id, memberIds);
      return { ok: true, id: ex[0].id, updated: true };
    }
    const cnt = await tx.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*)::bigint AS n FROM group_presets WHERE owner_id = ${ownerId}
    `;
    if (Number(cnt[0]?.n ?? 0) >= PRESET_MAX_PER_USER) return { ok: false, reason: "limit" };
    const created = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO group_presets (owner_id, name, settings)
      VALUES (${ownerId}, ${name}, ${json ?? "{}"}::jsonb)
      RETURNING id
    `;
    const id = created[0].id;
    await replaceMembers(tx, id, memberIds);
    return { ok: true, id, updated: false };
  });
}

export type PatchResult = { ok: true } | { ok: false; reason: "not_found" | "name_taken" };

/** Uppdaterar en snabbstart (bara ägaren). Fälten som utelämnas lämnas orörda. */
export async function patchPreset(
  ownerId: string,
  id: string,
  patch: { name?: string; memberIds?: string[]; settings?: GroupSettings }
): Promise<PatchResult> {
  if (!isUuid(id) || !(await ensurePresetSchema())) return { ok: false, reason: "not_found" };
  return prisma.$transaction(async (tx): Promise<PatchResult> => {
    await lockOwner(tx, ownerId);
    const own = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM group_presets WHERE id = ${id}::uuid AND owner_id = ${ownerId} FOR UPDATE
    `;
    if (!own[0]) return { ok: false, reason: "not_found" };
    if (patch.name !== undefined) {
      const clash = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM group_presets
        WHERE owner_id = ${ownerId} AND lower(name) = lower(${patch.name}) AND id <> ${id}::uuid
        LIMIT 1
      `;
      if (clash[0]) return { ok: false, reason: "name_taken" };
      await tx.$executeRaw`UPDATE group_presets SET name = ${patch.name}, updated_at = now() WHERE id = ${id}::uuid`;
    }
    if (patch.settings) {
      const json = JSON.stringify(patch.settings);
      await tx.$executeRaw`UPDATE group_presets SET settings = ${json}::jsonb, updated_at = now() WHERE id = ${id}::uuid`;
    }
    if (patch.memberIds) {
      await replaceMembers(tx, id, patch.memberIds);
      await tx.$executeRaw`UPDATE group_presets SET updated_at = now() WHERE id = ${id}::uuid`;
    }
    return { ok: true };
  });
}

/** Raderar (bara ägarens egen). true = något raderades. */
export async function deletePreset(ownerId: string, id: string): Promise<boolean> {
  if (!isUuid(id) || !(await ensurePresetSchema())) return false;
  const n = await prisma.$executeRaw`DELETE FROM group_presets WHERE id = ${id}::uuid AND owner_id = ${ownerId}`;
  return n > 0;
}

export async function markPresetStarted(id: string): Promise<void> {
  try {
    await prisma.$executeRaw`UPDATE group_presets SET last_started_at = now() WHERE id = ${id}::uuid`;
  } catch (e) {
    console.warn("[groupPresets] markPresetStarted:", e instanceof Error ? e.message : e);
  }
}

/* ------------------------------------------------------------------ */
/* Gruppnamn (groups.name / groups.preset_id)                          */
/* ------------------------------------------------------------------ */

/** Gruppens namn, eller null (inget namn / kolumnen saknas). Kastar aldrig. */
export async function getGroupName(code: string): Promise<string | null> {
  if (!(await ensurePresetSchema())) return null;
  try {
    const rows = await prisma.$queryRaw<{ name: string | null }[]>`
      SELECT name FROM groups WHERE code = ${code} LIMIT 1
    `;
    return rows[0]?.name ?? null;
  } catch {
    return null;
  }
}

/** Namn för flera grupper i en fråga. Grupper utan namn saknas i kartan. */
export async function getGroupNames(codes: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (codes.length === 0 || !(await ensurePresetSchema())) return out;
  try {
    const rows = await prisma.$queryRaw<{ code: string; name: string | null }[]>`
      SELECT code, name FROM groups WHERE code = ANY(${codes}::text[]) AND name IS NOT NULL
    `;
    for (const r of rows) if (r.name) out.set(r.code, r.name);
  } catch {
    /* kolumnen saknas → inga namn */
  }
  return out;
}

/** Namn + vilken snabbstart gruppen startades från. */
export async function getGroupPresetInfo(code: string): Promise<{ name: string | null; presetId: string | null }> {
  if (!(await ensurePresetSchema())) return { name: null, presetId: null };
  try {
    const rows = await prisma.$queryRaw<{ name: string | null; preset_id: string | null }[]>`
      SELECT name, preset_id FROM groups WHERE code = ${code} LIMIT 1
    `;
    return { name: rows[0]?.name ?? null, presetId: rows[0]?.preset_id ?? null };
  } catch {
    return { name: null, presetId: null };
  }
}

/** Har `uid` redan sparat gruppen — via preset_id, eller en egen snabbstart med gruppens namn? */
export async function hasSavedPreset(
  uid: string,
  info: { name: string | null; presetId: string | null }
): Promise<{ ownPresetId: string | null; saved: boolean }> {
  if (!(await ensurePresetSchema())) return { ownPresetId: null, saved: false };
  try {
    let ownPresetId: string | null = null;
    if (info.presetId) {
      const r = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM group_presets WHERE id = ${info.presetId}::uuid AND owner_id = ${uid} LIMIT 1
      `;
      ownPresetId = r[0]?.id ?? null;
    }
    if (ownPresetId) return { ownPresetId, saved: true };
    if (info.name) {
      const r = await prisma.$queryRaw<{ id: string }[]>`
        SELECT id FROM group_presets WHERE owner_id = ${uid} AND lower(name) = lower(${info.name}) LIMIT 1
      `;
      if (r[0]) return { ownPresetId: null, saved: true };
    }
  } catch (e) {
    console.warn("[groupPresets] hasSavedPreset:", e instanceof Error ? e.message : e);
  }
  return { ownPresetId: null, saved: false };
}

/* ------------------------------------------------------------------ */
/* Väntande inbjudningar i en grupp                                    */
/* ------------------------------------------------------------------ */

/**
 * Pending, ej utgångna inbjudningar till gruppen, med mottagarens publika
 * fält + reachable. En fråga. Jämförelsen görs uttryckligen i UTC — annars
 * beror den på databasens tidszon (i en databas på Europe/Stockholm såg en
 * 5-minutersinbjudan utgången ut direkt). expires_at jämförs mot en JS-Date (inte now()):
 * kolumnen är timestamp utan tidszon som Prisma skriver i UTC.
 */
export async function loadPendingInvitees(
  code: string
): Promise<Array<PresetMember & { inviteId: string; expiresAt: string | null }>> {
  const now = new Date();
  const rows = await prisma.$queryRaw<(MemberRow & { invite_id: string; expires_at: Date | null })[]>`
    SELECT gi.id AS invite_id, gi.expires_at,
           u.id, u.username, p.display_name, p.avatar_id, ${REACHABLE_SQL} AS reachable
    FROM group_invites gi
    JOIN users u ON u.id = gi.to_user_id
    LEFT JOIN profiles p ON p.user_id = u.id
    WHERE gi.group_code = ${code}
      AND gi.status = 'pending'
      AND (gi.expires_at IS NULL OR gi.expires_at >= (${now}::timestamptz AT TIME ZONE 'UTC'))
    ORDER BY gi.created_at ASC
    LIMIT 50
  `;
  return rows.map((r) => ({
    ...toMember(r),
    inviteId: r.invite_id,
    expiresAt: r.expires_at ? r.expires_at.toISOString() : null,
  }));
}

/** Id:n som har en väntande (pending, ej utgången) inbjudan till gruppen. */
export async function pendingInviteeIds(code: string): Promise<string[]> {
  const rows = await prisma.groupInvite.findMany({
    where: {
      groupCode: code,
      status: "pending",
      OR: [{ expiresAt: null }, { expiresAt: { gte: new Date() } }],
    },
    select: { toUserId: true },
    take: 100,
  });
  return rows.map((r) => r.toUserId);
}

/**
 * Ger en onamngiven grupp snabbstartens namn (skriver aldrig över ett
 * befintligt). Då matchar hasSavedPreset gruppen på namn och "Spara som
 * snabbstart" visas inte igen direkt efter att man sparat. Kastar aldrig;
 * saknad kolumn → inget händer.
 */
export async function nameGroupIfUnnamed(code: string, name: string): Promise<void> {
  if (!(await ensurePresetSchema())) return;
  try {
    await prisma.$executeRaw`UPDATE groups SET name = ${name} WHERE code = ${code} AND name IS NULL`;
  } catch (e) {
    console.warn("[groupPresets] nameGroupIfUnnamed:", e instanceof Error ? e.message : e);
  }
}
