import React, { useEffect, useState } from 'react';

interface PositioningItem {
  coin: string;
  source?: string;
  current?: number;
  median?: number;
  delta24h?: number;
  percentile?: number;
  series: { t: number; longPct: number }[];
  error?: string;
}

export const PositioningView: React.FC = () => {
  const [windowDays, setWindowDays] = useState<'7D' | '30D'>('7D');
  const [items, setItems] = useState<PositioningItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch(`/api/market/positioning?window=${windowDays}`)
      .then(async (r) => {
        const j = (await r.json()) as { items?: PositioningItem[] };
        if (active && Array.isArray(j.items)) {
          setItems(j.items);
        }
      })
      .catch(() => {
        // Keep current state
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [windowDays]);

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-y-auto">
      <div className="flex items-center justify-between gap-4 px-4 py-2.5 bg-[#0F141D] border-b border-[#1D2535] shrink-0">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold">Posicionamiento · Cuentas Top Traders (% Long)</h2>
          <span className="text-xs text-[#8B97AB]">OKX Datos Públicos · 8 monedas</span>
        </div>

        <div className="flex items-center gap-1 bg-[#0B0E14] border border-[#1D2535] rounded p-0.5 text-xs">
          {(['7D', '30D'] as const).map((w) => (
            <button
              key={w}
              type="button"
              onClick={() => setWindowDays(w)}
              className={`px-2.5 py-1 rounded-sm font-mono-tabular ${
                windowDays === w ? 'bg-blue-600 text-white' : 'text-[#8B97AB] hover:text-white'
              }`}
            >
              {w}
            </button>
          ))}
        </div>
      </div>

      <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        {loading && items.length === 0 ? (
          Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="h-44 rounded border border-[#1D2535] bg-[#0F141D] animate-pulse" />
          ))
        ) : (
          items.map((item) => {
            const minV = item.series.length > 0 ? Math.min(...item.series.map((s) => s.longPct)) : 40;
            const maxV = item.series.length > 0 ? Math.max(...item.series.map((s) => s.longPct)) : 80;
            const span = Math.max(1, maxV - minV);
            const deltaPos = (item.delta24h ?? 0) >= 0;

            return (
              <div
                key={item.coin}
                className="flex flex-col justify-between rounded border border-[#1D2535] bg-[#0F141D] p-3.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold">{item.coin}</span>
                      <span className="text-[11px] font-mono-tabular text-[#8B97AB]">
                        P{item.percentile ?? '—'}
                      </span>
                    </div>
                    {item.error ? (
                      <div className="text-xs text-amber-400 mt-1">{item.error}</div>
                    ) : (
                      <div className="text-xs text-[#8B97AB] font-mono-tabular mt-0.5">
                        Actual {item.current?.toFixed(1)}% · Mediana {item.median?.toFixed(1)}% ·{' '}
                        <span className={deltaPos ? 'text-emerald-400' : 'text-red-400'}>
                          24h {deltaPos ? '+' : ''}{item.delta24h?.toFixed(2)} pts
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Bar distribution */}
                <div className="mt-4 h-20 flex items-end gap-[2px]">
                  {item.series.map((pt, idx) => {
                    const hPct = Math.max(8, ((pt.longPct - minV) / span) * 100);
                    const isLatest = idx === item.series.length - 1;
                    return (
                      <div
                        key={pt.t}
                        title={`${new Date(pt.t).toISOString().slice(0, 16)} UTC: ${pt.longPct.toFixed(1)}%`}
                        className={`flex-1 rounded-t-[1px] ${
                          isLatest ? 'bg-blue-400' : pt.longPct >= (item.median ?? 50) ? 'bg-emerald-500/75' : 'bg-emerald-500/35'
                        }`}
                        style={{ height: `${hPct}%` }}
                      />
                    );
                  })}
                </div>

                <div className="mt-2 pt-2 border-t border-[#1D2535] flex justify-between text-[11px] font-mono-tabular text-[#8B97AB]">
                  <span>Mín {minV.toFixed(1)}%</span>
                  <span>Med {item.median?.toFixed(1) ?? '—'}%</span>
                  <span>Máx {maxV.toFixed(1)}%</span>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
