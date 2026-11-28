import React, { useEffect, useRef, useState } from 'react';
import type { BacktestPosition } from '../../core/backtest';
import { computeHeikinAshi, computeSessionVolumeProfile } from '../../core/chartTypes';
import type {
  ChartDrawing,
  ChartType,
  DrawingTool,
  FootprintMode,
  PriceAlert,
  UnitMode,
  WorkerSnapshot,
} from '../../core/types';
import { formatPrice, formatSignedVol, formatUtcHm, formatVol, setupHiDpiCanvas, THEME } from '../shared/canvas';

interface FootprintCanvasProps {
  snapshot: WorkerSnapshot | null;
  mode: FootprintMode;
  chartType: ChartType;
  unitMode: UnitMode;
  activeTool: DrawingTool;
  horizontalLines: number[];
  drawings: ChartDrawing[];
  alerts: PriceAlert[];
  backtestPosition?: BacktestPosition | null;
  onToggleLine: (price: number) => void;
  onAddDrawing: (drawing: ChartDrawing) => void;
  onToolUsed?: () => void;
  onScaleChange: (pxPerPriceUnit: number, visibleCandleCount: number) => void;
}

export const FootprintCanvas: React.FC<FootprintCanvasProps> = ({
  snapshot,
  mode,
  chartType,
  unitMode,
  activeTool,
  horizontalLines,
  drawings,
  alerts,
  backtestPosition = null,
  onToggleLine,
  onAddDrawing,
  onToolUsed,
  onScaleChange,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [renderTick, setRenderTick] = useState(0);
  const [textDraft, setTextDraft] = useState<{ x: number; y: number; t: number; p: number; value: string } | null>(null);

  const viewRef = useRef({
    candleWidth: 104,
    pxPerPriceUnit: 0.7,
    panCandles: 0,
    centerPrice: null as number | null,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartPanCandles: 0,
    dragStartCenterPrice: 0,
    drawingDraft: null as { t1: number; p1: number; t2: number; p2: number } | null,
    size: { w: 600, h: 500 },
    lastBacktestActive: false,
  });

  const isBacktestActive = Boolean(snapshot?.backtest?.active);
  useEffect(() => {
    if (viewRef.current.lastBacktestActive !== isBacktestActive) {
      viewRef.current.lastBacktestActive = isBacktestActive;
      viewRef.current.centerPrice = null;
      viewRef.current.panCandles = 0;
      setRenderTick((t) => t + 1);
    }
  }, [isBacktestActive]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.floor(entry.contentRect.width);
        const h = Math.floor(entry.contentRect.height);
        viewRef.current.size = { w, h };
        setRenderTick((t) => t + 1);
        const visibleCount = Math.max(4, Math.ceil((w - 76) / viewRef.current.candleWidth) + 2);
        onScaleChange(viewRef.current.pxPerPriceUnit, visibleCount);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [onScaleChange]);

  const coordsToData = (x: number, y: number): { t: number; p: number } | null => {
    if (!snapshot || snapshot.footprint.length === 0) return null;
    const { w, h } = viewRef.current.size;
    const axisW = 74;
    const cvdH = 66;
    const timeAxisH = 22;
    const chartW = Math.max(100, w - axisW);
    const chartH = Math.max(120, h - cvdH - timeAxisH);

    const candles = snapshot.footprint;
    const refPrice = snapshot.lastPrice ?? candles[candles.length - 1]?.c ?? 0;
    const centerPrice = viewRef.current.centerPrice ?? refPrice;
    const pxPerUnit = viewRef.current.pxPerPriceUnit;
    const candleW = viewRef.current.candleWidth;
    const panPx = viewRef.current.panCandles * candleW;
    const rightMargin = 14;
    const tfMs = snapshot.timeframe === '1m' ? 60_000 : snapshot.timeframe === '5m' ? 300_000 : 900_000;

    const lastIdx = candles.length - 1;
    const lastCenterX = chartW - rightMargin + panPx - (candleW - 8) / 2;
    const candleOffsetFromLast = (x - lastCenterX) / candleW;
    const t = candles[lastIdx].t + Math.round(candleOffsetFromLast) * tfMs;
    const p = centerPrice - (y - chartH / 2) / pxPerUnit;
    return { t, p: Number((Math.round(p / snapshot.baseStep) * snapshot.baseStep).toPrecision(10)) };
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;

    const draw = () => {
      const { w, h } = viewRef.current.size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      const axisW = 74;
      const cvdH = 66;
      const timeAxisH = 22;
      const chartW = Math.max(100, w - axisW);
      const chartH = Math.max(120, h - cvdH - timeAxisH);

      if (!snapshot || (snapshot.footprint.length === 0 && snapshot.lastPrice === null)) {
        ctx.fillStyle = THEME.textMuted;
        ctx.font = '12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Conectando con los exchanges públicos para generar Footprint...', chartW / 2, chartH / 2);
        return;
      }

      const candles = snapshot.footprint;
      const lastC = candles[candles.length - 1];
      const refPrice = snapshot.lastPrice ?? lastC?.c ?? 0;

      if (viewRef.current.centerPrice === null && refPrice > 0) {
        viewRef.current.centerPrice = refPrice;
        const targetInitialStep = snapshot.baseStep * 5;
        viewRef.current.pxPerPriceUnit = 16 / targetInitialStep;
        const visibleCount = Math.max(4, Math.ceil(chartW / viewRef.current.candleWidth) + 2);
        onScaleChange(viewRef.current.pxPerPriceUnit, visibleCount);
      }

      const centerPrice = viewRef.current.centerPrice ?? refPrice;
      const pxPerUnit = viewRef.current.pxPerPriceUnit;
      const candleW = viewRef.current.candleWidth;
      const cellStep = snapshot.cellStep;
      const rowPx = Math.max(11, cellStep * pxPerUnit);
      const tfMs = snapshot.timeframe === '1m' ? 60_000 : snapshot.timeframe === '5m' ? 300_000 : 900_000;

      const priceToY = (p: number) => chartH / 2 + (centerPrice - p) * pxPerUnit;
      const yToPrice = (y: number) => centerPrice - (y - chartH / 2) / pxPerUnit;

      const gap = 8;
      const rightMargin = 14;
      const panPx = viewRef.current.panCandles * candleW;
      const lastCandleCenterX = chartW - rightMargin + panPx - (candleW - gap) / 2;

      const timeToX = (t: number) => {
        if (!lastC) return chartW / 2;
        return lastCandleCenterX + ((t - lastC.t) / tfMs) * candleW;
      };

      // Horizontal price grid
      const topPrice = yToPrice(0);
      const botPrice = yToPrice(chartH);
      const gridStep = Math.max(cellStep, cellStep * Math.ceil(36 / rowPx));
      const firstGrid = Math.floor(botPrice / gridStep) * gridStep;

      ctx.strokeStyle = THEME.grid;
      ctx.lineWidth = 1;
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';

      for (let p = firstGrid; p <= topPrice; p += gridStep) {
        const y = Math.round(priceToY(p)) + 0.5;
        if (y < 0 || y > chartH) continue;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();

        ctx.fillStyle = THEME.textMuted;
        ctx.fillText(formatPrice(p, snapshot.baseStep), chartW + 6, y + 3);
      }

      // Key Levels (§6.4)
      const levelSpecs: { label: string; price: number | null; color: string; dashed: boolean }[] = [
        { label: 'pdHigh', price: snapshot.levels.pdHigh, color: '#94A3B8', dashed: true },
        { label: 'pdLow', price: snapshot.levels.pdLow, color: '#94A3B8', dashed: true },
        { label: 'dVWAP≈', price: snapshot.levels.dVwap, color: '#38BDF8', dashed: false },
        { label: 'pwVWAP≈', price: snapshot.levels.pwVwap, color: '#818CF8', dashed: true },
        { label: 'dPOC≈', price: snapshot.levels.dPoc, color: THEME.poc, dashed: false },
      ];

      ctx.save();
      for (const lvl of levelSpecs) {
        if (lvl.price === null) continue;
        const y = Math.round(priceToY(lvl.price)) + 0.5;
        if (y < 4 || y > chartH - 4) continue;
        ctx.strokeStyle = lvl.color;
        ctx.lineWidth = 1;
        ctx.setLineDash(lvl.dashed ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = lvl.color;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`${lvl.label} ${formatPrice(lvl.price, snapshot.baseStep)}`, chartW - 6, y - 3);
      }
      ctx.restore();

      // Active price alerts
      ctx.save();
      for (const al of alerts) {
        if (al.symbol !== snapshot.symbol) continue;
        const y = Math.round(priceToY(al.price)) + 0.5;
        if (y < 0 || y > chartH) continue;
        ctx.strokeStyle = al.triggered ? '#F59E0B' : '#EC4899';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = al.triggered ? '#F59E0B' : '#EC4899';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`Alerta ${al.condition === 'above' ? '≥' : '≤'} ${formatPrice(al.price, snapshot.baseStep)}`, 8, y - 3);
      }
      ctx.restore();

      // User horizontal lines
      ctx.save();
      for (const lp of horizontalLines) {
        const y = Math.round(priceToY(lp)) + 0.5;
        if (y < 0 || y > chartH) continue;
        ctx.strokeStyle = THEME.line;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 3]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.fillStyle = THEME.line;
        ctx.fillRect(chartW + 1, y - 8, axisW - 2, 16);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(formatPrice(lp, snapshot.baseStep), chartW + 6, y + 3);
      }
      ctx.restore();

      // Backtest practice position lines (Entry, TP, SL)
      if (backtestPosition && snapshot.backtest?.active) {
        const posLines: { label: string; price: number; color: string }[] = [
          {
            label: `${backtestPosition.side === 'long' ? 'LONG' : 'SHORT'} ${backtestPosition.qty}`,
            price: backtestPosition.entryPrice,
            color: backtestPosition.side === 'long' ? '#22C55E' : '#EF4444',
          },
        ];
        if (backtestPosition.tpPrice !== null) {
          posLines.push({ label: 'TP', price: backtestPosition.tpPrice, color: '#10B981' });
        }
        if (backtestPosition.slPrice !== null) {
          posLines.push({ label: 'SL', price: backtestPosition.slPrice, color: '#F59E0B' });
        }

        ctx.save();
        for (const pl of posLines) {
          const y = Math.round(priceToY(pl.price)) + 0.5;
          if (y < 0 || y > chartH) continue;
          ctx.strokeStyle = pl.color;
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(chartW, y);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = pl.color;
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(`${pl.label} @ ${formatPrice(pl.price, snapshot.baseStep)}`, 8, y - 4);
        }
        ctx.restore();
      }

      // Chart Body rendering according to chartType
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, chartW, chartH);
      ctx.clip();

      let maxRowVolGlobal = 1;
      for (const c of candles) {
        for (const r of c.rows) {
          if (r.vol > maxRowVolGlobal) maxRowVolGlobal = r.vol;
        }
      }

      const haCandles = chartType === 'heikin_ashi' ? computeHeikinAshi(candles) : [];
      const candleXPositions: number[] = [];

      // Session Volume Profile overlay on left side when chartType === 'session_vp'
      if (chartType === 'session_vp') {
        const svp = computeSessionVolumeProfile(candles, cellStep);
        const maxBinVol = Math.max(1e-6, ...svp.bins.map((b) => b.vol));
        const profileW = Math.min(180, chartW * 0.28);
        const halfRow = Math.max(3, rowPx / 2 - 0.5);

        for (const b of svp.bins) {
          const cy = priceToY(b.price);
          if (cy + halfRow < 0 || cy - halfRow > chartH) continue;
          const totalW = (b.vol / maxBinVol) * profileW;
          const buyW = b.vol > 0 ? totalW * (b.buy / b.vol) : totalW / 2;
          const sellW = totalW - buyW;

          ctx.fillStyle = b.inVa ? 'rgba(59, 130, 246, 0.35)' : 'rgba(100, 116, 139, 0.25)';
          ctx.fillRect(0, cy - halfRow, sellW, halfRow * 2);
          ctx.fillStyle = b.inVa ? 'rgba(34, 197, 94, 0.35)' : 'rgba(148, 163, 184, 0.28)';
          ctx.fillRect(sellW, cy - halfRow, buyW, halfRow * 2);

          if (b.isPoc) {
            ctx.strokeStyle = THEME.poc;
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(0, cy);
            ctx.lineTo(chartW, cy);
            ctx.stroke();
          }
        }
      }

      candles.forEach((candle, idx) => {
        const distFromRight = candles.length - 1 - idx;
        const xRight = chartW - rightMargin - distFromRight * candleW + panPx;
        const xLeft = xRight - (candleW - gap);
        const bodyW = candleW - gap;
        candleXPositions.push(xLeft + bodyW / 2);

        if (xRight < -candleW || xLeft > chartW + candleW) return;

        const src = chartType === 'heikin_ashi' ? haCandles[idx] : candle;
        const yHigh = priceToY(src.h);
        const yLow = priceToY(src.l);
        const yOpen = priceToY(src.o);
        const yClose = priceToY(src.c);
        const isBull = src.c >= src.o;

        if (chartType === 'candles' || chartType === 'hollow_candles' || chartType === 'heikin_ashi' || chartType === 'session_vp') {
          const cx = xLeft + bodyW / 2;
          const barW = Math.max(6, Math.min(28, bodyW * 0.48));
          ctx.strokeStyle = isBull ? THEME.buy : THEME.sell;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cx, yHigh);
          ctx.lineTo(cx, yLow);
          ctx.stroke();

          const bodyTop = Math.min(yOpen, yClose);
          const bodyH = Math.max(2, Math.abs(yClose - yOpen));
          if (chartType === 'hollow_candles' && isBull) {
            ctx.fillStyle = THEME.bg;
            ctx.fillRect(cx - barW / 2, bodyTop, barW, bodyH);
            ctx.strokeRect(cx - barW / 2, bodyTop, barW, bodyH);
          } else {
            ctx.fillStyle = isBull ? THEME.buy : THEME.sell;
            ctx.fillRect(cx - barW / 2, bodyTop, barW, bodyH);
          }
        } else {
          // Footprint mode
          const wickX = xLeft + 4;
          ctx.strokeStyle = isBull ? THEME.buy : THEME.sell;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(wickX, yHigh);
          ctx.lineTo(wickX, yLow);
          ctx.stroke();

          const bodyTop = Math.min(yOpen, yClose);
          const bodyH = Math.max(2, Math.abs(yClose - yOpen));
          ctx.fillStyle = isBull ? THEME.buy : THEME.sell;
          ctx.fillRect(wickX - 2, bodyTop, 4, bodyH);

          const cellX = xLeft + 8;
          const cellW = Math.max(24, bodyW - 10);
          const halfW = cellW / 2;
          const halfRow = Math.max(5, rowPx / 2 - 0.5);

          for (const row of candle.rows) {
            const cy = priceToY(row.price);
            if (cy + halfRow < 0 || cy - halfRow > chartH) continue;

            const topY = cy - halfRow;
            const hRow = halfRow * 2;
            const intensity = Math.min(1, row.vol / maxRowVolGlobal);

            if (mode === 'bid_ask') {
              ctx.fillStyle = row.delta >= 0
                ? `rgba(34, 197, 94, ${0.08 + intensity * 0.25})`
                : `rgba(239, 68, 68, ${0.08 + intensity * 0.25})`;
              ctx.fillRect(cellX, topY, cellW, hRow);

              if (row.price === candle.pocPrice) {
                ctx.strokeStyle = THEME.poc;
                ctx.lineWidth = 1.25;
                ctx.strokeRect(cellX + 0.5, topY + 0.5, cellW - 1, hRow - 1);
              }

              if (hRow >= 10) {
                ctx.font = `${hRow >= 14 ? 10 : 9}px "JetBrains Mono", monospace`;
                ctx.textAlign = 'right';
                if (row.sellImbalance) {
                  ctx.fillStyle = THEME.sellStrong;
                  ctx.fillRect(cellX, topY, halfW - 1, hRow);
                  ctx.fillStyle = '#FECACA';
                } else {
                  ctx.fillStyle = '#D1D5DB';
                }
                ctx.fillText(formatVol(row.sell, unitMode, refPrice), cellX + halfW - 3, cy + 3);

                ctx.textAlign = 'left';
                if (row.buyImbalance) {
                  ctx.fillStyle = THEME.buyStrong;
                  ctx.fillRect(cellX + halfW + 1, topY, halfW - 1, hRow);
                  ctx.fillStyle = '#BBF7D0';
                } else {
                  ctx.fillStyle = '#D1D5DB';
                }
                ctx.fillText(formatVol(row.buy, unitMode, refPrice), cellX + halfW + 3, cy + 3);
              }
            } else if (mode === 'delta') {
              const isPos = row.delta >= 0;
              ctx.fillStyle = isPos
                ? `rgba(34, 197, 94, ${0.12 + intensity * 0.35})`
                : `rgba(239, 68, 68, ${0.12 + intensity * 0.35})`;
              ctx.fillRect(cellX, topY, cellW, hRow);
              if (row.price === candle.pocPrice) {
                ctx.strokeStyle = THEME.poc;
                ctx.strokeRect(cellX + 0.5, topY + 0.5, cellW - 1, hRow - 1);
              }
              if (hRow >= 10) {
                ctx.font = '10px "JetBrains Mono", monospace';
                ctx.textAlign = 'center';
                ctx.fillStyle = isPos ? '#86EFAC' : '#FCA5A5';
                ctx.fillText(formatSignedVol(row.delta, unitMode, refPrice), cellX + cellW / 2, cy + 3);
              }
            } else {
              const barW = Math.max(2, cellW * intensity);
              ctx.fillStyle = 'rgba(59, 130, 246, 0.28)';
              ctx.fillRect(cellX, topY, barW, hRow);
              if (row.price === candle.pocPrice) {
                ctx.strokeStyle = THEME.poc;
                ctx.strokeRect(cellX + 0.5, topY + 0.5, cellW - 1, hRow - 1);
              }
              if (hRow >= 10) {
                ctx.font = '10px "JetBrains Mono", monospace';
                ctx.textAlign = 'left';
                ctx.fillStyle = THEME.text;
                ctx.fillText(formatVol(row.vol, unitMode, refPrice), cellX + 4, cy + 3);
              }
            }
          }
        }

        // Coverage / Delta header
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        const headerY = Math.max(14, Math.min(chartH - 18, yHigh - 6));
        if (!candle.coverage.complete) {
          ctx.fillStyle = '#F59E0B';
          ctx.fillText(`Parcial ${candle.coverage.covered}/${candle.coverage.total}`, xLeft + bodyW / 2, headerY);
        } else {
          ctx.fillStyle = candle.delta >= 0 ? THEME.buy : THEME.sell;
          ctx.fillText(`Δ ${formatSignedVol(candle.delta, unitMode, refPrice)}`, xLeft + bodyW / 2, headerY);
        }
      });

      // Render persistent drawings (trend lines, rectangles, text)
      for (const d of drawings) {
        if (d.type === 'trend') {
          const x1 = timeToX(d.t1);
          const y1 = priceToY(d.p1);
          const x2 = timeToX(d.t2);
          const y2 = priceToY(d.p2);
          ctx.strokeStyle = d.color ?? '#38BDF8';
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        } else if (d.type === 'rect') {
          const x1 = d.t1 === 0 ? 0 : timeToX(d.t1);
          const x2 = d.t2 === 0 ? chartW : timeToX(d.t2);
          const y1 = priceToY(d.p1);
          const y2 = priceToY(d.p2);
          const rx = Math.min(x1, x2);
          const ry = Math.min(y1, y2);
          const rw = Math.max(6, Math.abs(x2 - x1));
          const rh = Math.max(4, Math.abs(y2 - y1));
          ctx.fillStyle = d.color ?? 'rgba(59, 130, 246, 0.16)';
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeStyle = '#60A5FA';
          ctx.lineWidth = 1;
          ctx.strokeRect(rx, ry, rw, rh);
          if (d.label) {
            ctx.fillStyle = '#93C5FD';
            ctx.font = '10px "Plus Jakarta Sans", sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(d.label, rx + 6, ry + 13);
          }
        } else if (d.type === 'text') {
          const x = timeToX(d.t);
          const y = priceToY(d.p);
          ctx.fillStyle = d.color ?? '#FDE047';
          ctx.font = '11px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(d.text, x, y);
        }
      }

      // Live drawing draft preview
      const draft = viewRef.current.drawingDraft;
      if (draft) {
        const x1 = timeToX(draft.t1);
        const y1 = priceToY(draft.p1);
        const x2 = timeToX(draft.t2);
        const y2 = priceToY(draft.p2);
        if (activeTool === 'trend') {
          ctx.strokeStyle = '#38BDF8';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          ctx.setLineDash([]);
        } else if (activeTool === 'rect') {
          ctx.fillStyle = 'rgba(59, 130, 246, 0.18)';
          ctx.strokeStyle = '#60A5FA';
          ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
          ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        }
      }

      ctx.restore();

      // Current price marker
      if (snapshot.lastPrice !== null) {
        const py = Math.round(priceToY(snapshot.lastPrice)) + 0.5;
        if (py >= 0 && py <= chartH) {
          ctx.strokeStyle = 'rgba(230, 237, 243, 0.35)';
          ctx.setLineDash([2, 2]);
          ctx.beginPath();
          ctx.moveTo(0, py);
          ctx.lineTo(chartW, py);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = '#2563EB';
          ctx.fillRect(chartW + 1, py - 9, axisW - 2, 18);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '600 11px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(formatPrice(snapshot.lastPrice, snapshot.baseStep), chartW + 6, py + 4);
        }
      }

      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(chartW + 0.5, 0);
      ctx.lineTo(chartW + 0.5, h);
      ctx.stroke();

      // CVD Sub-panel (§6.6)
      const cvdTop = chartH;
      ctx.fillStyle = THEME.surface;
      ctx.fillRect(0, cvdTop, chartW, cvdH);
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(0, cvdTop + 0.5);
      ctx.lineTo(w, cvdTop + 0.5);
      ctx.stroke();

      ctx.fillStyle = THEME.textMuted;
      ctx.font = '10px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('CVD (velas completas)', 8, cvdTop + 13);

      const validCvd = snapshot.cvd.filter((v): v is number => v !== null);
      if (validCvd.length > 0) {
        const minCvd = Math.min(0, ...validCvd);
        const maxCvd = Math.max(0, ...validCvd);
        const span = Math.max(1e-6, maxCvd - minCvd);
        const padT = 18;
        const padB = 6;
        const innerH = cvdH - padT - padB;
        const cvdToY = (v: number) => cvdTop + padT + ((maxCvd - v) / span) * innerH;

        const zeroY = cvdToY(0);
        ctx.strokeStyle = THEME.grid;
        ctx.beginPath();
        ctx.moveTo(0, zeroY);
        ctx.lineTo(chartW, zeroY);
        ctx.stroke();

        ctx.strokeStyle = '#38BDF8';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let started = false;
        snapshot.cvd.forEach((val, i) => {
          const x = candleXPositions[i];
          if (val === null || x < 0 || x > chartW) {
            started = false;
            return;
          }
          const y = cvdToY(val);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        });
        ctx.stroke();

        const latestCvd = validCvd[validCvd.length - 1];
        ctx.fillStyle = latestCvd >= 0 ? THEME.buy : THEME.sell;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(formatSignedVol(latestCvd, unitMode, refPrice), chartW + 6, cvdTop + 34);
      } else {
        ctx.fillStyle = THEME.textDim;
        ctx.font = '10px "JetBrains Mono", monospace';
        ctx.fillText('Sin velas completas aún', 135, cvdTop + 13);
      }

      // Time axis
      const timeTop = chartH + cvdH;
      ctx.fillStyle = THEME.surfaceAlt;
      ctx.fillRect(0, timeTop, chartW, timeAxisH);
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(0, timeTop + 0.5);
      ctx.lineTo(chartW, timeTop + 0.5);
      ctx.stroke();

      ctx.fillStyle = THEME.textMuted;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      candles.forEach((c, i) => {
        const x = candleXPositions[i];
        if (x > 25 && x < chartW - 25) {
          ctx.fillText(formatUtcHm(c.t), x, timeTop + 14);
        }
      });
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [snapshot, mode, chartType, unitMode, horizontalLines, drawings, alerts, backtestPosition, activeTool, onScaleChange, renderTick]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (activeTool === 'hline') {
      const pt = coordsToData(x, y);
      if (pt) {
        onToggleLine(pt.p);
        onToolUsed?.();
      }
      return;
    }

    if (activeTool === 'text') {
      const pt = coordsToData(x, y);
      if (pt) {
        setTextDraft({ x, y, t: pt.t, p: pt.p, value: '' });
      }
      return;
    }

    if (activeTool === 'trend' || activeTool === 'rect') {
      const pt = coordsToData(x, y);
      if (pt) {
        viewRef.current.drawingDraft = { t1: pt.t, p1: pt.p, t2: pt.t, p2: pt.p };
        setRenderTick((t) => t + 1);
      }
      return;
    }

    const v = viewRef.current;
    v.dragging = true;
    v.dragStartX = e.clientX;
    v.dragStartY = e.clientY;
    v.dragStartPanCandles = v.panCandles;
    v.dragStartCenterPrice = v.centerPrice ?? snapshot?.lastPrice ?? 0;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    if (v.drawingDraft) {
      const rect = e.currentTarget.getBoundingClientRect();
      const pt = coordsToData(e.clientX - rect.left, e.clientY - rect.top);
      if (pt) {
        v.drawingDraft.t2 = pt.t;
        v.drawingDraft.p2 = pt.p;
        setRenderTick((t) => t + 1);
      }
      return;
    }

    if (!v.dragging) return;
    const dx = e.clientX - v.dragStartX;
    const dy = e.clientY - v.dragStartY;
    v.panCandles = Math.max(-2, v.dragStartPanCandles + dx / v.candleWidth);
    v.centerPrice = v.dragStartCenterPrice + dy / v.pxPerPriceUnit;
    setRenderTick((t) => t + 1);
    const chartW = Math.max(100, v.size.w - 74);
    const visibleCount = Math.max(4, Math.ceil(chartW / v.candleWidth) + 2);
    onScaleChange(v.pxPerPriceUnit, visibleCount);
  };

  const handleMouseUp = () => {
    const v = viewRef.current;
    if (v.drawingDraft) {
      const d = v.drawingDraft;
      v.drawingDraft = null;
      if (activeTool === 'trend') {
        onAddDrawing({ id: `tr-${Date.now()}`, type: 'trend', ...d });
      } else if (activeTool === 'rect') {
        onAddDrawing({ id: `rc-${Date.now()}`, type: 'rect', ...d });
      }
      onToolUsed?.();
      setRenderTick((t) => t + 1);
    }
    v.dragging = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const chartW = Math.max(100, v.size.w - 74);

    if (x >= chartW) {
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      v.pxPerPriceUnit = Math.max(0.02, Math.min(2000, v.pxPerPriceUnit * factor));
    } else {
      const delta = e.deltaY < 0 ? 10 : -10;
      v.candleWidth = Math.max(48, Math.min(220, v.candleWidth + delta));
    }
    const visibleCount = Math.max(4, Math.ceil(chartW / v.candleWidth) + 2);
    onScaleChange(v.pxPerPriceUnit, visibleCount);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!snapshot) return;
    const v = viewRef.current;
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const chartH = Math.max(120, v.size.h - 66 - 22);
    if (y > chartH) return;
    const centerPrice = v.centerPrice ?? snapshot.lastPrice ?? 0;
    const rawPrice = centerPrice - (y - chartH / 2) / v.pxPerPriceUnit;
    const snapped = Math.round(rawPrice / snapshot.baseStep) * snapshot.baseStep;
    onToggleLine(Number(snapped.toPrecision(10)));
  };

  const chartTypeLabel: Record<ChartType, string> = {
    footprint: `Footprint ${snapshot?.timeframe ?? '5m'}`,
    candles: `Velas ${snapshot?.timeframe ?? '5m'}`,
    hollow_candles: `Velas huecas ${snapshot?.timeframe ?? '5m'}`,
    heikin_ashi: `Heikin Ashi ${snapshot?.timeframe ?? '5m'}`,
    session_vp: `Perfil de volumen ${snapshot?.timeframe ?? '5m'}`,
  };

  return (
    <div ref={containerRef} className="relative w-full h-full select-none overflow-hidden bg-[#0B0E14]">
      <canvas
        ref={canvasRef}
        className={`block w-full h-full ${activeTool === 'cursor' ? 'cursor-crosshair' : 'cursor-cell'}`}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onWheel={handleWheel}
        onDoubleClick={handleDoubleClick}
      />

      <div className="pointer-events-none absolute top-2 left-2.5 flex items-center gap-2 text-[11px] text-[#8B97AB]">
        <span className="font-medium text-[#E6EDF3]">{chartTypeLabel[chartType]}</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">Celda {snapshot ? formatPrice(snapshot.cellStep, snapshot.baseStep) : '—'}</span>
        {snapshot?.backtest?.active && (
          <>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular font-semibold text-amber-300">
              REPLAY {new Date(snapshot.backtest.cursorMs).toISOString().slice(11, 19)} UTC ({snapshot.backtest.speed}x)
            </span>
          </>
        )}
        {activeTool !== 'cursor' && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-blue-400">Herramienta: {activeTool}</span>
          </>
        )}
      </div>

      {textDraft && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (textDraft.value.trim()) {
              onAddDrawing({
                id: `tx-${Date.now()}`,
                type: 'text',
                t: textDraft.t,
                p: textDraft.p,
                text: textDraft.value.trim(),
              });
            }
            setTextDraft(null);
            onToolUsed?.();
          }}
          className="absolute z-20 flex items-center gap-1 bg-[#131924] border border-blue-500/60 rounded p-1 shadow-lg"
          style={{ left: Math.min(textDraft.x, viewRef.current.size.w - 200), top: textDraft.y }}
        >
          <input
            autoFocus
            type="text"
            placeholder="Anotación..."
            value={textDraft.value}
            onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
            className="w-36 bg-[#0B0E14] text-xs text-[#E6EDF3] px-2 py-1 rounded border border-[#1D2535] focus:outline-none"
          />
          <button
            type="submit"
            className="px-2 py-1 text-xs bg-blue-600 text-white rounded hover:bg-blue-500"
          >
            OK
          </button>
          <button
            type="button"
            onClick={() => setTextDraft(null)}
            className="px-1.5 py-1 text-xs text-[#8B97AB] hover:text-white"
          >
            ×
          </button>
        </form>
      )}
    </div>
  );
};
