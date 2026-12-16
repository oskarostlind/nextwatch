"use client";

// Matchningar-fliken: gruppens matchhistorik (från GroupMatch, se lib/push.ts
// notifyGroupMatchIfNeeded) i stället för matchrutan som bara visar EN
// okvitterad kandidat och sedan försvinner. Detaljvyn är samma filmkort
// (TitleDetailCard) som i Discover och Watchlist.

import { useState } from "react";
import dynamic from "next/dynamic";
import Modal from "@/app/components/ui/Modal";
import PosterImage from "@/app/components/ui/PosterImage";
import { PosterGridSkeleton } from "@/app/components/ui/Skeletons";
import { useTranslations } from "next-intl";
import TitleDetailCard from "@/app/components/title/TitleDetailCard";
import type { ShareItem } from "@/app/components/client/ShareTitleModal";
import { notify } from "@/app/components/lib/notify";
import type { WatchProviders } from "@/lib/watchLinks";

const ShareTitleModal = dynamic(() => import("@/app/components/client/ShareTitleModal"), { ssr: false });

export type GroupMatchItem = {
  tmdbId: number;
  tmdbType: "movie" | "tv";
  matchedAt: string;
  title: string;
  year: number | null;
  poster: string | null;
  rating: number | null;
  overview: string | null;
  providers: WatchProviders | null;
};

function posterUrl(path: string | null): string | undefined {
  if (!path) return undefined;
  return path.startsWith("http") ? path : `https://image.tmdb.org/t/p/w342${path}`;
}

export default function MatchesTab({
  code,
  items,
}: {
  code: string | null;
  items: GroupMatchItem[] | null;
}) {
  const t = useTranslations("groupMatches");
  const td = useTranslations("discover");
  const [active, setActive] = useState<GroupMatchItem | null>(null);
  const [shareItem, setShareItem] = useState<ShareItem | null>(null);
  const [savedKeys, setSavedKeys] = useState<Record<string, boolean>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const keyOf = (it: GroupMatchItem) => `${it.tmdbType}_${it.tmdbId}`;
  const save = async (it: GroupMatchItem) => {
    const k = keyOf(it);
    // Optimistiskt: "Sparad" direkt, återställs om servern säger nej.
    setSavedKeys((m) => ({ ...m, [k]: true }));
    setSavingKey(k);
    try {
      const res = await fetch("/api/watchlist/like", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tmdbId: it.tmdbId,
          mediaType: it.tmdbType,
          title: it.title,
          year: it.year ? String(it.year) : null,
          poster: it.poster,
        }),
      });
      if (!res.ok) throw new Error(String(res.status));
    } catch {
      setSavedKeys((m) => ({ ...m, [k]: false }));
      notify(td("watchlistFailed"));
    } finally {
      setSavingKey(null);
    }
  };

  if (!code) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center text-sm text-white/50">
        {t("noGroup")}
      </div>
    );
  }

  if (items === null) {
    // Skelett i posterformat i stället för en naken textrad — samma yta som
    // det färdiga gridet, så listan inte hoppar när datan landar.
    return <PosterGridSkeleton count={4} />;
  }

  if (items.length === 0) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/5 p-6 text-center text-sm text-white/50">
        {t("noMatches")}
      </div>
    );
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {items.map((it) => (
          <button
            key={`${it.tmdbType}-${it.tmdbId}`}
            type="button"
            onClick={() => setActive(it)}
            className="group relative overflow-hidden rounded-xl border border-white/10 text-left transition hover:ring-2 hover:ring-cyan-500/60"
          >
            {posterUrl(it.poster) ? (
              <PosterImage
                src={posterUrl(it.poster)!}
                alt={it.title}
                width={342}
                height={513}
                className="aspect-[2/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
              />
            ) : (
              <div className="flex aspect-[2/3] w-full items-center justify-center bg-neutral-800 p-2 text-center text-xs text-neutral-400">
                {it.title}
              </div>
            )}
            <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent p-2 text-[12px]">
              <div className="truncate font-medium text-white">{it.title}</div>
              <div className="flex items-center justify-between opacity-90">
                <span>{it.year ?? "—"}</span>
                {typeof it.rating === "number" && <span>★ {it.rating.toFixed(1)}</span>}
              </div>
            </div>
          </button>
        ))}
      </div>

      <Modal open={active !== null} onClose={() => setActive(null)} labelledBy="group-match-modal-title">
        {active && (
          <TitleDetailCard
            item={{
              tmdbId: active.tmdbId,
              mediaType: active.tmdbType,
              title: active.title,
              year: active.year ? String(active.year) : null,
              poster: posterUrl(active.poster) ?? null,
              voteAverage: active.rating,
              overview: active.overview,
            }}
            headingId="group-match-modal-title"
            saved={Boolean(savedKeys[keyOf(active)])}
            saving={savingKey === keyOf(active)}
            onSave={() => void save(active)}
            onShare={() => {
              const it = active;
              setActive(null);
              setShareItem({
                tmdbId: it.tmdbId,
                mediaType: it.tmdbType,
                title: it.title,
                year: it.year ? String(it.year) : null,
                poster: posterUrl(it.poster) ?? null,
              });
            }}
          />
        )}
      </Modal>
      <ShareTitleModal open={shareItem !== null} item={shareItem} onClose={() => setShareItem(null)} />
    </>
  );
}
