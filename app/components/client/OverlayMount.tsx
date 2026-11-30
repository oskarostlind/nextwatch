"use client";

import { useEffect, useRef, useState } from "react";
import MatchOverlay, { type GroupMatchItem } from "../ui/MatchOverlay";
import RatingModal, { type RatingModalItem } from "./RatingModal";
import SignupNudge from "../auth/SignupNudge";
import { useGroupMatchPolling } from "../../../lib/useGroupMatch";
import { GROUP_VOTED_EVENT } from "../../../lib/groupVoteEvent";
import { markTitleRated } from "../../../lib/swipeDeckStore";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { getSocialSnapshot } from "../../../lib/socialStore";
import { getAccountStatus } from "../../../lib/accountStatus";
import { funnel } from "../../../lib/funnel";
import type { GroupPendingResp } from "../../../lib/groupPresetTypes";

/* ---------- Snabbstart: "Spara gänget?" efter en match ---------- */

// Lat-laddad: OverlayMount sitter i root-layouten, arket behövs sällan.
const SaveQuickStartSheet = dynamic(() => import("@/app/group/components/SaveQuickStartSheet"), { ssr: false });

// docs/snabbstart.md vy 5: arket öppnas automatiskt EN gång per grupp när
// matchöverlägget stängs — om gruppen har ≥ 2 medlemmar, gänget inte redan är
// sparat och användaren har ett konto (gäster tillfrågas inte här).
const qsPromptKey = (code: string) => `nw_qs_prompt_${code}`;

async function shouldPromptSaveQuickStart(code: string): Promise<boolean> {
  try {
    if (localStorage.getItem(qsPromptKey(code))) return false;
  } catch {
    return false; // privat läge — hellre ingen fråga än en som tjatar
  }
  const snap = getSocialSnapshot();
  if (snap.groupCode === code && snap.membersReady && snap.members.length < 2) return false;
  const status = await getAccountStatus();
  if (!status?.hasAccount) return false;
  try {
    const res = await fetch(`/api/group/pending?code=${encodeURIComponent(code)}`, { cache: "no-store" });
    if (!res.ok) return false; // äldre server utan snabbstart
    const j = (await res.json()) as GroupPendingResp;
    if (!j.ok || j.saved) return false;
  } catch {
    return false;
  }
  const after = getSocialSnapshot();
  if (after.groupCode !== code || after.members.length < 2) return false;
  try {
    localStorage.setItem(qsPromptKey(code), String(Date.now()));
  } catch {
    return false;
  }
  return true;
}

/* ---------- Betygsätt tidigare gruppmatchningar (vid app-öppning) ---------- */

const PENDING_FETCHED_KEY = "nw_pending_ratings_fetched";

type PendingItem = {
  tmdbId: number;
  tmdbType: "movie" | "tv";
  title: string;
  poster: string | null;
  year: number | null;
};

type PendingResp = { ok: true; items: PendingItem[] } | { ok: false; message?: string };

function usePendingMatchRatings(liveMatchOpen: boolean) {
  const [queue, setQueue] = useState<PendingItem[]>([]);
  const [saving, setSaving] = useState(false);

  // Hämta en gång per session (sessionStorage-guard så prompten inte tjatar
  // vid varje navigering).
  useEffect(() => {
    try {
      if (sessionStorage.getItem(PENDING_FETCHED_KEY)) return;
      sessionStorage.setItem(PENDING_FETCHED_KEY, "1");
    } catch {
      return; // privat läge etc. — hoppa över prompten
    }
    void fetch("/api/group/match/pending-ratings", { cache: "no-store" })
      .then((res) => (res.ok ? (res.json() as Promise<PendingResp>) : null))
      .then((data) => {
        if (data && data.ok && data.items.length > 0) {
          setQueue(data.items.filter((it) => it.title));
        }
      })
      .catch(() => {
        /* best-effort */
      });
  }, []);

  const current = queue[0] ?? null;

  function advance() {
    setQueue((q) => q.slice(1));
  }

  function rate(rating: number) {
    if (!current) return;
    setSaving(true);
    markTitleRated(current.tmdbId, current.tmdbType);
    void fetch("/api/ratings/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ tmdbId: current.tmdbId, mediaType: current.tmdbType, rating }),
    })
      .catch(() => {
        /* best-effort */
      })
      .finally(() => {
        setSaving(false);
        advance();
      });
  }

  function skip() {
    if (!current) return;
    // "Hoppa över" = fråga aldrig igen om denna titel (RATE_DISMISSED).
    void fetch("/api/ratings/dismiss", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ tmdbId: current.tmdbId, mediaType: current.tmdbType }),
    }).catch(() => {
      /* best-effort */
    });
    advance();
  }

  // Live-matchen (ny gruppmatch) har prioritet — visa prompten först när den
  // inte är öppen.
  const item: RatingModalItem | null =
    !liveMatchOpen && current
      ? {
          tmdbId: current.tmdbId,
          mediaType: current.tmdbType,
          title: current.title,
          year: current.year !== null ? String(current.year) : null,
          poster: current.poster,
        }
      : null;

  return { item, saving, rate, skip };
}

export default function OverlayMount() {
  const t = useTranslations("overlay");
  const { open, item, savedBy, dismiss, notifyVoted, groupCode } = useGroupMatchPolling();
  const pending = usePendingMatchRatings(open);
  const [qsCode, setQsCode] = useState<string | null>(null);

  // Tratten: första gruppmatchen enheten NÅGONSIN ser, oavsett väg (egen röst,
  // pollning, push, länk). funnel() skickar steget en gång per enhet. Nyckelmåttet
  // "nya enheter som når första gruppmatch inom 7 dagar" (/admin → Tratt).
  useEffect(() => {
    if (open && item) funnel("group_match_first", { surface: location.pathname.startsWith("/g/") ? "link" : "app" });
  }, [open, item]);

  const onMatchClose = () => {
    const c = groupCode;
    dismiss();
    // Matchvyn är kvitterad/stängd. /g/<kod> lyssnar (app/g/[code]/LinkClient) för
    // att först DÅ visa "skaffa appen" — aldrig ovanpå matchen.
    try {
      window.dispatchEvent(new CustomEvent("nw:group-match-closed", { detail: { code: c } }));
    } catch {
      /* SSR/edge — irrelevant */
    }
    if (c) {
      void shouldPromptSaveQuickStart(c).then((ok) => {
        if (ok) setQsCode(c);
      });
    }
  };

  // Sticky-minne: om vi får ett item när overlayn inte hunnit mounta,
  // behåll det så att vi kan visa direkt när allt är redo.
  const lastItemRef = useRef<GroupMatchItem | null>(null);
  if (open && item) {
    lastItemRef.current = item;
  }
  const shownItem = item ?? lastItemRef.current;

  // Explicit event från röst-flödena (emitGroupVoted i lib/groupVoteEvent).
  // Tidigare monkeypatchades window.fetch globalt för att sniffa vote-POST:ar —
  // en wrapper runt VARJE fetch i hela appen, och skör mot andra patchare.
  useEffect(() => {
    const onVoted = () => notifyVoted();
    window.addEventListener(GROUP_VOTED_EVENT, onVoted);
    return () => window.removeEventListener(GROUP_VOTED_EVENT, onVoted);
  }, [notifyVoted]);

  return (
    <>
      <SignupNudge />
      <MatchOverlay open={open} item={shownItem} savedBy={savedBy} onClose={onMatchClose} code={groupCode} />
      <RatingModal
        open={pending.item !== null}
        item={pending.item}
        heading={t("groupMatchRate")}
        skipLabel={t("didntSee")}
        saving={pending.saving}
        onRate={pending.rate}
        onSkip={pending.skip}
      />
      {qsCode !== null ? (
        <SaveQuickStartSheet open code={qsCode} via="auto" onClose={() => setQsCode(null)} />
      ) : null}
    </>
  );
}
