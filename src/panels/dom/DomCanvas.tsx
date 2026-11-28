import React, { useEffect, useRef, useState } from 'react';
import type { DomWindow, UnitMode, WorkerSnapshot } from '../../core/types';
import { formatPrice, formatVol, setupHiDpiCanvas, THEME } from '../shared/canvas';

interface DomCanvasProps {
  snapshot: WorkerSnapshot | null;
  unitMode: UnitMode;
  domWindow: DomWindow;
  domCenterPrice: number | null;
  domStepMultiplier: number;
  onChangeDomCenter: (price: number | null) => void;
  onChangeDomWindow: (w: DomWindow) => void;
  onChangeDomStepMultiplier: (mult: number) => void;
}

export const DomCanvas: React.FC<DomCanvasProps> = ({
  snapshot,
  unitMode,
  domWindow,
  domCenterPrice,
  domStepMultiplier,
  onChangeDomCenter,
  onChangeDomWindow,
  onChangeDomStepMultiplier,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [renderTick, setRenderTick] = useState(0);

  const dragRef = useRef({
    dragging: false,
    startY: 0,
    startCenter: 0,
    size: { w: 360, h: 500 },
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        dragRef.current.size = {
          w: Math.floor(entry.contentRect.width),
          h: Math.floor(entry.contentRect.height),
        };
        setRenderTick((t) => t + 1);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const raf = requestAnimationFrame(() => {
      const { w, h } = dragRef.current.size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      const headerH = 26;
      const rowH = 19;

      // 6 columns: Vol | Bids | Precio | Asks | Venta | Compra
      const colWidths = [
        Math.floor(w * 0.14), // Vol
        Math.floor(w * 0.18), // Bids
        Math.floor(w * 0.22), // Precio
        Math.floor(w * 0.18), // Asks
        Math.floor(w * 0.14), // Venta
        w - Math.floor(w * 0.14) - Math.floor(w * 0.18) - Math.floor(w * 0.22) - Math.floor(w * 0.18) - Math.floor(w * 0.14), // Compra
      ];

      const colStarts: number[] = [];
      let acc = 0;
      for (const cw of colWidths) {
        colStarts.push(acc);
        acc += cw;
      }

      // Header
      ctx.fillStyle = THEME.surface;
      ctx.fillRect(0, 0, w, headerH);
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(0, headerH + 0.5);
      ctx.lineTo(w, headerH + 0.5);
      ctx.stroke();

      const headers = ['Vol', 'Bids', 'Precio', 'Asks', 'Venta', 'Compra'];
      ctx.font = '600 10.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillStyle = THEME.textMuted;
      headers.forEach((lbl, i) => {
        ctx.textAlign = i === 2 ? 'center' : 'right';
        const tx = i === 2 ? colStarts[i] + colWidths[i] / 2 : colStarts[i] + colWidths[i] - 5;
        ctx.fillText(lbl, tx, 17);
      });

      if (!snapshot || snapshot.dom.rows.length === 0) {
        ctx.fillStyle = THEME.textMuted;
        ctx.font = '12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Esperando libro de órdenes...', w / 2, h / 2);
        return;
      }

      const rows = snapshot.dom.rows;
      const refPrice = snapshot.dom.midRef ?? snapshot.lastPrice ?? rows[Math.floor(rows.length / 2)]?.price ?? 0;
      const maxVisibleRows = Math.floor((h - headerH) / rowH);
      const midIdx = Math.floor(rows.length / 2);
      const startRow = Math.max(0, midIdx - Math.floor(maxVisibleRows / 2));
      const slice = rows.slice(startRow, startRow + maxVisibleRows);

      let maxBook = 1e-6;
      let maxVol = 1e-6;
      let maxTrade = 1e-6;
      for (const r of slice) {
        if (r.bid > maxBook) maxBook = r.bid;
        if (r.ask > maxBook) maxBook = r.ask;
        if (r.vol > maxVol) maxVol = r.vol;
        if (r.sell > maxTrade) maxTrade = r.sell;
        if (r.buy > maxTrade) maxTrade = r.buy;
      }

      ctx.font = '11px "JetBrains Mono", monospace';

      slice.forEach((row, i) => {
        const y = headerH + i * rowH;
        const textY = y + 13;

        if (i % 2 === 1) {
          ctx.fillStyle = 'rgba(19, 25, 36, 0.45)';
          ctx.fillRect(0, y, w, rowH);
        }

        // Vol column
        if (row.vol > 0) {
          const bw = Math.max(2, (row.vol / maxVol) * (colWidths[0] - 4));
          ctx.fillStyle = 'rgba(59, 130, 246, 0.22)';
          ctx.fillRect(colStarts[0] + colWidths[0] - bw, y + 2, bw, rowH - 4);
          ctx.fillStyle = THEME.textMuted;
          ctx.textAlign = 'right';
          ctx.fillText(formatVol(row.vol, unitMode, refPrice), colStarts[0] + colWidths[0] - 5, textY);
        }

        // Bids column (green, right-aligned bar growing left from Price)
        if (row.bid > 0) {
          const bw = Math.max(2, (row.bid / maxBook) * (colWidths[1] - 4));
          ctx.fillStyle = row.isBestBid ? THEME.buyStrong : THEME.buyFill;
          ctx.fillRect(colStarts[1] + colWidths[1] - bw, y + 1, bw, rowH - 2);
          ctx.fillStyle = row.isBestBid ? '#BBF7D0' : '#86EFAC';
          ctx.textAlign = 'right';
          ctx.fillText(formatVol(row.bid, unitMode, refPrice), colStarts[1] + colWidths[1] - 5, textY);
        }

        // Price column
        if (row.isBestBid) {
          ctx.fillStyle = 'rgba(34, 197, 94, 0.22)';
          ctx.fillRect(colStarts[2], y + 1, colWidths[2], rowH - 2);
        } else if (row.isBestAsk) {
          ctx.fillStyle = 'rgba(239, 68, 68, 0.22)';
          ctx.fillRect(colStarts[2], y + 1, colWidths[2], rowH - 2);
        }
        ctx.fillStyle = row.isBestBid ? '#86EFAC' : row.isBestAsk ? '#FCA5A5' : THEME.text;
        ctx.textAlign = 'center';
        ctx.fillText(formatPrice(row.price, snapshot.dom.step), colStarts[2] + colWidths[2] / 2, textY);

        // Asks column (red, left-aligned bar growing right from Price)
        if (row.ask > 0) {
          const bw = Math.max(2, (row.ask / maxBook) * (colWidths[3] - 4));
          ctx.fillStyle = row.isBestAsk ? THEME.sellStrong : THEME.sellFill;
          ctx.fillRect(colStarts[3], y + 1, bw, rowH - 2);
          ctx.fillStyle = row.isBestAsk ? '#FECACA' : '#FCA5A5';
          ctx.textAlign = 'right';
          ctx.fillText(formatVol(row.ask, unitMode, refPrice), colStarts[3] + colWidths[3] - 5, textY);
        }

        // Venta column (aggressive sells)
        if (row.sell > 0) {
          const bw = Math.max(2, (row.sell / maxTrade) * (colWidths[4] - 4));
          ctx.fillStyle = 'rgba(239, 68, 68, 0.24)';
          ctx.fillRect(colStarts[4] + colWidths[4] - bw, y + 2, bw, rowH - 4);
          ctx.fillStyle = '#FCA5A5';
          ctx.textAlign = 'right';
          ctx.fillText(formatVol(row.sell, unitMode, refPrice), colStarts[4] + colWidths[4] - 5, textY);
        }

        // Compra column (aggressive buys)
        if (row.buy > 0) {
          const bw = Math.max(2, (row.buy / maxTrade) * (colWidths[5] - 4));
          ctx.fillStyle = 'rgba(34, 197, 94, 0.24)';
          ctx.fillRect(colStarts[5] + colWidths[5] - bw, y + 2, bw, rowH - 4);
          ctx.fillStyle = '#86EFAC';
          ctx.textAlign = 'right';
          ctx.fillText(formatVol(row.buy, unitMode, refPrice), colStarts[5] + colWidths[5] - 5, textY);
        }

        // Hairline row separator
        ctx.strokeStyle = 'rgba(29, 37, 53, 0.45)';
        ctx.beginPath();
        ctx.moveTo(0, y + rowH + 0.5);
        ctx.lineTo(w, y + rowH + 0.5);
        ctx.stroke();
      });

      // Vertical column separators
      ctx.strokeStyle = THEME.border;
      for (let i = 1; i < colStarts.length; i++) {
        ctx.beginPath();
        ctx.moveTo(colStarts[i] + 0.5, 0);
        ctx.lineTo(colStarts[i] + 0.5, h);
        ctx.stroke();
      }
    });

    return () => cancelAnimationFrame(raf);
  }, [snapshot, unitMode, renderTick]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!snapshot) return;
    const base = domCenterPrice ?? snapshot.dom.midRef ?? snapshot.lastPrice;
    if (base === null) return;
    const stepShift = (e.deltaY > 0 ? -3 : 3) * snapshot.dom.step;
    onChangeDomCenter(Number((base + stepShift).toPrecision(12)));
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const base = domCenterPrice ?? snapshot?.dom.midRef ?? snapshot?.lastPrice ?? 0;
    dragRef.current.dragging = true;
    dragRef.current.startY = e.clientY;
    dragRef.current.startCenter = base;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.dragging || !snapshot) return;
    const dy = e.clientY - dragRef.current.startY;
    const rowShift = Math.round(dy / 19);
    if (rowShift !== 0) {
      onChangeDomCenter(
        Number((dragRef.current.startCenter + rowShift * snapshot.dom.step).toPrecision(12))
      );
    }
  };

  const handleMouseUp = () => {
    dragRef.current.dragging = false;
  };

  return (
    <div ref={containerRef} className="relative flex flex-col w-full h-full select-none overflow-hidden bg-[#0B0E14]">
      {/* Compact DOM sub-toolbar */}
      <div className="flex items-center justify-between px-2.5 h-8 border-b border-[#1D2535] bg-[#0F141D] text-[11px] shrink-0">
        <div className="flex items-center gap-1.5">
          <span className="text-[#8B97AB]">Paso</span>
          <select
            aria-label="Paso DOM"
            value={domStepMultiplier}
            onChange={(e) => onChangeDomStepMultiplier(Number(e.target.value))}
            className="bg-[#131924] border border-[#243045] rounded px-1.5 py-0.5 text-[#E6EDF3] font-mono-tabular focus:outline-none focus:border-blue-500"
          >
            <option value={1}>×1</option>
            <option value={2}>×2</option>
            <option value={5}>×5</option>
            <option value={10}>×10</option>
            <option value={25}>×25</option>
            <option value={50}>×50</option>
          </select>
        </div>

        <div className="flex items-center gap-1">
          <span className="text-[#8B97AB] mr-1">V/C</span>
          {(['1m', '5m', '15m', 'all'] as DomWindow[]).map((wOpt) => (
            <button
              key={wOpt}
              type="button"
              onClick={() => onChangeDomWindow(wOpt)}
              className={`px-1.5 py-0.5 rounded font-mono-tabular transition-colors ${
                domWindow === wOpt
                  ? 'bg-blue-600 text-white'
                  : 'text-[#8B97AB] hover:text-[#E6EDF3] hover:bg-[#1A2232]'
              }`}
            >
              {wOpt === 'all' ? '12h' : wOpt}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => onChangeDomCenter(null)}
          className="px-2 py-0.5 rounded border border-[#243045] text-[#E6EDF3] hover:bg-[#1A2232] transition-colors whitespace-nowrap shrink-0"
          title="Doble clic en el DOM también centra"
        >
          Centrar
        </button>
      </div>

      <div className="relative flex-1 min-h-0">
        <canvas
          ref={canvasRef}
          className="block w-full h-full cursor-ns-resize"
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          onMouseLeave={handleMouseUp}
          onWheel={handleWheel}
          onDoubleClick={() => onChangeDomCenter(null)}
        />
      </div>
    </div>
  );
};
