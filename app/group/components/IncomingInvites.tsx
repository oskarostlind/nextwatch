"use client";

// Inkommande gruppinbjudningar överst på /group — ett stort kort per inbjudan
// (docs/snabbstart.md vy 4, facit Mottagare.dc.html): avsändaren "bjuder in
// till" gruppens namn (utan namn: "en grupp"), vilka mer som är inbjudna,
// inställningschips, Gå med / Inte ikväll och nedräkningen "Gäller i 1 h 58 min".
//
// Alla nya fält (`group`, `expiresAt`) är valfria: ett äldre server-svar ger
// samma kort utan chips, övriga och nedräkning — accept/decline fungerar som förut.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useGroupInvites, type Invite } from "@/lib/useGroupInvites";
import { notify } from "@/app/components/lib/notify";
import { funnel } from "@/lib/funnel";
import { setGroupSeed } from "@/lib/activeGroupSeed";
import { refreshSocialFresh } from "@/lib/socialStore";
import { useTranslations } from "next-intl";
import { AvatarStack, PersonAvatar, SettingsChips, personName } from "./QuickStartParts";

/** Minut-tick för nedräkningen (en timer för alla kort). */
function useMinuteNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, [enabled]);
  return now;
}

export default function IncomingInvites() {
  const t = useTranslations("group");
  const router = useRouter();
  const { data, refresh } = useGroupInvites();
  const [busy, setBusy] = useState<string | null>(null);
  const invites = data?.incoming ?? [];
  const now = useMinuteNow(invites.some((i) => Boolean(i.expiresAt)));

  if (!invites.length) return null;

  const expiryLabel = (inv: Invite): string | null => {
    if (!inv.expiresAt) return null;
    const ms = Date.parse(inv.expiresAt) - now;
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const totalMin = Math.max(1, Math.ceil(ms / 60_000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? t("quick.expiresHm", { h, m }) : t("quick.expiresM", { m: totalMin });
  };

  const othersLabel = (others: string[]): string => {
    if (others.length === 0) return t("quick.othersNone");
    if (others.length === 1) return t("quick.othersOne", { a: others[0] });
    if (others.length === 2) return t("quick.othersTwo", { a: others[0], b: others[1] });
    return t("quick.othersMore", { a: others[0], n: others.length - 1 });
  };

  const accept = async (inv: Invite) => {
    setBusy(inv.id);
    const res = await fetch("/api/group/invite/respond", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: inv.id, action: "accept" }),
    }).catch(() => null);
    setBusy(null);
    if (res?.ok) {
      // Namn + inställningar finns redan i inbjudan — Grupp-fliken visar dem
      // direkt (lib/activeGroupSeed) i stället för "Grupp" tills nästa poll.
      const body = (await res.json().catch(() => null)) as { joined?: string } | null;
      setGroupSeed({
        code: typeof body?.joined === "string" && body.joined ? body.joined : inv.groupCode,
        name: inv.group?.name ?? null,
        settings: inv.group?.settings ?? null,
        isCreator: false,
        pending: [],
        saved: null,
      });
      funnel("group_joined", { via: inv.group?.name ? "quickstart" : "invite" });
      if (inv.group?.name) funnel("qs_invite_joined", { others: inv.group.others?.length ?? 0 });
      // Färsk hämtning: en pågående poll startade med den gamla nw_group-cookien.
      void refreshSocialFresh();
      router.refresh();
      return;
    }
    void refresh();
    // Servern kan neka av en begriplig anledning (gruppen full —
    // se lib/groupLimits). Utan det här hände ingenting synligt
    // när man tryckte Acceptera.
    const body = (await res?.json().catch(() => null)) as { message?: string } | null | undefined;
    notify(body?.message ?? t("joinFailed"));
  };

  const decline = async (inv: Invite) => {
    setBusy(inv.id);
    await fetch("/api/group/invite/respond", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: inv.id, action: "decline" }),
    }).catch(() => null);
    setBusy(null);
    void refresh();
  };

  return (
    <div className="mb-5 flex flex-col gap-3">
      {invites.map((inv) => {
        const from = personName(inv.from, t("someone"));
        const group = inv.group ?? null;
        const others = Array.isArray(group?.others) ? group.others.filter((o) => typeof o === "string") : [];
        const expiry = expiryLabel(inv);
        const titleId = `invite-${inv.id}-title`;
        return (
          <section
            key={inv.id}
            aria-labelledby={titleId}
            className="flex flex-col gap-3.5 rounded-[20px] border border-cyan-400/35 bg-cyan-400/[0.07] p-4"
          >
            <div className="flex items-center gap-3">
              <PersonAvatar id={inv.from.id} name={from} avatarId={inv.from.avatarId} size={44} white />
              <div className="min-w-0">
                <div className="text-xs text-white/70">{t("quick.inviteTo", { name: from })}</div>
                <div id={titleId} className="truncate text-xl font-bold">
                  {group?.name ?? t("quick.aGroup")}
                </div>
              </div>
            </div>

            {group && (
              <div className="flex items-center gap-2.5 text-[13px] text-white/80">
                <AvatarStack
                  people={others.map((name, i) => ({ id: `${inv.id}-${i}-${name}`, name }))}
                  size={26}
                  overlap={8}
                  max={3}
                />
                {othersLabel(others)}
              </div>
            )}

            {group?.settings && (
              // Storleken = avsändaren + du + övriga.
              <SettingsChips settings={group.settings} size={2 + others.length} strongBorder />
            )}

            <div className="grid grid-cols-[2fr_1fr] gap-2.5">
              <button
                type="button"
                disabled={busy === inv.id}
                onClick={() => void accept(inv)}
                className="h-12 rounded-[14px] bg-white text-[15px] font-bold text-[#0a0a0a] transition hover:bg-white/90 disabled:opacity-50"
              >
                {t("quick.join")}
              </button>
              <button
                type="button"
                disabled={busy === inv.id}
                onClick={() => void decline(inv)}
                className="h-12 rounded-[14px] border border-white/20 bg-transparent text-[15px] text-white transition hover:bg-white/5 disabled:opacity-50"
              >
                {t("quick.notTonight")}
              </button>
            </div>

            {expiry && <div className="text-xs text-white/70">{expiry}</div>}
          </section>
        );
      })}
    </div>
  );
}
