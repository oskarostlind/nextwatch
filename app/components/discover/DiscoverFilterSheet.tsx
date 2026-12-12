"use client";

// Filter-arket i Discover: sortering, genrer och teman (sub-genrer) på ett
// ställe, så att själva sidan bara behöver Film/Serier, Filter och sökfältet.
// Ändringar gäller direkt (samma state som förut); "Visa resultat" stänger.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslations } from "next-intl";
import { X } from "lucide-react";
import { SegmentedTabs } from "@/app/components/ui/kit";
import GenrePicker from "@/app/components/discover/GenrePicker";
import { MOVIE_GENRES, TV_GENRES, type MediaTypeFilter } from "@/app/components/discover/MediaFilters";

export type DiscoverSortKey = "popular" | "topRated" | "newest";

export function sortKeyOf(sort: string): DiscoverSortKey {
  if (sort === "vote_average.desc") return "topRated";
  if (sort === "primary_release_date.desc" || sort === "first_air_date.desc") return "newest";
  return "popular";
}

export function sortValueOf(key: DiscoverSortKey, type: MediaTypeFilter): string {
  if (key === "topRated") return "vote_average.desc";
  if (key === "newest") return type === "tv" ? "first_air_date.desc" : "primary_release_date.desc";
  return "popularity.desc";
}

export default function DiscoverFilterSheet({
  open,
  onClose,
  type,
  sort,
  onSortChange,
  genres,
  onToggleGenre,
  keywordIds,
  onToggleKeywordIds,
  onClear,
}: {
  open: boolean;
  onClose: () => void;
  type: MediaTypeFilter;
  sort: string;
  onSortChange: (s: string) => void;
  genres: string[];
  onToggleGenre: (id: string) => void;
  keywordIds: number[];
  onToggleKeywordIds: (ids: number[]) => void;
  onClear: () => void;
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
        aria-labelledby="nw-discover-filter-title"
        className="relative flex max-h-[85vh] w-full max-w-md flex-col rounded-t-[24px] border-t border-white/10 bg-[#141414] text-white shadow-2xl"
      >
        <div className="flex justify-center pt-2.5">
          <span className="h-1 w-10 rounded-full bg-white/20" aria-hidden />
        </div>
        <div className="flex items-center justify-between px-5 pb-1 pt-3">
          <h2 id="nw-discover-filter-title" className="text-lg font-bold">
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
            <SegmentedTabs
              tabs={(["popular", "topRated", "newest"] as const).map((k) => ({ id: k, label: tf(`sort.${k}`) }))}
              value={sortKeyOf(sort)}
              onChange={(k) => onSortChange(sortValueOf(k, type))}
            />
          </section>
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
