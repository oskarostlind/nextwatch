"use client";

// Det fulla filmkortet (affisch, betyg, beskrivning, tjänster med logga och
// knapparna Kolla nu / Lägg till i watchlist / Betygsätt / Tipsa en vän).
// Delas av Discover och filmchatten så att kortet ser likadant ut oavsett var
// det öppnas. Renderas INUTI förälderns <Modal>; beskrivning, betyg och
// tjänster hämtas här när titeln byts.

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { Bookmark, BookmarkCheck, Send, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import WatchNowButton from "@/app/components/watch/WatchNowButton";
import { useSwipeSettings } from "@/app/components/client/SwipeSettingsProvider";
import { ClampedPlot, TitleCreditsBlock } from "@/app/components/title/TitleCredits";
import type { PersonRef } from "@/lib/tmdbPeople";
import {
  bestWatchUrl,
  isPaidOnly,
  providerGroupsFor,
  providerWatchUrl,
  type WatchProviders,
} from "@/lib/watchLinks";

export type TitleDetailItem = {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  /** Full bild-URL (eller null). */
  poster: string | null;
  /** TMDB-betyg om det redan är känt; annars hämtas det med detaljerna. */
  voteAverage?: number | null;
};

type Props = {
  item: TitleDetailItem;
  headingId: string;
  saved?: boolean;
  saving?: boolean;
  onSave?: () => void;
  /** Användarens eget betyg, visas i Betygsätt-knappen. */
  userRating?: number;
  onRate?: () => void;
  onShare?: () => void;
  /**
   * Tryck på regissör/skådis. Utan den här går kortet till Discover filtrerat
   * på personen (/discover?person=…).
   */
  onPerson?: (p: PersonRef, mediaType: "movie" | "tv") => void;
};

function fmtRating(v: number) {
  return (Math.round(v * 10) / 10).toFixed(1);
}

export default function TitleDetailCard({
  item,
  headingId,
  saved = false,
  saving = false,
  onSave,
  userRating,
  onRate,
  onShare,
  onPerson,
}: Props) {
  const t = useTranslations("discover");
  const tw = useTranslations("watch");
  const { showPaidOptions } = useSwipeSettings();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<string | null>(null);
  const [fetchedVote, setFetchedVote] = useState<number | null>(null);
  const [providers, setProviders] = useState<WatchProviders | null>(null);

  const { tmdbId, mediaType } = item;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setOverview(null);
    setFetchedVote(null);
    setProviders(null);
    void Promise.all([
      fetch(`/api/watchlist/detail?id=${tmdbId}&type=${mediaType}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tmdb/watch-providers?id=${tmdbId}&type=${mediaType}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(
        ([d, p]: [
          { overview?: string; voteAverage?: number | null } | null,
          { ok?: boolean; providers?: WatchProviders | null } | null,
        ]) => {
          if (!active) return;
          setOverview(d?.overview ?? null);
          setFetchedVote(typeof d?.voteAverage === "number" ? d.voteAverage : null);
          setProviders(p?.ok ? p.providers ?? null : null);
        }
      )
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [tmdbId, mediaType]);

  const groups = useMemo(() => providerGroupsFor(providers, showPaidOptions), [providers, showPaidOptions]);
  const paidOnly = useMemo(() => isPaidOnly(providers, showPaidOptions), [providers, showPaidOptions]);
  const watchUrl = useMemo(
    () => bestWatchUrl(providers, item.title, showPaidOptions),
    [providers, item.title, showPaidOptions]
  );

  // 0 = inga röster ännu, inte ett betyg på noll.
  const rawVote = item.voteAverage ?? fetchedVote;
  const vote = rawVote ? rawVote : null;

  return (
    <div className="flex flex-col gap-4 md:flex-row">
      <div className="relative mx-auto h-[320px] w-[220px] shrink-0 overflow-hidden rounded-2xl md:mx-0">
        {item.poster ? (
          <Image src={item.poster} alt={item.title} fill sizes="220px" className="object-cover" />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-neutral-800 p-4 text-center text-sm text-neutral-400">
            {item.title}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        <h2 id={headingId} className="text-xl font-bold text-white">
          {item.title}
          {item.year ? ` (${item.year})` : ""}
        </h2>
        <p className="mt-1 text-sm text-neutral-300">
          {vote != null ? t("ratingValue", { value: fmtRating(vote) }) : loading ? " " : t("noRating")}
        </p>

        <TitleCreditsBlock tmdbId={tmdbId} mediaType={mediaType} onPerson={onPerson} className="mt-4" />

        <ClampedPlot
          className="mt-3 text-neutral-200"
          text={loading ? null : overview}
          fallback={loading ? t("loadingInfo") : t("noDescription")}
        />

        <div className="mt-4 space-y-3">
          {groups.length === 0 && !loading && (
            <p className="text-sm text-neutral-400">{paidOnly ? tw("paidOnly") : t("noStreamingData")}</p>
          )}
          {groups.map(({ labelKey, list }) => (
            <div key={labelKey}>
              <p className="mb-2 text-xs uppercase tracking-widest text-cyan-400/80">{tw(`group.${labelKey}`)}</p>
              <div className="flex flex-wrap items-center gap-2">
                {list.map((p) => {
                  const href = providerWatchUrl(p.provider_name, item.title);
                  const inner = (
                    <>
                      {p.logo_path && (
                        <span className="relative inline-block h-5 w-5 overflow-hidden rounded">
                          <Image
                            src={`https://image.tmdb.org/t/p/w92${p.logo_path}`}
                            alt={p.provider_name}
                            fill
                            sizes="20px"
                            className="object-contain"
                          />
                        </span>
                      )}
                      {p.provider_name}
                    </>
                  );
                  const cls =
                    "inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-sm text-neutral-200";
                  return href ? (
                    <a
                      key={p.provider_name}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`${cls} transition hover:border-cyan-400/40 hover:bg-cyan-400/10`}
                      title={t("openProvider", { provider: p.provider_name })}
                    >
                      {inner}
                    </a>
                  ) : (
                    <span key={p.provider_name} className={cls} title={p.provider_name}>
                      {inner}
                    </span>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="mt-5 flex flex-wrap gap-2">
          <WatchNowButton
            url={watchUrl}
            follow={loading ? undefined : { tmdbId: item.tmdbId, mediaType: item.mediaType, title: item.title }}
          />
          {onSave && (
            <button
              type="button"
              disabled={saved || saving}
              onClick={onSave}
              className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition disabled:cursor-default ${
                saved
                  ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                  : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-60"
              }`}
            >
              {saved ? <BookmarkCheck className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
              {saved ? t("inWatchlist") : t("addToWatchlist")}
            </button>
          )}
          {onRate && (
            <button
              type="button"
              onClick={onRate}
              className="inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/20"
            >
              <Star className="h-4 w-4" />
              {t("rate")}
              {typeof userRating === "number" ? ` (${userRating}/10)` : ""}
            </button>
          )}
          {onShare && (
            <button
              type="button"
              onClick={onShare}
              className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
            >
              <Send className="h-4 w-4" />
              {t("tipFriend")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
