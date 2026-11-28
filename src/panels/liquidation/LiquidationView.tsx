import React, { useEffect, useMemo, useRef, useState } from 'react';
import { estimateLiquidationHeatmap, type LeverageTier } from '../../core/liquidation';
import { idxToPrice } from '../../core/math';
import type { Candle, SymbolId } from '../../core/types';
import { formatPrice, setupHiDpiCanvas, THEME } from '../shared/canvas';

interface LiquidationViewProps {
  defaultSymbol: SymbolId;
}

type RangeKey = '12h' | '1D' | '3D' | '7D' | '1M' | '3M' | '6M' | '1Y';
type DisplayMode = 'heatmap' | 'levels' | 'both';
type PaletteKey = 'classic' | 'viridis';

function formatUsdCompact(v: number): string {
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function heatColor(norm: number, palette: PaletteKey): string {
  const t = Math.max(0, Math.min(1, norm));
  if (t < 0.04) return 'rgba(0,0,0,0)';
  if (palette === 'classic') {
    // Deep purple -> teal -> green -> yellow
    if (t < 0.35) {
      const k = t / 0.35;
      return `rgba(${Math.round(48 * (1 - k) + 20 * k)}, ${Math.round(25 * (1 - k) + 120 * k)}, ${Math.round(90 + 60 * k)}, ${0.25 + k * 0.55})`;
    }
    if (t < 0.7) {
      const k = (t - 0.35) / 0.35;
      return `rgba(${Math.round(20 + 30 * k)}, ${Math.round(120 + 100 * k)}, ${Math.round(150 * (1 - k) + 60 * k)}, ${0.75 + k * 0.2})`;
    }
    const k = (t - 0.7) / 0.3;
    return `rgba(${Math.round(50 + 200 * k)}, ${Math.round(220 + 25 * k)}, ${Math.round(60 * (1 - k) + 30 * k)}, 0.95)`;
  }
  // Viridis
  const r = Math.round(68 + 185 * Math.pow(t, 1.5));
  const g = Math.round(1 + 215 * t);
  const b = Math.round(84 + 70 * Math.sin(t * Math.PI));
  return `rgba(${r}, ${g}, ${b}, ${0.25 + t * 0.72})`;
}

export const LiquidationView: React.FC<LiquidationViewProps> = ({ defaultSymbol }) => {
  const [symbol, setSymbol] = useState<SymbolId>(defaultSymbol);
  const [ex, setEx] = useState<'okx' | 'hyper'>('okx');
  const [range, setRange] = useState<RangeKey>('7D');
  const [mode, setMode] = useState<DisplayMode>('both');
  const [tier, setTier] = useState<LeverageTier>('all');
  const [palette, setPalette] = useState<PaletteKey>('classic');

  const [candles, setCandles] = useState<Candle[]>([]);
  const [sourceName, setSourceName] = useState<string>('OKX');
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 520 });

  useEffect(() => {
    setSymbol(defaultSymbol);
  }, [defaultSymbol]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    fetch(`/api/market/candles?symbol=${symbol}&range=${range}&ex=${ex}`)
      .then(async (r) => {
        const j = (await r.json()) as { candles?: Candle[]; source?: string; error?: string };
        if (!active) return;
        if (!r.ok || !j.candles?.length) {
          setError(j.error ?? 'Sin velas disponibles');
          setCandles([]);
        } else {
          setCandles(j.candles);
          setSourceName(j.source ?? ex.toUpperCase());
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
  }, [symbol, range, ex]);

  const result = useMemo(() => estimateLiquidationHeatmap(candles, tier), [candles, tier]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || result.columns.length === 0) return;

    const raf = requestAnimationFrame(() => {
      const { w, h } = size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      const axisW = 72;
      const deltaH = mode === 'heatmap' ? 0 : 88;
      const timeH = 22;
      const chartW = Math.max(120, w - axisW);
      const chartH = Math.max(140, h - deltaH - timeH);

      const cols = result.columns;
      const colW = chartW / cols.length;
      const minP = result.minPrice;
      const maxP = result.maxPrice;
      const span = Math.max(1e-6, maxP - minP);
      const priceToY = (p: number) => chartH - ((p - minP) / span) * chartH;
      const rowH = Math.max(2, (result.step / span) * chartH);

      // Heatmap cells
      if (mode === 'heatmap' || mode === 'both') {
        const denom = Math.max(1, result.maxIntensity);
        cols.forEach((col, i) => {
          const x = i * colW;
          for (const [idx, val] of col.bands) {
            const p = idxToPrice(idx, result.step);
            const y = priceToY(p);
            if (y < -rowH || y > chartH + rowH) continue;
            const norm = Math.sqrt(val / denom);
            ctx.fillStyle = heatColor(norm, palette);
            ctx.fillRect(x, y - rowH / 2, Math.ceil(colW) + 0.5, Math.ceil(rowH));
          }
        });
      }

      // Open levels horizontal bars if mode === 'levels' or 'both'
      if (mode === 'levels') {
        const maxOpen = Math.max(1, ...result.openLevels.map((l) => l.totalUsd));
        for (const lvl of result.openLevels) {
          const y = priceToY(lvl.price);
          if (y < 0 || y > chartH) continue;
          const barW = (lvl.totalUsd / maxOpen) * (chartW * 0.65);
          ctx.fillStyle = lvl.longLiqUsd > lvl.shortLiqUsd ? 'rgba(59,130,246,0.35)' : 'rgba(245,158,11,0.35)';
          ctx.fillRect(chartW - barW, y - rowH / 2, barW, Math.max(2, rowH - 1));
        }
      }

      // Price grid & right axis
      ctx.strokeStyle = 'rgba(255,255,255,0.06)';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      for (let g = 0; g <= 6; g++) {
        const p = minP + (span * g) / 6;
        const y = Math.round(priceToY(p)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.fillStyle = THEME.textMuted;
        ctx.fillText(formatPrice(p, result.step), chartW + 6, y + 3);
      }

      // Candlesticks overlay
      cols.forEach((_col, i) => {
        const c = candles[i];
        if (!c) return;
        const cx = i * colW + colW / 2;
        const isBull = c.c >= c.o;
        ctx.strokeStyle = isBull ? '#22C55E' : '#EF4444';
        ctx.fillStyle = isBull ? '#22C55E' : '#EF4444';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx, priceToY(c.h));
        ctx.lineTo(cx, priceToY(c.l));
        ctx.stroke();

        const bw = Math.max(1.5, colW * 0.55);
        const yO = priceToY(c.o);
        const yC = priceToY(c.c);
        ctx.fillRect(cx - bw / 2, Math.min(yO, yC), bw, Math.max(1.5, Math.abs(yC - yO)));
      });

      // Last price badge
      const lastP = candles[candles.length - 1]?.c;
      if (lastP) {
        const py = Math.round(priceToY(lastP)) + 0.5;
        ctx.fillStyle = '#16A34A';
        ctx.fillRect(chartW + 1, py - 9, axisW - 2, 18);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '600 10px "JetBrains Mono", monospace';
        ctx.fillText(formatPrice(lastP, result.step), chartW + 6, py + 3);
      }

      // Liq Levels Delta bottom subpanel
      if (deltaH > 0) {
        const top = chartH;
        ctx.fillStyle = THEME.surface;
        ctx.fillRect(0, top, chartW, deltaH);
        ctx.strokeStyle = THEME.border;
        ctx.beginPath();
        ctx.moveTo(0, top + 0.5);
        ctx.lineTo(w, top + 0.5);
        ctx.stroke();

        ctx.fillStyle = THEME.textMuted;
        ctx.font = '10px "Plus Jakarta Sans", sans-serif';
        ctx.fillText('Delta niveles estimados (barridos)', 8, top + 13);

        const maxD = Math.max(1, ...cols.map((c) => Math.max(Math.abs(c.longDeltaUsd), Math.abs(c.shortDeltaUsd))));
        const midY = top + 18 + (deltaH - 24) / 2;
        const halfH = (deltaH - 26) / 2;
        cols.forEach((col, i) => {
          const net = col.shortDeltaUsd + col.longDeltaUsd;
          const bh = Math.min(halfH, (Math.abs(net) / maxD) * halfH);
          ctx.fillStyle = net >= 0 ? '#22C55E' : '#EF4444';
          const x = i * colW;
          if (net >= 0) ctx.fillRect(x, midY - bh, Math.max(1.5, colW - 1), bh);
          else ctx.fillRect(x, midY, Math.max(1.5, colW - 1), bh);
        });
      }

      // Time axis
      const tTop = chartH + deltaH;
      ctx.fillStyle = THEME.surfaceAlt;
      ctx.fillRect(0, tTop, w, timeH);
      ctx.fillStyle = THEME.textMuted;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      const stepIdx = Math.max(1, Math.floor(cols.length / 8));
      for (let i = 0; i < cols.length; i += stepIdx) {
        const d = new Date(cols[i].t);
        const lbl = range === '12h' || range === '1D'
          ? `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
          : `${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
        ctx.fillText(lbl, i * colW + colW / 2, tTop + 14);
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [result, candles, size, mode, palette, range]);

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3]">
      {/* Sub-toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-[#0F141D] border-b border-[#1D2535] text-xs shrink-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[#E6EDF3]">Mapa de Liquidaciones</span>
          <span className="text-[11px] text-amber-400/90">
            · Estimado por volumen agresor y apalancamientos supuestos (no son datos del exchange)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Símbolo liquidaciones"
            value={symbol}
            onChange={(e) => setSymbol(e.target.value as SymbolId)}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1 text-xs"
          >
            <option value="BTC">BTC</option>
            <option value="ETH">ETH</option>
            <option value="SOL">SOL</option>
          </select>

          <select
            aria-label="Fuente velas"
            value={ex}
            onChange={(e) => setEx(e.target.value as 'okx' | 'hyper')}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1 text-xs"
          >
            <option value="okx">OKX</option>
            <option value="hyper">Hyperliquid</option>
          </select>

          <div className="flex items-center bg-[#0B0E14] border border-[#1D2535] rounded p-0.5">
            {(['12h', '1D', '3D', '7D', '1M', '3M', '6M', '1Y'] as RangeKey[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`px-2 py-0.5 rounded-sm font-mono-tabular ${
                  range === r ? 'bg-blue-600 text-white' : 'text-[#8B97AB] hover:text-white'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="flex items-center bg-[#0B0E14] border border-[#1D2535] rounded p-0.5">
            {(['heatmap', 'levels', 'both'] as DisplayMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                className={`px-2 py-0.5 rounded-sm capitalize ${
                  mode === m ? 'bg-[#1E293B] text-white' : 'text-[#8B97AB] hover:text-white'
                }`}
              >
                {m === 'both' ? 'Ambos' : m === 'levels' ? 'Niveles' : 'Heatmap'}
              </button>
            ))}
          </div>

          <select
            aria-label="Nivel de apalancamiento"
            value={tier}
            onChange={(e) => setTier(e.target.value as LeverageTier)}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1 text-xs"
          >
            <option value="all">Todo apalancamiento</option>
            <option value="tier1">Tier 1 (50x–100x)</option>
            <option value="tier2">Tier 2 (10x–25x)</option>
            <option value="tier3">Tier 3 (5x–10x)</option>
          </select>

          <select
            aria-label="Paleta"
            value={palette}
            onChange={(e) => setPalette(e.target.value as PaletteKey)}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1 text-xs"
          >
            <option value="classic">Clásico</option>
            <option value="viridis">Viridis</option>
          </select>
        </div>
      </div>

      {/* Main Content: Canvas + Open Levels Sidebar */}
      <div className="flex-1 min-h-0 flex">
        <div ref={containerRef} className="relative flex-1 min-w-0 h-full">
          {loading && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-[#8B97AB] z-10">
              Cargando velas públicas de {sourceName} ({range})...
            </div>
          )}
          {error && !loading && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-red-400 z-10">
              {error}
            </div>
          )}
          <canvas ref={canvasRef} className="block w-full h-full" />
        </div>

        <aside className="hidden md:flex flex-col w-60 border-l border-[#1D2535] bg-[#0F141D] p-3 overflow-y-auto shrink-0">
          <div className="text-xs font-semibold text-[#E6EDF3] mb-2">Niveles abiertos≈</div>
          <div className="space-y-1 text-xs font-mono-tabular pb-3 border-b border-[#1D2535]">
            <div className="flex justify-between">
              <span className="text-[#8B97AB]">Arriba (Shorts)</span>
              <span className="text-amber-300">{formatUsdCompact(result.aboveTotalUsd)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#8B97AB]">Abajo (Longs)</span>
              <span className="text-sky-300">{formatUsdCompact(result.belowTotalUsd)}</span>
            </div>
          </div>

          <div className="mt-3 space-y-1.5 text-[11px] font-mono-tabular">
            {result.openLevels.slice(0, 14).map((lvl) => {
              const maxT = Math.max(1, result.openLevels[0]?.totalUsd ?? 1);
              const pct = Math.min(100, (lvl.totalUsd / maxT) * 100);
              return (
                <div key={lvl.price}>
                  <div className="flex justify-between text-[#8B97AB]">
                    <span>{formatPrice(lvl.price, result.step)}</span>
                    <span className="text-[#E6EDF3]">{formatUsdCompact(lvl.totalUsd)}</span>
                  </div>
                  <div className="h-1 w-full bg-[#131924] rounded overflow-hidden mt-0.5">
                    <div
                      className={`h-full ${lvl.shortLiqUsd >= lvl.longLiqUsd ? 'bg-amber-400/80' : 'bg-sky-400/80'}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </aside>
      </div>
    </div>
  );
};
