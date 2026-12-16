"use client";

// Det fulla filmkortet: bild, titel, betyg + genrer + speltid, regi och roller,
// handling, tjänster och knapparna "Kolla på <tjänst>" / Spara / Betygsätt /
// Tipsa en vän / Trailer. Ett och samma kort i Discover, Watchlist, gruppens
// matcher, filmchatten och "Välj åt mig" (2026-12-13, efter att UI-genomgången
// hittat sex varianter). Swipe-kortets baksida bygger av samma delar
// (TitleParts.tsx) i sitt eget, trängre format.
//
// Renderas INUTI förälderns modal/ark; beskrivning, genrer, speltid, trailer
// och tjänster hämtas här när titeln byts (det föräldern redan vet visas direkt).

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useSwipeSettings } from "@/app/components/client/SwipeSettingsProvider";
import { ClampedPlot, TitleCreditsBlock } from "@/app/components/title/TitleCredits";
import { ProviderGroups, TitleActions, TitleMeta } from "@/app/components/title/TitleParts";
import type { PersonRef } from "@/lib/tmdbPeople";
import type { Trailer } from "@/lib/tmdbVideos";
import { bestWatchTarget, isPaidOnly, providerGroupsFor, type WatchProviders } from "@/lib/watchLinks";
import { TextLinesSkeleton } from "@/app/components/ui/Skeletons";

export type TitleDetailItem = {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  /** Full bild-URL (eller null). */
  poster: string | null;
  /** Full bild-URL eller TMDB-sökväg. Hämtas annars med detaljerna. */
  backdrop?: string | null;
  /** TMDB-betyg om det redan är känt; annars hämtas det med detaljerna. */
  voteAverage?: number | null;
  overview?: string | null;
  genres?: string[] | null;
  runtimeMin?: number | null;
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
  /** Mätning: huvudknappen eller ett tjänstechip trycktes. */
  onWatch?: (provider: string | null) => void;
  onTrailer?: () => void;
  /** Liten etikett ovanför titeln, t.ex. "Gillad". */
  badge?: ReactNode;
};

type DetailResp = {
  overview?: string;
  voteAverage?: number | null;
  runtime?: number;
  episode_run_time?: number[];
  genres?: string[];
  backdropPath?: string | null;
  trailer?: Trailer | null;
};

function imgUrl(v: string | null | undefined, size: string): string | null {
  if (!v) return null;
  if (v.startsWith("http")) return v;
  return v.startsWith("/") ? `https://image.tmdb.org/t/p/${size}${v}` : null;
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
  onWatch,
  onTrailer,
  badge,
}: Props) {
  const t = useTranslations("titleCard");
  const tw = useTranslations("watch");
  const { showPaidOptions } = useSwipeSettings();
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<DetailResp | null>(null);
  const [providers, setProviders] = useState<WatchProviders | null>(null);

  const { tmdbId, mediaType } = item;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setDetail(null);
    setProviders(null);
    void Promise.all([
      fetch(`/api/watchlist/detail?id=${tmdbId}&type=${mediaType}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/tmdb/watch-providers?id=${tmdbId}&type=${mediaType}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ])
      .then(([d, p]: [DetailResp | null, { ok?: boolean; providers?: WatchProviders | null } | null]) => {
        if (!active) return;
        setDetail(d ?? {});
        setProviders(p?.ok ? p.providers ?? null : null);
      })
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [tmdbId, mediaType]);

  const groups = useMemo(() => providerGroupsFor(providers, showPaidOptions), [providers, showPaidOptions]);
  const paidOnly = useMemo(() => isPaidOnly(providers, showPaidOptions), [providers, showPaidOptions]);
  const target = useMemo(
    () => bestWatchTarget(providers, item.title, showPaidOptions),
    [providers, item.title, showPaidOptions]
  );

  // 0 = inga röster ännu, inte ett betyg på noll.
  const rawVote = item.voteAverage ?? detail?.voteAverage ?? null;
  const vote = rawVote ? rawVote : null;
  const genres = item.genres?.length ? item.genres : detail?.genres ?? [];
  const runtimeMin =
    item.runtimeMin ?? (mediaType === "tv" ? detail?.episode_run_time?.[0] : detail?.runtime) ?? null;
  const overview = item.overview || detail?.overview || null;
  const hero = imgUrl(item.backdrop ?? detail?.backdropPath ?? null, "w780");
  const heroSrc = hero ?? item.poster;

  return (
    <div className="flex flex-col">
      <div className="relative -mx-4 -mt-4 h-44 shrink-0 overflow-hidden rounded-t-2xl sm:h-56">
        {heroSrc ? (
          <Image
            src={heroSrc}
            alt=""
            fill
            sizes="(max-width: 640px) 100vw, 900px"
            className={`object-cover ${hero ? "object-center" : "object-top"}`}
          />
        ) : (
          <div className="h-full w-full bg-neutral-800" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-neutral-900 via-neutral-900/50 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 px-4 pb-2">
          {badge ? <div className="mb-1">{badge}</div> : null}
          <h2 id={headingId} className="text-xl font-bold leading-tight text-white">
            {item.title}
            {item.year ? <span className="ml-1.5 font-normal text-white/60">({item.year})</span> : null}
          </h2>
        </div>
      </div>

      <TitleMeta
        rating={vote}
        userRating={userRating}
        genres={genres}
        runtimeMin={runtimeMin}
        mediaType={mediaType}
        className="mt-2"
      />

      <TitleCreditsBlock tmdbId={tmdbId} mediaType={mediaType} onPerson={onPerson} className="mt-3" />

      {loading && !overview ? (
        // Skelett med handlingens form i stället för "Laddar info…" — texten
        // landar sedan på samma plats utan att något under hoppar.
        <div className="mt-3" role="status" aria-label={t("loadingInfo")}>
          <TextLinesSkeleton lines={3} />
        </div>
      ) : (
        <ClampedPlot className="mt-3 text-neutral-200" text={overview} fallback={t("noDescription")} />
      )}

      <ProviderGroups
        groups={groups}
        title={item.title}
        onOpen={onWatch ? (name) => onWatch(name) : undefined}
        className="mt-4"
      />
      {groups.length === 0 && !loading ? (
        <p className="mt-4 text-sm text-neutral-400">{paidOnly ? tw("paidOnly") : t("noStreamingData")}</p>
      ) : null}

      <TitleActions
        className="mt-5"
        title={item.title}
        watch={target ? { url: target.url, service: target.name } : null}
        follow={loading ? undefined : { tmdbId, mediaType, title: item.title }}
        onWatch={onWatch ? () => onWatch(target?.name ?? null) : undefined}
        saved={saved}
        saving={saving}
        onSave={onSave}
        userRating={userRating}
        onRate={onRate}
        onShare={onShare}
        trailer={detail?.trailer ?? null}
        onTrailer={onTrailer}
      />
    </div>
  );
}
