"use client";

// Väntande inbjudningar i den aktiva gruppen (docs/snabbstart.md vy 3, facit
// Igang.dc.html): streckade rader "Inbjuden · väntar" / "Inbjuden · har
// notiser av". Den som inte kan nås med push får "Skicka länk" — samma
// /g/<KOD>-länk som allt annat (lib/inviteUrl.ts), delad direkt via
// lib/shareLink. /api/group/share anropas INTE (den kan skapa en ny grupp och
// ger värvningsbelöning, vilket snabbstarten inte ska).

import { useTranslations } from "next-intl";
import { notify } from "@/app/components/lib/notify";
import { funnel } from "@/lib/funnel";
import { inviteUrl } from "@/lib/inviteUrl";
import { shareLink } from "@/lib/shareLink";
import type { PresetMember } from "@/lib/groupPresetTypes";
import { PersonAvatar, personName } from "./QuickStartParts";

export type PendingInvitee = PresetMember & { inviteId: string; expiresAt: string | null };

export default function PendingInviteRows({
  code,
  groupName,
  pending,
}: {
  code: string;
  groupName: string | null;
  pending: PendingInvitee[];
}) {
  const t = useTranslations("group");
  if (pending.length === 0) return null;

  const send = async () => {
    const out = await shareLink(
      inviteUrl(code),
      t("quick.shareTitle", { name: groupName ?? code }),
      t("quick.shareText"),
    );
    if (!out.done) {
      if (!out.cancelled) notify(t("quick.linkFailed"));
      return;
    }
    if (out.via === "copy") notify(t("quick.linkCopied"));
    funnel("qs_link_sent", { via: out.via });
  };

  return (
    <>
      {pending.map((p) => {
        const name = personName(p, t("unknown"));
        return (
          <li
            key={p.inviteId}
            className="flex min-h-14 items-center gap-3 rounded-[14px] border border-dashed border-white/[0.22] px-3.5 py-2.5"
          >
            <PersonAvatar id={p.id} name={name} avatarId={p.avatarId} size={36} className="opacity-55" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold">{name}</span>
              <span className="block text-xs text-white/65">
                {p.reachable ? t("quick.invitedWaiting") : t("quick.invitedPushOff")}
              </span>
            </span>
            {!p.reachable && (
              <button
                type="button"
                onClick={() => void send()}
                aria-label={t("quick.sendLinkAria", { name })}
                className="h-11 shrink-0 rounded-full bg-white px-3.5 text-[13px] font-bold text-[#0a0a0a] transition hover:bg-white/90"
              >
                {t("quick.sendLink")}
              </button>
            )}
          </li>
        );
      })}
    </>
  );
}
