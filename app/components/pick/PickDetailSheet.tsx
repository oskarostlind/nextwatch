"use client";

// "Välj åt mig" — detaljarket för ett förslag. Varje kort och varje "Eller
// kanske"-rad i tråden och historiken öppnar det här (ägarönskan 2026-10-13:
// "varje rekommendation ska vara klickbar … skicka till en kompis, spara,
// ratea — likt swipe"). Innehållet är det gemensamma filmkortet
// (TitleDetailCard, samma som Discover/Watchlist). Handlingarna:
//   - Öppna i <tjänst> (providerWatchUrl, samma som kortets baksida)
//   - Spara i min lista (förälderns saveItem → /api/watchlist/like)
//   - Tipsa en vän (ShareTitleModal → /api/share/send)
//   - Betygsätt (RatingModal → /api/ratings/save, samma som "Sett" på swipe —
//     tar bort titeln ur watchlist och den kommer inte föreslås igen)
//   - Trailer (hämtas av filmkortet, visas bara om den finns)
// Inget här kostar ett val.
//
// Lagerordning: PickSheet ligger på z-[65] och dess panel är transformerad
// (framer-motion), så `fixed` inuti den hade blivit relativ till panelen.
// Därför portalas arket till body på z-[70]; dela/betyg-modalerna (z-60/z-1000)
// får en egen z-[80]-kontext ovanför, och TrailerModal (egen portal) ligger på z-[90].
// Escape fångas i capture-fasen så att bara detaljarket stängs, inte valarket.

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import dynamic from "next/dynamic";
import { AnimatePresence, motion } from "framer-motion";
import { Heart, X } from "lucide-react";
import { useTranslations } from "next-intl";
import TitleDetailCard from "@/app/components/title/TitleDetailCard";
import type { PickItem } from "@/lib/aiPick/types";
import { trackPickEvent } from "@/lib/aiPick/client";
import { notify } from "@/app/components/lib/notify";
import { focusRing } from "@/app/components/pick/PickParts";

const RatingModal = dynamic(() => import("@/app/components/client/RatingModal"), { ssr: false });
const ShareTitleModal = dynamic(() => import("@/app/components/client/ShareTitleModal"), { ssr: false });

export type PickDetailFrom = "thread" | "history";

type Props = {
  item: PickItem | null;
  from: PickDetailFrom;
  onClose: () => void;
  saved: boolean;
  saving: boolean;
  onSave: (item: PickItem) => void;
  onOpenService: (item: PickItem, provider: string) => void;
};

export default function PickDetailSheet({ item, from, onClose, saved, saving, onSave, onOpenService }: Props) {
  const t = useTranslations("pick");
  const [shareOpen, setShareOpen] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [rateSaving, setRateSaving] = useState(false);
  // Betyg satta i den här sidladdningen (nyckel = mediaType-tmdbId).
  const [rated, setRated] = useState<Record<string, number>>({});
  const open = item !== null;
  const key = item ? `${item.mediaType}-${item.tmdbId}` : "";

  // Escape stänger bara det översta lagret.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      if (shareOpen) setShareOpen(false);
      else if (rateOpen) setRateOpen(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, shareOpen, rateOpen, onClose]);

  useEffect(() => {
    if (!open) {
      setShareOpen(false);
      setRateOpen(false);
    }
  }, [open]);

  const submitRating = (rating: number) => {
    if (!item) return;
    const it = item;
    setRateSaving(true);
    void fetch("/api/ratings/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ tmdbId: it.tmdbId, mediaType: it.mediaType, rating }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        setRated((r) => ({ ...r, [`${it.mediaType}-${it.tmdbId}`]: rating }));
        trackPickEvent("rate", { tmdbId: it.tmdbId, rating, fromSaved: it.fromSaved, from });
        notify(t("detail.rated", { rating }));
      })
      .catch(() => notify(t("detail.rateFailed")))
      .finally(() => {
        setRateSaving(false);
        setRateOpen(false);
      });
  };

  if (typeof document === "undefined") return null;

  const myRating = item ? rated[key] : undefined;

  const sheet = createPortal(
    <div className="relative z-[70]">
      <AnimatePresence>
        {item ? (
          <div key="pick-detail" data-blocking-sheet className="fixed inset-0 z-[70] flex items-end justify-center">
            <motion.button
              type="button"
              aria-label={t("close")}
              onClick={onClose}
              className="absolute inset-0 h-full w-full cursor-default bg-black/60"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
            />
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="pick-detail-title"
              className="relative flex max-h-[86dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-neutral-950 shadow-2xl"
              style={{ paddingBottom: "max(env(safe-area-inset-bottom), 12px)" }}
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", stiffness: 380, damping: 36 }}
            >
              <button
                type="button"
                onClick={onClose}
                aria-label={t("close")}
                className={`absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white/85 ring-1 ring-white/15 transition hover:bg-black/75 ${focusRing}`}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
                <TitleDetailCard
                  item={{
                    tmdbId: item.tmdbId,
                    mediaType: item.mediaType,
                    title: item.title,
                    year: item.year ? String(item.year) : null,
                    poster: item.poster,
                    backdrop: item.backdrop,
                    voteAverage: item.rating,
                    overview: item.overview,
                    genres: item.genres,
                    runtimeMin: item.runtimeMin,
                  }}
                  headingId="pick-detail-title"
                  badge={
                    item.fromSaved ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-400/25">
                        <Heart className="h-3 w-3 fill-current" aria-hidden />
                        {t("likedMarker")}
                      </span>
                    ) : undefined
                  }
                  saved={saved}
                  saving={saving}
                  onSave={() => onSave(item)}
                  userRating={myRating}
                  onRate={() => setRateOpen(true)}
                  onShare={() => {
                    trackPickEvent("share_open", { tmdbId: item.tmdbId, fromSaved: item.fromSaved, from });
                    setShareOpen(true);
                  }}
                  onWatch={(provider) => onOpenService(item, provider ?? "")}
                  onTrailer={() => trackPickEvent("trailer", { tmdbId: item.tmdbId, from })}
                />
              </div>
            </motion.div>
          </div>
        ) : null}
      </AnimatePresence>
    </div>,
    document.body
  );

  // Dela/betyg ligger i en egen z-[80]-kontext ovanför detaljarket (z-[70]).
  const modals = createPortal(
    <div className="relative z-[80]">
      <ShareTitleModal
        open={shareOpen && item !== null}
        item={
          item
            ? {
                tmdbId: item.tmdbId,
                mediaType: item.mediaType,
                title: item.title,
                year: item.year ? String(item.year) : null,
                poster: item.poster,
              }
            : null
        }
        onClose={() => setShareOpen(false)}
      />
      <RatingModal
        open={rateOpen && item !== null}
        item={
          item
            ? {
                tmdbId: item.tmdbId,
                mediaType: item.mediaType,
                title: item.title,
                year: item.year ? String(item.year) : null,
                poster: item.poster,
              }
            : null
        }
        heading={t("detail.rateHeading")}
        initialRating={myRating}
        saving={rateSaving}
        onRate={submitRating}
        onSkip={() => setRateOpen(false)}
      />
    </div>,
    document.body
  );

  return (
    <>
      {sheet}
      {modals}
    </>
  );
}
