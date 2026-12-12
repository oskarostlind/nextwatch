"use client";

// Sökark för personfiltret i Discover: skådespelare eller regissör.
// Träffarna kommer från /api/tmdb/person-search (TMDB /search/person).

import { useEffect, useState } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import Modal from "@/app/components/ui/Modal";
import { fieldClass } from "@/app/components/ui/kit";
import type { PersonHit, PersonRef } from "@/lib/tmdbPeople";

export default function PersonFilterSheet({
  open,
  onClose,
  onPick,
}: {
  open: boolean;
  onClose: () => void;
  onPick: (p: PersonRef) => void;
}) {
  const t = useTranslations("discover");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PersonHit[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setQ("");
      setHits([]);
    }
  }, [open]);

  useEffect(() => {
    const needle = q.trim();
    if (needle.length < 2) {
      setHits([]);
      setBusy(false);
      return;
    }
    let active = true;
    setBusy(true);
    const timer = setTimeout(() => {
      void fetch(`/api/tmdb/person-search?q=${encodeURIComponent(needle)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : { results: [] }))
        .then((j: { results?: PersonHit[] }) => active && setHits(j.results ?? []))
        .catch(() => active && setHits([]))
        .finally(() => active && setBusy(false));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q]);

  return (
    <Modal open={open} onClose={onClose} labelledBy="person-filter-heading">
      <div className="flex flex-col gap-4">
        <h2 id="person-filter-heading" className="text-xl font-bold text-white">
          {t("personSheetTitle")}
        </h2>
        <label className="flex flex-col gap-1.5 text-xs text-neutral-400">
          {t("personSearchLabel")}
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("personSearchPlaceholder")}
            className={`${fieldClass} text-base`}
          />
        </label>

        <div className="flex flex-col gap-1">
          {busy && hits.length === 0 && <p className="text-sm text-neutral-400">{t("loading")}</p>}
          {!busy && q.trim().length >= 2 && hits.length === 0 && (
            <p className="text-sm text-neutral-400">{t("personNoResults")}</p>
          )}
          {hits.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => onPick({ id: p.id, name: p.name, profile: p.profile })}
              className="flex items-center gap-3 rounded-xl px-1 py-2 text-left transition hover:bg-white/5"
            >
              <PersonAvatar name={p.name} src={p.profile} size={44} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[15px] font-medium text-white">{p.name}</span>
                {p.knownFor.length > 0 && (
                  <span className="truncate text-xs text-neutral-400">{p.knownFor.join(", ")}</span>
                )}
              </span>
              {p.department !== "other" && (
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                    p.department === "directing"
                      ? "border-cyan-400/40 text-cyan-200"
                      : "border-amber-400/40 text-amber-200"
                  }`}
                >
                  {p.department === "directing" ? t("tagDirecting") : t("tagActing")}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}

export function PersonAvatar({ name, src, size }: { name: string; src: string | null; size: number }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/10 bg-neutral-700 text-xs font-semibold text-white"
      style={{ width: size, height: size }}
    >
      {src ? <Image src={src} alt="" fill sizes={`${size}px`} className="object-cover" /> : initials}
    </span>
  );
}
