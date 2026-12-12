"use client";

// Det fulla filmkortet (affisch, betyg, beskrivning, tjänster med logga och
// knapparna Kolla nu / Lägg till i watchlist / Betygsätt / Tipsa en vän).
// Delas av Discover och filmchatten så att kortet ser likadant ut oavsett var
// det öppnas. Renderas INUTI förälderns <Modal>; beskrivning, betyg och
// tjänster hämtas här när titeln byts.

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import { useRouter } from "next/navigation";
import { Bookmark, BookmarkCheck, ChevronRight, Send, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import WatchNowButton from "@/app/components/watch/WatchNowButton";
import { useSwipeSettings } from "@/app/components/client/SwipeSettingsProvider";
import { PersonAvatar } from "@/app/components/discover/PersonFilterSheet";
import type { CastMember, PersonRef, TitleCredits } from "@/lib/tmdbPeople";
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
  const router = useRouter();
  const t = useTranslations("discover");
  const tw = useTranslations("watch");
  const { showPaidOptions } = useSwipeSettings();
  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<string | null>(null);
  const [fetchedVote, setFetchedVote] = useState<number | null>(null);
  const [providers, setProviders] = useState<WatchProviders | null>(null);
  const [credits, setCredits] = useState<TitleCredits | null>(null);
  const [plotOpen, setPlotOpen] = useState(false);

  const { tmdbId, mediaType } = item;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setOverview(null);
    setFetchedVote(null);
    setProviders(null);
    setCredits(null);
    setPlotOpen(false);
    // Rollistan laddas för sig — den ska inte hålla uppe beskrivning/tjänster.
    void fetch(`/api/tmdb/credits?id=${tmdbId}&type=${mediaType}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((c: (TitleCredits & { ok?: boolean }) | null) => {
        if (active && c) setCredits({ directors: c.directors ?? [], cast: c.cast ?? [] });
      })
      .catch(() => {});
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

  const vote = item.voteAverage ?? fetchedVote;

  function pickPerson(p: PersonRef) {
    const ref = { id: p.id, name: p.name, profile: p.profile };
    if (onPerson) {
      onPerson(ref, item.mediaType);
      return;
    }
    const qs = new URLSearchParams({ person: String(p.id), personName: p.name, type: item.mediaType });
    router.push(`/discover?${qs.toString()}`);
  }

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

        {credits && credits.directors.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-xs uppercase tracking-widest text-cyan-400/80">
              {item.mediaType === "tv" ? t("createdBy") : t("directedBy")}
            </p>
            <div className="flex flex-wrap gap-2">
              {credits.directors.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => pickPerson(d)}
                  className="inline-flex items-center gap-2 rounded-full border border-cyan-500/40 bg-cyan-500/10 py-1 pl-1 pr-3 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-500/20"
                >
                  <PersonAvatar name={d.name} src={d.profile} size={30} />
                  {d.name}
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                </button>
              ))}
            </div>
          </div>
        )}

        {credits && credits.cast.length > 0 && (
          <div className="mt-4">
            <p className="mb-2 text-xs uppercase tracking-widest text-cyan-400/80">{t("cast")}</p>
            <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
              {credits.cast.map((c: CastMember) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => pickPerson(c)}
                  className="flex w-[68px] shrink-0 flex-col items-center gap-1.5 rounded-xl py-1 text-center transition hover:bg-white/5"
                >
                  <PersonAvatar name={c.name} src={c.profile} size={56} />
                  <span className="line-clamp-2 text-[11px] font-medium leading-tight text-neutral-100">{c.name}</span>
                  {c.character && (
                    <span className="line-clamp-1 text-[10px] leading-tight text-neutral-500">{c.character}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Handlingen kortas till tre rader — rollistan säger oftast mer. */}
        <p
          className={`mt-3 text-sm leading-relaxed text-neutral-200 ${plotOpen ? "" : "line-clamp-3"}`}
        >
          {loading ? t("loadingInfo") : overview || t("noDescription")}
        </p>
        {!loading && overview && overview.length > 160 && (
          <button
            type="button"
            onClick={() => setPlotOpen((v) => !v)}
            className="mt-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
          >
            {plotOpen ? t("showLess") : t("showMore")}
          </button>
        )}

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
