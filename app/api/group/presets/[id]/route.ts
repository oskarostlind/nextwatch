// app/api/group/presets/[id]/route.ts
//
// Snabbstart: ändra (PATCH) eller ta bort (DELETE) en av mina. Bara ägaren —
// någon annans id svarar likadant som ett som inte finns (404), så id:n inte
// går att pröva fram.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { apiMsg } from "@/lib/apiMessages";
import { PRESET_NAME_MAX, type PresetDto } from "@/lib/groupPresetTypes";
import {
  applySettingsPatch,
  blockedAmong,
  deletePreset,
  friendIdsAmong,
  getOwnerCap,
  getPreset,
  isUuid,
  normalizePresetName,
  parseIdList,
  patchPreset,
  presetMsg,
} from "@/lib/groupPresets";

type Ctx = { params: Promise<{ id: string }> };

// Kontraktet (lib/groupPresetTypes.ts) har ingen svarstyp för PATCH/DELETE.
type PatchResp = { ok: true; preset: PresetDto } | { ok: false; message: string };
type DeleteResp = { ok: true } | { ok: false; message: string };

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse<PatchResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    const { id } = await ctx.params;
    const notFound = async () =>
      NextResponse.json({ ok: false, message: await presetMsg("presetNotFound") } as const, { status: 404 });
    if (!isUuid(id)) return notFound();

    let body: Record<string, unknown>;
    try {
      const raw: unknown = await req.json();
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not an object");
      body = raw as Record<string, unknown>;
    } catch {
      return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
    }

    const owner = await getOwnerCap(uid);
    const current = await getPreset(uid, id, owner);
    if (!current) return notFound();

    const patch: { name?: string; memberIds?: string[]; settings?: PresetDto["settings"] } = {};

    if ("name" in body) {
      const name = normalizePresetName(body.name);
      if (!name) {
        return NextResponse.json(
          { ok: false, message: await presetMsg("presetInvalidName", { max: PRESET_NAME_MAX }) },
          { status: 400 }
        );
      }
      patch.name = name;
    }

    if ("memberIds" in body) {
      const requested = parseIdList(body.memberIds);
      if (!requested) {
        return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
      }
      // Listan ERSÄTTER medlemmarna. De som redan är med behålls utan
      // kontroll (en vän man tagit bort ska inte försvinna ur gänget av sig
      // själv); NYA måste vara vänner. Övriga ignoreras tyst.
      const already = new Set(current.members.map((m) => m.id));
      const fresh = requested.filter((x) => x !== uid && !already.has(x));
      const [friends, blocked] = await Promise.all([friendIdsAmong(uid, fresh), blockedAmong(uid, fresh)]);
      const memberIds = requested.filter(
        (x) => x !== uid && (already.has(x) || (friends.has(x) && !blocked.has(x)))
      );
      if (memberIds.length === 0) {
        return NextResponse.json({ ok: false, message: await presetMsg("presetNoMembers") }, { status: 400 });
      }
      patch.memberIds = memberIds;
    }

    if ("settings" in body) {
      const next = applySettingsPatch(current.settings, body.settings);
      if (!next) return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
      patch.settings = next;
    }

    if (patch.name === undefined && !patch.memberIds && !patch.settings) {
      return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
    }

    const res = await patchPreset(uid, id, patch);
    if (!res.ok) {
      if (res.reason === "name_taken") {
        return NextResponse.json({ ok: false, message: await presetMsg("presetNameTaken") }, { status: 409 });
      }
      return notFound();
    }

    const preset = await getPreset(uid, id, owner);
    if (!preset) return notFound();
    return NextResponse.json({ ok: true, preset });
  } catch (e) {
    console.error("group/presets PATCH error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx): Promise<NextResponse<DeleteResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    const { id } = await ctx.params;
    const removed = await deletePreset(uid, id);
    if (!removed) {
      return NextResponse.json({ ok: false, message: await presetMsg("presetNotFound") }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("group/presets DELETE error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}
