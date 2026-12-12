"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { Bookmark, BookmarkCheck, Search, Send, Star, UserRound, X } from "lucide-react";
import { PageHeader, Button, Note, fieldClass } from "../components/ui/kit";
import MediaFilters, { type MediaTypeFilter } from "../components/discover/MediaFilters";
import type { ShareItem } from "../components/client/ShareTitleModal";
import PosterImage from "../components/ui/PosterImage";
import { PosterGridSkeleton } from "../components/ui/Skeletons";
import TitleDetailCard from "../components/title/TitleDetailCard";
import PersonFilterSheet, { PersonAvatar } from "../components/discover/PersonFilterSheet";
import type { PersonRef } from "@/lib/tmdbPeople";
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

export default function DiscoverPage() {
  const t = useTranslations("discover");
  const [type, setType] = useState<MediaTypeFilter>("movie");
  const [sort, setSort] = useState("popularity.desc");
  const [genres, setGenres] = useState<string[]>([]);
  // Sub-genre-filtrering (TMDB keyword-id:n, se lib/subgenres.ts). Ephemer
  // UI-state — sparas inte, precis som resten av Discover-filtren.
  const [keywordIds, setKeywordIds] = useState<number[]>([]);
  // Personfilter (skådis/regi), max 3 — alla måste vara med i titeln.
  const [people, setPeople] = useState<PersonRef[]>([]);
  const [personSheetOpen, setPersonSheetOpen] = useState(false);
  const peopleKey = people.map((p) => p.id).join(",");
  const [page, setPage] = useState(1);
  // Sentinel högst upp i listan. scrollIntoView scrollar den container som
  // faktiskt scrollar (discover-mainen har egen overflow-y-auto) — så ett
  // sidbyte tar dig till toppen i stället för att lämna dig kvar på botten.
  const topRef = useRef<HTMLDivElement>(null);
  const scrollToTop = () => topRef.current?.scrollIntoView({ block: "start" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [totalPages, setTotalPages] = useState(1);

  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);

  const [active, setActive] = useState<Item | null>(null);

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
        if (peopleKey) qs.set("with_people", peopleKey);
        const r = await fetch(`/api/tmdb/discover?${qs.toString()}`, { cache: "no-store" });
        const j = (await r.json()) as ApiOk | ApiErr;
        if (ignore) return;
        if (!j.ok) throw new Error(j.error);
        setItems(j.items);
        setTotalPages(Math.max(1, j.totalPages || 1));
      } catch (e) {
        if (!ignore) setErr(e instanceof Error ? e.message : String(e));
      } finally {
        if (!ignore) setBusy(false);
      }
    })();
    return () => {
      ignore = true;
    };
  }, [type, sort, genres, keywordIds, peopleKey, page]);

  // Djuplänk från filmkortet på andra sidor: /discover?person=ID&personName=…&type=…
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const id = Number(sp.get("person"));
    if (!Number.isInteger(id) || id <= 0) return;
    const t0 = sp.get("type");
    if (t0 === "movie" || t0 === "tv") setType(t0);
    setPeople([{ id, name: sp.get("personName") || "", profile: null }]);
    // Rensa adressen så en omladdning inte låser filtret.
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const addPerson = useCallback((p: PersonRef) => {
    setPage(1);
    setPeople((prev) => (prev.some((x) => x.id === p.id) ? prev : [...prev, p].slice(-3)));
  }, []);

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

  const openItem = useCallback((it: Item) => setActive(it), []);
  const closeModal = useCallback(() => setActive(null), []);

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

      <div className="-mt-1 mb-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setPersonSheetOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/50 bg-cyan-500/10 px-3.5 py-2 text-sm font-semibold text-cyan-100 transition hover:bg-cyan-500/20"
        >
          <UserRound className="h-4 w-4" aria-hidden />
          {t("person")}
        </button>
        {people.map((p) => (
          <span
            key={p.id}
            className="inline-flex items-center gap-2 rounded-full bg-white py-1 pl-1 pr-1.5 text-[13px] font-semibold text-black"
          >
            <PersonAvatar name={p.name || "?"} src={p.profile} size={26} />
            {p.name}
            <button
              type="button"
              aria-label={t("removePerson", { name: p.name })}
              onClick={() => {
                setPage(1);
                setPeople((prev) => prev.filter((x) => x.id !== p.id));
              }}
              className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-black/10 transition hover:bg-black/20"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
      </div>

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
            disabled={page >= totalPages}
          >
            {t("next")}
          </Button>
        </div>
      )}

      <Modal open={Boolean(active)} onClose={closeModal} labelledBy="discover-modal-title">
        {active && (
          <TitleDetailCard
            item={{
              tmdbId: active.id,
              mediaType: active.mediaType,
              title: active.title,
              year: active.year,
              poster: posterSrc(active.posterPath, "w500"),
              voteAverage: active.voteAverage,
            }}
            headingId="discover-modal-title"
            saved={Boolean(savedKeys[`${active.mediaType}_${active.id}`])}
            saving={Boolean(savingKeys[`${active.mediaType}_${active.id}`])}
            onSave={() => void addToWatchlist(active)}
            userRating={userRatings[`${active.mediaType}_${active.id}`]}
            onRate={() => {
              closeModal();
              setRateTarget(active);
            }}
            onShare={() => {
              const it = active;
              closeModal();
              setShareItem(itemToShareItem(it));
            }}
            onPerson={(p, mt) => {
              closeModal();
              setQ("");
              if (mt !== type) {
                setType(mt);
                setGenres([]);
                setKeywordIds([]);
              }
              setPage(1);
              setPeople([p]);
              scrollToTop();
            }}
          />
        )}
      </Modal>

      <PersonFilterSheet
        open={personSheetOpen}
        onClose={() => setPersonSheetOpen(false)}
        onPick={(p) => {
          setPersonSheetOpen(false);
          setQ("");
          addPerson(p);
        }}
      />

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
