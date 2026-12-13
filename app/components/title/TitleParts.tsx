"use client";

// Byggstenarna i filmkortet. Samma delar används överallt där en titel visas i
// detalj — swipe-kortets baksida (solo och grupp), Discover, Watchlist,
// gruppens matcher, filmchatten och "Välj åt mig" — så att betyget, tjänsterna
// och knapparna ser likadana ut och heter samma sak oavsett var kortet öppnas
// (UI-genomgången 2026-12-12 hittade sex olika varianter).
//
//   RatingBadge    ★ 8.7, aldrig "8.7 / 10" eller "Betyg: 8.7"
//   TitleMeta      betyg + genrer + speltid på en rad
//   ProviderGroups tjänstechips grupperade som "Streama" / "Hyr eller köp"
//   TitleActions   huvudknappen "Kolla på <tjänst>" + Spara, Betygsätt,
//                  Tipsa en vän, Trailer — alltid i den ordningen

import { useState, type ReactNode } from "react";
import Image from "next/image";
import { Bookmark, BookmarkCheck, Play, Send, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import WatchNowButton, { type FollowItem } from "@/app/components/watch/WatchNowButton";
import TrailerModal from "@/app/components/watch/TrailerModal";
import type { Trailer } from "@/lib/tmdbVideos";
import { providerWatchUrl, type ProviderGroup } from "@/lib/watchLinks";

export function fmtVote(v: number): string {
  return (Math.round(v * 10) / 10).toFixed(1);
}

/** ★ 8.7 — visas inte alls utan röster (0 = inga röster, inte noll i betyg). */
export function RatingBadge({ value, className = "" }: { value: number | null | undefined; className?: string }) {
  if (typeof value !== "number" || !(value > 0)) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-0.5 text-xs font-semibold text-emerald-300 ring-1 ring-emerald-400/40 ${className}`}
    >
      ★ {fmtVote(value)}
    </span>
  );
}

/** "2 h 7 min", "45 min/avsnitt" — null utan speltid. */
export function useRuntimeText() {
  const t = useTranslations("titleCard");
  return (min: number | null | undefined, mediaType: "movie" | "tv"): string | null => {
    if (!min || min <= 0) return null;
    if (mediaType === "tv") return t("runtimeEpisode", { min });
    if (min < 60) return t("runtime", { min });
    return t("runtimeHm", { h: Math.floor(min / 60), m: min % 60 });
  };
}

/** Betyg + genrer + speltid på en rad. Ditt eget betyg som eget märke. */
export function TitleMeta({
  rating,
  userRating,
  genres,
  runtimeMin,
  mediaType,
  maxGenres = 3,
  className = "",
}: {
  rating?: number | null;
  userRating?: number | null;
  genres?: string[] | null;
  runtimeMin?: number | null;
  mediaType: "movie" | "tv";
  maxGenres?: number;
  className?: string;
}) {
  const t = useTranslations("titleCard");
  const runtimeText = useRuntimeText();
  const text = [...(genres ?? []).slice(0, maxGenres), runtimeText(runtimeMin, mediaType)].filter(Boolean).join(" · ");
  const hasRating = typeof rating === "number" && rating > 0;
  if (!hasRating && !text && typeof userRating !== "number") return null;
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <RatingBadge value={rating} />
      {typeof userRating === "number" ? (
        <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/10 px-2 py-0.5 text-xs font-semibold text-amber-200 ring-1 ring-amber-300/30">
          <Star className="h-3 w-3 fill-current" aria-hidden />
          {t("yourRating", { rating: userRating })}
        </span>
      ) : null}
      {text ? <span className="text-[13px] text-white/60">{text}</span> : null}
    </div>
  );
}

/** Tjänstechips grupperade som "Streama" / "Hyr eller köp". */
export function ProviderGroups({
  groups,
  title,
  onOpen,
  className = "",
}: {
  groups: ProviderGroup[];
  title: string;
  /** Mätning när en tjänst öppnas. */
  onOpen?: (provider: string) => void;
  className?: string;
}) {
  const tw = useTranslations("watch");
  if (groups.length === 0) return null;
  return (
    <div className={`space-y-2 ${className}`} onClick={(e) => e.stopPropagation()}>
      {groups.map(({ labelKey, list }) => (
        <div key={labelKey}>
          <p className="mb-1 text-[10px] font-semibold uppercase tracking-widest text-cyan-400/70">
            {tw(`group.${labelKey}`)}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {list.map((p) => {
              const href = providerWatchUrl(p.provider_name, title);
              const inner = (
                <>
                  {p.logo_path ? (
                    <span className="relative inline-block h-4 w-4 overflow-hidden rounded">
                      <Image
                        src={`https://image.tmdb.org/t/p/w92${p.logo_path}`}
                        alt=""
                        fill
                        sizes="16px"
                        className="object-contain"
                      />
                    </span>
                  ) : null}
                  <span className="text-[12px]">{p.provider_name}</span>
                </>
              );
              const cls =
                "inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-neutral-200";
              return href ? (
                <a
                  key={p.provider_name}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${cls} transition hover:border-cyan-400/40 hover:bg-cyan-400/10`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpen?.(p.provider_name);
                  }}
                >
                  {inner}
                </a>
              ) : (
                <span key={p.provider_name} className={cls}>
                  {inner}
                </span>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

type SecondaryProps = {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: "idle" | "saved" | "rated";
  compact?: boolean;
};

function SecondaryButton({ icon, label, onClick, disabled, tone = "idle", compact }: SecondaryProps) {
  const toneCls =
    tone === "saved"
      ? "border-emerald-400/25 bg-emerald-400/10 text-emerald-300"
      : tone === "rated"
        ? "border-amber-300/25 bg-amber-300/10 text-amber-200"
        : "border-white/10 bg-white/[0.05] text-white/85 hover:bg-white/10";
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      disabled={disabled}
      className={`flex min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 font-medium transition active:scale-[0.97] disabled:cursor-default disabled:active:scale-100 ${
        compact ? "min-h-[50px] text-[11px]" : "min-h-[60px] text-[12px]"
      } ${toneCls}`}
    >
      {icon}
      {/* Två rader hellre än "Send to a …" när fyra knappar delar en mobilbredd. */}
      <span className="line-clamp-2 max-w-full text-center leading-tight">{label}</span>
    </button>
  );
}

export type TitleActionsProps = {
  title: string;
  /** Huvudknappen. null/undefined url → "Bevaka" (via follow) eller ingen knapp. */
  watch?: { url?: string; service?: string | null } | null;
  follow?: FollowItem;
  /** Göm huvudknappen helt (t.ex. osläppta titlar). */
  hideWatch?: boolean;
  onWatch?: () => void;
  saved?: boolean;
  saving?: boolean;
  onSave?: () => void;
  userRating?: number | null;
  onRate?: () => void;
  onShare?: () => void;
  trailer?: Trailer | null;
  onTrailer?: () => void;
  /** Mindre knappar — swipe-kortets baksida. */
  compact?: boolean;
  className?: string;
};

/**
 * Huvudknappen + upp till fyra lika knappar. Spara, Betygsätt, Tipsa en vän,
 * Trailer — alltid i den ordningen; de som saknar handler (eller trailer)
 * utelämnas och resten delar bredden.
 */
export function TitleActions({
  title,
  watch,
  follow,
  hideWatch,
  onWatch,
  saved,
  saving,
  onSave,
  userRating,
  onRate,
  onShare,
  trailer,
  onTrailer,
  compact,
  className = "",
}: TitleActionsProps) {
  const t = useTranslations("titleCard");
  const [trailerOpen, setTrailerOpen] = useState(false);
  const iconCls = compact ? "h-4 w-4" : "h-5 w-5";

  const secondary: SecondaryProps[] = [];
  if (onSave) {
    secondary.push({
      icon: saved ? <BookmarkCheck className={iconCls} aria-hidden /> : <Bookmark className={iconCls} aria-hidden />,
      label: saved ? t("saved") : t("save"),
      onClick: onSave,
      disabled: saved || saving,
      tone: saved ? "saved" : "idle",
    });
  }
  if (onRate) {
    const rated = typeof userRating === "number";
    secondary.push({
      icon: <Star className={`${iconCls} ${rated ? "fill-current" : ""}`} aria-hidden />,
      label: rated ? t("yourRating", { rating: userRating as number }) : t("rate"),
      onClick: onRate,
      tone: rated ? "rated" : "idle",
    });
  }
  if (onShare) {
    secondary.push({ icon: <Send className={iconCls} aria-hidden />, label: t("share"), onClick: onShare });
  }
  if (trailer) {
    secondary.push({
      icon: <Play className={`${iconCls} fill-current`} aria-hidden />,
      label: t("trailer"),
      onClick: () => {
        onTrailer?.();
        setTrailerOpen(true);
      },
    });
  }

  const cols = ["grid-cols-1", "grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-4"][secondary.length];
  const showWatch = !hideWatch && (Boolean(watch?.url) || Boolean(follow));

  return (
    <div className={`space-y-2 ${className}`} onClick={(e) => e.stopPropagation()}>
      {showWatch ? (
        <WatchNowButton
          url={watch?.url}
          follow={follow}
          label={watch?.service ? t("watchOn", { service: watch.service }) : t("watchNow")}
          onClick={onWatch}
          className={`w-full gap-2 font-semibold ${compact ? "min-h-10" : "min-h-12 text-[15px]"}`}
        />
      ) : null}
      {secondary.length > 0 ? (
        <div className={`grid gap-2 ${cols}`}>
          {secondary.map((b) => (
            <SecondaryButton key={b.label} {...b} compact={compact} />
          ))}
        </div>
      ) : null}
      {trailer ? (
        <TrailerModal open={trailerOpen} trailer={trailer} title={title} onClose={() => setTrailerOpen(false)} />
      ) : null}
    </div>
  );
}
