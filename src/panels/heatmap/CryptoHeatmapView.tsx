import React, { useEffect, useMemo, useState } from 'react';
import type { SymbolId } from '../../core/types';

interface HeatmapTile {
  symbol: string;
  sector: string;
  last: number;
  chg24h: number;
  notional24h: number;
}

interface CryptoHeatmapViewProps {
  onSelectSymbol?: (sym: SymbolId) => void;
}

function tileColor(chg: number): string {
  if (chg >= 5) return 'bg-emerald-700/80 border-emerald-500/50';
  if (chg >= 2) return 'bg-emerald-800/75 border-emerald-600/40';
  if (chg >= 0.2) return 'bg-emerald-950/85 border-emerald-700/40';
  if (chg <= -5) return 'bg-red-700/80 border-red-500/50';
  if (chg <= -2) return 'bg-red-800/75 border-red-600/40';
  if (chg <= -0.2) return 'bg-red-950/85 border-red-700/40';
  return 'bg-[#171F2E] border-[#243045]';
}

export const CryptoHeatmapView: React.FC<CryptoHeatmapViewProps> = ({ onSelectSymbol }) => {
  const [tiles, setTiles] = useState<HeatmapTile[]>([]);
  const [sectorFilter, setSectorFilter] = useState<string>('Todos');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetch('/api/market/heatmap')
      .then(async (r) => {
        const j = (await r.json()) as { tiles?: HeatmapTile[] };
        if (active && Array.isArray(j.tiles)) setTiles(j.tiles);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const sectors = useMemo(() => {
    const s = Array.from(new Set(tiles.map((t) => t.sector))).sort();
    return ['Todos', ...s];
  }, [tiles]);

  const grouped = useMemo(() => {
    const filtered = sectorFilter === 'Todos' ? tiles : tiles.filter((t) => t.sector === sectorFilter);
    const bySec = new Map<string, HeatmapTile[]>();
    for (const t of filtered) {
      const list = bySec.get(t.sector) ?? [];
      list.push(t);
      bySec.set(t.sector, list);
    }
    return Array.from(bySec.entries()).sort(
      (a, b) =>
        b[1].reduce((s, x) => s + x.notional24h, 0) - a[1].reduce((s, x) => s + x.notional24h, 0)
    );
  }, [tiles, sectorFilter]);

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[#0F141D] border-b border-[#1D2535] shrink-0">
        <div className="flex items-center gap-3">
          <h2 className="text-sm font-semibold">Mapa de Calor Cripto (Perpetuos 24h)</h2>
          <span className="text-xs text-[#8B97AB]">OKX USDT-SWAP · Tamaño por volumen nocional 24h</span>
        </div>

        <div className="flex items-center gap-1 overflow-x-auto">
          {sectors.map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setSectorFilter(sec)}
              className={`px-2.5 py-1 text-xs rounded whitespace-nowrap ${
                sectorFilter === sec ? 'bg-blue-600 text-white' : 'text-[#8B97AB] hover:text-white bg-[#0B0E14]'
              }`}
            >
              {sec}
            </button>
          ))}
        </div>
      </div>

      <div className="p-4 space-y-4">
        {loading && tiles.length === 0 ? (
          <div className="h-72 rounded border border-[#1D2535] bg-[#0F141D] animate-pulse" />
        ) : (
          grouped.map(([sector, items]) => {
            const maxVol = Math.max(1, items[0]?.notional24h ?? 1);
            return (
              <section key={sector} className="rounded border border-[#1D2535] bg-[#0F141D] p-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold text-[#E6EDF3]">{sector}</h3>
                  <span className="text-[11px] font-mono-tabular text-[#8B97AB]">{items.length} mercados</span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8 gap-1.5">
                  {items.map((tile) => {
                    const weight = tile.notional24h / maxVol;
                    const spanClass = weight > 0.5 ? 'col-span-2 row-span-2 min-h-[104px]' : 'min-h-[58px]';
                    const selectable = tile.symbol === 'BTC' || tile.symbol === 'ETH' || tile.symbol === 'SOL';

                    return (
                      <button
                        key={tile.symbol}
                        type="button"
                        onClick={() => {
                          if (selectable && onSelectSymbol) {
                            onSelectSymbol(tile.symbol as SymbolId);
                          }
                        }}
                        className={`${spanClass} ${tileColor(tile.chg24h)} border rounded p-2 flex flex-col justify-between text-left transition-opacity hover:opacity-90`}
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="text-xs font-bold text-white">{tile.symbol}</span>
                          <span className="text-[11px] font-mono-tabular text-white/80">
                            ${(tile.notional24h / 1e6).toFixed(0)}M
                          </span>
                        </div>
                        <div className="flex items-baseline justify-between w-full mt-1">
                          <span className="text-xs font-mono-tabular font-semibold text-white">
                            {tile.chg24h >= 0 ? '+' : ''}
                            {tile.chg24h.toFixed(2)}%
                          </span>
                          <span className="text-[10px] font-mono-tabular text-white/75">
                            {tile.last >= 100 ? tile.last.toFixed(1) : tile.last.toFixed(4)}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })
        )}
      </div>
    </div>
  );
};
