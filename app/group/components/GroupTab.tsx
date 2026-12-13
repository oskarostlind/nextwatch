"use client";

import { funnel } from "@/lib/funnel";
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Check, Play, SlidersHorizontal, Sparkles, X } from "lucide-react";
import Modal from "@/app/components/ui/Modal";
import PosterImage from "@/app/components/ui/PosterImage";
import { fieldClass } from "@/app/components/ui/kit";
import GroupSettingsModal from "./GroupSettingsModal";
import ReportUserModal from "@/app/components/client/ReportUserModal";
import { hydrateSocialInitial, refreshSocial, refreshSocialFresh } from "@/lib/socialStore";
import { getGroupSeed, setGroupSeed, subscribeGroupSeed } from "@/lib/activeGroupSeed";
import { useSocial } from "@/app/components/client/SocialProvider";
import CoachMarkTour from "@/app/components/client/tours/CoachMarkTour";
import { tourShownThisLoad } from "@/lib/tours/lock";
import { GROUP_ACTIVE_STEPS, GROUPS_START_STEPS } from "@/lib/tours/coachSteps";
import type { PublicMember } from "../GroupClient";
import { useTranslations } from "next-intl";
import { nudgeAllowed, nudgeSignup } from "@/lib/signupNudge";
import { isGuest } from "@/lib/accountStatus";
import { openPremiumUpsell } from "@/lib/adUpsellEvent";
import { isNativeStoreApp } from "@/lib/premiumPurchase";
import { notify } from "@/app/components/lib/notify";
import type { GroupSettings } from "@/lib/groupSettings";
import { PRESET_INVITE_TTL_MS, type GroupPendingResp, type PresetDto, type PresetStartResp } from "@/lib/groupPresetTypes";
import InviteLinkPanel from "./InviteLinkPanel";
import QuickStartSection from "./QuickStartSection";
import QuickStartSheet from "./QuickStartSheet";
import SaveQuickStartSheet from "./SaveQuickStartSheet";
import PendingInviteRows, { type PendingInvitee } from "./PendingInviteRows";
import { PersonAvatar, SettingsChips, fetchPresets } from "./QuickStartParts";
import { displayNameOrGuest } from "@/lib/guestName";

// Premiumarket (PlanPicker + PlanLegal, 3.1.2c) för "Lås upp" i apparna.
// Laddas bara när det behövs — samma mönster som swipe-sidan.
const PremiumUpsellModal = dynamic(() => import("@/app/components/client/PremiumUpsellModal"), {
  ssr: false,
});

/** Väntande inbjudningar + namn/sparat-läge från GET /api/group/pending. */
type PendingInfo = { name: string | null; saved: boolean; pending: PendingInvitee[] };

/** Vilka som setts som "inbjuden · väntar" i gruppen — de får "Gick med" när de dyker upp. */
const seenPendingKey = (code: string) => `nw_qs_seen_${code}`;
function readSeenPending(code: string): Set<string> {
  try {
    const raw = sessionStorage.getItem(seenPendingKey(code));
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
function writeSeenPending(code: string, ids: Set<string>) {
  try {
    sessionStorage.setItem(seenPendingKey(code), JSON.stringify(Array.from(ids).slice(-50)));
  } catch {
    /* privat läge */
  }
}

type GroupResponse = {
  code?: string;
  group?: { code: string };
};

// networkError skickas in i stället för att slås upp här: funktionen ligger
// på modulnivå och har ingen tillgång till useTranslations.
async function apiCall<T>(
  url: string,
  payload: unknown,
  networkError: string
): Promise<T | { error: string }> {
  try {
    const res = await fetch(url, {
      method: payload ? "POST" : "GET",
      headers: payload ? { "Content-Type": "application/json" } : undefined,
      body: payload ? JSON.stringify(payload) : undefined,
      cache: "no-store",
    });
    if (!res.ok) {
      // Servern skickar ofta en förklarande `message` (t.ex. medlemstaket i
      // /api/group/join). Kastade vi direkt här blev varje sådant svar
      // "Nätverksfel. Försök igen." — fel orsak, och användaren fick aldrig
      // veta att gruppen var full.
      const body = (await res.json().catch(() => null)) as { message?: string } | null;
      return { error: body?.message || networkError };
    }
    return (await res.json()) as T;
  } catch {
    return { error: networkError };
  }
}

type Props = {
  initialCode: string | null;
  /** Visas inte längre (designen har bara gruppkoden), men GroupClient skickar den fortfarande. */
  initialRegion?: string;
  initialMembers: PublicMember[];
  initialMeUserId?: string | null;
};

type CommonItem = {
  tmdbId: number;
  mediaType: "movie" | "tv";
  title: string;
  year: string | null;
  poster: string | null;
  count: number;
};

/**
 * "Gemensamt i era watchlists" — titlar som ≥2 medlemmar redan sparat.
 * Svaret på "vad händer när alla swipat klart?": det ni redan är överens om.
 */
function CommonWatchlistSection({ code, memberCount }: { code: string; memberCount: number }) {
  const t = useTranslations("group");
  const [items, setItems] = useState<CommonItem[] | null>(null);

  useEffect(() => {
    let active = true;
    void fetch(`/api/group/common-watchlist?code=${encodeURIComponent(code)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { ok?: boolean; items?: CommonItem[] } | null) => {
        if (active && j?.ok) setItems(j.items ?? []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [code, memberCount]);

  if (!items || items.length === 0) return null;

  return (
    <div>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-medium text-white/60">
        <Sparkles className="h-4 w-4" /> {t("commonWatchlist")}
      </h3>
      <p className="mb-2 text-xs text-white/60">
        {t("commonWatchlistHint")}
      </p>
      <div className="flex gap-3 overflow-x-auto pb-2">
        {items.map((it) => (
          <div key={`${it.mediaType}-${it.tmdbId}`} className="w-[100px] shrink-0">
            <div className="relative overflow-hidden rounded-lg border border-white/10">
              {it.poster ? (
                <PosterImage
                  src={it.poster}
                  alt={it.title}
                  width={100}
                  height={150}
                  className="h-[150px] w-[100px] object-cover"
                />
              ) : (
                <div className="flex h-[150px] w-[100px] items-center justify-center bg-neutral-800 p-2 text-center text-[11px] text-neutral-400">
                  {it.title}
                </div>
              )}
              <span className="absolute right-1 top-1 rounded-full bg-emerald-600/90 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-white">
                {it.count}/{memberCount}
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-white/70">{it.title}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Frö för den aktiva vyn direkt efter "Bjud in N och starta". */
function seedFromStart(resp: Extract<PresetStartResp, { ok: true }>, preset: PresetDto | null) {
  const byId = new Map((preset?.members ?? []).map((m) => [m.id, m] as const));
  const expiresAt = new Date(Date.now() + PRESET_INVITE_TTL_MS).toISOString();
  const invited = Array.isArray(resp.invited) ? resp.invited : [];
  const pending: PendingInvitee[] = invited.map((i) => {
    const m = byId.get(i.id);
    return {
      id: i.id,
      displayName: i.displayName ?? m?.displayName ?? null,
      username: i.username ?? m?.username ?? null,
      avatarId: m?.avatarId ?? null,
      // Gick ingen push iväg ska raden direkt erbjuda "Skicka länk".
      reachable: Boolean(i.pushed),
      inviteId: `seed:${i.id}`,
      expiresAt,
    };
  });
  // De inbjudna får "Gick med" när de dyker upp bland medlemmarna.
  if (pending.length > 0) {
    const seen = readSeenPending(resp.code);
    for (const p of pending) seen.add(p.id);
    writeSeenPending(resp.code, seen);
  }
  setGroupSeed({
    code: resp.code,
    name: resp.name || preset?.name || null,
    settings: preset?.settings ?? null,
    isCreator: true,
    pending,
    // Startad från min egen snabbstart = redan sparad.
    saved: true,
  });
}

export default function GroupTab({ initialCode, initialMembers, initialMeUserId }: Props) {
  const t = useTranslations("group");
  const tc = useTranslations("common");
  const router = useRouter();
  const [code, setCode] = useState<string | null>(initialCode);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);

  const [invitedIds, setInvitedIds] = useState<Set<string>>(new Set());

  // Medlemmar + vänner kommer från den delade social-store:n (en gemensam
  // poller i AppShell) istället för egna fetch/setInterval här.
  const social = useSocial();

  useEffect(() => {
    hydrateSocialInitial({
      members: (initialMembers || []).map((m) => ({
        id: m.userId,
        username: m.username,
        displayName: m.displayName,
      })),
      groupCode: initialCode,
    });
  }, [initialMembers, initialCode]);

  // useState fångar bara initialCode vid mount. Efter join/accept/leave kör
  // servern om (router.refresh) med ett nytt initialCode ur nw_group-cookien —
  // synka hit, annars fastnar vyn på det gamla värdet. Det var därför en
  // accepterad inbjudan inte syntes ("som att jag inte gått med i någon grupp").
  useEffect(() => {
    setCode(initialCode);
  }, [initialCode]);

  // "Inbjuden"-chippen lever i lokalt state. Utan den här nollställningen låg
  // den kvar när man lämnade en grupp och skapade/gick med i en ny (samma
  // komponentinstans återanvänds vid router.refresh) — då såg det ut som att
  // vännerna redan var inbjudna i den nya gruppen fast de inte var det.
  useEffect(() => {
    setInvitedIds(new Set());
  }, [code]);

  // Förhandsdata för en grupp jag just startat (Starta) eller gått med i
  // (Gå med på en inbjudan) — se lib/activeGroupSeed.ts. Gäller bara sin kod
  // och används tills serverns svar för just den koden har kommit.
  const seedAll = useSyncExternalStore(subscribeGroupSeed, getGroupSeed, () => null);
  const seed = seedAll && code && seedAll.code === code ? seedAll : null;

  // "Gå med" på inbjudningskortet (syskon i GroupClient) lägger ett frö —
  // byt till gruppen direkt i stället för att vänta på router.refresh.
  useEffect(() => {
    if (seedAll && Date.now() - seedAll.at < 60_000) setCode(seedAll.code);
  }, [seedAll]);

  const [meUserId, setMeUserId] = useState<string | null>(initialMeUserId || null);
  // Mitt namn/avatar — behövs bara för att visa "Du"-raden innan medlemslistan
  // för en nystartad grupp hunnit komma.
  const [meProfile, setMeProfile] = useState<{ name: string | null; avatarId: string | null } | null>(null);

  // Medlemmarna: social-store:n när den följer rätt grupp; annars serverns
  // initiala lista om den gäller samma kod; annars (nystartad grupp) bara jag.
  const socialFresh = social.membersReady && social.groupCode === code;
  const baseMembers: PublicMember[] = socialFresh
    ? social.members.map((m) => ({
        userId: m.id,
        username: m.username,
        displayName: m.displayName,
      }))
    : initialCode === code
      ? initialMembers || []
      : [];
  const members: PublicMember[] =
    baseMembers.length === 0 && seed && meUserId
      ? [{ userId: meUserId, username: null, displayName: meProfile?.name ?? null }]
      : baseMembers;
  const avatarById = new Map(
    (social.groupCode === code ? social.members : []).map((m) => [m.id, m.avatarId ?? null] as const),
  );
  if (meUserId && meProfile?.avatarId && !avatarById.get(meUserId)) avatarById.set(meUserId, meProfile.avatarId);

  const friends = social.friends.map((f) => ({
    id: f.id,
    name: f.displayName ?? f.username ?? t("unknown"),
  }));

  // Vänner som redan är med i gruppen ska inte gå att bjuda in igen.
  const memberIds = new Set(members.map((m) => m.userId));

  // Guideline 1.2: anmäl en gruppmedlem.
  const [reportMemberId, setReportMemberId] = useState<string | null>(null);

  // Senaste koden som vyn visar — svar för en annan kod kastas.
  const codeRef = useRef<string | null>(code);
  useEffect(() => {
    codeRef.current = code;
  }, [code]);

  // Kugghjulet visas bara för gruppens skapare (servern verifierar också vid PATCH).
  // Gruppens inställningar (chipsen på kortet) + namnet. Båda valfria i
  // äldre server-svar — då visas "Automatiska inställningar" och "Grupp".
  // Lagras per kod så att ett svar för en gammal grupp aldrig visas för en ny,
  // och utan att nollställas emellan (fröet täcker tills svaret kommer).
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsState, setSettingsState] = useState<{
    code: string;
    isCreator: boolean;
    settings: GroupSettings | null;
    name: string | null;
  } | null>(null);

  useEffect(() => {
    if (!code) return;
    let cancelled = false;
    let retry: number | undefined;
    const load = (attempt: number) => {
      void fetch(`/api/group/settings?code=${encodeURIComponent(code)}`, { cache: "no-store" })
        .then(
          (r) =>
            r.json() as Promise<{ ok?: boolean; isCreator?: boolean; settings?: GroupSettings; name?: string | null }>,
        )
        .then((j) => {
          if (cancelled) return;
          if (!j?.ok) {
            // Direkt efter start/accept kan svaret hinna före cookien/raden —
            // ett nytt försök strax efter i stället för att vänta på nästa öppning.
            if (attempt === 0) retry = window.setTimeout(() => load(1), 1500);
            return;
          }
          setSettingsState({
            code,
            isCreator: Boolean(j.isCreator),
            settings: j.settings ?? null,
            name: typeof j.name === "string" && j.name.trim() ? j.name : null,
          });
        })
        .catch(() => {
          if (!cancelled && attempt === 0) retry = window.setTimeout(() => load(1), 1500);
        });
    };
    load(0);
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
    };
  }, [code]);

  const liveSettings = settingsState && settingsState.code === code ? settingsState : null;
  const isCreator = liveSettings ? liveSettings.isCreator : Boolean(seed?.isCreator);
  const groupSettings: Partial<GroupSettings> | null = liveSettings?.settings ?? seed?.settings ?? null;
  const settingsName = liveSettings?.name ?? null;

  useEffect(() => {
    if (!meUserId) {
      apiCall<{ profile?: { userId: string } }>("/api/profile", undefined, t("networkError")).then((res) => {
        if (res && !("error" in res) && res.profile?.userId) {
          setMeUserId(res.profile.userId);
        }
      });
    }
    // t() är stabil per språk/namnrymd (next-intl memoiserar den). Att lägga
    // den i deps skulle bara riskera en extra hämtning vid språkbyte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meUserId]);

  // Mitt namn hämtas bara när ett frö behöver det (en gång).
  const needMe = Boolean(seed) && !meProfile;
  useEffect(() => {
    if (!needMe) return;
    let alive = true;
    void fetch("/api/profile", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(
        (j: {
          profile?: { userId?: string; displayName?: string | null; avatarId?: string | null; user?: { username?: string | null } };
        } | null) => {
          if (!alive || !j?.profile) return;
          if (j.profile.userId) setMeUserId((cur) => cur ?? j.profile!.userId ?? null);
          setMeProfile({
            name: j.profile.displayName ?? j.profile.user?.username ?? null,
            avatarId: j.profile.avatarId ?? null,
          });
        },
      )
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [needMe]);

  /* ---------- Snabbstart: väntande inbjudningar i aktiv grupp ---------- */

  const [pendingInfo, setPendingInfo] = useState<(PendingInfo & { code: string }) | null>(null);
  const [pendingTick, setPendingTick] = useState(0);
  const [seenPending, setSeenPending] = useState<Set<string>>(new Set());
  const [saveOpen, setSaveOpen] = useState(false);

  useEffect(() => {
    setSeenPending(code ? readSeenPending(code) : new Set());
  }, [code]);

  // Hämtas DIREKT när gruppen byts, när medlemslistan eller mina utgående
  // inbjudningar ändras (socialpollens takt), och var 10:e s medan något väntar.
  // Ett svar kastas bara om vyn hunnit byta grupp — inte för att medlemslistan
  // uppdaterats under tiden (då kom svaret förr aldrig fram förrän nästa tick).
  // Saknas routen (äldre server) blir pendingInfo null: inga väntande rader och
  // ingen "Spara som snabbstart".
  const memberKey = members.map((m) => m.userId).join(",");
  const outgoingCount = social.invitesOutgoing.length;
  useEffect(() => {
    if (!code) return;
    void fetch(`/api/group/pending?code=${encodeURIComponent(code)}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<GroupPendingResp>) : null))
      .then((j) => {
        if (codeRef.current !== code || !j || !j.ok) return;
        const pending = Array.isArray(j.pending) ? j.pending : [];
        setPendingInfo({ code, name: j.name ?? null, saved: Boolean(j.saved), pending });
        if (pending.length > 0) {
          setSeenPending((prev) => {
            const next = new Set(prev);
            let changed = false;
            for (const p of pending) {
              if (next.has(p.id)) continue;
              next.add(p.id);
              changed = true;
            }
            if (!changed) return prev;
            writeSeenPending(code, next);
            return next;
          });
        }
      })
      .catch(() => {});
  }, [code, memberKey, outgoingCount, pendingTick]);

  const livePending = pendingInfo && pendingInfo.code === code ? pendingInfo : null;
  // Fröets väntande rader (från start-svaret) visas tills serverns lista kommit.
  const pendingView: PendingInfo | null =
    livePending ?? (seed ? { name: seed.name, saved: seed.saved ?? false, pending: seed.pending } : null);

  const pendingCount = pendingView?.pending.length ?? 0;
  useEffect(() => {
    if (!code || pendingCount === 0) return;
    const id = window.setInterval(() => setPendingTick((n) => n + 1), 10_000);
    return () => window.clearInterval(id);
  }, [code, pendingCount]);

  /* ---------- Snabbstart: listan (ingen aktiv grupp) ---------- */

  const [presets, setPresets] = useState<PresetDto[]>([]);
  const [startPreset, setStartPreset] = useState<PresetDto | null>(null);

  const loadPresets = useCallback(() => {
    void fetchPresets().then((r) => setPresets(r?.presets ?? []));
  }, []);

  useEffect(() => {
    if (!code) loadPresets();
  }, [code, loadPresets]);

  const replacePreset = (p: PresetDto) => {
    setPresets((list) => list.map((x) => (x.id === p.id ? p : x)));
    setStartPreset((cur) => (cur && cur.id === p.id ? p : cur));
  };

  const unlockPreset = () => {
    // Apparna: arket med butikens pris + villkor (3.1.2c). Webben: /premium.
    if (isNativeStoreApp() && openPremiumUpsell({ reward: false })) return;
    router.push("/premium");
  };
  const hasLocked = presets.some((p) => p.locked);

  const handleAction = async <T,>(action: () => Promise<T | { error: string }>, onSuccess: (data: T) => void) => {
    setBusy(true);
    setError(null);
    const result = await action();
    setBusy(false);
    if (result && typeof result === "object" && "error" in result) {
      setError(result.error);
    } else {
      onSuccess(result as T);
    }
  };

  const handleCreate = () => 
    void handleAction(
      () => apiCall<GroupResponse>("/api/group/create", {}, t("networkError")),
      (data) => { 
        const newCode = data.code || data.group?.code;
        if (newCode) {
          funnel("group_created", { via: "group_tab" });
          setCode(newCode);
          // nw_group-cookien sattes av servern — store:n plockar upp nya gruppen
          // (färsk hämtning: en pågående poll startade med den gamla cookien).
          void refreshSocialFresh();
          // Bust:a router-cachen så /swipe renderas om med nw_group-cookien.
          router.refresh();
          // Gäst i en grupp = andra ser "Gäst" och gruppen försvinner med sessionen.
          nudgeSignup("group");
        }
      }
    );

  const handleJoin = (groupCode: string) => 
    void handleAction(
      () => apiCall<GroupResponse>("/api/group/join", { code: groupCode }, t("networkError")),
      (data) => { 
        const newCode = data.code || data.group?.code;
        if (newCode) {
          funnel("group_joined", { via: "code" });
          setJoinOpen(false);
          setCode(newCode);
          void refreshSocialFresh();
          router.refresh();
          nudgeSignup("group");
        }
      }
    );

  // Lämna bekräftas i raden (ingen window.confirm — blockerar WebView:n).
  const [confirmLeave, setConfirmLeave] = useState(false);
  const handleLeave = () => 
    void handleAction(
      () => apiCall<{ success: boolean }>("/api/group/leave", {}, t("networkError")),
      () => { setConfirmLeave(false); setGroupSeed(null); setCode(null); void refreshSocial(); router.refresh(); }
    );

  const startGroupSwipe = () => {
    router.refresh();
    router.push("/swipe");
  };

  const openInviteModal = () => {
    setInviteOpen(true);
    // Vännerna kommer redan från social-store:n — hämta bara om ifall listan är färsk.
    void refreshSocial();
  };

  const inviteUser = async (userId: string) => {
    setError(null);
    const result = await apiCall<{ ok?: boolean }>("/api/group/invite", { toUserId: userId }, t("networkError"));
    if (result && "error" in result) {
      setError(result.error);
      return;
    }
    setInvitedIds((prev) => new Set(prev).add(userId));
    void refreshSocial();
  };

  const removeMember = async (userId: string) => {
    setError(null);
    const result = await apiCall<{ ok?: boolean; message?: string }>("/api/group/remove", { userId }, t("networkError"));
    if (result && "error" in result) {
      setError(result.error);
      return;
    }
    if (result && "ok" in result && result.ok === false) {
      setError(result.message ?? t("removeMemberFailed"));
      return;
    }
    void refreshSocial();
  };

  const copyCode = (c: string) =>
    void navigator.clipboard
      .writeText(c)
      .then(() => window.dispatchEvent(new CustomEvent("app:toast", { detail: t("codeCopied") })))
      .catch(() => {});

  const openSaveSheet = async () => {
    // Att spara kräver konto. Gästen får konto-puffen (en gång per enhet);
    // har den redan visats räcker en notis.
    if (await isGuest()) {
      if (nudgeAllowed("group")) nudgeSignup("group");
      else notify(t("quick.accountRequired"));
      return;
    }
    setSaveOpen(true);
  };

  if (code) {
    const groupName =
      (social.groupCode === code ? social.groupName : null) ??
      settingsName ??
      livePending?.name ??
      seed?.name ??
      null;
    const pending = (pendingView?.pending ?? []).filter((p) => !memberIds.has(p.id));
    // Minst två i gänget räknat med väntande inbjudna — man ska kunna spara
    // direkt efter att ha bjudit in någon, inte först när hen gått med
    // (servern godtar väntande inbjudna som memberIds). Bara på serverns
    // besked om "saved" (fröet vet inte alltid).
    const canSave = members.length + pending.length >= 2 && livePending !== null && !livePending.saved;
    const memberLabel = (m: PublicMember) =>
      displayNameOrGuest(m.displayName, tc("guest")) ?? m.username ?? t("unknown");

    return (
      <div className="flex flex-col gap-3.5">
        {error && <div className="rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-400">{error}</div>}

        <button
          type="button"
          data-tour="group-start-swipe"
          onClick={startGroupSwipe}
          className="flex h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-400 text-base font-bold text-[#0a0a0a] transition hover:bg-emerald-300"
        >
          <Play aria-hidden className="h-4 w-4 fill-current" strokeWidth={0} /> {t("startGroupSwipe")}
        </button>
        {pending.length > 0 && (
          <p className="-mt-1.5 text-center text-xs text-white/65">{t("quick.catchUp")}</p>
        )}

        <div className="flex flex-col gap-3 rounded-[18px] border border-white/10 bg-white/5 p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="truncate text-xl font-bold">{groupName ?? t("quick.groupFallback")}</h2>
              <button
                type="button"
                onClick={() => copyCode(code)}
                aria-label={t("quick.copyCodeAria", { code })}
                className="relative mt-0.5 text-left text-xs text-white/65 after:absolute after:-inset-x-2 after:-inset-y-3.5"
              >
                {t("quick.codeLabel")}{" "}
                <span className="font-mono tracking-[0.08em] text-cyan-300">{code}</span>
              </button>
            </div>
            {isCreator && (
              <button
                type="button"
                aria-label={t("groupSettings")}
                title={t("groupSettings")}
                data-tour="group-settings"
                onClick={() => setSettingsOpen(true)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/[0.14] bg-transparent text-white transition hover:bg-white/10"
              >
                <SlidersHorizontal aria-hidden className="h-[18px] w-[18px]" />
              </button>
            )}
          </div>
          <SettingsChips settings={groupSettings} size={members.length || null} />
        </div>

        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-[13px] font-semibold text-white/60">
            {t("quick.membersHeading", { joined: members.length, total: members.length + pending.length })}
          </h3>
          <ul className="flex flex-col gap-2">
            {members.map((m) => {
              const isMe = meUserId === m.userId;
              const joined = !isMe && seenPending.has(m.userId);
              // Egna raden före att namnet hunnit laddas: "Du" i stället för "Okänd".
              const name = isMe && !m.displayName && !m.username ? t("you") : memberLabel(m);
              return (
                <li
                  key={m.userId}
                  className={`flex min-h-14 items-center gap-3 rounded-[14px] border px-3.5 py-2 ${
                    joined ? "border-emerald-400/30 bg-emerald-400/[0.07]" : "border-white/[0.06] bg-white/[0.03]"
                  }`}
                >
                  <PersonAvatar id={m.userId} name={name} avatarId={avatarById.get(m.userId)} size={36} white={isMe} />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{name}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {isMe ? (
                      <span className="text-xs text-white/65">{t("you")}</span>
                    ) : (
                      <>
                        {joined && (
                          <span className="flex items-center gap-1 text-xs font-semibold text-emerald-300">
                            <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={3} /> {t("quick.joined")}
                          </span>
                        )}
                        {/* Guideline 1.2: anmälan nåbar där andra användare visas. */}
                        <button
                          type="button"
                          onClick={() => setReportMemberId(m.userId)}
                          className="relative rounded-lg px-2 py-1 text-[11px] font-medium text-white/45 transition after:absolute after:-inset-2 hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          {t("report")}
                        </button>
                        {isCreator ? (
                          <button
                            type="button"
                            aria-label={t("removeMemberAria", { name: displayNameOrGuest(m.displayName, tc("guest")) ?? m.username ?? t("member") })}
                            title={t("removeFromGroup")}
                            onClick={() => void removeMember(m.userId)}
                            className="relative flex h-7 w-7 items-center justify-center rounded-full border border-rose-500/20 text-rose-400 transition after:absolute after:-inset-2 hover:bg-rose-500/10"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        ) : null}
                      </>
                    )}
                  </span>
                </li>
              );
            })}
            <PendingInviteRows code={code} groupName={groupName} pending={pending} />
          </ul>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            data-tour="group-invite"
            onClick={openInviteModal}
            className="h-11 rounded-xl border border-white/[0.14] bg-transparent text-sm text-white transition hover:bg-white/5"
          >
            {t("quick.inviteMore")}
          </button>
          <button
            type="button"
            onClick={() => setConfirmLeave(true)}
            disabled={busy || confirmLeave}
            className="h-11 rounded-xl border border-rose-400/35 bg-transparent text-sm text-rose-300 transition hover:bg-rose-500/10 disabled:opacity-50"
          >
            {t("leave")}
          </button>
        </div>

        {confirmLeave && (
          <div role="alertdialog" aria-labelledby="leave-confirm-title" className="rounded-xl border border-rose-400/30 bg-rose-500/[0.07] p-3">
            <p id="leave-confirm-title" className="text-sm text-white/85">{t("leaveConfirm")}</p>
            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmLeave(false)}
                className="h-10 rounded-lg border border-white/15 text-sm text-white transition hover:bg-white/5"
              >
                {tc("cancel")}
              </button>
              <button
                type="button"
                onClick={handleLeave}
                disabled={busy}
                className="h-10 rounded-lg bg-rose-500 text-sm font-semibold text-white transition hover:bg-rose-400 disabled:opacity-50"
              >
                {t("leaveConfirmYes")}
              </button>
            </div>
          </div>
        )}

        {canSave && (
          <button
            type="button"
            onClick={() => void openSaveSheet()}
            className="h-11 rounded-xl border border-cyan-400/40 bg-transparent text-sm font-semibold text-cyan-300 transition hover:bg-cyan-400/10"
          >
            {t("quick.saveAsQuick")}
          </button>
        )}

        <CommonWatchlistSection code={code} memberCount={members.length} />

        <ReportUserModal
          userId={reportMemberId}
          userLabel={
            members.find((m) => m.userId === reportMemberId)?.displayName ??
            members.find((m) => m.userId === reportMemberId)?.username ??
            undefined
          }
          onClose={() => setReportMemberId(null)}
          onReported={() => void refreshSocial()}
        />

        <Modal open={inviteOpen} onClose={() => setInviteOpen(false)}>
          <div className="p-2">
            <h3 className="mb-4 text-xl font-bold">{t("inviteFriendsHeading")}</h3>
            <InviteLinkPanel variant="inline" />
            <ul className="max-h-[60vh] space-y-2 overflow-y-auto">
              {friends.map((f) => (
                <li key={f.id} className="flex items-center justify-between rounded-xl border border-white/5 bg-white/5 p-3">
                  <span className="font-medium">{f.name}</span>
                  {memberIds.has(f.id) ? (
                    <span className="rounded-full bg-white/10 px-3 py-1 text-xs font-semibold text-white/50">{t("alreadyMember")}</span>
                  ) : invitedIds.has(f.id) ? (
                    <span className="flex items-center gap-1 rounded-full bg-emerald-500/20 px-3 py-1 text-xs font-semibold text-emerald-400"><Check className="h-3 w-3" /> {t("invited")}</span>
                  ) : (
                    <button onClick={() => void inviteUser(f.id)} className="rounded-full bg-white px-4 py-2 text-xs font-bold text-black hover:bg-white/80">{t("invite")}</button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </Modal>

        {isCreator && (
          <GroupSettingsModal
            code={code}
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            onSaved={(s) =>
              setSettingsState((prev) => ({
                code,
                isCreator: true,
                settings: s,
                name: prev && prev.code === code ? prev.name : (seed?.name ?? null),
              }))
            }
          />
        )}

        <SaveQuickStartSheet
          open={saveOpen}
          code={code}
          via="button"
          meUserId={meUserId}
          onClose={() => setSaveOpen(false)}
          onSaved={() => setPendingInfo((prev) => (prev ? { ...prev, saved: true } : prev))}
        />

        {/* Bjud in / inställningar / starta swipe förklaras först när man
            FAKTISKT är med i en grupp — tidigare pekade de på knappar som inte
            fanns, och varje saknat mål gav 3,5 sekunder tom ruta. */}
        <CoachMarkTour
          tourId="group-active-tour"
          steps={GROUP_ACTIVE_STEPS}
          forceAliases={["groups-tour"]}
          // Nyss visad "Skapa eller gå med" + konto-puff räcker för ett besök.
          enabled={!tourShownThisLoad("groups-tour")}
        />
      </div>
    );
  }

  const hasPresets = presets.length > 0;
  const linkPanel = (
    // Bjud in med länk — samma som kortet i första sessionen, men alltid
    // här. Länken skapar gruppen åt dig, så vyn byter direkt. Överst när det
    // inte finns några snabbstarter (som förut), annars under "Ny grupp".
    <InviteLinkPanel
      onGroupReady={(c) => {
        setCode(c);
        router.refresh();
      }}
    />
  );

  return (
    <div className="space-y-5" data-tour="group-join-create">
      {error && <div className="rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-400">{error}</div>}

      {hasPresets ? (
        <QuickStartSection presets={presets} onStart={(p) => setStartPreset(p)} onUnlock={unlockPreset} />
      ) : (
        linkPanel
      )}

      <section className="flex flex-col gap-2.5" aria-labelledby="qs-new-group">
        <h2 id="qs-new-group" className="m-0 text-[13px] font-semibold text-white/60">
          {t("quick.newGroup")}
        </h2>
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => handleCreate()}
            className="h-12 rounded-[14px] border border-white/[0.14] bg-white/5 text-sm font-semibold text-white transition hover:bg-white/10 disabled:opacity-50"
          >
            {t("createGroup")}
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setJoinOpen(true);
            }}
            className="h-12 rounded-[14px] border border-white/[0.14] bg-white/5 text-sm font-semibold text-white transition hover:bg-white/10"
          >
            {t("quick.joinWithCode")}
          </button>
        </div>
      </section>

      {hasPresets && linkPanel}

      <Modal open={joinOpen} onClose={() => setJoinOpen(false)} labelledBy="qs-join-title">
        <div className="p-2">
          <h3 id="qs-join-title" className="mb-1 text-xl font-bold">
            {t("joinGroupHeading")}
          </h3>
          <p className="mb-4 text-sm text-white/50">{t("joinGroupHint")}</p>
          {error && <div className="mb-3 rounded-xl bg-rose-500/10 px-4 py-3 text-sm text-rose-400">{error}</div>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const fd = new FormData(e.currentTarget);
              handleJoin((fd.get("code") as string).trim().toUpperCase());
            }}
            className="flex gap-2"
          >
            <input
              name="code"
              placeholder="ABC123"
              aria-label={t("groupCode")}
              autoComplete="off"
              autoCapitalize="characters"
              className={`${fieldClass} font-mono text-sm uppercase`}
              required
            />
            <button
              disabled={busy}
              type="submit"
              className="min-h-11 shrink-0 rounded-xl bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-black hover:bg-cyan-400 disabled:opacity-50"
            >
              {t("join")}
            </button>
          </form>
        </div>
      </Modal>

      <QuickStartSheet
        preset={startPreset}
        onClose={() => setStartPreset(null)}
        friends={social.friends}
        onPresetChange={replacePreset}
        onDeleted={(id) => {
          setStartPreset(null);
          setPresets((list) => list.filter((p) => p.id !== id));
        }}
        onStarted={(resp) => {
          // Klienten har redan allt för den nya gruppen: namn, inställningar
          // och vilka som bjöds in (med push eller inte). Seeda vyn i samma
          // render som koden sätts — serverns svar ersätter fröet fält för fält.
          seedFromStart(resp, startPreset);
          setStartPreset(null);
          setCode(resp.code);
          void refreshSocialFresh();
          router.refresh();
        }}
      />

      {hasLocked && isNativeStoreApp() ? <PremiumUpsellModal /> : null}

      <CoachMarkTour tourId="groups-tour" steps={GROUPS_START_STEPS} />
    </div>
  );
}
