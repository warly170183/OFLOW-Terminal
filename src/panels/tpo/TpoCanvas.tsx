import React, { useEffect, useRef, useState } from 'react';
import type { TpoProfile, WorkerSnapshot } from '../../core/types';
import { formatPrice, setupHiDpiCanvas, THEME } from '../shared/canvas';

interface TpoCanvasProps {
  snapshot: WorkerSnapshot | null;
  showLetters: boolean;
  mergedGroups: string[][];
  onToggleLetters: () => void;
  onUpdateMergedGroups: (groups: string[][]) => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  profileIdx: number;
  profile: TpoProfile;
}

export const TpoCanvas: React.FC<TpoCanvasProps> = ({
  snapshot,
  showLetters,
  mergedGroups,
  onToggleLetters,
  onUpdateMergedGroups,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [renderTick, setRenderTick] = useState(0);

  const viewRef = useRef({
    pxPerPriceUnit: 0.16,
    colWidth: 160,
    panX: 0,
    centerPrice: null as number | null,
    dragging: false,
    moved: false,
    dragStartX: 0,
    dragStartY: 0,
    dragStartPanX: 0,
    dragStartCenterPrice: 0,
    size: { w: 400, h: 500 },
    profileRects: [] as { x: number; w: number; idx: number; profile: TpoProfile }[],
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        viewRef.current.size = {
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
      const { w, h } = viewRef.current.size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      const axisW = 68;
      const headerH = 26;
      const chartW = Math.max(80, w - axisW);
      const chartH = Math.max(80, h - headerH);

      if (!snapshot || snapshot.tpo.length === 0) {
        ctx.fillStyle = THEME.textMuted;
        ctx.font = '12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Cargando velas 30m de referencia para TPO diario...', chartW / 2, h / 2);
        return;
      }

      const profiles = snapshot.tpo;
      const refPrice = snapshot.lastPrice ?? profiles[profiles.length - 1].close;
      if (viewRef.current.centerPrice === null && refPrice > 0) {
        viewRef.current.centerPrice = refPrice;
        viewRef.current.pxPerPriceUnit = 13 / snapshot.tpoStep;
      }

      const centerPrice = viewRef.current.centerPrice ?? refPrice;
      const pxPerUnit = viewRef.current.pxPerPriceUnit;
      const rowH = Math.max(8, snapshot.tpoStep * pxPerUnit);
      const priceToY = (p: number) => headerH + chartH / 2 + (centerPrice - p) * pxPerUnit;
      const yToPrice = (y: number) => centerPrice - (y - headerH - chartH / 2) / pxPerUnit;

      // Grid & Price Axis
      const topP = yToPrice(headerH);
      const botP = yToPrice(h);
      const gridStep = Math.max(snapshot.tpoStep, snapshot.tpoStep * Math.ceil(36 / rowH));
      const firstGrid = Math.floor(botP / gridStep) * gridStep;

      ctx.strokeStyle = THEME.grid;
      ctx.lineWidth = 1;
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';

      for (let p = firstGrid; p <= topP; p += gridStep) {
        const y = Math.round(priceToY(p)) + 0.5;
        if (y < headerH || y > h) continue;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(chartW, y);
        ctx.stroke();

        ctx.fillStyle = THEME.textMuted;
        ctx.fillText(formatPrice(p, snapshot.tpoStep), chartW + 6, y + 3);
      }

      // Draw Profiles from right to left
      const colW = viewRef.current.colWidth;
      const gap = 12;
      const rightMargin = 12;
      const rects: { x: number; w: number; idx: number; profile: TpoProfile }[] = [];

      ctx.save();
      ctx.beginPath();
      ctx.rect(0, headerH, chartW, chartH);
      ctx.clip();

      profiles.forEach((profile, idx) => {
        const distFromRight = profiles.length - 1 - idx;
        const xRight = chartW - rightMargin - distFromRight * colW + viewRef.current.panX;
        const xLeft = xRight - (colW - gap);
        rects.push({ x: xLeft, w: colW - gap, idx, profile });

        if (xRight < -colW || xLeft > chartW + colW) return;

        // Profile background column
        ctx.fillStyle = 'rgba(15, 20, 29, 0.55)';
        ctx.fillRect(xLeft, headerH, colW - gap, chartH);

        // Value Area band
        if (profile.vah !== null && profile.val !== null) {
          const yVah = priceToY(profile.vah) - rowH / 2;
          const yVal = priceToY(profile.val) + rowH / 2;
          ctx.fillStyle = THEME.vaFill;
          ctx.fillRect(xLeft, yVah, colW - gap, Math.max(2, yVal - yVah));

          ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(xLeft, yVah);
          ctx.lineTo(xRight, yVah);
          ctx.moveTo(xLeft, yVal);
          ctx.lineTo(xRight, yVal);
          ctx.stroke();
        }

        // Initial Balance (IB) vertical bar on left edge
        if (profile.ibHigh !== null && profile.ibLow !== null) {
          const yIbH = priceToY(profile.ibHigh);
          const yIbL = priceToY(profile.ibLow);
          ctx.fillStyle = '#38BDF8';
          ctx.fillRect(xLeft + 2, yIbH, 3, Math.max(2, yIbL - yIbH));
        }

        // Rows
        const halfRow = Math.max(3, rowH / 2 - 0.5);
        for (const row of profile.rows) {
          const cy = priceToY(row.price);
          if (cy + halfRow < headerH || cy - halfRow > h) continue;
          const topY = cy - halfRow;

          if (row.isPoc) {
            ctx.fillStyle = THEME.pocFill;
            ctx.fillRect(xLeft + 6, topY, colW - gap - 8, halfRow * 2);
            ctx.strokeStyle = THEME.poc;
            ctx.lineWidth = 1;
            ctx.strokeRect(xLeft + 6.5, topY + 0.5, colW - gap - 9, halfRow * 2 - 1);
          } else if (row.isSinglePrint) {
            ctx.fillStyle = 'rgba(6, 182, 212, 0.14)';
            ctx.fillRect(xLeft + 6, topY, colW - gap - 8, halfRow * 2);
          }

          if (showLetters && rowH >= 10) {
            ctx.font = `${rowH >= 13 ? 10 : 8.5}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'left';
            const maxChars = Math.max(1, Math.floor((colW - gap - 12) / 6.5));
            const visibleEntries = row.entries.slice(0, maxChars);
            visibleEntries.forEach((ent, charIdx) => {
              const dayIdx = profile.days.indexOf(ent.day);
              const color =
                row.isPoc
                  ? '#FCD34D'
                  : row.isSinglePrint
                  ? '#67E8F9'
                  : dayIdx > 0
                  ? '#A5B4FC'
                  : row.inVa
                  ? '#93C5FD'
                  : '#9CA3AF';
              ctx.fillStyle = color;
              ctx.fillText(ent.letter, xLeft + 8 + charIdx * 6.5, cy + 3);
            });
            if (row.entries.length > maxChars) {
              ctx.fillStyle = THEME.textMuted;
              ctx.fillText('+', xLeft + 8 + maxChars * 6.5, cy + 3);
            }
          } else {
            // Block histogram mode
            const blockW = Math.min(colW - gap - 10, row.count * 6);
            ctx.fillStyle = row.isPoc ? THEME.poc : row.inVa ? '#3B82F6' : '#475569';
            ctx.fillRect(xLeft + 8, topY + 0.5, blockW, Math.max(2, halfRow * 2 - 1));
          }
        }
      });
      ctx.restore();

      viewRef.current.profileRects = rects;

      // Profile date headers
      ctx.fillStyle = THEME.surface;
      ctx.fillRect(0, 0, chartW, headerH);
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(0, headerH + 0.5);
      ctx.lineTo(chartW, headerH + 0.5);
      ctx.stroke();

      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      for (const r of rects) {
        if (r.x + r.w < 0 || r.x > chartW) continue;
        const isMerged = r.profile.days.length > 1;
        ctx.fillStyle = isMerged ? '#93C5FD' : THEME.text;
        ctx.fillText(
          isMerged ? `${r.profile.label} (${r.profile.days.length}d)` : `${r.profile.label} UTC`,
          r.x + r.w / 2,
          17
        );
      }

      // Live price marker on axis
      if (snapshot.lastPrice !== null) {
        const py = Math.round(priceToY(snapshot.lastPrice)) + 0.5;
        if (py >= headerH && py <= h) {
          ctx.fillStyle = '#2563EB';
          ctx.fillRect(chartW + 1, py - 8, axisW - 2, 16);
          ctx.fillStyle = '#FFFFFF';
          ctx.font = '600 10px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(formatPrice(snapshot.lastPrice, snapshot.tpoStep), chartW + 6, py + 3);
        }
      }

      // Right axis line
      ctx.strokeStyle = THEME.border;
      ctx.beginPath();
      ctx.moveTo(chartW + 0.5, 0);
      ctx.lineTo(chartW + 0.5, h);
      ctx.stroke();
    });

    return () => cancelAnimationFrame(raf);
  }, [snapshot, showLetters, renderTick]);

  const handleMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    v.dragging = true;
    v.moved = false;
    v.dragStartX = e.clientX;
    v.dragStartY = e.clientY;
    v.dragStartPanX = v.panX;
    v.dragStartCenterPrice = v.centerPrice ?? snapshot?.lastPrice ?? 0;
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    if (!v.dragging) return;
    const dx = e.clientX - v.dragStartX;
    const dy = e.clientY - v.dragStartY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) v.moved = true;
    v.panX = v.dragStartPanX + dx;
    v.centerPrice = v.dragStartCenterPrice + dy / v.pxPerPriceUnit;
    setRenderTick((t) => t + 1);
  };

  const handleMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    const wasClick = v.dragging && !v.moved;
    v.dragging = false;

    if (wasClick) {
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const hit = v.profileRects.find((r) => x >= r.x && x <= r.x + r.w);
      if (hit) {
        setMenu({
          x: Math.min(x, v.size.w - 190),
          y: Math.min(y, v.size.h - 170),
          profileIdx: hit.idx,
          profile: hit.profile,
        });
      } else {
        setMenu(null);
      }
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const v = viewRef.current;
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    v.pxPerPriceUnit = Math.max(0.01, Math.min(500, v.pxPerPriceUnit * factor));
    setRenderTick((t) => t + 1);
  };

  const mergeWithNext = (profile: TpoProfile) => {
    if (!snapshot) return;
    const profiles = snapshot.tpo;
    const idx = profiles.findIndex((p) => p.id === profile.id);
    if (idx === -1 || idx >= profiles.length - 1) return;
    const next = profiles[idx + 1];
    const combinedDays = Array.from(new Set([...profile.days, ...next.days])).sort();
    const filtered = mergedGroups.filter(
      (g) => !g.some((d) => combinedDays.includes(d))
    );
    onUpdateMergedGroups([...filtered, combinedDays]);
    setMenu(null);
  };

  const mergeAll = () => {
    if (!snapshot || snapshot.tpo.length < 2) return;
    const allDays = Array.from(new Set(snapshot.tpo.flatMap((p) => p.days))).sort();
    onUpdateMergedGroups([allDays]);
    setMenu(null);
  };

  const splitProfile = (profile: TpoProfile) => {
    const filtered = mergedGroups.filter((g) => !g.some((d) => profile.days.includes(d)));
    onUpdateMergedGroups(filtered);
    setMenu(null);
  };

  return (
    <div ref={containerRef} className="relative w-full h-full select-none overflow-hidden bg-[#0B0E14]">
      <canvas
        ref={canvasRef}
        className="block w-full h-full cursor-grab active:cursor-grabbing"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => {
          viewRef.current.dragging = false;
        }}
        onWheel={handleWheel}
      />

      <div className="pointer-events-none absolute bottom-2 left-2.5 flex items-center gap-2 text-[11px] text-[#8B97AB]">
        <span className="font-medium text-[#E6EDF3]">TPO 30m</span>
        <span aria-hidden="true">·</span>
        <span className="font-mono-tabular">Paso {snapshot ? formatPrice(snapshot.tpoStep, snapshot.tpoStep) : '—'}</span>
        <span aria-hidden="true">·</span>
        <span>Clic en perfil: menú</span>
      </div>

      {menu && (
        <div
          className="absolute z-20 w-48 rounded-md border border-[#243045] bg-[#131924] py-1 shadow-xl text-xs text-[#E6EDF3]"
          style={{ left: menu.x, top: menu.y }}
          onMouseLeave={() => setMenu(null)}
        >
          <div className="px-3 py-1.5 text-[11px] text-[#8B97AB] border-b border-[#1D2535] font-mono-tabular">
            Perfil {menu.profile.label} · POC {menu.profile.poc ? formatPrice(menu.profile.poc, snapshot?.tpoStep ?? 10) : '—'}
          </div>
          {snapshot && menu.profileIdx < snapshot.tpo.length - 1 && (
            <button
              type="button"
              onClick={() => mergeWithNext(menu.profile)}
              className="w-full text-left px-3 py-1.5 hover:bg-[#1E293B] transition-colors"
            >
              Unir con siguiente
            </button>
          )}
          {snapshot && snapshot.tpo.length > 1 && (
            <button
              type="button"
              onClick={mergeAll}
              className="w-full text-left px-3 py-1.5 hover:bg-[#1E293B] transition-colors"
            >
              Unir todos los perfiles
            </button>
          )}
          {menu.profile.days.length > 1 && (
            <button
              type="button"
              onClick={() => splitProfile(menu.profile)}
              className="w-full text-left px-3 py-1.5 hover:bg-[#1E293B] transition-colors text-blue-400"
            >
              Separar perfil
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onToggleLetters();
              setMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#1E293B] transition-colors"
          >
            {showLetters ? 'Ver como bloques' : 'Ver como letras'}
          </button>
          <button
            type="button"
            onClick={() => {
              viewRef.current.centerPrice = menu.profile.poc ?? snapshot?.lastPrice ?? null;
              viewRef.current.panX = 0;
              setRenderTick((t) => t + 1);
              setMenu(null);
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-[#1E293B] transition-colors"
          >
            Centrar en POC
          </button>
        </div>
      )}
    </div>
  );
};
