import React, { useEffect, useMemo, useRef, useState } from 'react';
import { binLiquidityColumn, computeLiquidityRange } from '../../core/liquidityMap';
import type { LiquidityHeatColumn, WorkerSnapshot } from '../../core/types';
import { formatPrice, formatUtcHm, formatVol, setupHiDpiCanvas, THEME } from '../shared/canvas';

interface LiquidityHeatmapViewProps {
  snapshot: WorkerSnapshot | null;
  history: LiquidityHeatColumn[];
  startedAt: number | null;
}

export const LiquidityHeatmapView: React.FC<LiquidityHeatmapViewProps> = ({
  snapshot,
  history,
  startedAt,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 520 });
  const [stepMult, setStepMult] = useState<number>(2);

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

  const step = useMemo(() => {
    const base = snapshot?.domStep ?? snapshot?.baseStep ?? 1;
    return Number((base * stepMult).toPrecision(10));
  }, [snapshot?.domStep, snapshot?.baseStep, stepMult]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const raf = requestAnimationFrame(() => {
      const { w, h } = size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      if (history.length === 0) {
        ctx.fillStyle = THEME.textMuted;
        ctx.font = '12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Recopilando instantáneas del libro de órdenes en vivo...', w / 2, h / 2);
        return;
      }

      const depthBarW = 86;
      const axisW = 72;
      const timeH = 22;
      const chartW = Math.max(120, w - depthBarW - axisW);
      const chartH = Math.max(120, h - timeH);

      const { minPrice, maxPrice, maxQty } = computeLiquidityRange(history, step);
      const span = Math.max(step * 4, maxPrice - minPrice);
      const priceToY = (p: number) => chartH - ((p - minPrice) / span) * chartH;
      const rowH = Math.max(2, (step / span) * chartH);

      const maxCols = Math.max(1, history.length);
      const colW = chartW / maxCols;
      const denom = Math.max(1e-6, maxQty);

      // Heatmap resting book over time
      history.forEach((col, i) => {
        const x = i * colW;
        const binned = binLiquidityColumn(col, step);
        for (const [idx, val] of binned) {
          const p = Number((idx * step).toPrecision(12));
          const y = priceToY(p);
          if (y < -rowH || y > chartH + rowH) continue;
          const total = val.bid + val.ask;
          const norm = Math.min(1, Math.sqrt(total / denom));
          if (norm < 0.05) continue;

          if (val.bid >= val.ask) {
            ctx.fillStyle = `rgba(34, 211, 238, ${0.12 + norm * 0.78})`;
          } else {
            ctx.fillStyle = `rgba(250, 204, 21, ${0.12 + norm * 0.78})`;
          }
          ctx.fillRect(x, y - rowH / 2, Math.ceil(colW) + 0.5, Math.max(2, Math.ceil(rowH)));
        }
      });

      // Mid price line + trade volume bubbles
      ctx.strokeStyle = '#E6EDF3';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      history.forEach((col, i) => {
        const cx = i * colW + colW / 2;
        const cy = priceToY(col.mid);
        if (i === 0) ctx.moveTo(cx, cy);
        else ctx.lineTo(cx, cy);
      });
      ctx.stroke();

      const maxTradeVol = Math.max(1e-6, ...history.map((c) => c.buyVol + c.sellVol));
      history.forEach((col, i) => {
        const tv = col.buyVol + col.sellVol;
        if (tv <= 0) return;
        const cx = i * colW + colW / 2;
        const cy = priceToY(col.mid);
        const r = Math.min(18, 2 + Math.sqrt(tv / maxTradeVol) * 14);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = col.buyVol >= col.sellVol ? 'rgba(34, 197, 94, 0.35)' : 'rgba(239, 68, 68, 0.35)';
        ctx.fill();
        ctx.strokeStyle = col.buyVol >= col.sellVol ? '#22C55E' : '#EF4444';
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // Latest right-hand live depth profile
      const latest = history[history.length - 1];
      const latestBinned = binLiquidityColumn(latest, step);
      const depthLeft = chartW + 2;
      ctx.fillStyle = THEME.surface;
      ctx.fillRect(depthLeft, 0, depthBarW - 2, chartH);

      for (const [idx, val] of latestBinned) {
        const p = Number((idx * step).toPrecision(12));
        const y = priceToY(p);
        const total = val.bid + val.ask;
        const bw = Math.min(depthBarW - 8, (total / denom) * (depthBarW - 10));
        ctx.fillStyle = val.bid >= val.ask ? 'rgba(34, 197, 94, 0.7)' : 'rgba(239, 68, 68, 0.7)';
        ctx.fillRect(depthLeft + 2, y - rowH / 2, bw, Math.max(2, rowH - 0.5));
      }

      // Price Axis
      const axisLeft = chartW + depthBarW;
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(axisLeft + 0.5, 0);
      ctx.lineTo(axisLeft + 0.5, chartH);
      ctx.stroke();

      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      for (let g = 0; g <= 7; g++) {
        const p = minPrice + (span * g) / 7;
        const y = Math.round(priceToY(p)) + 0.5;
        ctx.fillStyle = THEME.textMuted;
        ctx.fillText(formatPrice(p, step), axisLeft + 6, y + 3);
      }

      const py = Math.round(priceToY(latest.mid)) + 0.5;
      ctx.fillStyle = '#EF4444';
      ctx.fillRect(axisLeft + 1, py - 9, axisW - 2, 18);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillText(formatPrice(latest.mid, step), axisLeft + 6, py + 3);

      // Time axis
      ctx.fillStyle = THEME.surfaceAlt;
      ctx.fillRect(0, chartH, w, timeH);
      ctx.fillStyle = THEME.textMuted;
      ctx.textAlign = 'center';
      const stepIdx = Math.max(1, Math.floor(history.length / 6));
      for (let i = 0; i < history.length; i += stepIdx) {
        ctx.fillText(formatUtcHm(history[i].t), i * colW + colW / 2, chartH + 14);
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [history, size, step]);

  const startedLabel = startedAt
    ? new Date(startedAt).toISOString().slice(11, 19) + ' UTC'
    : '—';

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 bg-[#0F141D] border-b border-[#1D2535] text-xs shrink-0">
        <div className="flex items-center gap-3">
          <span className="font-semibold">Mapa de Liquidez (Libro en vivo)</span>
          <span className="text-[#8B97AB]">
            {snapshot?.symbol ?? 'BTC'} · Combinado ({Object.values(snapshot?.health ?? {}).filter((h) => h.enabled && h.bookReady).length} libros activos)
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-[11px] text-[#8B97AB] font-mono-tabular">
            Recopilando desde {startedLabel} ({history.length} muestras)
          </span>
          <label className="flex items-center gap-1.5 text-[11px] text-[#8B97AB]">
            <span>Agrupación</span>
            <select
              value={stepMult}
              onChange={(e) => setStepMult(Number(e.target.value))}
              className="bg-[#0B0E14] border border-[#1D2535] rounded px-1.5 py-0.5 text-[#E6EDF3] font-mono-tabular"
            >
              <option value={1}>×1</option>
              <option value={2}>×2</option>
              <option value={4}>×4</option>
              <option value={8}>×8</option>
            </select>
          </label>
          {snapshot?.lastPrice && (
            <span className="font-mono-tabular text-[#8B97AB]">
              Top bid/ask ref: <span className="text-[#E6EDF3]">{formatVol(snapshot.dom.rows.reduce((a, r) => a + r.bid + r.ask, 0), 'base', snapshot.lastPrice)}</span>
            </span>
          )}
        </div>
      </div>

      <div ref={containerRef} className="relative flex-1 min-h-0">
        <canvas ref={canvasRef} className="block w-full h-full" />
      </div>
    </div>
  );
};
