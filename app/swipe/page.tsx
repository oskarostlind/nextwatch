import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { mayBeNativeApp } from "@/lib/nativeUserAgent";
import { prisma } from "../../lib/prisma";
import Client from "./page_client";
import GroupSwipeClient from "../group/swipe/Client";
import SwipeGestureTour from "../components/client/tours/SwipeGestureTour";

/**
 * Ingen profil på requesten. I appen betyder det oftast att cookien inte följde
 * med dokument-requesten (se middleware.ts) — skicka till "/", där AuthGate
 * återställer sessionen eller skapar en gäst, aldrig till onboardingen.
 */
async function redirectWithoutProfile(): Promise<never> {
  const native = mayBeNativeApp((await headers()).get("user-agent") ?? "");
  redirect(native ? "/" : "/onboarding?next=/swipe");
}

export default async function Page() {
  const c = await cookies();
  const uid = c.get("nw_uid")?.value;
  if (!uid) {
    return redirectWithoutProfile();
  }
  const profile = await prisma.profile.findUnique({
    where: { userId: uid },
    // avatarId/updatedAt: avataren uppe till höger (ProfileAvatarButton) — tas
    // i samma fråga i stället för en extra /api/profile-hämtning på klienten.
    select: { userId: true, providers: true, avatarId: true, updatedAt: true },
  });
  if (!profile) {
    return redirectWithoutProfile();
  }

  const groupCode = c.get("nw_group")?.value?.trim() ?? null;

  if (groupCode) {
    return <GroupSwipeClient initialCode={groupCode} />;
  }

  return (
    <>
      {/* Profil utan tjänster (typiskt gäst som hoppade över onboardingen) →
          ProviderPromptSheet frågar efter några swipes. */}
      <Client
        needsProviders={!Array.isArray(profile.providers) || profile.providers.length === 0}
        myServices={
          Array.isArray(profile.providers)
            ? profile.providers.filter((x): x is string => typeof x === "string")
            : []
        }
        me={{
          userId: profile.userId,
          avatarId: profile.avatarId ?? null,
          updatedAt: profile.updatedAt ? profile.updatedAt.toISOString() : null,
        }}
      />
      <SwipeGestureTour />
    </>
  );
}
