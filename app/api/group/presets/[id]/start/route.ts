// app/api/group/presets/[id]/start/route.ts
//
// Starta en snabbstart: skapar en NY grupp med snabbstartens inställningar och
// bjuder in valda medlemmar med push. Gruppen är lika tillfällig som förut
// (cron/cleanup raderar den efter ett dygn utan aktivitet).
//
// Ingen värvningsbelöning här med flit: vi anropar INTE recordReferralLink /
// seedHostLikes (lib/referral.ts). Snabbstartens inbjudna är folk du redan
// känner, inte nyvärvade, och belöningen ska inte gå att farma via "Starta".

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma from "@/lib/prisma";
import { apiMsg } from "@/lib/apiMessages";
import { rateLimitAllow } from "@/lib/rateLimit";
import { sendLocalizedPushToUser } from "@/lib/push";
import { groupFullMessage } from "@/lib/groupLimits";
import { inviteUrl, newGroupCode } from "@/lib/referral";
import {
  PRESET_INVITE_TTL_MS,
  type PresetStartInvitee,
  type PresetStartResp,
} from "@/lib/groupPresetTypes";
import {
  blockedAmong,
  getOwnerCap,
  getPreset,
  isUuid,
  markPresetStarted,
  parseIdList,
  presetMsg,
} from "@/lib/groupPresets";

type Ctx = { params: Promise<{ id: string }> };

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse<PresetStartResp>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? null;
  if (!uid) return NextResponse.json({ ok: false, message: await apiMsg("noSession") }, { status: 401 });

  try {
    if (!rateLimitAllow(uid, "preset_start", { limit: 10 })) {
      return NextResponse.json({ ok: false, message: await apiMsg("tooManyRequests") }, { status: 429 });
    }

    const { id } = await ctx.params;
    const notFound = async () =>
      NextResponse.json(
        { ok: false, code: "not_found", message: await presetMsg("presetNotFound") } as const,
        { status: 404 }
      );
    if (!isUuid(id)) return notFound();

    // Kroppen är valfri (utelämnad = alla medlemmar).
    let selected: string[] | null = null;
    try {
      const raw: unknown = await req.json();
      if (raw && typeof raw === "object" && !Array.isArray(raw) && "memberIds" in raw) {
        const list = parseIdList((raw as { memberIds?: unknown }).memberIds);
        if (!list) {
          return NextResponse.json({ ok: false, message: await apiMsg("invalidRequest") }, { status: 400 });
        }
        selected = list;
      }
    } catch {
      /* tom kropp */
    }

    // 1) Äger jag snabbstarten? (getPreset filtrerar på ägaren.)
    const owner = await getOwnerCap(uid);
    const preset = await getPreset(uid, id, owner);
    if (!preset) return notFound();

    // 2) Aktiv grupp? nw_group + faktiskt medlemskap — en kvarglömd cookie mot
    //    en gallrad grupp ska inte stoppa någon.
    const activeCode = jar.get("nw_group")?.value ?? "";
    if (activeCode) {
      const active = await prisma.groupMember.findUnique({
        where: { groupCode_userId: { groupCode: activeCode.toUpperCase(), userId: uid } },
        select: { userId: true },
      });
      if (active) {
        return NextResponse.json(
          { ok: false, code: "active_group", message: await presetMsg("presetActiveGroup") },
          { status: 409 }
        );
      }
    }

    // 3) Urval = valda ∩ snabbstartens medlemmar, minus blockerade åt båda håll.
    //    (Medlemmarna kommer ur en INNER JOIN mot users, så alla finns.)
    const presetIds = preset.members.map((m) => m.id);
    const pool = selected ? presetIds.filter((x) => selected.includes(x)) : presetIds;
    const blocked = await blockedAmong(uid, pool);
    const invitees = preset.members.filter((m) => pool.includes(m.id) && m.id !== uid && !blocked.has(m.id));
    if (invitees.length === 0) {
      return NextResponse.json(
        { ok: false, code: "empty", message: await presetMsg("presetNoMembers") },
        { status: 400 }
      );
    }

    // 4) Tak: jag + de inbjudna får inte överstiga MITT tak (skaparen styr).
    if (1 + invitees.length > owner.cap) {
      const message = await groupFullMessage({
        max: owner.cap,
        count: 1,
        isFull: true,
        limitedByFreePlan: !owner.isPremium,
      });
      return NextResponse.json({ ok: false, code: "cap", message }, { status: 403 });
    }

    // 5) Skapa gruppen + mig som medlem + namn/preset_id (rå SQL: kolumnerna
    //    står inte i schema.prisma) i EN transaktion. Kodkrock → ny kod.
    const s = preset.settings;
    let code = "";
    for (let attempt = 0; attempt < 5 && !code; attempt += 1) {
      const candidate = newGroupCode();
      try {
        await prisma.$transaction(async (tx) => {
          await tx.group.create({
            data: {
              code: candidate,
              createdBy: uid,
              favoriteGenres: s.favoriteGenres,
              dislikedGenres: s.dislikedGenres,
              favoriteKeywordIds: s.favoriteKeywordIds,
              providers: s.providers,
              maxCert: s.maxCert,
              matchThreshold: s.matchThreshold,
              mediaFilter: s.mediaFilter,
            },
          });
          await tx.$executeRaw`
            UPDATE groups SET name = ${preset.name}, preset_id = ${id}::uuid WHERE code = ${candidate}
          `;
          await tx.groupMember.create({ data: { groupCode: candidate, userId: uid } });
        });
        code = candidate;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
    }
    if (!code) {
      return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
    }

    // 6) Inbjudningar (2 h) + push. Samma par-logik som group/invite: exakt en
    //    pending per (från, till) — finns en, flyttas den till nya gruppen.
    const me = await prisma.user.findUnique({
      where: { id: uid },
      select: { username: true, profile: { select: { displayName: true } } },
    });
    const myName = me?.profile?.displayName ?? me?.username ?? "Någon";
    const expiresAt = new Date(Date.now() + PRESET_INVITE_TTL_MS);

    const invited: PresetStartInvitee[] = await Promise.all(
      invitees.map(async (m): Promise<PresetStartInvitee> => {
        const base = { id: m.id, displayName: m.displayName, username: m.username };
        try {
          const existing = await prisma.groupInvite.findFirst({
            where: { fromUserId: uid, toUserId: m.id, status: "pending" },
            select: { id: true },
          });
          const refresh = { groupCode: code, expiresAt, createdAt: new Date() };
          if (existing) {
            await prisma.groupInvite.update({ where: { id: existing.id }, data: refresh });
          } else {
            try {
              await prisma.groupInvite.create({
                data: { groupCode: code, fromUserId: uid, toUserId: m.id, status: "pending", expiresAt },
              });
            } catch (e) {
              // Parallell inbjudan till samma par hann före → uppdatera den.
              if (!isUniqueViolation(e)) throw e;
              await prisma.groupInvite.updateMany({
                where: { fromUserId: uid, toUserId: m.id, status: "pending" },
                data: refresh,
              });
            }
          }
        } catch (e) {
          console.warn("[preset start] inbjudan misslyckades:", e instanceof Error ? e.message : e);
          return { ...base, pushed: false };
        }

        // type "group_invite" med flit: befintliga app-builds öppnar då /group
        // och reglaget "Gruppinbjudningar" gäller (TYPE_TO_PREF_COLUMN).
        const res = await sendLocalizedPushToUser(m.id, {
          key: "groupStart",
          values: { name: myName, group: preset.name },
          data: { type: "group_invite", groupCode: code, fromUserId: uid },
          interruptionLevel: "time-sensitive",
          threadId: "group-invites",
        });
        return { ...base, pushed: res.sent };
      })
    );

    // 7) Spara när den startades + sätt aktiv grupp (samma options som group/create).
    await markPresetStarted(id);

    const res = NextResponse.json<PresetStartResp>({
      ok: true,
      code,
      url: inviteUrl(code),
      name: preset.name,
      invited,
    });
    res.cookies.set({
      name: "nw_group",
      value: code,
      httpOnly: false,
      sameSite: "lax",
      secure: true,
      path: "/",
      maxAge: 60 * 60 * 24 * 14, // 14 dagar
    });
    return res;
  } catch (e) {
    console.error("group/presets start error:", e);
    return NextResponse.json({ ok: false, message: await apiMsg("internalError") }, { status: 500 });
  }
}
