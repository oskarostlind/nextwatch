"use client";

// Delade byggstenar för Snabbstart (docs/snabbstart.md, facit:
// docs/snabbstart-design/*.dc.html): bottenarket, avatarer med design-
// färgerna, inställningschipsen och små API-hjälpare. Allt här tål äldre
// server-svar (saknade fält/routes) utan att kasta.

import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { useTranslations } from "next-intl";
import Avatar from "@/app/components/ui/Avatar";
import { avatarUrl } from "@/lib/avatars";
import { presetChips, type PresetChip } from "@/lib/groupPresetChips";
import type { GroupSettings } from "@/lib/groupSettings";
import type { PresetDto, PresetListResp, PresetMember } from "@/lib/groupPresetTypes";

/* ---------- namn ---------- */

export type NamedUser = { displayName?: string | null; username?: string | null };

export function personName(u: NamedUser | null | undefined, fallback: string): string {
  return (u?.displayName ?? "").trim() || (u?.username ?? "").trim() || fallback;
}

/** "Sara" · "Sara och Jonas" · "Sara, Jonas +2" */
export function useNamesLine() {
  const t = useTranslations("group");
  return (names: string[]): string => {
    if (names.length === 0) return "";
    if (names.length === 1) return names[0];
    if (names.length === 2) return t("quick.namesTwo", { a: names[0], b: names[1] });
    return t("quick.namesMore", { a: names[0], b: names[1], n: names.length - 2 });
  };
}

/* ---------- avatarer ---------- */

// Designens initialcirklar (amber/sky/violet …, mörk text). Färgen följer
// användar-id:t så samma person har samma färg på alla kort.
const PALETTE = ["bg-amber-400", "bg-sky-400", "bg-violet-300", "bg-emerald-300", "bg-rose-300", "bg-orange-300"];

function paletteFor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/**
 * Rund avatar: vald avatar (Avatar-komponenten) när den finns, annars
 * designens färgade initialcirkel. `white` = du själv / avsändaren.
 */
export function PersonAvatar({
  id,
  name,
  avatarId,
  size = 32,
  white = false,
  ring = false,
  className = "",
}: {
  id: string;
  name: string;
  avatarId?: string | null;
  size?: number;
  white?: boolean;
  /** 2 px mörk ring (överlappande stapel). */
  ring?: boolean;
  className?: string;
}) {
  const ringCls = ring ? "border-2 border-[#0a0a0a]" : "";
  if (avatarUrl(avatarId)) {
    return (
      <span
        aria-hidden
        style={{ width: size, height: size }}
        className={`flex shrink-0 overflow-hidden rounded-full ${ringCls} ${className}`}
      >
        <Avatar avatarId={avatarId} name={name} size={size} />
      </span>
    );
  }
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
      className={`flex shrink-0 items-center justify-center rounded-full font-bold text-[#0a0a0a] ${
        white ? "bg-white" : paletteFor(id)
      } ${ringCls} ${className}`}
    >
      {initial}
    </span>
  );
}

/** Överlappande avatarstapel (designen: 32 px, −10 px överlapp). */
export function AvatarStack({
  people,
  size = 32,
  overlap = 10,
  max = 4,
}: {
  people: Array<{ id: string; name: string; avatarId?: string | null }>;
  size?: number;
  overlap?: number;
  max?: number;
}) {
  if (people.length === 0) return null;
  return (
    <span className="flex shrink-0" aria-hidden>
      {people.slice(0, max).map((p, i) => (
        <span key={p.id} style={i > 0 ? { marginLeft: -overlap } : undefined} className="flex">
          <PersonAvatar id={p.id} name={p.name} avatarId={p.avatarId} size={size} ring />
        </span>
      ))}
    </span>
  );
}

/* ---------- chips ---------- */

export function SettingsChips({
  settings,
  size,
  dense = false,
  strongBorder = false,
}: {
  settings: Partial<GroupSettings> | null | undefined;
  size: number | null | undefined;
  /** Arken har 5 px vertikal padding, korten 4 px (designen). */
  dense?: boolean;
  /** Inbjudningskortet: kant white/16 i stället för white/14. */
  strongBorder?: boolean;
}) {
  const t = useTranslations("group");
  const tg = useTranslations("genres");
  const label = (c: PresetChip): string => {
    switch (c.kind) {
      case "provider":
        return c.label;
      case "media":
        return c.value === "movie" ? t("quick.chips.movie") : t("quick.chips.tv");
      case "genre":
        // Genrerna är svenska identitetssträngar — översätt bara kända.
        return tg.has(c.genre) ? tg(c.genre) : c.genre;
      case "age":
        return c.cert === "0" ? t("quick.chips.ageAll") : t("quick.chips.ageFrom", { age: c.cert });
      case "match":
        return t("quick.chips.match", { need: c.need, of: c.of });
      case "more":
        return t("quick.chips.more", { n: c.count });
      case "auto":
        return t("quick.chips.auto");
    }
  };
  const chips = presetChips(settings, size);
  return (
    <ul className="flex flex-wrap items-center gap-1.5">
      {chips.map((c, i) => (
        <li
          key={`${c.kind}-${i}`}
          className={`rounded-full border px-2.5 text-xs text-white/85 ${dense ? "py-[5px]" : "py-1"} ${
            strongBorder ? "border-white/[0.16]" : "border-white/[0.14]"
          }`}
        >
          {label(c)}
        </li>
      ))}
    </ul>
  );
}

/* ---------- bottenark ---------- */

// Öppna ark i ordning — bara det översta reagerar på Escape (Ändra-arket
// ligger ovanpå Starta-arket; utan stacken stängde ett Escape båda).
const sheetStack: symbol[] = [];
const noopSubscribe = () => () => {};

/**
 * Bottenark i samma mönster som SaveSheet/PickSheet: portal till body,
 * `data-blocking-sheet` (VersionWatcher laddar inte om under det), stängs med
 * Escape och tryck på bakgrunden, låser bakgrundsscroll och lämnar tillbaka
 * fokus. Designen: neutral-900, rundning 24, padding 10/20/24, mellanrum 18.
 */
export function QuickSheet({
  open,
  onClose,
  label,
  labelledBy,
  z = 70,
  children,
}: {
  open: boolean;
  onClose: () => void;
  /** aria-label när rubriken inte kan pekas ut med labelledBy. */
  label?: string;
  labelledBy?: string;
  /** z-index (arket ovanpå ett annat ark behöver högre). */
  z?: number;
  children: React.ReactNode;
}) {
  const t = useTranslations("group");
  const panelRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const token = Symbol("sheet");
    sheetStack.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && sheetStack[sheetStack.length - 1] === token) {
        closeRef.current();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    lastFocused.current = document.activeElement as HTMLElement | null;
    // Vänta en frame så panelen hunnit monteras av AnimatePresence.
    const raf = requestAnimationFrame(() => panelRef.current?.focus());
    return () => {
      cancelAnimationFrame(raf);
      const idx = sheetStack.indexOf(token);
      if (idx >= 0) sheetStack.splice(idx, 1);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      lastFocused.current?.focus?.();
    };
  }, [open]);

  // Portalen skapas först efter hydreringen (servern renderar inget ark).
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);
  if (!mounted) return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          key="quick-sheet"
          data-blocking-sheet
          className="fixed inset-0 flex items-end justify-center"
          style={{ zIndex: z }}
        >
          <motion.button
            type="button"
            tabIndex={-1}
            aria-label={t("quick.close")}
            onClick={onClose}
            className="absolute inset-0 h-full w-full cursor-default bg-black/65 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
          />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={labelledBy ? undefined : label}
            aria-labelledby={labelledBy}
            tabIndex={-1}
            className="relative w-full max-w-md outline-none"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={{ type: "spring", stiffness: 340, damping: 34, mass: 0.9 }}
          >
            <div className="flex max-h-[92dvh] flex-col gap-[18px] overflow-y-auto overscroll-contain rounded-t-[24px] border border-b-0 border-white/10 bg-neutral-900 px-5 pb-[calc(env(safe-area-inset-bottom)+24px)] pt-2.5 text-white">
              <span aria-hidden className="h-1 w-10 shrink-0 self-center rounded-full bg-white/25" />
              {children}
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}

/** Stabilt id för aria-labelledby i ett ark. */
export function useSheetTitleId(prefix: string): string {
  return `${prefix}-${useId().replace(/:/g, "")}`;
}

/* ---------- kryssrad (Starta/Spara) ---------- */

export function PersonCheckRow({
  person,
  checked,
  onChange,
  size = 36,
  minH = 56,
  sub,
}: {
  person: { id: string; name: string; avatarId?: string | null };
  checked: boolean;
  onChange: (v: boolean) => void;
  size?: number;
  minH?: 52 | 56;
  sub?: React.ReactNode;
}) {
  return (
    <label
      className={`flex cursor-pointer items-center gap-3 rounded-[14px] border border-white/10 bg-white/[0.04] px-3.5 py-2 ${
        minH === 56 ? "min-h-14" : "min-h-[52px]"
      }`}
    >
      <PersonAvatar id={person.id} name={person.name} avatarId={person.avatarId} size={size} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{person.name}</span>
        {sub}
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="m-0 h-[22px] w-[22px] shrink-0 accent-cyan-400"
      />
    </label>
  );
}

/* ---------- API-hjälpare ---------- */

/** GET /api/group/presets. null = routen saknas/fel (äldre server) → visa inget. */
export async function fetchPresets(): Promise<{ presets: PresetDto[]; cap: number; premiumCap: number } | null> {
  try {
    const res = await fetch("/api/group/presets", { cache: "no-store" });
    if (!res.ok) return null;
    const j = (await res.json().catch(() => null)) as PresetListResp | null;
    if (!j || !j.ok || !Array.isArray(j.presets)) return null;
    // En snabbstart utan medlemmar kvar döljs (servern gör det också).
    return {
      presets: j.presets.filter((p) => Array.isArray(p.members) && p.members.length > 0),
      cap: j.cap,
      premiumCap: j.premiumCap,
    };
  } catch {
    return null;
  }
}

export type JsonResult<T> = { status: number; body: T | null };

export async function jsonRequest<T>(url: string, method: string, body?: unknown): Promise<JsonResult<T>> {
  try {
    const res = await fetch(url, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
    const j = (await res.json().catch(() => null)) as T | null;
    return { status: res.status, body: j };
  } catch {
    return { status: 0, body: null };
  }
}

/** Visningsnamn för en snabbstartsmedlem. */
export function memberName(m: PresetMember, fallback: string): string {
  return personName(m, fallback);
}

// Mitt användar-id (för att utesluta mig själv ur medlemslistor). Cachas per
// sidladdning — samma källa som GroupTab använder (/api/profile).
let meIdPromise: Promise<string | null> | null = null;
export function fetchMeUserId(): Promise<string | null> {
  if (!meIdPromise) {
    meIdPromise = fetch("/api/profile", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { profile?: { userId?: string } } | null) => j?.profile?.userId ?? null)
      .catch(() => null)
      .then((id) => {
        if (!id) meIdPromise = null; // försök igen nästa gång
        return id;
      });
  }
  return meIdPromise;
}
