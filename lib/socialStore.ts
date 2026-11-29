// Global klient-store för socialdata: vänner, gruppinbjudningar och
// gruppmedlemmar. Samma mönster som lib/swipeDeckStore.ts (modul-singleton +
// useSyncExternalStore via app/components/client/SocialProvider.tsx):
// datan förladdas i idle time vid appstart och hålls färsk av EN gemensam
// poller istället för spridda setInterval i varje komponent. Alla vyer
// (FriendsTab, IncomingInvites, GroupTab, GroupBar, InviteToasts) läser
// samma tillstånd, så accept/decline syns överallt direkt via refreshSocial().

import { readGroupCodeFromCookie } from "@/lib/swipeDeck";
import { clearPersistedGroupDeck } from "@/lib/swipeDeckStore";
import type { InviteGroupInfo } from "@/lib/groupPresetTypes";

export type SocialUser = {
  id: string;
  username: string | null;
  displayName: string | null;
  /** Vald avatar ur lib/avatars.ts — null/undefined när ingen valts (initial-fallback). */
  avatarId?: string | null;
};

export type FriendRequestIn = { requestId: string; from: SocialUser };
export type FriendRequestOut = { requestId: string; to: SocialUser };

export type GroupInviteItem = {
  id: string;
  groupCode: string;
  status: "pending" | "accepted" | "declined" | "cancelled";
  createdAt: string;
  from: SocialUser;
  /**
   * Snabbstart (docs/snabbstart.md): när inbjudan går ut. Valfritt — äldre
   * server-svar saknar fältet, och då visas ingen nedräkning.
   */
  expiresAt?: string | null;
  /** Gruppens namn/inställningar/övriga inbjudna. Valfritt (äldre server-svar). */
  group?: InviteGroupInfo | null;
};

export type GroupMemberItem = SocialUser;

export type SocialState = {
  friends: SocialUser[];
  pendingIn: FriendRequestIn[];
  pendingOut: FriendRequestOut[];
  invitesIncoming: GroupInviteItem[];
  invitesOutgoing: GroupInviteItem[];
  /** Medlemmar i aktiv grupp (nw_group-cookien), tom lista annars. */
  members: GroupMemberItem[];
  groupCode: string | null;
  /**
   * Namnet på den aktiva gruppen (startad från en snabbstart), annars null.
   * Kommer från GET /api/group/members `name` — saknas fältet (äldre server)
   * blir det null och UI:t visar koden som förut.
   */
  groupName: string | null;
  friendsReady: boolean;
  invitesReady: boolean;
  membersReady: boolean;
};

const POLL_MS = 5000;

let state: SocialState = {
  friends: [],
  pendingIn: [],
  pendingOut: [],
  invitesIncoming: [],
  invitesOutgoing: [],
  members: [],
  groupCode: null,
  groupName: null,
  friendsReady: false,
  invitesReady: false,
  membersReady: false,
};

const listeners = new Set<() => void>();
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollTickets = 0; // antal aktiva konsumenter av pollern
let refreshInFlight: Promise<void> | null = null;
let visibilityHooked = false;

function emit() {
  listeners.forEach((l) => l());
}

export function subscribeSocial(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSocialSnapshot(): SocialState {
  return state;
}

function setState(patch: Partial<SocialState>) {
  state = { ...state, ...patch };
  emit();
}

/* ---------- parsers (defensiva mot API:ernas lite olika former) ---------- */

type FriendRowData = {
  id?: string;
  userId?: string;
  username?: string | null;
  displayName?: string | null;
  avatarId?: string | null;
  other?: {
    id?: string;
    userId?: string;
    username?: string | null;
    displayName?: string | null;
    avatarId?: string | null;
  };
};

type FriendsListResp = {
  ok?: boolean;
  friends?: FriendRowData[];
  pendingIn?: { requestId: string; from: SocialUser }[];
  pendingOut?: { requestId: string; to: SocialUser }[];
};

type InviteListResp = {
  ok?: boolean;
  incoming?: GroupInviteItem[];
  outgoing?: GroupInviteItem[];
};

type MembersResp = {
  ok?: boolean;
  /** Snabbstart: gruppens namn (valfritt, null för grupper utan namn). */
  name?: string | null;
  members?: {
    id?: string;
    userId?: string;
    username?: string | null;
    displayName?: string | null;
    avatarId?: string | null;
  }[];
};

function parseFriendRow(row: FriendRowData): SocialUser {
  const u = row.other || row;
  return {
    id: String(u.id ?? u.userId ?? ""),
    username: u.username ?? null,
    displayName: u.displayName ?? null,
    avatarId: u.avatarId ?? null,
  };
}

/* ---------- fetchers ---------- */

async function fetchFriends(): Promise<void> {
  try {
    const res = await fetch("/api/friends/list", { cache: "no-store" });
    if (!res.ok) return;
    const j = (await res.json()) as FriendsListResp;
    if (!j?.ok) return;
    setState({
      friends: (j.friends ?? []).map(parseFriendRow),
      pendingIn: j.pendingIn ?? [],
      pendingOut: j.pendingOut ?? [],
      friendsReady: true,
    });
  } catch {
    /* best-effort */
  }
}

async function fetchInvites(): Promise<void> {
  try {
    const res = await fetch("/api/group/invite/list", { cache: "no-store" });
    if (!res.ok) return;
    const j = (await res.json()) as InviteListResp;
    if (!j?.ok) return;
    setState({
      invitesIncoming: j.incoming ?? [],
      invitesOutgoing: j.outgoing ?? [],
      invitesReady: true,
    });
  } catch {
    /* best-effort */
  }
}

// Generation per medlemshämtning: bara den SENAST startade får skriva. Annars
// kunde en polltick som startade innan nw_group-cookien byttes (t.ex. precis
// före "Bjud in N och starta") landa efter den färska hämtningen och skriva
// tillbaka den gamla gruppen — vyn visade då "1 av 1" tills nästa tick.
let membersGen = 0;

async function fetchMembers(): Promise<void> {
  const gen = ++membersGen;
  const stale = () => gen !== membersGen;
  const code = readGroupCodeFromCookie();
  if (!code) {
    if (state.groupCode !== null || state.members.length > 0) {
      setState({ groupCode: null, groupName: null, members: [], membersReady: true });
    } else if (!state.membersReady) {
      setState({ membersReady: true });
    }
    return;
  }
  try {
    const res = await fetch(`/api/group/members?code=${encodeURIComponent(code)}`, {
      cache: "no-store",
    });
    if (stale()) return;
    if (res.status === 404) {
      // Servern har redan nollställt nw_group-cookien (gruppen borta, eller vi
      // är inte längre medlem — t.ex. utsparkade). Följ med lokalt så
      // GroupBar/GroupTab faller tillbaka till solo direkt i stället för att
      // vänta på nästa full sidladdning. Släng även den sparade gruppleken —
      // den byggdes för en grupp vi inte längre tillhör.
      clearPersistedGroupDeck(code);
      if (state.groupCode !== null || state.members.length > 0) {
        setState({ groupCode: null, groupName: null, members: [], membersReady: true });
      } else if (!state.membersReady) {
        setState({ membersReady: true });
      }
      return;
    }
    if (!res.ok) return;
    const j = (await res.json()) as MembersResp;
    if (stale()) return;
    if (!j?.ok || !Array.isArray(j.members)) return;
    setState({
      groupCode: code,
      groupName: typeof j.name === "string" && j.name.trim() ? j.name : null,
      members: j.members.map((m) => ({
        id: String(m.id ?? m.userId ?? ""),
        username: m.username ?? null,
        displayName: m.displayName ?? null,
        avatarId: m.avatarId ?? null,
      })),
      membersReady: true,
    });
  } catch {
    /* best-effort */
  }
}

/**
 * Hämta om all socialdata nu. Anropas av pollern och efter mutationer
 * (skicka/acceptera/avvisa förfrågan eller inbjudan, join/leave grupp).
 */
export function refreshSocial(): Promise<void> {
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = Promise.all([fetchFriends(), fetchInvites(), fetchMembers()])
    .then(() => undefined)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

let refreshQueued: Promise<void> | null = null;

/**
 * Som refreshSocial(), men garanterat FÄRSK: pågår redan en hämtning (som kan
 * ha startat innan servern satte en ny nw_group-cookie) körs en ny direkt
 * efter den i stället för att återanvända den gamla. Används efter att en
 * grupp skapats/startats/gåtts med i.
 */
export function refreshSocialFresh(): Promise<void> {
  if (!refreshInFlight) return refreshSocial();
  if (!refreshQueued) {
    refreshQueued = refreshInFlight.then(() => {
      refreshQueued = null;
      return refreshSocial();
    });
  }
  return refreshQueued;
}

/* ---------- poller (en enda för hela appen) ---------- */

// Pathname-medveten polltakt: 5s realtidskänsla bara där socialdatan faktiskt
// SYNS (gruppytorna); 15s räcker gott för navbadge/toasts på övriga sidor.
// Var 5s överallt tidigare = 3 fetches var 5:e sekund hela sessionen.
const POLL_MS_ACTIVE = POLL_MS; // 5s
const POLL_MS_IDLE = 15_000;
let currentPollMs = POLL_MS_IDLE;

/** Anropas från SocialPreloader vid route-byte. */
export function setSocialPollProfile(profile: "active" | "idle") {
  const next = profile === "active" ? POLL_MS_ACTIVE : POLL_MS_IDLE;
  if (next === currentPollMs) return;
  currentPollMs = next;
  // Starta om timern med nya takten (om pollen är igång).
  if (pollTimer !== null) {
    clearTimeout(pollTimer);
    pollTimer = null;
    if (pollTickets > 0) scheduleNext();
  }
}

// Tick-räknare för pollern: vänner/inbjudningar ändras sällan — det är
// medlemslistan som driver det synliga grupp-UI:t. Hämta därför friends +
// invites bara var TREDJE tick (~15 s i aktivt läge) även i "active"-profilen,
// för att spara batteri/nät i WKWebView. Mutationer och visibilitychange går
// fortfarande via refreshSocial() som hämtar allt direkt.
let pollTick = 0;

function pollRefresh(): Promise<void> {
  pollTick += 1;
  if (pollTick % 3 === 0) return refreshSocial();
  if (refreshInFlight) return refreshInFlight;
  return fetchMembers();
}

function scheduleNext() {
  if (pollTimer !== null) return;
  pollTimer = setTimeout(() => {
    pollTimer = null;
    if (pollTickets <= 0) return;
    if (typeof document !== "undefined" && document.hidden) {
      // Flik i bakgrunden: pausa — visibilitychange återupptar.
      return;
    }
    void pollRefresh().finally(() => {
      if (pollTickets > 0) scheduleNext();
    });
  }, currentPollMs);
}

function hookVisibility() {
  if (visibilityHooked || typeof document === "undefined") return;
  visibilityHooked = true;
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && pollTickets > 0) {
      void refreshSocial();
      scheduleNext();
    }
  });
}

/** Starta pollern (räknas per konsument). Returnerar stopp-funktion. */
export function startSocialPolling(): () => void {
  pollTickets += 1;
  hookVisibility();
  scheduleNext();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    pollTickets -= 1;
    if (pollTickets <= 0 && pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
}

/** Förladda socialdata i idle time vid appstart (som swipe-korten). */
export function preloadSocialIdle() {
  const run = () => void refreshSocial();
  if (typeof requestIdleCallback !== "undefined") {
    requestIdleCallback(run, { timeout: 3000 });
  } else {
    setTimeout(run, 500);
  }
}

/** Seeda store:n med SSR-data (första snapshot utan flash) — skriver aldrig över färskare data. */
export function hydrateSocialInitial(initial: {
  friends?: SocialUser[];
  pendingIn?: FriendRequestIn[];
  pendingOut?: FriendRequestOut[];
  members?: GroupMemberItem[];
  groupCode?: string | null;
}) {
  const patch: Partial<SocialState> = {};
  if (!state.friendsReady && initial.friends) {
    patch.friends = initial.friends;
    patch.pendingIn = initial.pendingIn ?? [];
    patch.pendingOut = initial.pendingOut ?? [];
    patch.friendsReady = true;
  }
  if (!state.membersReady && initial.members) {
    patch.members = initial.members;
    patch.groupCode = initial.groupCode ?? null;
    patch.membersReady = true;
  }
  if (Object.keys(patch).length > 0) setState(patch);
}
