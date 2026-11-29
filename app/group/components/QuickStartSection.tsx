"use client";

// Snabbstart-sektionen överst i Grupp-fliken (utan aktiv grupp) — facit:
// docs/snabbstart-design/Main.dc.html. Första kortet (senast startat) är
// framhävt i cyan med fylld Starta-knapp, övriga neutrala med kantlinje-
// knapp. En snabbstart med fler personer än ägarens medlemstak visas låst
// (gult) med "Lås upp" → premium.

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import type { PresetDto } from "@/lib/groupPresetTypes";
import { AvatarStack, SettingsChips, memberName, useNamesLine } from "./QuickStartParts";

export default function QuickStartSection({
  presets,
  onStart,
  onUnlock,
}: {
  presets: PresetDto[];
  onStart: (preset: PresetDto) => void;
  onUnlock: (preset: PresetDto) => void;
}) {
  const t = useTranslations("group");
  const namesLine = useNamesLine();
  if (presets.length === 0) return null;

  // Det framhävda kortet = första olåsta (servern sorterar senast startad/skapad först).
  const featuredId = presets.find((p) => !p.locked)?.id ?? null;

  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="qs-section-title">
      <div className="flex items-baseline justify-between">
        <h2 id="qs-section-title" className="m-0 text-[13px] font-semibold text-white/60">
          {t("quick.sectionTitle")}
        </h2>
        <span className="text-xs text-white/60">{t("quick.sectionHint")}</span>
      </div>

      {presets.map((p) => {
        if (p.locked) {
          return (
            <div
              key={p.id}
              className="flex items-center gap-3 rounded-[18px] border border-amber-400/30 bg-amber-400/[0.06] px-3.5 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-semibold">{p.name}</div>
                <div className="text-[13px] text-white/60">{t("quick.lockedSub", { count: p.size })}</div>
              </div>
              <button
                type="button"
                onClick={() => onUnlock(p)}
                aria-label={t("quick.unlockAria", { name: p.name })}
                className="h-11 shrink-0 rounded-full bg-amber-400 px-4 text-sm font-bold text-[#0a0a0a] transition hover:bg-amber-300"
              >
                {t("quick.unlock")}
              </button>
            </div>
          );
        }

        const featured = p.id === featuredId;
        const people = p.members.map((m) => ({ id: m.id, name: memberName(m, t("unknown")), avatarId: m.avatarId }));
        return (
          <div
            key={p.id}
            className={`flex flex-col gap-3 rounded-[18px] border p-3.5 ${
              featured ? "border-cyan-400/30 bg-cyan-400/[0.06]" : "border-white/10 bg-white/5"
            }`}
          >
            <div className="flex items-center gap-3">
              <AvatarStack people={people} size={32} overlap={10} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-base font-semibold">{p.name}</div>
                <div className="truncate text-[13px] text-white/60">{namesLine(people.map((x) => x.name))}</div>
              </div>
              <button
                type="button"
                onClick={() => onStart(p)}
                aria-label={t("quick.startAria", { name: p.name })}
                className={
                  featured
                    ? "flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-cyan-400 px-[18px] text-sm font-bold text-[#0a0a0a] transition hover:bg-cyan-300"
                    : "flex h-11 shrink-0 items-center rounded-full border border-white/20 bg-transparent px-[18px] text-sm font-semibold text-white transition hover:bg-white/5"
                }
              >
                {featured && <Play aria-hidden className="h-3.5 w-3.5 fill-current" strokeWidth={0} />}
                {t("quick.start")}
              </button>
            </div>
            <SettingsChips settings={p.settings} size={p.size} />
          </div>
        );
      })}
    </section>
  );
}
