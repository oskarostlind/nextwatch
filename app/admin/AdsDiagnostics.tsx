"use client";
// app/admin/AdsDiagnostics.tsx — varför är fill rate låg, och NÄR föll den?
//  1. AdMob-uppdelning (30 d) per app/plattform, land och annonsenhet + fill rate per dag
//     (/api/admin/ads/breakdown → lib/admobReport.ts).
//  2. Klientens egna utfall (laddning/visning/samtycke) ur ad_events
//     (/api/admin/ads/events → lib/adEventsDb.ts).
// Byggt för mobil: varje rad är ett kort med små mätvärden i ett rutnät, inga breda tabeller.

import { useEffect, useState } from "react";
import { DailyChart } from "./charts";

type Row = {
  key: string;
  label: string;
  sub?: string;
  earnings: number;
  impressions: number;
  adRequests: number;
  matchedRequests: number;
  fillRate: number;
  showRate: number;
};
type Breakdown = { days: number; currency: string; fetchedAt: string; perApp: Row[]; perCountry: Row[]; perAdUnit: Row[] };
type FillDay = { day: string; requests: number; matched: number; fillRate: number | null };

type EventStats = {
  days: number;
  available: boolean;
  counts: { event: string; platform: string; format: string; n: number; devices: number }[];
  topErrors: { event: string; platform: string; format: string; code: string; message: string; n: number }[];
  consentStatus: Dist[];
  canRequestAds: Dist[];
  privacyOptions: Dist[];
  attStatus: Dist[];
  consentEvents: { platform: string; n: number }[];
};
type Dist = { platform: string; value: string; n: number };

const n0 = (n: number) => n.toLocaleString("sv-SE", { maximumFractionDigits: 0 });
const n2 = (n: number) => n.toLocaleString("sv-SE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (n: number) => `${(n * 100).toLocaleString("sv-SE", { maximumFractionDigits: 1 })} %`;

const PLATFORM_LABEL: Record<string, string> = { ios: "iOS", android: "Android", "?": "okänd" };
const EVENT_LABEL: Record<string, string> = {
  load_ok: "Laddning lyckades",
  load_fail: "Laddning misslyckades",
  show_ok: "Visning lyckades",
  show_fail: "Visning misslyckades",
  consent: "Samtycke kontrollerat",
};
const FORMAT_LABEL: Record<string, string> = { interstitial: "Helsida", rewarded: "Belöning", "-": "" };

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="mt-0.5 text-[11px] leading-snug text-white/40">{children}</p>;
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="truncate text-[10px] uppercase tracking-wide text-white/35">{label}</div>
      <div className={`truncate text-sm tabular-nums ${strong ? "font-bold text-cyan-300" : "text-white/80"}`}>{value}</div>
    </div>
  );
}

function BreakdownTable({
  title,
  hint,
  rows,
  currency,
}: {
  title: string;
  hint: string;
  rows: Row[];
  currency: string;
}) {
  return (
    <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <div className="border-b border-white/10 px-4 py-2.5">
        <h3 className="text-sm font-semibold text-white">{title}</h3>
        <Hint>{hint}</Hint>
      </div>
      {rows.length === 0 ? (
        <p className="px-4 py-4 text-sm text-white/40">Ingen data under perioden.</p>
      ) : (
        rows.map((r) => (
          <div key={r.key} className="border-b border-white/5 px-4 py-2.5 last:border-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-sm text-white/85">{r.label}</span>
              {r.sub && <span className="shrink-0 text-[11px] text-white/40">{r.sub}</span>}
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-1.5 sm:grid-cols-6">
              <Stat label="Förfrågn." value={n0(r.adRequests)} />
              <Stat label="Matchade" value={n0(r.matchedRequests)} />
              <Stat label="Fill rate" value={pct(r.fillRate)} strong />
              <Stat label="Visningar" value={n0(r.impressions)} />
              <Stat label="Visa-andel" value={pct(r.showRate)} />
              <Stat label="Intäkt" value={`${n2(r.earnings)} ${currency}`} />
            </div>
          </div>
        ))
      )}
    </section>
  );
}

function DistList({ title, rows }: { title: string; rows: Dist[] }) {
  const total = rows.reduce((a, r) => a + r.n, 0);
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2.5">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-white/40">{title}</div>
      {rows.length === 0 ? (
        <p className="mt-1 text-xs text-white/35">Inga händelser ännu.</p>
      ) : (
        <ul className="mt-1 space-y-0.5">
          {rows.map((r) => (
            <li key={`${r.platform}|${r.value}`} className="flex items-baseline justify-between gap-2 text-xs tabular-nums">
              <span className="min-w-0 truncate text-white/75">
                <span className="text-white/40">{PLATFORM_LABEL[r.platform] ?? r.platform}</span> {r.value}
              </span>
              <span className="shrink-0 text-white/60">
                {n0(r.n)} <span className="text-white/35">({total ? Math.round((r.n / total) * 100) : 0} %)</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EventsSection() {
  const [days, setDays] = useState<7 | 30>(7);
  const [stats, setStats] = useState<EventStats | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");

  useEffect(() => {
    let alive = true;
    setState("loading");
    fetch(`/api/admin/ads/events?days=${days}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; stats?: EventStats }) => {
        if (!alive) return;
        if (!j.ok || !j.stats) return setState("error");
        setStats(j.stats);
        setState("ok");
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, [days]);

  return (
    <section className="mt-6">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-white">Vad säger appen själv?</h3>
          <Hint>
            Utfall av annonsladdning och samtycke, rapporterat från telefonerna (iOS och Android). Skiljer ”ingen annons fanns” från
            ”förfrågan nekades” och ”samtycke saknas”.
          </Hint>
        </div>
        <div className="flex rounded-lg bg-white/[0.06] p-0.5">
          {([7, 30] as const).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => setDays(p)}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold tabular-nums transition ${
                days === p ? "bg-white text-neutral-950" : "text-white/60 hover:text-white"
              }`}
            >
              {p} d
            </button>
          ))}
        </div>
      </div>

      {state === "error" && (
        <p className="rounded-2xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          Kunde inte hämta annonshändelserna.
        </p>
      )}
      {state === "loading" && !stats && <div className="h-24 animate-pulse rounded-2xl bg-white/[0.04]" />}

      {stats && !stats.available && (
        <p className="rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-white/50">
          Tabellen ad_events finns inte och gick inte att skapa — kör prisma/sql/2026-11-30_ad_events.sql.
        </p>
      )}

      {stats?.available && (
        <div className={state === "loading" ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <div className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
            {stats.counts.length === 0 ? (
              <p className="px-4 py-4 text-sm text-white/40">
                Inga händelser ännu. De börjar komma när en app-användare nått annonsstadiet efter den här versionen.
              </p>
            ) : (
              stats.counts.map((c) => (
                <div
                  key={`${c.event}|${c.platform}|${c.format}`}
                  className="flex items-baseline justify-between gap-3 border-b border-white/5 px-4 py-2 text-sm last:border-0"
                >
                  <span className="min-w-0 truncate text-white/80">
                    {EVENT_LABEL[c.event] ?? c.event}
                    <span className="text-white/40">
                      {" "}
                      · {PLATFORM_LABEL[c.platform] ?? c.platform}
                      {FORMAT_LABEL[c.format] ? ` · ${FORMAT_LABEL[c.format]}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 tabular-nums text-white/80">
                    {n0(c.n)} <span className="text-[11px] text-white/35">{n0(c.devices)} anv.</span>
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
            <div className="border-b border-white/10 px-4 py-2.5">
              <h4 className="text-sm font-semibold text-white">Vanligaste fel</h4>
              <Hint>Felkod och text från AdMob-pluginet. ”No fill” är normalt; ”invalid request”/”consent” är något vi kan fixa.</Hint>
            </div>
            {stats.topErrors.length === 0 ? (
              <p className="px-4 py-4 text-sm text-white/40">Inga fel loggade under perioden.</p>
            ) : (
              stats.topErrors.map((e, i) => (
                <div key={i} className="border-b border-white/5 px-4 py-2 last:border-0">
                  <div className="flex items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 truncate text-white/80">
                      {e.code ? `Kod ${e.code}` : "Ingen kod"}
                      <span className="text-white/40">
                        {" "}
                        · {e.event === "load_fail" ? "laddning" : "visning"} · {PLATFORM_LABEL[e.platform] ?? e.platform}
                        {FORMAT_LABEL[e.format] ? ` · ${FORMAT_LABEL[e.format]}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-white/80">{n0(e.n)}</span>
                  </div>
                  {e.message && <p className="mt-0.5 break-words text-[11px] leading-snug text-white/45">{e.message}</p>}
                </div>
              ))
            )}
          </div>

          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            <DistList title="Samtycke (UMP)" rows={stats.consentStatus} />
            <DistList title="Får begära annonser (canRequestAds)" rows={stats.canRequestAds} />
            <DistList title="Ändra-samtycke-krav" rows={stats.privacyOptions} />
            <DistList title="Spårning (ATT)" rows={stats.attStatus} />
          </div>
          <Hint>
            Räknat per app-start (en rad per SDK-start, högst 3 per enhet och dygn).
            {stats.consentEvents.length > 0 &&
              ` Totalt ${stats.consentEvents.map((c) => `${PLATFORM_LABEL[c.platform] ?? c.platform} ${n0(c.n)}`).join(", ")}.`}
          </Hint>
        </div>
      )}
    </section>
  );
}

export default function AdsDiagnostics() {
  const [data, setData] = useState<{ breakdown: Breakdown | null; fillPerDay: FillDay[] } | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "unconfigured" | "error">("loading");

  useEffect(() => {
    let alive = true;
    fetch("/api/admin/ads/breakdown", { cache: "no-store" })
      .then((r) => r.json())
      .then((j: { ok?: boolean; configured?: boolean; breakdown?: Breakdown | null; fillPerDay?: FillDay[] }) => {
        if (!alive) return;
        if (j.configured === false) return setState("unconfigured");
        if (!j.ok) return setState("error");
        setData({ breakdown: j.breakdown ?? null, fillPerDay: j.fillPerDay ?? [] });
        setState("ok");
      })
      .catch(() => alive && setState("error"));
    return () => {
      alive = false;
    };
  }, []);

  const b = data?.breakdown ?? null;
  const cur = b?.currency ?? "SEK";

  return (
    <div className="mt-8">
      <h2 className="text-base font-bold text-white">Annonsdiagnostik</h2>
      <p className="text-xs text-white/40">Varför är fill rate låg — och när föll den? Senaste 30 dagarna, AdMobs dygn.</p>

      {state === "loading" && <div className="mt-3 h-28 animate-pulse rounded-2xl bg-white/[0.04]" />}
      {state === "error" && (
        <p className="mt-3 rounded-2xl border border-rose-500/20 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          Kunde inte hämta uppdelningen från AdMob just nu.
        </p>
      )}
      {state === "unconfigured" && (
        <p className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-white/50">
          AdMob-uppdelningen kräver ADMOB_*-variablerna (se docs/admob-setup.md). Appens egna händelser nedan fungerar ändå.
        </p>
      )}

      {state === "ok" && data && (
        <>
          <div className="mt-3">
            <DailyChart
              title="Fill rate per dag"
              hint="Andel förfrågningar som fick en annons, per dag. Dagar utan förfrågningar visas som 0."
              data={data.fillPerDay.map((d) => ({ day: d.day, value: d.fillRate == null ? 0 : Math.round(d.fillRate * 1000) / 10 }))}
              color="#22d3ee"
              summary="last"
              unit=" %"
              kind="line"
            />
          </div>
          {!b ? (
            <p className="mt-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-sm text-white/50">
              Uppdelningen gick inte att hämta just nu — kolla Vercel-loggarna efter [admob].
            </p>
          ) : (
            <>
              <BreakdownTable
                title="Per app och plattform"
                hint="Fill rate = matchade ÷ förfrågningar. Visa-andel = visningar ÷ matchade: låg betyder att annonsen laddades men aldrig visades."
                rows={b.perApp}
                currency={cur}
              />
              <BreakdownTable
                title="Per land (topp 8 efter förfrågningar)"
                hint="Fill rate skiljer sig kraftigt mellan länder — en enda dålig marknad kan dra ner snittet."
                rows={b.perCountry}
                currency={cur}
              />
              <BreakdownTable
                title="Per annonsenhet"
                hint="En enhet med många förfrågningar men 0 matchade har ofta fel id eller är inte klar hos AdMob."
                rows={b.perAdUnit}
                currency={cur}
              />
            </>
          )}
        </>
      )}

      <EventsSection />
    </div>
  );
}
