// app/api/group/pending/route.ts
//
// Väntande inbjudningar i en grupp + gruppens namn och om jag redan sparat
// gänget som snabbstart. Bara medlemmar får läsa. Pollas av grupp-fliken medan
// något väntar, så den håller sig till en handfull frågor.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import { apiMsg } from "@/lib/apiMessages";
import { normalizeGroupCode } from "@/lib/referral";
import type { GroupPendingResp, PresetMember } from "@/lib/groupPresetTypes";
import { getGroupPresetInfo, hasSavedPreset, loadPendingInvitees } from "@/lib/groupPresets";

export async function GET(req: NextRequest): Promise<NextResponse<GroupPendingResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    const code = normalizeGroupCode(new URL(req.url).searchParams.get("code"));
    if (!code) return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });

    const [member, group] = await Promise.all([
      prisma.groupMember.findUnique({
        where: { groupCode_userId: { groupCode: code, userId: uid } },
        select: { userId: true },
      }),
      prisma.group.findUnique({ where: { code }, select: { code: true } }),
    ]);
    if (!group) return NextResponse.json({ ok: false, message: await apiMsg("groupNotFound") }, { status: 404 });
    if (!member) return NextResponse.json({ ok: false, message: await apiMsg("notGroupMember") }, { status: 403 });

    const [info, pending] = await Promise.all([getGroupPresetInfo(code), loadPendingInvitees(code)]);
    const { ownPresetId, saved } = await hasSavedPreset(uid, info);

    return NextResponse.json({
      ok: true,
      name: info.name,
      ownPresetId,
      saved,
      pending: pending as Array<PresetMember & { inviteId: string; expiresAt: string | null }>,
    });
  } catch (e) {
    console.error("group/pending GET error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}
