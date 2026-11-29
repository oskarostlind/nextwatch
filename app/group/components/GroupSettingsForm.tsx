"use client";

// Själva inställningsformuläret, utbrutet ur GroupSettingsModal så att samma
// formulär redigerar både en aktiv grupps inställningar (kugghjulet) och en
// snabbstarts inställningar (QuickStartEditSheet, docs/snabbstart.md).
//
// Tomma val = automatik: genrer/providers unionas från medlemmarnas profiler,
// åldersgräns från yngsta medlemmen, matchtröskel 60 % av gruppens storlek.
// Satta värden åsidosätter automatiken (se lib/unifiedRecs.ts + lib/groupSettings.ts).
//
// Matchtröskeln lagras som ett antal PERSONER (inte procent) och klamras
// alltid till gruppens aktuella storlek vid matchberäkning (groupMatchNeed).
//
// Formuläret äger bara fältens tillstånd. Hämtning, sparande och felvisning
// gör den som monterar det — `onSave` får de färdiga inställningarna.
// Montera om (key) när `initial` byts ut; fälten läses bara vid mount.

import { useState } from "react";
import {
  GROUP_CERTS,
  GROUP_GENRES,
  MIN_MATCH_THRESHOLD,
  groupMatchNeed,
  type GroupCert,
  type GroupSettings,
  type SwipeMediaFilter,
} from "@/lib/groupSettings";
import { Button, Chip, SegmentedTabs } from "@/app/components/ui/kit";
import GenrePicker from "@/app/components/discover/GenrePicker";
import { ProviderChip } from "@/app/components/ui/ProviderChip";
import { PROVIDERS } from "@/lib/providers";
import { toggleKeywordGroup } from "@/lib/subgenres";
import { useTranslations } from "next-intl";

export type GroupCapacity = { max: number; limitedByFreePlan: boolean; premiumMax: number };

/** Rubricerad sektion med diskret ram runt innehållet (matchar profilsidans stil). */
function SettingsSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-2">
      <div>
        <h4 className="text-sm font-semibold text-white/80">{title}</h4>
        {hint && <p className="mt-0.5 text-xs text-white/40">{hint}</p>}
      </div>
      <div className="rounded-xl border border-white/5 bg-white/[0.03] p-4">{children}</div>
    </section>
  );
}

function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
function numArr(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : [];
}

export default function GroupSettingsForm({
  initial,
  memberCount,
  capacity,
  onSave,
  onCancel,
  layoutId = "group-settings-media",
  saveLabel,
}: {
  /** Tål ett halvt objekt (äldre snabbstarter/server-svar) — saknade fält = automatik. */
  initial: Partial<GroupSettings> | null | undefined;
  /** Gruppstorlek (för en snabbstart: du + medlemmarna). Styr matchtröskeln. */
  memberCount: number;
  /** "Platser"-sektionen visas bara för en aktiv grupp. */
  capacity?: GroupCapacity;
  /** Kastar inte; formuläret visar "Sparar…" tills löftet är klart. */
  onSave: (settings: GroupSettings) => Promise<void> | void;
  onCancel: () => void;
  /** Unikt layoutId för SegmentedTabs när två formulär kan finnas samtidigt. */
  layoutId?: string;
  saveLabel?: string;
}) {
  const t = useTranslations("groupSettings");
  const init = initial ?? {};
  const [saving, setSaving] = useState(false);

  const [likedGenres, setLikedGenres] = useState<string[]>(() => strArr(init.favoriteGenres));
  const [dislikedGenres, setDislikedGenres] = useState<string[]>(() => strArr(init.dislikedGenres));
  const [favoriteKeywordIds, setFavoriteKeywordIds] = useState<number[]>(() => numArr(init.favoriteKeywordIds));
  const [providers, setProviders] = useState<string[]>(() => strArr(init.providers));
  const [maxCert, setMaxCert] = useState<GroupCert | null>(() =>
    (GROUP_CERTS as readonly string[]).includes(init.maxCert ?? "") ? (init.maxCert as GroupCert) : null,
  );
  const initialThreshold = typeof init.matchThreshold === "number" ? init.matchThreshold : null;
  const [thresholdCustom, setThresholdCustom] = useState(initialThreshold !== null);
  const [thresholdCount, setThresholdCount] = useState<number>(() =>
    initialThreshold !== null
      ? Math.max(MIN_MATCH_THRESHOLD, Math.min(memberCount || MIN_MATCH_THRESHOLD, initialThreshold))
      : groupMatchNeed(memberCount, null),
  );
  const [mediaFilter, setMediaFilter] = useState<SwipeMediaFilter>(init.mediaFilter ?? "both");

  const toggle = (list: string[], set: (v: string[]) => void, value: string) => {
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  };

  // Tri-state-cykeln (gillar → ogillar → neutral) och sub-genre-städningen
  // när en genre lämnar "gillar" hanteras av GenrePicker självt — de här är
  // bara "toggla medlemskap i respektive lista", ett per läge.
  const toggleLikedMembership = (g: string) => toggle(likedGenres, setLikedGenres, g);
  const toggleDislikedMembership = (g: string) => toggle(dislikedGenres, setDislikedGenres, g);
  const toggleFavoriteKeywordIds = (ids: number[]) => {
    setFavoriteKeywordIds((prev) => toggleKeywordGroup(prev, ids));
  };

  const canCustomizeThreshold = memberCount >= MIN_MATCH_THRESHOLD;
  const sliderMax = Math.max(MIN_MATCH_THRESHOLD, memberCount);
  const defaultNeed = groupMatchNeed(memberCount, null);
  const shownThreshold = Math.min(thresholdCount, sliderMax);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onSave({
        favoriteGenres: likedGenres,
        dislikedGenres,
        favoriteKeywordIds,
        providers,
        maxCert,
        matchThreshold: thresholdCustom && canCustomizeThreshold ? shownThreshold : null,
        mediaFilter,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="space-y-5">
        {capacity && (
          <SettingsSection title={t("seats")}>
            <p className="text-sm text-white/70">{t("seatsUsed", { used: memberCount, max: capacity.max })}</p>
            {capacity.limitedByFreePlan && (
              <p className="mt-1.5 text-xs leading-relaxed text-white/40">
                {t("seatsPremiumHint", { max: capacity.premiumMax })}
              </p>
            )}
          </SettingsSection>
        )}

        <SettingsSection title={t("lookingFor")} hint={t("lookingForHint")}>
          <SegmentedTabs
            layoutId={layoutId}
            tabs={[
              { id: "both" as SwipeMediaFilter, label: t("filterBoth") },
              { id: "movie" as SwipeMediaFilter, label: t("filterMovie") },
              { id: "tv" as SwipeMediaFilter, label: t("filterTv") },
            ]}
            value={mediaFilter}
            onChange={setMediaFilter}
          />
        </SettingsSection>

        <SettingsSection title={t("genres")} hint={t("genresHint")}>
          <GenrePicker
            genres={GROUP_GENRES.map((g) => ({ id: g, label: g }))}
            selectedGenreIds={likedGenres}
            onToggleGenre={toggleLikedMembership}
            dislikedGenreIds={dislikedGenres}
            onToggleDislikedGenre={toggleDislikedMembership}
            selectedKeywordIds={favoriteKeywordIds}
            onToggleKeywordIds={toggleFavoriteKeywordIds}
            wrap
            subLayout="card"
          />
        </SettingsSection>

        <SettingsSection title={t("providers")} hint={t("providersHint")}>
          <div className="flex flex-wrap gap-2">
            {PROVIDERS.map((p) => (
              <ProviderChip
                key={p.key}
                label={p.label}
                selected={providers.includes(p.label)}
                onClick={() => toggle(providers, setProviders, p.label)}
              />
            ))}
          </div>
        </SettingsSection>

        <SettingsSection title={t("ageLimit")}>
          <div className="flex flex-wrap gap-2">
            <Chip selected={maxCert === null} onClick={() => setMaxCert(null)}>
              {t("ageAuto")}
            </Chip>
            {GROUP_CERTS.map((c) => (
              <Chip key={c} selected={maxCert === c} onClick={() => setMaxCert(c)}>
                {c === "0" ? t("ageAllAges") : t("ageYears", { years: c })}
              </Chip>
            ))}
          </div>
        </SettingsSection>

        <SettingsSection title={t("threshold")} hint={t("thresholdHint")}>
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Chip selected={!thresholdCustom} onClick={() => setThresholdCustom(false)}>
                {t("thresholdDefault", { need: defaultNeed, of: Math.max(memberCount, 1) })}
              </Chip>
              <Chip
                selected={thresholdCustom}
                onClick={() => canCustomizeThreshold && setThresholdCustom(true)}
                className={!canCustomizeThreshold ? "cursor-not-allowed opacity-40" : undefined}
              >
                {t("thresholdCustom")}
              </Chip>
            </div>

            {!canCustomizeThreshold && <p className="text-xs text-white/40">{t("thresholdNeedsTwo")}</p>}

            {thresholdCustom && canCustomizeThreshold && (
              <div className="space-y-2 pt-1">
                <input
                  type="range"
                  min={MIN_MATCH_THRESHOLD}
                  max={sliderMax}
                  step={1}
                  value={shownThreshold}
                  onChange={(e) => setThresholdCount(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
                <div className="flex items-center justify-between text-xs text-white/40">
                  <span>{MIN_MATCH_THRESHOLD}</span>
                  <span className="font-mono text-sm font-semibold text-cyan-300">
                    {t("thresholdValue", { need: shownThreshold, of: sliderMax })}
                  </span>
                  <span>{sliderMax}</span>
                </div>
              </div>
            )}
          </div>
        </SettingsSection>
      </div>

      <div className="flex justify-end gap-2 pt-1">
        <Button type="button" variant="secondary" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="button" disabled={saving} onClick={() => void save()}>
          {saving ? t("saving") : saveLabel ?? t("save")}
        </Button>
      </div>
    </>
  );
}
