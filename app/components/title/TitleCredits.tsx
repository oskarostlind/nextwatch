"use client";

// Regi/skapare + rollista med foton, och handlingen kortad till tre rader.
// Delas av ALLA ställen som visar ett filmkort (Discover, chatten, swipe-
// kortets baksida, gruppmatch, Watchlist, Välj åt mig) så att korten är lika.
// Tryck på en person öppnar Discover filtrerat på den personen.

import { useEffect, useState, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronRight } from "lucide-react";
import { PersonAvatar } from "@/app/components/title/PersonAvatar";
import type { CastMember, PersonRef, TitleCredits } from "@/lib/tmdbPeople";

type MediaType = "movie" | "tv";

// Rollistan ändras inte under en session: hämta en gång per titel.
const cache = new Map<string, TitleCredits>();
const inflight = new Map<string, Promise<TitleCredits | null>>();

function loadCredits(tmdbId: number, mediaType: MediaType): Promise<TitleCredits | null> {
  const key = `${mediaType}_${tmdbId}`;
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(key);
  if (pending) return pending;
  const p = fetch(`/api/tmdb/credits?id=${tmdbId}&type=${mediaType}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((c: (TitleCredits & { ok?: boolean }) | null) => {
      if (!c) return null;
      const v = { directors: c.directors ?? [], cast: c.cast ?? [] };
      cache.set(key, v);
      return v;
    })
    .catch(() => null)
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

export function useTitleCredits(tmdbId: number | null | undefined, mediaType: MediaType | null | undefined) {
  const key = tmdbId && mediaType ? `${mediaType}_${tmdbId}` : "";
  const [state, setState] = useState<{ key: string; credits: TitleCredits | null }>(() => ({
    key,
    credits: key ? cache.get(key) ?? null : null,
  }));
  useEffect(() => {
    if (!tmdbId || !mediaType) return;
    let active = true;
    void loadCredits(tmdbId, mediaType).then((c) => {
      if (active) setState({ key: `${mediaType}_${tmdbId}`, credits: c });
    });
    return () => {
      active = false;
    };
  }, [tmdbId, mediaType]);
  // Ett byte av titel får aldrig visa förra titelns rollista.
  return state.key === key ? state.credits : key ? cache.get(key) ?? null : null;
}

export function TitleCreditsBlock({
  tmdbId,
  mediaType,
  onPerson,
  compact = false,
  className = "",
}: {
  tmdbId: number;
  mediaType: MediaType;
  /** Utelämnad = öppna Discover filtrerat på personen. */
  onPerson?: (p: PersonRef, mediaType: MediaType) => void;
  /** Mindre foton, för swipe-kortets baksida och matchkortet. */
  compact?: boolean;
  className?: string;
}) {
  const t = useTranslations("discover");
  const router = useRouter();
  const credits = useTitleCredits(tmdbId, mediaType);
  const [allDirectors, setAllDirectors] = useState(false);
  if (!credits || (credits.directors.length === 0 && credits.cast.length === 0)) return null;

  const pick = (e: MouseEvent, p: PersonRef, role?: "directing") => {
    // Swipe- och matchkorten vänds vid klick: personen ska inte vända kortet.
    e.stopPropagation();
    const ref: PersonRef = { id: p.id, name: p.name, profile: p.profile, ...(role ? { role } : {}) };
    if (onPerson) return onPerson(ref, mediaType);
    const qs = new URLSearchParams({ person: String(p.id), personName: p.name, type: mediaType });
    if (p.profile) qs.set("personPhoto", p.profile);
    if (role) qs.set("personRole", role);
    router.push(`/discover?${qs.toString()}`);
  };
  const photo = compact ? 44 : 56;
  // Fyra får plats; fler (antologier) fälls ihop till tre + "+N".
  const DIRECTORS_SHOWN = 4;
  const collapsed = !allDirectors && credits.directors.length > DIRECTORS_SHOWN;
  const directors = collapsed ? credits.directors.slice(0, DIRECTORS_SHOWN - 1) : credits.directors;

  return (
    <div className={className} onClick={(e) => e.stopPropagation()}>
      {credits.directors.length > 0 && (
        <div>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-cyan-400/80">
            {mediaType === "tv" ? t("createdBy") : t("directedBy")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {directors.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={(e) => pick(e, d, "directing")}
                className={`inline-flex items-center gap-2 rounded-full border border-cyan-500/40 bg-cyan-500/10 py-0.5 pl-0.5 pr-2.5 font-semibold text-cyan-100 transition hover:bg-cyan-500/20 ${
                  compact ? "text-xs" : "text-sm"
                }`}
              >
                <PersonAvatar name={d.name} src={d.profile} size={compact ? 24 : 30} />
                {d.name}
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            ))}
            {collapsed && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAllDirectors(true);
                }}
                className={`inline-flex items-center rounded-full border border-cyan-500/40 px-3 py-0.5 font-semibold text-cyan-200 transition hover:bg-cyan-500/20 ${
                  compact ? "text-xs" : "text-sm"
                }`}
              >
                {t("moreDirectors", { count: credits.directors.length - directors.length })}
              </button>
            )}
          </div>
        </div>
      )}
      {credits.cast.length > 0 && (
        <div className={credits.directors.length > 0 ? "mt-3" : ""}>
          <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-cyan-400/80">{t("cast")}</p>
          {/* compact (swipe-/matchkortet): radbryt i stället för sidledes
              scroll — en sidledes scrollyta åt upp swipen på kortet. */}
          <div
            className={
              compact
                ? "-mx-1 flex flex-wrap gap-1.5 px-1 pb-1"
                : "-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            }
          >
            {credits.cast.map((c: CastMember) => (
              <button
                key={c.id}
                type="button"
                onClick={(e) => pick(e, c)}
                className="flex shrink-0 flex-col items-center gap-1 rounded-xl py-1 text-center transition hover:bg-white/5"
                style={{ width: photo + 12 }}
              >
                <PersonAvatar name={c.name} src={c.profile} size={photo} />
                <span className="line-clamp-2 text-[11px] font-medium leading-tight text-neutral-100">{c.name}</span>
                {c.character && !compact && (
                  <span className="line-clamp-1 text-[10px] leading-tight text-neutral-500">{c.character}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Handlingen, kortad till tre rader med Visa mer — rollistan säger oftast mer. */
export function ClampedPlot({
  text,
  fallback,
  className = "",
}: {
  text: string | null | undefined;
  fallback: string;
  className?: string;
}) {
  const t = useTranslations("discover");
  const [open, setOpen] = useState(false);
  const body = text?.trim() || "";
  return (
    <div className={className}>
      <p className={`text-sm leading-relaxed ${open ? "" : "line-clamp-3"}`}>{body || fallback}</p>
      {body.length > 160 && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          className="mt-1 text-xs font-semibold text-cyan-300 hover:text-cyan-200"
        >
          {open ? t("showLess") : t("showMore")}
        </button>
      )}
    </div>
  );
}
