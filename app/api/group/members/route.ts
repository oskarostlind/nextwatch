// app/api/group/members/route.ts
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import prisma, { withDbRetry } from "@/lib/prisma";
import { apiMsg } from "@/lib/apiMessages";
import { getGroupName } from "@/lib/groupPresets";

type MemberDto = {
  id: string;
  displayName: string | null;
  username: string | null;
};

type Ok = {
  ok: true;
  code: string;
  members: MemberDto[];
  /** Gruppens namn om den startades från en snabbstart, annars null (eller om kolumnen saknas). */
  name: string | null;
};

type Err = { ok: false; message: string };

function bad(message: string, status = 200) {
  return NextResponse.json({ ok: false, message } as Err, { status });
}

export async function GET(req: NextRequest) {
  const jar = await cookies(); // projektregel: alltid await cookies() i App Router (server)
  try {
    const u = new URL(req.url);
    const code = (u.searchParams.get("code") || "").toUpperCase();

    if (!code) {
      return bad(await apiMsg("invalidRequest"));
    }

    // Gruppen kan ha gallrats bort av cron/cleanup (ett dygn utan aktivitet)
    // medan nw_group-cookien lever i 14 dagar. Utan den här kontrollen skulle
    // klienten fortsätta polla en spökgrupp: matchpollningen och en GroupBar
    // som visar en grupp med noll medlemmar. Rensa cookien i stället så
    // klienten faller tillbaka till solo av sig själv.
    //
    // Spökkollen och medlemslistan hämtas i EN query (findUnique + nästlad
    // members-select) i stället för två seriella — det här är den hetast
    // pollade endpointen (var 5:e sekund på gruppytorna) och varje sparad
    // Neon-rundresa märks. withDbRetry fångar Neon-kallstart (P1001).
    //
    // Namnet (groups.name, rå SQL — kolumnen står inte i schema.prisma) hämtas
    // PARALLELLT med den frågan: ingen extra seriell rundresa i den hetaste
    // routen. getGroupName kastar aldrig och ger null om kolumnen saknas.
    const [group, name] = await Promise.all([
      withDbRetry(() =>
        prisma.group.findUnique({
          where: { code },
          select: {
            code: true,
            // Minimalt fälturval, bakåtkompatibelt mot UI:t.
            members: {
              select: {
                user: {
                  select: {
                    id: true,
                    username: true,
                    profile: { select: { displayName: true } },
                  },
                },
              },
              orderBy: { joinedAt: "asc" },
            },
          },
        }),
      ),
      getGroupName(code),
    ]);
    if (!group) {
      if (jar.get("nw_group")?.value === code) {
        jar.set("nw_group", "", { path: "/", maxAge: 0, sameSite: "lax", secure: true, httpOnly: false });
      }
      return bad("Group no longer exists.", 404);
    }

    const members: MemberDto[] = group.members.map((r) => ({
      id: r.user.id,
      displayName: r.user.profile?.displayName ?? null,
      username: r.user.username ?? null,
    }));

    // Om den som anropar ÄR medlem i denna grupp men saknar/har fel cookie,
    // sätt nw_group så klientens polling m.m. blir konsekvent.
    const uid = jar.get("nw_uid")?.value ?? null;
    const isMember = Boolean(uid) && members.some((m) => m.id === uid);
    if (uid && isMember) {
      const existing = jar.get("nw_group")?.value;
      if (existing !== code) {
        jar.set("nw_group", code, {
          path: "/",
          maxAge: 60 * 60 * 24 * 14, // 14 dagar
          sameSite: "lax",
          secure: true,
          httpOnly: false, // läsbar av klient-hooken (useGroupMatchPolling)
        });
      }
    } else if (uid && !isMember && jar.get("nw_group")?.value === code) {
      // Gruppen finns kvar men den här användaren är inte längre medlem — de
      // lämnade själva, eller blev borttagna av en admin (som aldrig rör DERAS
      // cookie, bara sin egen). Utan den här grenen låg nw_group kvar signerad
      // mot en grupp de inte längre är med i, och swipe/gruppvyn fortsatte visa
      // gruppläget tills cookien gick ut av sig själv efter 14 dagar.
      jar.set("nw_group", "", { path: "/", maxAge: 0, sameSite: "lax", secure: true, httpOnly: false });
      return bad("Not a member of this group.", 404);
    }

    return NextResponse.json({ ok: true, code, members, name } as Ok, { status: 200 });
  } catch (e: unknown) {
    console.error("group/members GET error:", e);
    return bad(await apiMsg("internalError"));
  }
}
