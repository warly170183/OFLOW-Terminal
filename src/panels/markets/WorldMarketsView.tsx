import React, { useEffect, useMemo, useState } from 'react';

interface WorldMarketItem {
  category: string;
  symbol: string;
  name: string;
  price: number | null;
  chgPct: number | null;
}

type MarketFilter = 'Overview' | 'Indices' | 'FX' | 'Crypto' | 'Commodities' | 'Rates' | 'Movers';

export const WorldMarketsView: React.FC = () => {
  const [filter, setFilter] = useState<MarketFilter>('Overview');
  const [items, setItems] = useState<WorldMarketItem[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    fetch('/api/market/world')
      .then(async (r) => {
        const j = (await r.json()) as { items?: WorldMarketItem[]; fetchedAt?: number };
        if (Array.isArray(j.items)) setItems(j.items);
        if (j.fetchedAt) setFetchedAt(j.fetchedAt);
      })
      .catch(() => {
        // ignore
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  const categories = useMemo(() => {
    if (filter === 'Movers') {
      const sorted = [...items]
        .filter((i) => i.chgPct !== null)
        .sort((a, b) => Math.abs(b.chgPct ?? 0) - Math.abs(a.chgPct ?? 0));
      return [{ title: 'Mayores movimientos 24h', rows: sorted }];
    }
    const order = filter === 'Overview'
      ? ['Indices', 'FX', 'Commodities', 'Rates', 'Crypto']
      : [filter];

    return order.map((cat) => ({
      title: cat,
      rows: items.filter((i) => i.category === cat),
    }));
  }, [items, filter]);

  const formatVal = (cat: string, val: number | null) => {
    if (val === null) return '—';
    if (cat === 'Rates') return `${val.toFixed(3)}%`;
    if (cat === 'FX') return val.toFixed(4);
    if (val >= 1000) return val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return val.toFixed(2);
  };

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-y-auto">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[#0F141D] border-b border-[#1D2535] shrink-0">
        <div className="flex items-center gap-2 overflow-x-auto">
          {(['Overview', 'Indices', 'FX', 'Crypto', 'Commodities', 'Rates', 'Movers'] as MarketFilter[]).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`px-2.5 py-1 text-xs rounded transition-colors whitespace-nowrap ${
                filter === tab ? 'bg-[#1E293B] text-white font-medium' : 'text-[#8B97AB] hover:text-white'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3 text-xs text-[#8B97AB]">
          <span className="font-mono-tabular">
            {fetchedAt ? `Act. ${new Date(fetchedAt).toISOString().slice(11, 19)} UTC` : 'Cargando...'}
          </span>
          <button
            type="button"
            onClick={load}
            className="px-2 py-1 rounded border border-[#1D2535] hover:bg-[#1A2232] text-[#E6EDF3]"
          >
            Actualizar
          </button>
        </div>
      </div>

      <div className="p-4 grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
        {loading && items.length === 0 ? (
          Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-64 rounded border border-[#1D2535] bg-[#0F141D] animate-pulse" />
          ))
        ) : (
          categories.map((group) => (
            <section
              key={group.title}
              className="rounded border border-[#1D2535] bg-[#0F141D] overflow-hidden"
            >
              <header className="px-3.5 py-2 border-b border-[#1D2535] flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#E6EDF3]">{group.title}</h3>
                <span className="text-[11px] text-[#8B97AB] font-mono-tabular">{group.rows.length}</span>
              </header>
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[#8B97AB] border-b border-[#1D2535]">
                    <th className="text-left font-normal py-1.5 px-3">Activo</th>
                    <th className="text-right font-normal py-1.5 px-3">Último</th>
                    <th className="text-right font-normal py-1.5 px-3">Var %</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#151C29]">
                  {group.rows.map((row) => {
                    const pos = (row.chgPct ?? 0) >= 0;
                    return (
                      <tr key={`${row.category}-${row.symbol}`} className="hover:bg-[#131924]">
                        <td className="py-2 px-3">
                          <div className="font-semibold text-[#E6EDF3]">{row.symbol}</div>
                          <div className="text-[11px] text-[#8B97AB] truncate max-w-[160px]">{row.name}</div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono-tabular text-[#E6EDF3]">
                          {formatVal(row.category, row.price)}
                        </td>
                        <td
                          className={`py-2 px-3 text-right font-mono-tabular ${
                            row.chgPct === null
                              ? 'text-[#526075]'
                              : pos
                              ? 'text-emerald-400'
                              : 'text-red-400'
                          }`}
                        >
                          {row.chgPct === null
                            ? '—'
                            : `${pos ? '+' : ''}${row.chgPct.toFixed(2)}%`}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </section>
          ))
        )}
      </div>
    </div>
  );
};
