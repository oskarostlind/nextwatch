import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import type { InviteGroupInfo } from "@/lib/groupPresetTypes";
import { getGroupNames, readGroupSettings } from "@/lib/groupPresets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PublicUser = { id: string; displayName: string | null; username: string | null };

type InviteItem = {
  id: string;
  groupCode: string;
  status: string;
  createdAt: string;
  /** Snabbstartens inbjudningar lever 2 h, manuella 5 min. null = ingen TTL (äldre rader). */
  expiresAt: string | null;
  /** Bara på incoming: gruppens namn/inställningar/övriga (snabbstart-UI:t). */
  group?: InviteGroupInfo;
  from?: PublicUser;
  to?: PublicUser;
};

type Payload = {
  ok: true;
  incoming: InviteItem[];
  outgoing: InviteItem[];
};

export async function GET(): Promise<ReturnType<typeof NextResponse.json<Payload>>> {
  const jar = await cookies();
  const uid = jar.get("nw_uid")?.value ?? "";

  // Städningen (radera utgångna + föräldralösa invites) låg tidigare HÄR och
  // kördes på varje poll (var 5–15 s per klient): två deleteMany-skrivningar
  // plus en OBEGRÄNSAD group.findMany över alla grupper — tre Neon-queries per
  // tick. Den sköts nu av app/api/cron/cleanup i stället; utgångna invites
  // filtreras bort i where-klausulerna nedan så de aldrig visas ändå.
  const now = new Date();
  // Speglar cleanup():s gamla radering (expiresAt < nu): utgångna döljs, men
  // äldre rader utan TTL (expiresAt null) visas precis som förut.
  const notExpired = { OR: [{ expiresAt: null }, { expiresAt: { gte: now } }] };

  // Returnera ENDAST pending – gamla accepted/declined visas inte längre i listan
  const [incoming, outgoing] = await Promise.all([
    prisma.groupInvite.findMany({
      where: { toUserId: uid, status: "pending", ...notExpired },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        fromUser: {
          select: {
            id: true,
            username: true,
            profile: { select: { displayName: true } },
          },
        },
      },
    }),
    prisma.groupInvite.findMany({
      where: { fromUserId: uid, status: "pending", ...notExpired },
      orderBy: { createdAt: "desc" },
      take: 50,
      include: {
        toUser: {
          select: {
            id: true,
            username: true,
            profile: { select: { displayName: true } },
          },
        },
      },
    }),
  ]);

  // Gruppinfo (namn, inställningar, övriga) hämtas BARA när det finns
  // inkommande inbjudningar — routen pollas, och tomma listor ska förbli
  // lika billiga som förut. En våg frågor för alla distinkta grupper.
  const groupInfo = await loadGroupInfo(
    uid,
    incoming.map((r) => ({ id: r.id, groupCode: r.groupCode, fromUserId: r.fromUserId })),
    notExpired,
  );

  const mapIncoming: InviteItem[] = incoming.map((r) => ({
    id: r.id,
    groupCode: r.groupCode,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    ...(groupInfo.get(r.id) ? { group: groupInfo.get(r.id) } : {}),
    from: {
      id: r.fromUser.id,
      displayName: r.fromUser.profile?.displayName ?? null,
      username: r.fromUser.username ?? null,
    },
  }));

  const mapOutgoing: InviteItem[] = outgoing.map((r) => ({
    id: r.id,
    groupCode: r.groupCode,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
    to: {
      id: r.toUser.id,
      displayName: r.toUser.profile?.displayName ?? null,
      username: r.toUser.username ?? null,
    },
  }));

  return NextResponse.json({ ok: true, incoming: mapIncoming, outgoing: mapOutgoing });
}

type NotExpired = { OR: ({ expiresAt: null } | { expiresAt: { gte: Date } })[] };

/**
 * InviteGroupInfo per inkommande inbjudan (nyckel = inbjudans id). Allt är
 * best-effort: går något fel levereras listan ändå, bara utan `group`.
 * "others" = visningsnamn på de som är med eller inbjudna i gruppen, utan
 * avsändaren och mottagaren.
 */
async function loadGroupInfo(
  uid: string,
  invites: { id: string; groupCode: string; fromUserId: string }[],
  notExpired: NotExpired,
): Promise<Map<string, InviteGroupInfo>> {
  const out = new Map<string, InviteGroupInfo>();
  if (invites.length === 0) return out;
  const codes = Array.from(new Set(invites.map((i) => i.groupCode)));
  try {
    const [names, settings, members, pendings] = await Promise.all([
      getGroupNames(codes),
      Promise.all(codes.map(async (c) => [c, await readGroupSettings(c)] as const)),
      prisma.groupMember.findMany({
        where: { groupCode: { in: codes } },
        orderBy: { joinedAt: "asc" },
        take: 200,
        select: {
          groupCode: true,
          userId: true,
          user: { select: { username: true, profile: { select: { displayName: true } } } },
        },
      }),
      prisma.groupInvite.findMany({
        where: { groupCode: { in: codes }, status: "pending", ...notExpired },
        orderBy: { createdAt: "asc" },
        take: 200,
        select: {
          groupCode: true,
          toUserId: true,
          toUser: { select: { username: true, profile: { select: { displayName: true } } } },
        },
      }),
    ]);
    const settingsByCode = new Map(settings);

    // Per grupp: alla som är med eller inbjudna (id + visningsnamn), i den ordning de kom.
    const peopleByCode = new Map<string, { id: string; name: string | null }[]>();
    const add = (
      code: string,
      id: string,
      u: { username: string | null; profile: { displayName: string | null } | null },
    ) => {
      const list = peopleByCode.get(code) ?? [];
      if (!list.some((p) => p.id === id)) list.push({ id, name: u.profile?.displayName ?? u.username ?? null });
      peopleByCode.set(code, list);
    };
    for (const m of members) add(m.groupCode, m.userId, m.user);
    for (const p of pendings) add(p.groupCode, p.toUserId, p.toUser);

    for (const inv of invites) {
      const base = settingsByCode.get(inv.groupCode);
      if (!base) continue; // gruppen är borta
      const others = (peopleByCode.get(inv.groupCode) ?? [])
        .filter((p) => p.id !== inv.fromUserId && p.id !== uid && p.name)
        .map((p) => p.name as string)
        .slice(0, 8);
      out.set(inv.id, { name: names.get(inv.groupCode) ?? null, settings: base, others });
    }
  } catch (e) {
    console.warn("[invite/list] gruppinfo misslyckades:", e instanceof Error ? e.message : e);
    out.clear();
  }
  return out;
}
