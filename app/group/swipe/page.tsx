// app/group/swipe/page.tsx
import { Suspense } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { mayBeNativeApp } from "@/lib/nativeUserAgent";
import { prisma } from "../../../lib/prisma";
import Client from "./Client";
import { CardSkeleton } from "@/app/components/ui/Skeletons";

export const dynamic = "force-dynamic";

export default async function GroupSwipePageWrapper() {
  const c = await cookies();
  const uid = c.get("nw_uid")?.value;
  // I appen: samma skäl som app/swipe/page.tsx — aldrig onboardingen när cookien saknas.
  const noProfileTarget = mayBeNativeApp((await headers()).get("user-agent") ?? "")
    ? "/"
    : "/onboarding?next=/group/swipe";
  if (!uid) {
    redirect(noProfileTarget);
  }
  const profile = await prisma.profile.findUnique({ where: { userId: uid }, select: { userId: true } });
  if (!profile) {
    redirect(noProfileTarget);
  }

  return (
    // Flex-kolumn hela vägen ner så kortleken (flex-1) får riktig höjd, som på /swipe.
    <main className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col">
      <Suspense fallback={<CardSkeleton />}>
        <Client />
      </Suspense>
    </main>
  );
}
