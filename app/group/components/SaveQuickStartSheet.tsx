"use client";

// "Spara gänget?" (docs/snabbstart.md vy 5, facit Spara.dc.html).
// Öppnas av "Spara som snabbstart" i den aktiva gruppen och automatiskt en
// gång per grupp när matchöverlägget stängs (OverlayMount). Sparar via
// POST /api/group/presets { name, memberIds, fromGroupCode } — servern
// kopierar inställningarna från gruppen. Samma namn uppdaterar befintlig.
//
// Arket hämtar själv det det behöver (inställningar + namn ur
// /api/group/settings, medlemmar ur social-store:n), så det kan monteras
// globalt utan att Grupp-fliken är öppen.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { notify } from "@/app/components/lib/notify";
import { useSocial } from "@/app/components/client/SocialProvider";
import { funnel } from "@/lib/funnel";
import type { GroupSettings } from "@/lib/groupSettings";
import { PRESET_NAME_MAX, type GroupPendingResp, type PresetSaveResp } from "@/lib/groupPresetTypes";
import type { SocialUser } from "@/lib/socialStore";
import {
  PersonCheckRow,
  QuickSheet,
  SettingsChips,
  fetchMeUserId,
  jsonRequest,
  personName,
  useSheetTitleId,
} from "./QuickStartParts";

type SettingsResp = { ok?: boolean; settings?: GroupSettings; name?: string | null; memberCount?: number };

export default function SaveQuickStartSheet({
  open,
  code,
  via,
  meUserId,
  onClose,
  onSaved,
}: {
  open: boolean;
  code: string | null;
  via: "button" | "auto";
  meUserId?: string | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const t = useTranslations("group");
  const titleId = useSheetTitleId("qs-save");
  const nameId = useSheetTitleId("qs-save-name");
  const social = useSocial();

  const [me, setMe] = useState<string | null>(meUserId ?? null);
  const [settings, setSettings] = useState<GroupSettings | null>(null);
  const [name, setName] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Vilka övriga som redan bockats i automatiskt sedan öppningen.
  const [seenKey, setSeenKey] = useState("");

  // De som har en väntande inbjudan till gruppen (GET /api/group/pending) —
  // den som startat via en snabbstart ska kunna spara hela gänget även om
  // någon inte hunnit gå med. Servern godtar dem som memberIds.
  const [pendingPeople, setPendingPeople] = useState<SocialUser[]>([]);

  const members = code && social.groupCode === code ? social.members : [];
  // Medlemmar först, sedan väntande — utan dubbletter och aldrig jag själv.
  const others: SocialUser[] = [];
  {
    const seen = new Set<string>();
    for (const m of [...members, ...pendingPeople]) {
      if (!m.id || m.id === me || seen.has(m.id)) continue;
      seen.add(m.id);
      others.push(m);
    }
  }

  useEffect(() => {
    if (meUserId) setMe(meUserId);
  }, [meUserId]);

  // Varje öppning: hämta gruppens inställningar + namn, förifyll, bocka alla.
  useEffect(() => {
    if (!open || !code) return;
    let alive = true;
    setError(null);
    setSettings(null);
    setPendingPeople([]);
    setName(social.groupCode === code && social.groupName ? social.groupName.slice(0, PRESET_NAME_MAX) : "");
    // Kryssen fylls av effekten nedan (alla övriga förbockade).
    setChecked(new Set());
    setSeenKey("");
    funnel("qs_save_prompt", { via });
    if (!me) void fetchMeUserId().then((id) => alive && id && setMe(id));
    void fetch(`/api/group/settings?code=${encodeURIComponent(code)}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<SettingsResp>) : null))
      .then((j) => {
        if (!alive || !j?.ok) return;
        if (j.settings) setSettings(j.settings);
        if (typeof j.name === "string" && j.name.trim()) {
          // Skriv inte över det användaren redan börjat skriva.
          setName((prev) => (prev ? prev : j.name!.slice(0, PRESET_NAME_MAX)));
        }
      })
      .catch(() => {});
    // Saknas routen (äldre server) blir listan bara medlemmarna.
    void fetch(`/api/group/pending?code=${encodeURIComponent(code)}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<GroupPendingResp>) : null))
      .then((j) => {
        if (!alive || !j || !j.ok || !Array.isArray(j.pending)) return;
        setPendingPeople(
          j.pending
            .filter((p) => typeof p.id === "string" && p.id)
            .map((p) => ({
              id: p.id,
              username: p.username ?? null,
              displayName: p.displayName ?? null,
              avatarId: p.avatarId ?? null,
            })),
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // Bara vid öppning/byte av grupp — medlemslistan pollas och får inte
    // nollställa kryssen medan arket är öppet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, code]);

  // Alla övriga bockas i vid öppning; medlemmar som dyker upp senare (t.ex.
  // när me-id:t eller medlemslistan kommit) bockas i en gång.
  const othersKey = others.map((m) => m.id).join(",");
  useEffect(() => {
    if (!open || othersKey === seenKey) return;
    const prev = new Set(seenKey ? seenKey.split(",") : []);
    setChecked((c) => {
      const next = new Set(c);
      for (const id of othersKey ? othersKey.split(",") : []) if (!prev.has(id)) next.add(id);
      return next;
    });
    setSeenKey(othersKey);
  }, [open, othersKey, seenKey]);

  const selectedIds = others.filter((m) => checked.has(m.id)).map((m) => m.id);
  const canSave = name.trim().length > 0 && selectedIds.length > 0 && !busy;

  const save = async () => {
    if (!code || !canSave) return;
    setBusy(true);
    setError(null);
    const trimmed = name.trim();
    const r = await jsonRequest<PresetSaveResp>("/api/group/presets", "POST", {
      name: trimmed,
      memberIds: selectedIds,
      fromGroupCode: code,
    });
    setBusy(false);
    if (r.body && r.body.ok) {
      funnel("qs_saved", { members: selectedIds.length, updated: Boolean(r.body.updated), via });
      notify(t("quick.savedToast", { name: r.body.preset?.name ?? trimmed }));
      onSaved?.();
      onClose();
      return;
    }
    if (r.body && !r.body.ok && r.body.code === "account_required") {
      notify(t("quick.accountRequired"));
      onClose();
      return;
    }
    // limit / invalid / 503 → serverns text.
    setError((r.body && !r.body.ok && r.body.message) || t("quick.saveFailed"));
  };

  return (
    <QuickSheet open={open && Boolean(code)} onClose={onClose} labelledBy={titleId}>
      <div>
        <h1 id={titleId} className="m-0 text-2xl font-bold">
          {t("quick.saveTitle")}
        </h1>
        <p className="mt-1.5 text-sm leading-[1.45] text-white/65">{t("quick.saveBody")}</p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={nameId} className="text-[13px] font-semibold text-white/65">
          {t("quick.nameLabel")}
        </label>
        <input
          id={nameId}
          type="text"
          value={name}
          maxLength={PRESET_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
          className="h-12 rounded-[14px] border border-cyan-400/60 bg-white/5 px-3.5 text-base text-white outline-none focus:ring-2 focus:ring-cyan-500/40"
        />
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-[13px] font-semibold text-white/65">{t("quick.whoInvite")}</h2>
        {others.map((m) => {
          const n = personName(m, t("unknown"));
          return (
            <PersonCheckRow
              key={m.id}
              person={{ id: m.id, name: n, avatarId: m.avatarId }}
              checked={checked.has(m.id)}
              size={32}
              minH={52}
              onChange={(v) =>
                setChecked((prev) => {
                  const next = new Set(prev);
                  if (v) next.add(m.id);
                  else next.delete(m.id);
                  return next;
                })
              }
            />
          );
        })}
      </div>

      <div className="flex flex-col gap-2">
        <h2 className="m-0 text-[13px] font-semibold text-white/65">{t("quick.settingsSaved")}</h2>
        <SettingsChips settings={settings} size={others.length > 0 ? others.length + 1 : null} dense />
      </div>

      {error && (
        <p role="alert" className="m-0 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <button
          type="button"
          disabled={!canSave}
          onClick={() => void save()}
          className="flex h-[52px] items-center justify-center rounded-2xl bg-cyan-400 text-base font-bold text-[#0a0a0a] transition hover:bg-cyan-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy ? t("quick.saving") : t("quick.saveAsQuick")}
        </button>
        <button
          type="button"
          onClick={onClose}
          className="flex h-11 items-center justify-center text-sm font-semibold text-white/75 hover:text-white"
        >
          {t("quick.notNow")}
        </button>
      </div>
    </QuickSheet>
  );
}
