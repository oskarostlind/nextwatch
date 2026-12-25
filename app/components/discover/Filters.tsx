"use client";

// Delade filterbyggstenar för Discover och Watchlist: Film/Serier + Filter-knapp
// på en rad, valda filter som chips, och ett ark med sortering, genrer och teman.
// Ändringar i arket gäller direkt; "Visa resultat" stänger bara.

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { SlidersHorizontal, X } from "lucide-react";
import { SegmentedTabs, Chip } from "@/app/components/ui/kit";
import GenrePicker from "@/app/components/discover/GenrePicker";
import { MOVIE_GENRES, TV_GENRES, type MediaTypeFilter } from "@/app/components/discover/MediaFilters";
import { ProviderChip } from "@/app/components/ui/ProviderChip";
import { PROVIDERS, type ProviderKey } from "@/lib/providers";
import { SUBGENRES } from "@/lib/subgenres";

export type FilterChip = { key: string; label: string; onRemove: () => void };
export type SortOption = { value: string; label: string };

/** Film/Serier till vänster, Filter-knappen (med antal aktiva) till höger. */
export function TypeFilterRow({
  type,
  onTypeChange,
  activeCount,
  onOpenFilter,
}: {
  type: MediaTypeFilter;
  onTypeChange: (t: MediaTypeFilter) => void;
  activeCount: number;
  onOpenFilter: () => void;
}) {
  const tf = useTranslations("filters");
  const t = useTranslations("discover");
  return (
    <div className="mb-3 flex items-center gap-2">
      <div className="min-w-0 flex-1">
        <SegmentedTabs
          tabs={[
            { id: "movie" as MediaTypeFilter, label: tf("movies") },
            { id: "tv" as MediaTypeFilter, label: tf("series") },
          ]}
          value={type}
          onChange={onTypeChange}
        />
      </div>
      <button
        type="button"
        onClick={onOpenFilter}
        className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2.5 text-sm font-semibold transition ${
          activeCount > 0
            ? "border-cyan-500/50 bg-cyan-500/10 text-cyan-100"
            : "border-white/10 bg-black/40 text-neutral-200 hover:bg-white/5"
        }`}
      >
        <SlidersHorizontal className="h-4 w-4" aria-hidden />
        {t("filter")}
        {activeCount > 0 && (
          <span className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-cyan-400 px-1 text-[11px] font-bold text-black">
            {activeCount}
          </span>
        )}
      </button>
    </div>
  );
}

/** Valda filter som borttagbara chips. Renderar inget när listan är tom. */
export function FilterChipRow({ chips }: { chips: FilterChip[] }) {
  const t = useTranslations("discover");
  if (chips.length === 0) return null;
  return (
    <div className="-mx-4 mb-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {chips.map((c) => (
        <span
          key={c.key}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 py-1 pl-3 pr-1 text-[13px] font-semibold text-cyan-50"
        >
          {c.label}
          <button
            type="button"
            aria-label={t("removeFilter", { name: c.label })}
            onClick={c.onRemove}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-white/10 transition hover:bg-white/20"
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
    </div>
  );
}

/** Chips för valda genrer och deras teman (sub-genrer), i genreordning. */
export function useGenreChips(
  type: MediaTypeFilter,
  genres: string[],
  keywordIds: number[],
  onToggleGenre: (id: string) => void,
  onToggleKeywordIds: (ids: number[]) => void
): FilterChip[] {
  const tg = useTranslations("genres");
  const tsg = useTranslations("subgenres");
  const list = type === "movie" ? MOVIE_GENRES : TV_GENRES;
  const chips: FilterChip[] = [];
  for (const [id, label] of list) {
    if (!genres.includes(id)) continue;
    chips.push({ key: `g${id}`, label: tg(label), onRemove: () => onToggleGenre(id) });
    for (const sub of SUBGENRES[label] ?? []) {
      if (sub.keywordIds.length && sub.keywordIds.every((k) => keywordIds.includes(k))) {
        chips.push({ key: `k${id}-${sub.label}`, label: tsg(sub.label), onRemove: () => onToggleKeywordIds(sub.keywordIds) });
      }
    }
  }
  return chips;
}

/** Keyword-id:n för teman under en genre — städas bort när genren väljs av. */
export function keywordIdsUnderGenre(type: MediaTypeFilter, genreId: string): Set<number> {
  const label = (type === "movie" ? MOVIE_GENRES : TV_GENRES).find(([gid]) => gid === genreId)?.[1];
  return new Set((label ? SUBGENRES[label] ?? [] : []).flatMap((x) => x.keywordIds));
}

export function FilterSheet({
  open,
  onClose,
  type,
  sortOptions,
  sort,
  onSortChange,
  services,
  onToggleService,
  genres,
  onToggleGenre,
  keywordIds,
  onToggleKeywordIds,
  onClear,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  type: MediaTypeFilter;
  sortOptions: SortOption[];
  sort: string;
  onSortChange: (s: string) => void;
  /** Tjänstefiltret visas bara när onToggleService skickas med (Discover). */
  services?: ProviderKey[];
  onToggleService?: (key: ProviderKey) => void;
  genres: string[];
  onToggleGenre: (id: string) => void;
  keywordIds: number[];
  onToggleKeywordIds: (ids: number[]) => void;
  onClear: () => void;
  /** Valfritt extra längst ner i arket (t.ex. IMDb-import i Watchlist). */
  footer?: ReactNode;
}) {
  const t = useTranslations("discover");
  const tf = useTranslations("filters");
  const tc = useTranslations("common");

  useEffect(() => {
    if (!open) return;
    const onEsc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onEsc);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onEsc);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;
  const genreList = type === "movie" ? MOVIE_GENRES : TV_GENRES;

  return createPortal(
    <div className="fixed inset-0 z-[1000] flex items-end justify-center" data-blocking-sheet>
      <button type="button" aria-label={tc("close")} onClick={onClose} className="absolute inset-0 bg-black/60" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="nw-filter-sheet-title"
        className="relative flex max-h-[85vh] w-full max-w-md flex-col rounded-t-[24px] border-t border-white/10 bg-[#141414] text-white shadow-2xl"
      >
        <div className="flex justify-center pt-2.5">
          <span className="h-1 w-10 rounded-full bg-white/20" aria-hidden />
        </div>
        <div className="flex items-center justify-between px-5 pb-1 pt-3">
          <h2 id="nw-filter-sheet-title" className="text-lg font-bold">
            {t("filterTitle")}
          </h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onClear}
              className="rounded-full px-3 py-1.5 text-sm text-neutral-400 transition hover:bg-white/5 hover:text-white"
            >
              {t("filterClear")}
            </button>
            <button
              type="button"
              aria-label={tc("close")}
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/5 text-neutral-400 transition hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 py-3">
          <section>
            <div className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.14em] text-cyan-400">{tf("sortAria")}</div>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={tf("sortAria")}>
              {sortOptions.map((o) => (
                <Chip key={o.value} selected={o.value === sort} onClick={() => onSortChange(o.value)}>
                  {o.label}
                </Chip>
              ))}
            </div>
          </section>
          {onToggleService && (
            <section>
              <div className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.14em] text-cyan-400">{t("filterServices")}</div>
              <div className="flex flex-wrap gap-2" role="group" aria-label={t("filterServices")}>
                {PROVIDERS.map((p) => (
                  <ProviderChip
                    key={p.key}
                    label={p.label}
                    selected={services?.includes(p.key)}
                    onClick={() => onToggleService(p.key)}
                  />
                ))}
              </div>
            </section>
          )}
          <section>
            <div className="mb-2.5 text-[11px] font-bold uppercase tracking-[0.14em] text-cyan-400">{t("filterGenre")}</div>
            <GenrePicker
              wrap
              genres={genreList.map(([id, name]) => ({ id, label: name }))}
              selectedGenreIds={genres}
              onToggleGenre={onToggleGenre}
              selectedKeywordIds={keywordIds}
              onToggleKeywordIds={onToggleKeywordIds}
            />
          </section>
          {footer}
        </div>

        <div className="px-5 pb-[calc(env(safe-area-inset-bottom)+1rem)] pt-3">
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-full bg-cyan-400 py-3.5 text-[15px] font-bold text-black transition hover:bg-cyan-300"
          >
            {t("filterShow")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
