// app/api/group/presets/route.ts
//
// Snabbstart: lista mina sparade gäng (GET) och spara ett nytt (POST).
// Se docs/snabbstart.md och lib/groupPresets.ts (rå SQL, inga Prisma-modeller).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import { apiMsg } from "@/lib/apiMessages";
import { rateLimitAllow } from "@/lib/rateLimit";
import { normalizeGroupCode } from "@/lib/referral";
import { PRESET_MAX_PER_USER, PRESET_NAME_MAX } from "@/lib/groupPresetTypes";
import type { PresetListResp, PresetSaveResp } from "@/lib/groupPresetTypes";
import {
  blockedAmong,
  friendIdsAmong,
  getOwnerCap,
  getPreset,
  groupMemberIds,
  isGuestUser,
  listPresets,
  nameGroupIfUnnamed,
  normalizePresetName,
  pendingInviteeIds,
  parseIdList,
  presetMsg,
  readGroupSettings,
  savePresetByName,
} from "@/lib/groupPresets";

export async function GET(): Promise<NextResponse<PresetListResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    const owner = await getOwnerCap(uid);
    const presets = await listPresets(uid, owner);
    return NextResponse.json({ ok: true, presets, cap: owner.cap, premiumCap: owner.premiumCap });
  } catch (e) {
    console.error("group/presets GET error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<NextResponse<PresetSaveResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    if (!rateLimitAllow(uid, "preset_save", { limit: 20 })) {
      return NextResponse.json({ ok: false, message: await apiMsg("tooManyRequests") }, { status: 429 });
    }

    let body: Record<string, unknown>;
    try {
      const raw: unknown = await req.json();
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
      body = raw as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { ok: false, code: "invalid", message: await apiMsg("invalidRequest") },
        { status: 400 }
      );
    }

    // Att spara kräver konto. Medlemmarna i snabbstarten får vara gäster.
    const guest = await isGuestUser(uid);
    if (guest === null) {
      return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });
    }
    if (guest) {
      return NextResponse.json(
        { ok: false, code: "account_required", message: await presetMsg("presetAccountRequired") },
        { status: 403 }
      );
    }

    const name = normalizePresetName(body.name);
    if (!name) {
      return NextResponse.json(
        { ok: false, code: "invalid", message: await presetMsg("presetInvalidName", { max: PRESET_NAME_MAX }) },
        { status: 400 }
      );
    }
    const requested = parseIdList(body.memberIds);
    if (!requested) {
      return NextResponse.json(
        { ok: false, code: "invalid", message: await apiMsg("invalidRequest") },
        { status: 400 }
      );
    }

    // Vilka får vara med: medlemmar i fromGroupCode (utom jag) eller mina
    // vänner. Allt annat ignoreras tyst — klienten ska inte kunna smuggla in
    // främlingar i någons snabbstart och därmed få dem att pushas vid start.
    let fromCode: string | null = null;
    let settings = null;
    let groupMates: string[] = [];
    if (body.fromGroupCode !== undefined && body.fromGroupCode !== null) {
      fromCode = normalizeGroupCode(typeof body.fromGroupCode === "string" ? body.fromGroupCode : null);
      if (!fromCode) {
        return NextResponse.json(
          { ok: false, code: "invalid", message: await apiMsg("invalidGroupCode") },
          { status: 400 }
        );
      }
      const me = await prisma.groupMember.findUnique({
        where: { groupCode_userId: { groupCode: fromCode, userId: uid } },
        select: { userId: true },
      });
      if (!me) {
        return NextResponse.json({ ok: false, message: await apiMsg("notGroupMember") }, { status: 403 });
      }
      settings = await readGroupSettings(fromCode);
      // Medlemmar OCH väntande inbjudna: den som själv blivit inbjuden ska
      // kunna spara hela gänget även om någon inte hunnit gå med än.
      const [joined, pending] = await Promise.all([groupMemberIds(fromCode, uid), pendingInviteeIds(fromCode)]);
      groupMates = Array.from(new Set([...joined, ...pending])).filter((x) => x !== uid);
    }

    const candidates = requested.filter((id) => id !== uid);
    const mateSet = new Set(groupMates);
    const rest = candidates.filter((id) => !mateSet.has(id));
    const [friends, blocked] = await Promise.all([friendIdsAmong(uid, rest), blockedAmong(uid, candidates)]);
    const memberIds = candidates.filter((id) => (mateSet.has(id) || friends.has(id)) && !blocked.has(id));

    if (memberIds.length === 0) {
      return NextResponse.json(
        { ok: false, code: "invalid", message: await presetMsg("presetNoMembers") },
        { status: 400 }
      );
    }

    const saved = await savePresetByName(uid, name, memberIds, settings);
    if (!saved.ok) {
      if (saved.reason === "limit") {
        return NextResponse.json(
          { ok: false, code: "limit", message: await presetMsg("presetLimit", { max: PRESET_MAX_PER_USER }) },
          { status: 403 }
        );
      }
      // Schemat gick inte att säkra — samma sak som "funktionen finns inte än".
      return NextResponse.json({ ok: false, message: await apiMsg("saveFailed") }, { status: 503 });
    }

    // Onamngiven grupp får snabbstartens namn, så "sparad" känns igen (pending-routen).
    if (fromCode) await nameGroupIfUnnamed(fromCode, name);

    const owner = await getOwnerCap(uid);
    const preset = await getPreset(uid, saved.id, owner);
    if (!preset) {
      return NextResponse.json({ ok: false, message: await apiMsg("saveFailed") }, { status: 500 });
    }
    return NextResponse.json({ ok: true, preset, updated: saved.updated });
  } catch (e) {
    console.error("group/presets POST error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}
