"use client";

// "Starta igen"-arket (docs/snabbstart.md vy 2, facit Starta.dc.html).
// Bekräftelsesteget före push — Starta på ett kort skickar aldrig något direkt.
// Kryssrutor per medlem (förbockade), "Lägg till någon" (vän som inte redan är
// med → PATCH memberIds, bockas i), chips + Ändra, och "Bjud in N och starta".

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { notify } from "@/app/components/lib/notify";
import { funnel } from "@/lib/funnel";
import type { SocialUser } from "@/lib/socialStore";
import type { PresetDto, PresetStartResp } from "@/lib/groupPresetTypes";
import {
  PersonAvatar,
  PersonCheckRow,
  QuickSheet,
  SettingsChips,
  jsonRequest,
  memberName,
  personName,
  useSheetTitleId,
} from "./QuickStartParts";
import QuickStartEditSheet from "./QuickStartEditSheet";

type PatchResp = { ok: true; preset: PresetDto } | { ok: false; message?: string };

export default function QuickStartSheet({
  preset: presetProp,
  onClose,
  friends,
  onPresetChange,
  onDeleted,
  onStarted,
}: {
  /** null = stängt. */
  preset: PresetDto | null;
  onClose: () => void;
  friends: SocialUser[];
  onPresetChange: (p: PresetDto) => void;
  onDeleted: (id: string) => void;
  onStarted: (resp: Extract<PresetStartResp, { ok: true }>) => void;
}) {
  const t = useTranslations("group");
  const titleId = useSheetTitleId("qs-start");
  const open = presetProp !== null;
  // Senast visade snabbstart ligger kvar under stängningsanimationen.
  const [last, setLast] = useState<PresetDto | null>(presetProp);
  useEffect(() => {
    if (presetProp) setLast(presetProp);
  }, [presetProp]);
  const preset = presetProp ?? last;

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addBusy, setAddBusy] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  // Nytt ark (annan snabbstart) → alla förbockade, felet bort.
  const openId = presetProp?.id ?? null;
  useEffect(() => {
    if (!openId || !preset) return;
    setSelected(new Set(preset.members.map((m) => m.id)));
    setError(null);
    setAdding(false);
    setEditOpen(false);
    funnel("qs_start_sheet", { members: preset.members.length });
    // Bara när en snabbstart öppnas — inte när medlemslistan uppdateras.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId]);

  const memberIds = useMemo(() => new Set(preset?.members.map((m) => m.id) ?? []), [preset]);
  const addable = friends.filter((f) => f.id && !memberIds.has(f.id));

  if (!preset) return null;

  const count = preset.members.filter((m) => selected.has(m.id)).length;

  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const addFriend = async (f: SocialUser) => {
    if (addBusy) return;
    setAddBusy(f.id);
    setError(null);
    const r = await jsonRequest<PatchResp>(`/api/group/presets/${encodeURIComponent(preset.id)}`, "PATCH", {
      memberIds: [...preset.members.map((m) => m.id), f.id],
    });
    setAddBusy(null);
    if (r.body && r.body.ok) {
      onPresetChange(r.body.preset);
      setSelected((prev) => new Set(prev).add(f.id));
      setAdding(false);
      return;
    }
    setError((r.body && !r.body.ok && r.body.message) || t("quick.addFailed"));
  };

  const start = async () => {
    if (busy || count === 0) return;
    setBusy(true);
    setError(null);
    const ids = preset.members.filter((m) => selected.has(m.id)).map((m) => m.id);
    const r = await jsonRequest<PresetStartResp>(
      `/api/group/presets/${encodeURIComponent(preset.id)}/start`,
      "POST",
      { memberIds: ids },
    );
    setBusy(false);
    if (r.body && r.body.ok) {
      const invited = Array.isArray(r.body.invited) ? r.body.invited : [];
      funnel("group_created", { via: "quickstart" });
      funnel("qs_started", { invited: invited.length, unreachable: invited.filter((i) => !i.pushed).length });
      onStarted(r.body);
      return;
    }
    // active_group / cap / empty / not_found / 429 → serverns text.
    setError((r.body && !r.body.ok && r.body.message) || t("quick.startFailed"));
  };

  return (
    <>
      <QuickSheet open={open} onClose={onClose} labelledBy={titleId}>
        <div>
          <h1 id={titleId} className="m-0 text-2xl font-bold">
            {preset.name}
          </h1>
          <p className="mt-1.5 text-sm leading-[1.45] text-white/65">{t("quick.startBody")}</p>
        </div>

        <div className="flex flex-col gap-2">
          <h2 className="m-0 text-[13px] font-semibold text-white/65">{t("quick.whoTonight")}</h2>
          {preset.members.map((m) => {
            const name = memberName(m, t("unknown"));
            return (
              <PersonCheckRow
                key={m.id}
                person={{ id: m.id, name, avatarId: m.avatarId }}
                checked={selected.has(m.id)}
                onChange={(v) => toggle(m.id, v)}
                sub={
                  m.reachable ? (
                    <span className="block text-xs text-white/65">{t("quick.getsPush")}</span>
                  ) : (
                    <span className="block text-xs text-amber-300">{t("quick.pushOff")}</span>
                  )
                }
              />
            );
          })}

          <button
            type="button"
            aria-expanded={adding}
            onClick={() => setAdding((v) => !v)}
            className="h-11 rounded-[14px] border border-dashed border-white/25 bg-transparent text-sm font-semibold text-white/85 transition hover:bg-white/5"
          >
            {t("quick.addSomeone")}
          </button>

          {adding && (
            <div className="flex flex-col gap-2">
              {addable.length === 0 ? (
                <p className="m-0 text-xs text-white/65">{t("quick.addSomeoneEmpty")}</p>
              ) : (
                <>
                  <p className="m-0 text-xs text-white/65">{t("quick.addSomeoneHint")}</p>
                  <ul className="flex max-h-56 flex-col gap-2 overflow-y-auto">
                    {addable.map((f) => {
                      const name = personName(f, t("unknown"));
                      return (
                        <li
                          key={f.id}
                          className="flex min-h-14 items-center gap-3 rounded-[14px] border border-white/10 bg-white/[0.04] px-3.5 py-2"
                        >
                          <PersonAvatar id={f.id} name={name} avatarId={f.avatarId} size={36} />
                          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{name}</span>
                          <button
                            type="button"
                            disabled={addBusy !== null}
                            onClick={() => void addFriend(f)}
                            aria-label={t("quick.addAria", { name })}
                            className="h-11 shrink-0 rounded-full border border-white/20 px-4 text-sm font-semibold text-white transition hover:bg-white/5 disabled:opacity-50"
                          >
                            {t("quick.add")}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between">
            <h2 className="m-0 text-[13px] font-semibold text-white/65">{t("quick.settingsCarried")}</h2>
            <button
              type="button"
              onClick={() => setEditOpen(true)}
              className="relative text-[13px] font-semibold text-cyan-400 after:absolute after:-inset-x-3 after:-inset-y-3.5 hover:text-cyan-300"
            >
              {t("quick.change")}
            </button>
          </div>
          <SettingsChips settings={preset.settings} size={preset.size} dense />
        </div>

        {error && (
          <p role="alert" className="m-0 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
            {error}
          </p>
        )}

        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={busy || count === 0}
            onClick={() => void start()}
            className="flex h-[52px] items-center justify-center rounded-2xl bg-emerald-400 text-base font-bold text-[#0a0a0a] transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? t("quick.starting") : t("quick.inviteAndStart", { count })}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex h-11 items-center justify-center text-sm font-semibold text-white/75 hover:text-white"
          >
            {t("quick.cancel")}
          </button>
          <p className="m-0 text-center text-xs text-white/65">{t("quick.validFor2h")}</p>
        </div>
      </QuickSheet>

      <QuickStartEditSheet
        preset={editOpen && open ? preset : null}
        onClose={() => setEditOpen(false)}
        onSaved={(p) => {
          onPresetChange(p);
          setEditOpen(false);
          notify(t("quick.updated"));
        }}
        onDeleted={() => {
          setEditOpen(false);
          onDeleted(preset.id);
        }}
      />
    </>
  );
}
