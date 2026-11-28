import React, { useEffect, useMemo, useState } from 'react';

interface KalshiMarket {
  ticker: string;
  title: string;
  subtitle: string;
  yesMid: number;
  closeTime: string;
  floorStrike: number | null;
  capStrike: number | null;
}

interface FedPayload {
  fetchedAt: number;
  targetLower: number | null;
  targetUpper: number | null;
  effectiveRate: number | null;
  fredDate: string | null;
  kalshiCount: number;
  markets: KalshiMarket[];
  error?: string;
}

interface FomcRow {
  meeting: string;
  cut50: number;
  cut25: number;
  hold: number;
  hike25: number;
  impliedRate: number;
  moveBp: number;
}

export const FedRateView: React.FC = () => {
  const [data, setData] = useState<FedPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch('/api/market/fed')
      .then(async (r) => {
        const j = (await r.json()) as FedPayload;
        if (!active) return;
        if (!r.ok || j.error) {
          setError(j.error ?? 'Error cargando datos FOMC');
        } else {
          setData(j);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Error de red');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const currentMidRate = useMemo(() => {
    if (data?.targetLower !== null && data?.targetLower !== undefined && data?.targetUpper !== null && data?.targetUpper !== undefined) {
      return (data.targetLower + data.targetUpper) / 2;
    }
    return data?.effectiveRate ?? null;
  }, [data]);

  // Group Kalshi contracts by closeTime/meeting when available
  const meetingRows: FomcRow[] = useMemo(() => {
    if (!data || data.markets.length === 0 || currentMidRate === null) return [];
    const byDate = new Map<string, KalshiMarket[]>();
    for (const m of data.markets) {
      const dateKey = m.closeTime ? m.closeTime.slice(0, 10) : 'Sin fecha';
      const arr = byDate.get(dateKey) ?? [];
      arr.push(m);
      byDate.set(dateKey, arr);
    }

    const rows: FomcRow[] = [];
    const baseRate = currentMidRate;
    for (const [dateKey, list] of Array.from(byDate.entries()).sort()) {
      let cut50 = 0;
      let cut25 = 0;
      let hold = 0;
      let hike25 = 0;
      let weightedRate = 0;
      let weightSum = 0;

      for (const m of list) {
        const prob = Math.max(0, Math.min(100, m.yesMid));
        const strike = m.floorStrike ?? m.capStrike;
        if (strike === null || prob <= 0) continue;
        weightedRate += strike * prob;
        weightSum += prob;

        const diffBp = Math.round((strike - baseRate) * 100);
        if (diffBp <= -40) cut50 += prob;
        else if (diffBp <= -15) cut25 += prob;
        else if (diffBp < 15) hold += prob;
        else hike25 += prob;
      }

      if (weightSum > 0) {
        const norm = 100 / Math.max(1, cut50 + cut25 + hold + hike25);
        const imp = weightedRate / weightSum;
        rows.push({
          meeting: dateKey,
          cut50: Math.round(cut50 * norm),
          cut25: Math.round(cut25 * norm),
          hold: Math.round(hold * norm),
          hike25: Math.round(hike25 * norm),
          impliedRate: imp,
          moveBp: Math.round((imp - baseRate) * 100),
        });
      }
    }
    return rows.slice(0, 10);
  }, [data, currentMidRate]);

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-2.5 bg-[#0F141D] border-b border-[#1D2535] shrink-0">
        <div>
          <h2 className="text-sm font-semibold">Expectativas de Tasas Fed (FOMC)</h2>
          <p className="text-[11px] text-[#8B97AB]">
            Fuente pública: FRED (rango objetivo y EFFR) + mercados predictivos Kalshi (tasas implícitas≈)
          </p>
        </div>

        <div className="flex items-center gap-6 text-xs font-mono-tabular">
          <div>
            <span className="text-[#8B97AB] mr-2">Rango objetivo</span>
            <span className="font-semibold text-[#E6EDF3]">
              {data?.targetLower !== null && data?.targetUpper !== null && data
                ? `${data.targetLower.toFixed(2)}% – ${data.targetUpper.toFixed(2)}%`
                : '—'}
            </span>
          </div>
          <div>
            <span className="text-[#8B97AB] mr-2">EFFR (FRED)</span>
            <span className="font-semibold text-sky-400">
              {data?.effectiveRate !== null && data ? `${data.effectiveRate.toFixed(2)}%` : '—'}
            </span>
          </div>
          <div className="text-[#8B97AB]">
            Fecha FRED: {data?.fredDate ?? '—'}
          </div>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {loading && (
          <div className="p-6 rounded border border-[#1D2535] bg-[#0F141D] text-xs text-[#8B97AB]">
            Consultando FRED y mercados FOMC de Kalshi...
          </div>
        )}

        {error && !loading && (
          <div className="p-4 rounded border border-red-500/40 bg-red-500/10 text-xs text-red-300">
            {error}
          </div>
        )}

        {!loading && data && meetingRows.length > 0 && (
          <div className="rounded border border-[#1D2535] bg-[#0F141D] overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[#1D2535] text-[#8B97AB]">
                  <th className="text-left font-medium py-2.5 px-3">Reunión / Vencimiento</th>
                  <th className="text-right font-medium py-2.5 px-3">Recorte 50+ pb</th>
                  <th className="text-right font-medium py-2.5 px-3">Recorte 25 pb</th>
                  <th className="text-right font-medium py-2.5 px-3">Mantener</th>
                  <th className="text-right font-medium py-2.5 px-3">Subida 25+ pb</th>
                  <th className="text-right font-medium py-2.5 px-3">Movimiento≈</th>
                  <th className="text-right font-medium py-2.5 px-3">Tasa implícita≈</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#151C29] font-mono-tabular">
                {meetingRows.map((row) => (
                  <tr key={row.meeting} className="hover:bg-[#131924]">
                    <td className="py-2.5 px-3 font-sans font-medium text-[#E6EDF3]">{row.meeting}</td>
                    <td className="py-2.5 px-3 text-right text-emerald-300">{row.cut50}%</td>
                    <td className="py-2.5 px-3 text-right text-emerald-400">{row.cut25}%</td>
                    <td className="py-2.5 px-3 text-right text-[#E6EDF3]">{row.hold}%</td>
                    <td className="py-2.5 px-3 text-right text-red-400">{row.hike25}%</td>
                    <td className={`py-2.5 px-3 text-right ${row.moveBp <= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {row.moveBp > 0 ? '+' : ''}{row.moveBp} pb
                    </td>
                    <td className="py-2.5 px-3 text-right font-semibold text-sky-300">
                      {row.impliedRate.toFixed(3)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!loading && data && meetingRows.length === 0 && data.markets.length > 0 && (
          <div className="rounded border border-[#1D2535] bg-[#0F141D] p-4">
            <h3 className="text-xs font-semibold mb-3">Contratos públicos Kalshi FOMC ({data.markets.length})</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
              {data.markets.slice(0, 18).map((m) => (
                <div key={m.ticker} className="p-2.5 rounded border border-[#1D2535] bg-[#0B0E14] flex justify-between gap-2">
                  <div className="truncate">
                    <div className="font-medium text-[#E6EDF3] truncate">{m.title || m.ticker}</div>
                    <div className="text-[11px] text-[#8B97AB] font-mono-tabular">{m.ticker}</div>
                  </div>
                  <div className="font-mono-tabular text-sky-400 font-semibold shrink-0">
                    {m.yesMid.toFixed(0)}%
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!loading && data && data.markets.length === 0 && (
          <div className="p-4 rounded border border-[#1D2535] bg-[#0F141D] text-xs text-[#8B97AB]">
            Kalshi no devolvió contratos FOMC abiertos en este momento (los datos oficiales de FRED sí están actualizados arriba).
          </div>
        )}
      </div>
    </div>
  );
};
