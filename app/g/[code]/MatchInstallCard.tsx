"use client";

// Lugnt "skaffa appen"-kort för vännen på webben, efter att hen sett en
// gruppmatch OCH stängt matchvyn (aldrig ovanpå matchen). Inget är förbockat,
// ingen timer, ingen spärr — leken under är fullt användbar — och "Inte nu" är
// lika lätt att trycka på som butiksknappen (samma storlek). Visas aldrig i
// våra appar (canShowAppStore). "Inte nu" = borta i 14 dagar; ett eget
// nyckelvärde så att den lilla raden efter första swipen (InstallNudge) som
// stängts tidigare inte stänger den här kontextuella frågan — men en nej här
// stänger även den raden, så vännen inte frågas två gånger.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { funnel } from "@/lib/funnel";
import { canShowAppStore, storeHref } from "./AppStoreLink";
import { DISMISS_DAYS, DISMISS_KEY as NUDGE_DISMISS_KEY } from "./InstallNudge";

const DISMISS_KEY = "nw_g_match_install_dismissed_until";

function dismissedNow(): boolean {
  try {
    return Number(localStorage.getItem(DISMISS_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

export default function MatchInstallCard({ visible, campaign }: { visible: boolean; campaign: string }) {
  const t = useTranslations("invite");
  const [href, setHref] = useState<string | null>(null);
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    setHref(canShowAppStore() && !dismissedNow() ? storeHref(campaign) : null);
  }, [campaign]);

  if (!visible || !href || closed) return null;

  function close() {
    setClosed(true);
    const until = String(Date.now() + DISMISS_DAYS * 86400_000);
    try {
      localStorage.setItem(DISMISS_KEY, until);
      localStorage.setItem(NUDGE_DISMISS_KEY, until);
    } catch {
      /* privat läge */
    }
  }

  const btn =
    "inline-flex h-11 flex-1 items-center justify-center rounded-[12px] border border-white/15 px-4 text-[14px] font-semibold";

  return (
    <section
      aria-labelledby="match-install-title"
      className="mx-4 mb-2 rounded-[16px] border border-white/10 bg-[#141416] px-4 py-3.5"
    >
      <h2 id="match-install-title" className="text-[15px] font-bold leading-snug text-neutral-100">
        {t("matchCard.title")}
      </h2>
      <p className="mt-1 text-[13px] leading-snug text-neutral-300">{t("matchCard.text")}</p>
      <div className="mt-3 flex gap-2">
        <a
          href={href}
          rel="noopener"
          onClick={() => funnel("web_to_install", { from: "match" })}
          className={`${btn} text-neutral-100`}
        >
          {t("matchCard.cta")}
        </a>
        <button type="button" onClick={close} className={`${btn} text-neutral-300`}>
          {t("matchCard.later")}
        </button>
      </div>
    </section>
  );
}
