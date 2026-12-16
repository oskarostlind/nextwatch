"use client";

// Gruppinställningar (kugghjulet) — endast gruppens skapare kan spara.
// Tomma val = automatik: genrer/providers unionas från medlemmarnas profiler,
// åldersgräns från yngsta medlemmen, matchtröskel 60 % av gruppens storlek.
// Satta värden åsidosätter automatiken (se lib/unifiedRecs.ts + lib/groupSettings.ts).
//
// Matchtröskeln lagras som ett antal PERSONER (inte procent) och klamras
// alltid till gruppens aktuella storlek vid matchberäkning (groupMatchNeed).

import { useEffect, useState } from "react";
import Modal from "@/app/components/ui/Modal";
import { notify } from "@/app/components/lib/notify";
import { ensureGroupDeck } from "@/lib/swipeDeckStore";
import type { GroupSettings } from "@/lib/groupSettings";
import GroupSettingsForm, { type GroupCapacity } from "./GroupSettingsForm";
import { useTranslations } from "next-intl";
import { Pulse } from "@/app/components/ui/Skeletons";

// Själva fälten bor i GroupSettingsForm (delas med snabbstartens Ändra-ark).
// Den här modalen hämtar, sparar via PATCH /api/group/settings och visar fel
// precis som förut.

type SettingsResp = {
  ok: boolean;
  message?: string;
  isCreator?: boolean;
  settings?: GroupSettings;
  memberCount?: number;
  capacity?: GroupCapacity;
};

export default function GroupSettingsModal({
  code,
  open,
  onClose,
  onSaved,
}: {
  code: string;
  open: boolean;
  onClose: () => void;
  /** Valfri: anropas efter lyckat sparande (Grupp-fliken uppdaterar sina chips). */
  onSaved?: (settings: GroupSettings) => void;
}) {
  const t = useTranslations("groupSettings");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [memberCount, setMemberCount] = useState(0);
  const [capacity, setCapacity] = useState<GroupCapacity | undefined>(undefined);
  const [initial, setInitial] = useState<GroupSettings | null>(null);
  // Ny nyckel per hämtning → formuläret monteras om med färska värden.
  const [loadId, setLoadId] = useState(0);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setInitial(null);
    void fetch(`/api/group/settings?code=${encodeURIComponent(code)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<SettingsResp>)
      .then((j) => {
        if (cancelled) return;
        if (!j.ok || !j.settings) {
          setError(j.message ?? t("loadFailed"));
          return;
        }
        setMemberCount(j.memberCount ?? 0);
        setCapacity(j.capacity);
        setInitial(j.settings);
        setLoadId((n) => n + 1);
      })
      .catch(() => {
        if (!cancelled) setError(t("networkError"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // t() är stabil per språk/namnrymd (next-intl memoiserar den). Att lägga
    // den i deps skulle bara riskera en extra hämtning vid språkbyte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, code]);

  const save = async (settings: GroupSettings) => {
    setError(null);
    try {
      const res = await fetch("/api/group/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ code, ...settings }),
      });
      const j = (await res.json()) as SettingsResp;
      if (!res.ok || !j.ok) {
        setError(j.message ?? t("saveFailed"));
        return;
      }
      notify(t("saved"));
      // Ladda om gruppens kortlek så nya filter slår igenom direkt.
      void ensureGroupDeck(code, { force: true });
      onSaved?.(settings);
      onClose();
    } catch {
      setError(t("networkError"));
    }
  };

  return (
    <Modal open={open} onClose={onClose} labelledBy="group-settings-title">
      <div className="space-y-6 p-2">
        <div>
          <h3 id="group-settings-title" className="text-xl font-bold">
            {t("heading")}
          </h3>
          <p className="mt-1 text-sm text-white/50">
            {t("headingHint")}
          </p>
        </div>

        {error && (
          <div className="rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-400">{error}</div>
        )}

        {loading ? (
          <div className="grid gap-3 py-2" role="status" aria-label={t("loading")}>
            <Pulse className="h-11 w-full" />
            <Pulse className="h-24 w-full" />
            <Pulse className="h-24 w-full" />
          </div>
        ) : initial ? (
          <GroupSettingsForm
            key={loadId}
            initial={initial}
            memberCount={memberCount}
            capacity={capacity}
            onSave={save}
            onCancel={onClose}
          />
        ) : null}
      </div>
    </Modal>
  );
}
