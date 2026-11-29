"use client";

// "Ändra" i Starta-arket: namn + samma inställningsformulär som gruppens
// kugghjul (GroupSettingsForm) + "Ta bort snabbstart" (röd, tvåstegs-
// bekräftelse i arket i stället för window.confirm, som är opålitlig i
// WebView). Sparar via PATCH /api/group/presets/[id] { name, settings }.

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { notify } from "@/app/components/lib/notify";
import type { GroupSettings } from "@/lib/groupSettings";
import { PRESET_NAME_MAX, type PresetDto } from "@/lib/groupPresetTypes";
import GroupSettingsForm from "./GroupSettingsForm";
import { QuickSheet, jsonRequest, useSheetTitleId } from "./QuickStartParts";

type PatchResp = { ok: true; preset: PresetDto } | { ok: false; message?: string };
type DeleteResp = { ok: true } | { ok: false; message?: string };

export default function QuickStartEditSheet({
  preset,
  onClose,
  onSaved,
  onDeleted,
}: {
  preset: PresetDto | null;
  onClose: () => void;
  onSaved: (p: PresetDto) => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("group");
  const titleId = useSheetTitleId("qs-edit");
  const nameId = useSheetTitleId("qs-edit-name");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const presetId = preset?.id ?? null;
  useEffect(() => {
    if (!preset) return;
    setName(preset.name);
    setError(null);
    setConfirmDelete(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetId]);

  const save = async (settings: GroupSettings) => {
    if (!preset) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("quick.nameRequired"));
      return;
    }
    setError(null);
    const r = await jsonRequest<PatchResp>(`/api/group/presets/${encodeURIComponent(preset.id)}`, "PATCH", {
      name: trimmed,
      settings,
    });
    if (r.body && r.body.ok) {
      onSaved(r.body.preset);
      return;
    }
    // 409 = namnkrock m.m. — serverns text.
    setError((r.body && !r.body.ok && r.body.message) || t("quick.saveFailed"));
  };

  const remove = async () => {
    if (!preset || deleting) return;
    setDeleting(true);
    const r = await jsonRequest<DeleteResp>(`/api/group/presets/${encodeURIComponent(preset.id)}`, "DELETE");
    setDeleting(false);
    if (r.body && r.body.ok) {
      notify(t("quick.deleted"));
      onDeleted();
      return;
    }
    setError((r.body && !r.body.ok && r.body.message) || t("quick.deleteFailed"));
  };

  return (
    <QuickSheet open={preset !== null} onClose={onClose} labelledBy={titleId} z={75}>
      {preset ? (
        <>
          <h1 id={titleId} className="m-0 text-2xl font-bold">
            {t("quick.editTitle")}
          </h1>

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

          {error && (
            <p role="alert" className="m-0 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
              {error}
            </p>
          )}

          <GroupSettingsForm
            key={preset.id}
            initial={preset.settings}
            memberCount={preset.size}
            onSave={save}
            onCancel={onClose}
            layoutId={`qs-edit-media-${preset.id}`}
          />

          <div className="border-t border-white/10 pt-4">
            {confirmDelete ? (
              <div className="flex flex-col gap-2">
                <p className="m-0 text-sm text-white/75">{t("quick.deleteConfirm", { name: preset.name })}</p>
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={() => void remove()}
                    className="h-11 rounded-xl bg-rose-500 text-sm font-bold text-white transition hover:bg-rose-400 disabled:opacity-50"
                  >
                    {t("quick.deleteYes")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="h-11 rounded-xl border border-white/15 text-sm text-white transition hover:bg-white/5"
                  >
                    {t("quick.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="h-11 w-full rounded-xl border border-rose-400/35 text-sm font-semibold text-rose-300 transition hover:bg-rose-500/10"
              >
                {t("quick.delete")}
              </button>
            )}
          </div>
        </>
      ) : null}
    </QuickSheet>
  );
}
