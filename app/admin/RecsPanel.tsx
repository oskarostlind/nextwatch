"use client";
// app/admin/RecsPanel.tsx — fliken "Rekommendationer" i /admin (2026-12-12).
// Data: /api/admin/recs-health. Två frågor: gillar folk det leken visar (andel ja
// per vecka, totalt och för nya användares första vecka), och håller fixarna
// (veckokontrollen i lib/recsHealth.ts: andel redan nej-svepta titlar och synliga
// kort per användare). Larmet går som push när gränserna passeras.

import { useEffect, useState } from "react";

type Week = { week: string; pos: number; neg: number; newPos: number; newNeg: number };
type Run = {
  runId: string;
  runAt: string;
  users: number;
  recycledShare: number | null;
  minVisible: number | null;
  likeRate: number | null;
};
type Latest = {
  name: string | null;
  mediaFilter: string;
  deck: number;
  visible: number;
  recycled: number;
  likeRate: number | null;
  swipes14d: number;
};
type Data = { ok: true; weekly: Week[]; runs: Run[]; latest: Latest[] };

const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 100)} %`);
const rate = (p: number, n: number) => (p + n > 0 ? p / (p + n) : null);

export default function RecsPanel() {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/recs-health", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => (j?.ok ? setData(j) : setErr(j?.message ?? "Kunde inte hämta")))
      .catch(() => setErr("Kunde inte hämta"));
  }, []);

  if (err) return <p className="text-sm text-red-300">{err}</p>;
  if (!data) return <p className="text-sm text-white/40">Laddar…</p>;

  const last = data.runs[0];
  return (
    <div className="space-y-8">
      <section>
        <h2 className="text-base font-bold text-white">Senaste veckokontrollen</h2>
        <p className="mb-3 text-xs text-white/40">
          Leken för de mest aktiva användarna, körd med den riktiga algoritmen. Larm vid mer än
          25 % redan nej-svepta eller under 15 synliga kort.
        </p>
        {last ? (
          <div className="grid grid-cols-3 gap-2">
            <Tile label="Redan nej-svepta" value={pct(last.recycledShare)} bad={(last.recycledShare ?? 0) > 0.25} />
            <Tile label="Minst synliga kort" value={String(last.minVisible ?? "–")} bad={(last.minVisible ?? 99) < 15} />
            <Tile label="Andel ja 14 d" value={pct(last.likeRate)} />
          </div>
        ) : (
          <p className="text-sm text-white/40">Ingen körning än (måndagar 06–07 svensk tid).</p>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-base font-bold text-white">Andel ja per vecka</h2>
        <table className="w-full text-left text-sm tabular-nums">
          <thead className="text-[11px] uppercase tracking-wide text-white/40">
            <tr>
              <th className="py-1">Vecka</th>
              <th>Alla</th>
              <th>Svep</th>
              <th>Nya, första veckan</th>
            </tr>
          </thead>
          <tbody>
            {[...data.weekly].reverse().map((w) => (
              <tr key={w.week} className="border-t border-white/5 text-white/80">
                <td className="py-1.5">{w.week}</td>
                <td>{pct(rate(w.pos, w.neg))}</td>
                <td>{w.pos + w.neg}</td>
                <td>
                  {pct(rate(w.newPos, w.newNeg))}
                  <span className="text-white/30"> ({w.newPos + w.newNeg})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {data.latest.length > 0 && (
        <section>
          <h2 className="mb-3 text-base font-bold text-white">Per användare (senaste körningen)</h2>
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-[11px] uppercase tracking-wide text-white/40">
              <tr>
                <th className="py-1">Användare</th>
                <th>Filter</th>
                <th>Synliga</th>
                <th>Nej igen</th>
                <th>Ja 14 d</th>
              </tr>
            </thead>
            <tbody>
              {data.latest.map((l, i) => (
                <tr key={i} className="border-t border-white/5 text-white/80">
                  <td className="max-w-[9rem] truncate py-1.5">{l.name ?? "–"}</td>
                  <td>{l.mediaFilter}</td>
                  <td>{l.visible}</td>
                  <td>{l.deck > 0 ? pct(l.recycled / l.deck) : "–"}</td>
                  <td>{pct(l.likeRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {data.runs.length > 1 && (
        <section>
          <h2 className="mb-3 text-base font-bold text-white">Tidigare kontroller</h2>
          <table className="w-full text-left text-sm tabular-nums">
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.runId} className="border-t border-white/5 text-white/80">
                  <td className="py-1.5">{r.runAt.slice(0, 10)}</td>
                  <td>{r.users} anv.</td>
                  <td>{pct(r.recycledShare)} nej igen</td>
                  <td>min {r.minVisible ?? "–"} kort</td>
                  <td>{pct(r.likeRate)} ja</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function Tile({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
      <div className="truncate text-[11px] uppercase tracking-wide text-white/40">{label}</div>
      <div className={`mt-0.5 text-2xl font-bold tabular-nums ${bad ? "text-red-300" : "text-white"}`}>{value}</div>
    </div>
  );
}
