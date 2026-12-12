"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Image from "next/image";
import dynamic from "next/dynamic";
import { Bookmark, BookmarkCheck, Search, Send, Star } from "lucide-react";
import { PageHeader, Button, Note, fieldClass } from "../components/ui/kit";
import MediaFilters, { type MediaTypeFilter } from "../components/discover/MediaFilters";
import type { ShareItem } from "../components/client/ShareTitleModal";
import PosterImage from "../components/ui/PosterImage";
import { PosterGridSkeleton } from "../components/ui/Skeletons";
import WatchNowButton from "../components/watch/WatchNowButton";
import {
  bestWatchUrl,
  isPaidOnly,
  providerGroupsFor,
  providerWatchUrl,
  type WatchProviders as Providers,
} from "@/lib/watchLinks";
import { useSwipeSettings } from "../components/client/SwipeSettingsProvider";
import { markTitleRated } from "@/lib/swipeDeckStore";
import { toggleKeywordGroup } from "@/lib/subgenres";
import { useTranslations } from "next-intl";

// Modalerna renderas bara bakom booleskt state — håll dem utanför
// förstaladdningens bundle. ssr:false: rena klientkomponenter.
const RatingModal = dynamic(() => import("../components/client/RatingModal"), { ssr: false });
const ShareTitleModal = dynamic(() => import("../components/client/ShareTitleModal"), { ssr: false });
const Modal = dynamic(() => import("../components/ui/Modal"), { ssr: false });

type Item = {
  id: number;
  mediaType: "movie" | "tv";
  title: string;
  posterPath: string | null;
  year: string | null;
  voteAverage: number | null;
};

type SearchHit = {
  id: number;
  title: string;
  year: string;
  poster: string | null;
  voteAverage?: number | null;
};

type ApiOk = { ok: true; page: number; totalPages: number; items: Item[] };
type ApiErr = { ok: false; error: string };

type ProvidersResp = { ok: boolean; region?: string; providers: Providers | null };

type Detail = { overview?: string; voteAverage?: number | null };

function fmtRating(v: number | null) {
  if (v == null) return "–";
  return (Math.round(v * 10) / 10).toFixed(1);
}

function posterSrc(posterPath: string | null, size: "w342" | "w500" = "w342") {
  if (!posterPath) return null;
  if (posterPath.startsWith("http")) return posterPath;
  return `https://image.tmdb.org/t/p/${size}${posterPath}`;
}

function itemToShareItem(it: Item): ShareItem {
  return {
    tmdbId: it.id,
    mediaType: it.mediaType,
    title: it.title,
    year: it.year,
    poster: posterSrc(it.posterPath, "w500"),
  };
}

function searchHitToItem(hit: SearchHit, mediaType: MediaTypeFilter): Item {
  return {
    id: hit.id,
    mediaType,
    title: hit.title,
    posterPath: hit.poster,
    year: hit.year || null,
    voteAverage: hit.voteAverage ?? null,
  };
}

async function fetchProviders(id: number, mediaType: "movie" | "tv"): Promise<ProvidersResp> {
  const res = await fetch(`/api/tmdb/watch-providers?id=${id}&type=${mediaType}`, { cache: "no-store" });
  return (await res.json()) as ProvidersResp;
}

async function fetchDetail(id: number, mediaType: "movie" | "tv"): Promise<Detail> {
  const res = await fetch(`/api/watchlist/detail?id=${id}&type=${mediaType}`, { cache: "no-store" });
  if (!res.ok) return {};
  return (await res.json()) as Detail;
}

export default function DiscoverPage() {
  const t = useTranslations("discover");
  const tw = useTranslations("watch");
  const { showPaidOptions } = useSwipeSettings();
  const [type, setType] = useState<MediaTypeFilter>("movie");
  const [sort, setSort] = useState("popularity.desc");
  const [genres, setGenres] = useState<string[]>([]);
  // Sub-genre-filtrering (TMDB keyword-id:n, se lib/subgenres.ts). Ephemer
  // UI-state — sparas inte, precis som resten av Discover-filtren.
  const [keywordIds, setKeywordIds] = useState<number[]>([]);
  const [page, setPage] = useState(1);
  // Sentinel högst upp i listan. scrollIntoView scrollar den container som
  // faktiskt scrollar (discover-mainen har egen overflow-y-auto) — så ett
  // sidbyte tar dig till toppen i stället för att lämna dig kvar på botten.
  const topRef = useRef<HTMLDivElement>(null);
  const scrollToTop = () => topRef.current?.scrollIntoView({ block: "start" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);

  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);

  const [active, setActive] = useState<Item | null>(null);
  const [providers, setProviders] = useState<Providers | null>(null);
  const [detail, setDetail] = useState<Detail>({});
  const [modalLoading, setModalLoading] = useState(false);

  const [rateTarget, setRateTarget] = useState<Item | null>(null);
  const [shareItem, setShareItem] = useState<ShareItem | null>(null);
  const [rateSaving, setRateSaving] = useState(false);
  const [userRatings, setUserRatings] = useState<Record<string, number>>({});
  // Titlar sparade i watchlisten under den här sessionen (nyckel mediaType_id).
  const [savedKeys, setSavedKeys] = useState<Record<string, true>>({});
  const [savingKeys, setSavingKeys] = useState<Record<string, true>>({});

  const isSearching = debouncedQ.trim().length >= 2;

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let ignore = false;
    (async () => {
      setBusy(true);
      setErr(null);
      try {
        const qs = new URLSearchParams({
          type,
          page: String(page),
          sort_by: sort,
        });
        if (genres.length) qs.set("with_genres", genres.join(","));
        if (keywordIds.length) qs.set("with_keywords", keywordIds.join(","));
        const r = await fetch(`/api/tmdb/discover?${qs.toString()}`, { cache: "no-store" });
        const j = (await r.json()) as ApiOk | ApiErr;
        if (ignore) return;
        if (!j.ok) throw new Error(j.error);
        setItems(j.items);
      } catch (e) {
        if (!ignore) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!ignore) setBusy(false);
      }
    })();
    return () => {
      ignore = true;
    };
  }, [type, sort, genres, keywordIds, page]);

  useEffect(() => {
    const needle = debouncedQ.trim();
    if (needle.length < 2) {
      setSearchResults([]);
      setSearchBusy(false);
      return;
    }

    let ignore = false;
    (async () => {
      setSearchBusy(true);
      try {
        const r = await fetch(
          `/api/tmdb/search?q=${encodeURIComponent(needle)}&type=${type}&limit=20`,
          { cache: "no-store" }
        );
        const j = (await r.json()) as { ok: boolean; results?: SearchHit[]; message?: string };
        if (ignore) return;
        if (!j.ok) throw new Error(j.message ?? t("searchFailed"));
        setSearchResults(j.results ?? []);
      } catch (e) {
        if (!ignore) {
          setSearchResults([]);
          setErr(e instanceof Error ? e.message : String(e));
        }
      } finally {
        if (!ignore) setSearchBusy(false);
      }
    })();

    return () => {
      ignore = true;
    };
    // t() är stabil per språk/namnrymd (next-intl memoiserar den). Att lägga
    // den i deps skulle bara riskera en extra hämtning vid språkbyte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedQ, type]);

  const openItem = useCallback(async (it: Item) => {
    setActive(it);
    setModalLoading(true);
    try {
      const [p, d] = await Promise.all([fetchProviders(it.id, it.mediaType), fetchDetail(it.id, it.mediaType)]);
      setProviders(p.ok ? p.providers : null);
      setDetail(d);
    } finally {
      setModalLoading(false);
    }
  }, []);

  const closeModal = useCallback(() => {
    setActive(null);
    setProviders(null);
    setDetail({});
  }, []);

  const providerGroups = useMemo(
    () => providerGroupsFor(providers, showPaidOptions),
    [providers, showPaidOptions]
  );

  const paidOnly = useMemo(() => isPaidOnly(providers, showPaidOptions), [providers, showPaidOptions]);

  const watchUrl = useMemo(() => {
    if (!active) return undefined;
    return bestWatchUrl(providers, active.title, showPaidOptions);
  }, [providers, active, showPaidOptions]);

  function toggleGenre(id: string) {
    setPage(1);
    setGenres((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleKeywordIds(ids: number[]) {
    setPage(1);
    setKeywordIds((prev) => toggleKeywordGroup(prev, ids));
  }

  // Samma skrivning som "Spara" i Välj åt mig / swipe-like (/api/watchlist/like),
  // idempotent — en redan sparad titel ger bara ok tillbaka.
  async function addToWatchlist(it: Item) {
    const key = `${it.mediaType}_${it.id}`;
    if (savedKeys[key] || savingKeys[key]) return;
    setSavingKeys((prev) => ({ ...prev, [key]: true }));
    try {
      const res = await fetch("/api/watchlist/like", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          tmdbId: it.id,
          mediaType: it.mediaType,
          title: it.title,
          year: it.year,
          poster: posterSrc(it.posterPath, "w500"),
        }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setSavedKeys((prev) => ({ ...prev, [key]: true }));
    } catch {
      setErr(t("watchlistFailed"));
    } finally {
      setSavingKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  }

  function submitRating(rating: number) {
    const it = rateTarget;
    if (!it) return;
    setRateSaving(true);
    // Betygsatt titel ska aldrig tillbaka i swipen — rensa ur ev. cachad lek.
    markTitleRated(it.id, it.mediaType);
    void fetch("/api/ratings/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ tmdbId: it.id, mediaType: it.mediaType, rating }),
    })
      .then((res) => {
        if (res.ok) {
          setUserRatings((prev) => ({ ...prev, [`${it.mediaType}_${it.id}`]: rating }));
        }
      })
      .finally(() => {
        setRateSaving(false);
        setRateTarget(null);
      });
  }

  const displayItems = isSearching ? searchResults.map((hit) => searchHitToItem(hit, type)) : items;

  function renderCard(it: Item) {
    const key = `${it.mediaType}_${it.id}`;
    const userRating = userRatings[key];
    const src = posterSrc(it.posterPath);

    return (
      <div
        key={key}
        className="group relative overflow-hidden rounded-xl border border-white/10 transition hover:ring-2 hover:ring-cyan-500/60"
      >
        <button type="button" onClick={() => openItem(it)} className="relative block w-full text-left" title={it.title}>
          {src ? (
            <PosterImage
              src={src}
              alt={it.title}
              width={342}
              height={513}
              className="aspect-[2/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
            />
          ) : (
            <div className="flex aspect-[2/3] w-full items-center justify-center bg-white/5 p-2 text-center text-xs text-neutral-400">
              {it.title}
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent p-2 text-[12px]">
            <div className="truncate font-medium">{it.title}</div>
            <div className="flex items-center justify-between opacity-90">
              <span>{it.year ?? "—"}</span>
              <span>★ {fmtRating(it.voteAverage)}</span>
            </div>
          </div>
        </button>
        {typeof userRating === "number" ? (
          <div className="absolute left-1.5 top-1.5 z-10 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-emerald-300 backdrop-blur">
            Ditt: {userRating}
          </div>
        ) : null}
        <button
          type="button"
          aria-label={t("rate")}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setRateTarget(it);
          }}
          className="absolute right-1.5 top-1.5 z-10 rounded-full bg-black/60 p-2.5 text-amber-300 backdrop-blur transition after:absolute after:-inset-1 hover:bg-amber-500/30 hover:text-amber-200"
        >
          <Star className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={t("tipFriend")}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setShareItem(itemToShareItem(it));
          }}
          className="absolute right-1.5 top-12 z-10 rounded-full bg-black/60 p-2.5 text-neutral-300 backdrop-blur transition after:absolute after:-inset-1 hover:bg-cyan-500 hover:text-black"
        >
          <Send className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label={savedKeys[key] ? t("inWatchlist") : t("addToWatchlist")}
          disabled={Boolean(savedKeys[key]) || Boolean(savingKeys[key])}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void addToWatchlist(it);
          }}
          className={`absolute right-1.5 top-[5.625rem] z-10 rounded-full p-2.5 backdrop-blur transition after:absolute after:-inset-1 ${
            savedKeys[key]
              ? "bg-emerald-500/25 text-emerald-300"
              : "bg-black/60 text-neutral-300 hover:bg-emerald-500 hover:text-black"
          }`}
        >
          {savedKeys[key] ? <BookmarkCheck className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
        </button>
      </div>
    );
  }

  return (
    <main className="mx-auto flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-4 py-6">
      <div ref={topRef} />
      <PageHeader eyebrow={t("eyebrow")} title={t("title")} subtitle={t("subtitle")} />

      <MediaFilters
        type={type}
        onTypeChange={(t) => {
          setType(t);
          setPage(1);
          setGenres([]);
          setKeywordIds([]);
        }}
        sort={sort}
        onSortChange={(s) => {
          setSort(s);
          setPage(1);
        }}
        genres={genres}
        onToggleGenre={toggleGenre}
        keywordIds={keywordIds}
        onToggleKeywordIds={toggleKeywordIds}
        mode="discover"
        layoutId="discover-type"
      />

      <div className="mb-4">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("searchPlaceholder")}
          className={`${fieldClass} text-sm`}
        />
      </div>

      {err && (
        <div className="mb-3">
          <Note tone="error">{err}</Note>
        </div>
      )}
      {(busy || searchBusy) && displayItems.length > 0 && (
        <div className="mb-3 text-sm text-neutral-400">{t("loading")}</div>
      )}

      {/* Förstaladdning (och tom sökning) får skelett i stället för naken text. */}
      {(busy || searchBusy) && displayItems.length === 0 ? (
        <PosterGridSkeleton />
      ) : isSearching && !searchBusy && displayItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] py-8 text-center">
          <Search className="mx-auto mb-2 h-10 w-10 text-white/20" />
          <p className="text-neutral-400">{t("noResults", { query: debouncedQ.trim() })}</p>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6">
          {displayItems.map((it) => renderCard(it))}
        </div>
      )}

      {!isSearching && (
        <div className="mt-4 flex items-center justify-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setPage((p) => Math.max(1, p - 1));
              scrollToTop();
            }}
            disabled={page === 1}
          >
            {t("prev")}
          </Button>
          <span className="text-sm text-neutral-400">Sida {page}</span>
          <Button
            variant="secondary"
            onClick={() => {
              setPage((p) => p + 1);
              scrollToTop();
            }}
          >
            {t("next")}
          </Button>
        </div>
      )}

      <Modal open={Boolean(active)} onClose={closeModal} labelledBy="discover-modal-title">
        {active && (
          <div className="flex flex-col gap-4 md:flex-row">
            <div className="relative mx-auto h-[320px] w-[220px] shrink-0 overflow-hidden rounded-2xl md:mx-0">
              {posterSrc(active.posterPath, "w500") ? (
                <Image
                  src={posterSrc(active.posterPath, "w500")!}
                  alt={active.title}
                  fill
                  sizes="220px"
                  className="object-cover"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-neutral-800 p-4 text-center text-sm text-neutral-400">
                  {active.title}
                </div>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <h2 id="discover-modal-title" className="text-xl font-bold text-white">
                {active.title}
                {active.year ? ` (${active.year})` : ""}
              </h2>
              <p className="mt-1 text-sm text-neutral-300">
                {(() => {
                  // Sökträffar och äldre klienter kan sakna betyget — då tar vi det ur detaljhämtningen.
                  const v = active.voteAverage ?? detail.voteAverage ?? null;
                  if (v != null) return t("ratingValue", { value: fmtRating(v) });
                  return modalLoading ? "\u00a0" : t("noRating");
                })()}
              </p>

              <p className="mt-3 text-sm leading-relaxed text-neutral-200">
                {modalLoading ? t("loadingInfo") : detail.overview || t("noDescription")}
              </p>

              <div className="mt-4 space-y-3">
                {providerGroups.length === 0 && !modalLoading && (
                  <p className="text-sm text-neutral-400">
                    {paidOnly ? tw("paidOnly") : t("noStreamingData")}
                  </p>
                )}
                {providerGroups.map(({ labelKey, list }) => (
                  <div key={labelKey}>
                    <p className="mb-2 text-xs uppercase tracking-widest text-cyan-400/80">{tw(`group.${labelKey}`)}</p>
                    <div className="flex flex-wrap items-center gap-2">
                      {list.map((p) => {
                        const href = providerWatchUrl(p.provider_name, active.title);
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
                  follow={modalLoading ? undefined : { tmdbId: active.id, mediaType: active.mediaType, title: active.title }}
                />
                {(() => {
                  const key = `${active.mediaType}_${active.id}`;
                  const saved = Boolean(savedKeys[key]);
                  return (
                    <button
                      type="button"
                      disabled={saved || Boolean(savingKeys[key])}
                      onClick={() => void addToWatchlist(active)}
                      className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition disabled:cursor-default ${
                        saved
                          ? "border-emerald-400/30 bg-emerald-400/10 text-emerald-300"
                          : "border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-60"
                      }`}
                    >
                      {saved ? <BookmarkCheck className="h-4 w-4" /> : <Bookmark className="h-4 w-4" />}
                      {saved ? t("inWatchlist") : t("addToWatchlist")}
                    </button>
                  );
                })()}
                <button
                  type="button"
                  onClick={() => {
                    closeModal();
                    setRateTarget(active);
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-200 transition hover:bg-amber-500/20"
                >
                  <Star className="h-4 w-4" />
                  Betygsätt
                  {typeof userRatings[`${active.mediaType}_${active.id}`] === "number"
                    ? ` (${userRatings[`${active.mediaType}_${active.id}`]}/10)`
                    : ""}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const it = active;
                    closeModal();
                    setShareItem(itemToShareItem(it));
                  }}
                  className="inline-flex items-center gap-2 rounded-xl border border-cyan-500/40 bg-cyan-500/10 px-4 py-2.5 text-sm font-semibold text-cyan-200 transition hover:bg-cyan-500/20"
                >
                  <Send className="h-4 w-4" />
                  {t("tipFriend")}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <ShareTitleModal open={shareItem !== null} item={shareItem} onClose={() => setShareItem(null)} />

      <RatingModal
        open={rateTarget !== null}
        item={
          rateTarget
            ? {
                tmdbId: rateTarget.id,
                mediaType: rateTarget.mediaType,
                title: rateTarget.title,
                year: rateTarget.year,
                poster: posterSrc(rateTarget.posterPath),
              }
            : null
        }
        heading={t("ratingHeading")}
        skipLabel={t("cancel")}
        saving={rateSaving}
        initialRating={rateTarget ? userRatings[`${rateTarget.mediaType}_${rateTarget.id}`] : undefined}
        onRate={submitRating}
        onSkip={() => setRateTarget(null)}
      />
    </main>
  );
}
