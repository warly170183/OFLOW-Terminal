import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, Send } from 'lucide-react';
import { aggregateDom, applyBookSnapshot, createBookState } from '../../core/book';
import { addTradeToStore, applyDiagonalImbalances } from '../../core/footprint';
import { buildDailyTpoProfiles } from '../../core/tpo';
import type { Candle, FootprintMode, TradeStore } from '../../core/types';
import type { TitanBridgeClient } from '../../integration/titanBridge';
import { TITAN_PROTOCOL_ID } from '../../integration/titanProtocol';
import { setupHiDpiCanvas, THEME } from '../shared/canvas';

type ManualModule =
  | 'footprint'
  | 'tpo'
  | 'dom'
  | 'backtest'
  | 'macro'
  | 'workflow'
  | 'titan';

interface UserManualViewProps {
  bridge?: TitanBridgeClient | null;
  lastPrice?: number | null;
}

const MODULE_TABS: { id: ManualModule; label: string }[] = [
  { id: 'footprint', label: '1. Footprint' },
  { id: 'tpo', label: '2. TPO y Niveles' },
  { id: 'dom', label: '3. DOM y Alineación' },
  { id: 'backtest', label: '4. Backtesting' },
  { id: 'macro', label: '5. Liquidaciones≈ y Macro' },
  { id: 'workflow', label: '6. Protocolo y Controles' },
  { id: 'titan', label: '7. Conexión Titán' },
];

const BT_FRAMES = [
  { t: '12:00', o: 95100, h: 95130, l: 95080, c: 95120, buy: 18, sell: 9, imb: false },
  { t: '12:05', o: 95120, h: 95180, l: 95110, c: 95170, buy: 42, sell: 11, imb: true },
  { t: '12:10', o: 95170, h: 95220, l: 95160, c: 95210, buy: 51, sell: 14, imb: true },
  { t: '12:15', o: 95210, h: 95240, l: 95185, c: 95190, buy: 19, sell: 38, imb: false },
  { t: '12:20', o: 95190, h: 95270, l: 95180, c: 95265, buy: 49, sell: 12, imb: true },
  { t: '12:25', o: 95265, h: 95310, l: 95250, c: 95295, buy: 36, sell: 15, imb: true },
];

export const UserManualView: React.FC<UserManualViewProps> = ({ bridge = null, lastPrice = null }) => {
  const [module, setModule] = useState<ManualModule>('footprint');

  // Module 1: Footprint Simulator
  const [fpMode, setFpMode] = useState<FootprintMode>('bid_ask');
  const [buySurge, setBuySurge] = useState<number>(42);
  const [fpPartial, setFpPartial] = useState<boolean>(false);

  // Module 2: TPO Simulator
  const [tpoScenario, setTpoScenario] = useState<'balance' | 'trend_up' | 'trend_down'>('balance');
  const [tpoMerged, setTpoMerged] = useState<boolean>(false);

  // Module 3: DOM Simulator
  const [domSkew, setDomSkew] = useState<number>(6);
  const [domAlign, setDomAlign] = useState<boolean>(true);
  const [askWall, setAskWall] = useState<number>(120);

  // Module 4: Backtesting Simulator
  const [btPlaying, setBtPlaying] = useState<boolean>(false);
  const [btSpeed, setBtSpeed] = useState<number>(5);
  const [btIdx, setBtIdx] = useState<number>(2);
  const [btPos, setBtPos] = useState<{ side: 'long' | 'short'; entry: number } | null>(null);

  // Module 5: Macro Regime Explorer
  const [macroRegime, setMacroRegime] = useState<'short_squeeze' | 'long_sweep' | 'range' | 'fomc'>('short_squeeze');

  // Module 6: Interactive Pre-Trade Checklist
  const [checkedSteps, setCheckedSteps] = useState<Record<string, boolean>>({
    s1: true,
    s2: true,
    s3: false,
    s4: false,
  });

  // Module 7: Titán Bridge Visualizer
  const [titanPulseDir, setTitanPulseDir] = useState<'outbound' | 'inbound'>('outbound');
  const [titanLastEvent, setTitanLastEvent] = useState<string>('oflow:market_telemetry (500ms)');

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 720, h: 440 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [module]);

  // Backtesting simulator timer for Module 4
  useEffect(() => {
    if (module !== 'backtest' || !btPlaying) return;
    const intervalMs = Math.max(180, Math.round(1400 / btSpeed));
    const timer = setInterval(() => {
      setBtIdx((prev) => {
        if (prev >= BT_FRAMES.length - 1) {
          setBtPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => clearInterval(timer);
  }, [module, btPlaying, btSpeed]);

  // Pure Footprint computation for Module 1
  const simFootprintRows = useMemo(() => {
    const map = new Map<number, { sell: number; buy: number }>([
      [6150, { sell: 14, buy: 12 }],
      [6151, { sell: 18, buy: 20 }],
      [6152, { sell: 11, buy: Math.round(buySurge * 0.95) }],
      [6153, { sell: 9, buy: buySurge }],
      [6154, { sell: 12, buy: Math.round(buySurge * 0.85) }],
      [6155, { sell: 46, buy: 19 }],
      [6156, { sell: 24, buy: 6 }],
    ]);
    return applyDiagonalImbalances(map, 10);
  }, [buySurge]);

  // Pure TPO computation for Module 2
  const simTpoProfiles = useMemo(() => {
    const d1 = Date.UTC(2026, 10, 26, 0, 0);
    const d2 = Date.UTC(2026, 10, 27, 0, 0);
    const day1Candles: Candle[] = [
      { t: d1 + 0 * 1800_000, o: 61300, h: 61450, l: 61250, c: 61400, v: 50 },
      { t: d1 + 1 * 1800_000, o: 61400, h: 61500, l: 61300, c: 61350, v: 60 },
      { t: d1 + 2 * 1800_000, o: 61350, h: 61450, l: 61300, c: 61400, v: 40 },
      { t: d1 + 3 * 1800_000, o: 61400, h: 61480, l: 61320, c: 61380, v: 45 },
    ];

    let day2Candles: Candle[] = [];
    if (tpoScenario === 'balance') {
      day2Candles = [
        { t: d2 + 0 * 1800_000, o: 61400, h: 61550, l: 61350, c: 61480, v: 50 },
        { t: d2 + 1 * 1800_000, o: 61480, h: 61580, l: 61380, c: 61450, v: 60 },
        { t: d2 + 2 * 1800_000, o: 61450, h: 61520, l: 61390, c: 61460, v: 55 },
        { t: d2 + 3 * 1800_000, o: 61460, h: 61530, l: 61400, c: 61470, v: 50 },
        { t: d2 + 4 * 1800_000, o: 61470, h: 61540, l: 61410, c: 61490, v: 45 },
      ];
    } else if (tpoScenario === 'trend_up') {
      day2Candles = [
        { t: d2 + 0 * 1800_000, o: 61200, h: 61350, l: 61180, c: 61320, v: 50 },
        { t: d2 + 1 * 1800_000, o: 61320, h: 61520, l: 61300, c: 61500, v: 70 },
        { t: d2 + 2 * 1800_000, o: 61500, h: 61750, l: 61490, c: 61720, v: 80 },
        { t: d2 + 3 * 1800_000, o: 61720, h: 61820, l: 61660, c: 61790, v: 65 },
        { t: d2 + 4 * 1800_000, o: 61790, h: 61850, l: 61700, c: 61810, v: 60 },
      ];
    } else {
      day2Candles = [
        { t: d2 + 0 * 1800_000, o: 61800, h: 61860, l: 61680, c: 61700, v: 55 },
        { t: d2 + 1 * 1800_000, o: 61700, h: 61720, l: 61480, c: 61500, v: 75 },
        { t: d2 + 2 * 1800_000, o: 61500, h: 61540, l: 61250, c: 61280, v: 90 },
        { t: d2 + 3 * 1800_000, o: 61280, h: 61360, l: 61190, c: 61240, v: 70 },
        { t: d2 + 4 * 1800_000, o: 61240, h: 61320, l: 61200, c: 61260, v: 60 },
      ];
    }

    const merged = tpoMerged ? [['2026-11-26', '2026-11-27']] : [];
    return buildDailyTpoProfiles([...day1Candles, ...day2Candles], 50, merged);
  }, [tpoScenario, tpoMerged]);

  // Pure DOM computation for Module 3
  const simDom = useMemo(() => {
    const okxBook = createBookState();
    applyBookSnapshot(
      okxBook,
      [[61500, 18], [61495, 25], [61490, 42], [61485, 64]],
      [[61505, 14], [61510, 22], [61515, Math.round(askWall * 0.6)], [61520, 30]]
    );

    const bybitBook = createBookState();
    applyBookSnapshot(
      bybitBook,
      [[61500 + domSkew, 15], [61495 + domSkew, 21], [61490 + domSkew, 38]],
      [[61505 + domSkew, 12], [61510 + domSkew, 20], [61515 + domSkew, Math.round(askWall * 0.4)]]
    );

    const store: TradeStore = new Map();
    const now = Date.UTC(2026, 10, 27, 12, 0);
    addTradeToStore(store, { ex: 'okx', t: now, price: 61505, qty: 24, buy: true }, 1, 720, now);
    addTradeToStore(store, { ex: 'okx', t: now, price: 61515, qty: 48, buy: true }, 1, 720, now);
    addTradeToStore(store, { ex: 'okx', t: now, price: 61500, qty: 19, buy: false }, 1, 720, now);
    addTradeToStore(store, { ex: 'bybit', t: now, price: 61505 + domSkew, qty: 14, buy: true }, 1, 720, now);

    return aggregateDom({
      books: { okx: okxBook, bybit: bybitBook },
      enabledExchanges: ['okx', 'bybit'],
      refEx: 'okx',
      step: 5,
      baseStep: 1,
      alignEnabled: domAlign,
      emaOffsets: { bybit: -domSkew },
      store,
      windowStartMs: now - 300_000,
      nowMs: now,
      visibleLevelsEachSide: 5,
      centerPrice: 61505,
    });
  }, [domSkew, domAlign, askWall]);

  // Canvas 2D interactive graphics for Modules 1, 2, 3, 4, 7
  useEffect(() => {
    if (module === 'macro' || module === 'workflow') return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    let phase = 0;
    let lastTs = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      phase = (phase + dt * 0.65) % 1;

      const { w, h } = size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      if (module === 'footprint') {
        const rows = [...simFootprintRows].reverse();
        const padX = 48;
        const padY = 48;
        const rowH = Math.min(44, Math.floor((h - padY * 2 - 44) / rows.length));
        const candleW = Math.min(260, w - padX * 2 - 140);
        const startX = (w - candleW) / 2;

        ctx.font = '600 12px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        const totalDelta = rows.reduce((a, r) => a + r.delta, 0);
        if (fpPartial) {
          ctx.fillStyle = '#F59E0B';
          ctx.fillText('Parcial 3/4 · CVD pausado en esta vela', startX + candleW / 2, 28);
        } else {
          ctx.fillStyle = totalDelta >= 0 ? THEME.buy : THEME.sell;
          ctx.fillText(`Completa 4/4 · Δ ${totalDelta >= 0 ? '+' : ''}${totalDelta}`, startX + candleW / 2, 28);
        }

        const pocRow = rows.reduce((best, r) => (r.vol > best.vol ? r : best), rows[0]);
        const maxVol = Math.max(1, ...rows.map((r) => r.vol));

        rows.forEach((row, i) => {
          const y = padY + i * rowH;
          const halfW = candleW / 2;

          ctx.fillStyle = THEME.textMuted;
          ctx.font = '11px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          ctx.fillText(String(row.price), startX - 12, y + rowH / 2 + 4);

          if (fpMode === 'bid_ask') {
            ctx.fillStyle = row.sellImbalance ? THEME.sellStrong : 'rgba(239, 68, 68, 0.14)';
            ctx.fillRect(startX, y + 2, halfW - 1, rowH - 4);
            ctx.fillStyle = row.buyImbalance ? THEME.buyStrong : 'rgba(34, 197, 94, 0.14)';
            ctx.fillRect(startX + halfW + 1, y + 2, halfW - 1, rowH - 4);

            ctx.font = '600 12px "JetBrains Mono", monospace';
            ctx.fillStyle = row.sellImbalance ? '#FECACA' : '#E6EDF3';
            ctx.textAlign = 'right';
            ctx.fillText(String(row.sell), startX + halfW - 10, y + rowH / 2 + 4);

            ctx.fillStyle = row.buyImbalance ? '#BBF7D0' : '#E6EDF3';
            ctx.textAlign = 'left';
            ctx.fillText(String(row.buy), startX + halfW + 10, y + rowH / 2 + 4);
          } else if (fpMode === 'delta') {
            const pos = row.delta >= 0;
            ctx.fillStyle = pos ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)';
            ctx.fillRect(startX, y + 2, candleW, rowH - 4);
            ctx.fillStyle = pos ? '#86EFAC' : '#FCA5A5';
            ctx.textAlign = 'center';
            ctx.font = '600 12px "JetBrains Mono", monospace';
            ctx.fillText(`${pos ? '+' : ''}${row.delta}`, startX + candleW / 2, y + rowH / 2 + 4);
          } else {
            const bw = (row.vol / maxVol) * candleW;
            ctx.fillStyle = 'rgba(59, 130, 246, 0.35)';
            ctx.fillRect(startX, y + 2, bw, rowH - 4);
            ctx.fillStyle = '#E6EDF3';
            ctx.textAlign = 'left';
            ctx.font = '600 12px "JetBrains Mono", monospace';
            ctx.fillText(`${row.vol} BTC`, startX + 8, y + rowH / 2 + 4);
          }

          if (row.price === pocRow.price) {
            ctx.strokeStyle = THEME.poc;
            ctx.lineWidth = 1.5;
            ctx.strokeRect(startX, y + 2, candleW, rowH - 4);
            ctx.fillStyle = THEME.poc;
            ctx.textAlign = 'left';
            ctx.font = '11px "JetBrains Mono", monospace';
            ctx.fillText('← POC', startX + candleW + 10, y + rowH / 2 + 4);
          } else if (row.buyImbalance) {
            ctx.fillStyle = '#86EFAC';
            ctx.textAlign = 'left';
            ctx.font = '11px "JetBrains Mono", monospace';
            ctx.fillText('← Deseq. Compra ≥3×', startX + candleW + 10, y + rowH / 2 + 4);
          } else if (row.sellImbalance) {
            ctx.fillStyle = '#FCA5A5';
            ctx.textAlign = 'left';
            ctx.font = '11px "JetBrains Mono", monospace';
            ctx.fillText('← Deseq. Venta ≥3×', startX + candleW + 10, y + rowH / 2 + 4);
          }
        });
      } else if (module === 'tpo') {
        const profiles = simTpoProfiles;
        let minP = Infinity;
        let maxP = -Infinity;
        for (const p of profiles) {
          for (const r of p.rows) {
            if (r.price < minP) minP = r.price;
            if (r.price > maxP) maxP = r.price;
          }
        }
        const padT = 38;
        const padB = 26;
        const chartH = h - padT - padB;
        const span = Math.max(50, maxP - minP + 50);
        const priceToY = (p: number) => padT + ((maxP - p) / span) * (chartH - 20) + 10;
        const rowH = Math.max(14, (50 / span) * (chartH - 20));
        const colW = Math.min(260, (w - 110) / profiles.length);

        profiles.forEach((prof, pIdx) => {
          const xLeft = 36 + pIdx * (colW + 24);
          ctx.fillStyle = '#0F141D';
          ctx.fillRect(xLeft, padT, colW, chartH);
          ctx.strokeStyle = '#1D2535';
          ctx.strokeRect(xLeft, padT, colW, chartH);

          ctx.fillStyle = '#E6EDF3';
          ctx.font = '600 11px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(
            prof.days.length > 1 ? `Unido (${prof.days.length}d)` : `${prof.label} UTC`,
            xLeft + colW / 2,
            padT - 10
          );

          if (prof.vah !== null && prof.val !== null) {
            const yTop = priceToY(prof.vah) - rowH / 2;
            const yBot = priceToY(prof.val) + rowH / 2;
            ctx.fillStyle = THEME.vaFill;
            ctx.fillRect(xLeft, yTop, colW, Math.max(4, yBot - yTop));
          }

          if (prof.ibHigh !== null && prof.ibLow !== null) {
            const y1 = priceToY(prof.ibHigh);
            const y2 = priceToY(prof.ibLow);
            ctx.fillStyle = '#38BDF8';
            ctx.fillRect(xLeft + 3, y1, 4, Math.max(4, y2 - y1));
          }

          for (const row of prof.rows) {
            const cy = priceToY(row.price);
            if (row.isPoc) {
              ctx.fillStyle = THEME.pocFill;
              ctx.fillRect(xLeft + 10, cy - rowH / 2 + 1, colW - 14, rowH - 2);
              ctx.strokeStyle = THEME.poc;
              ctx.strokeRect(xLeft + 10, cy - rowH / 2 + 1, colW - 14, rowH - 2);
            } else if (row.isSinglePrint) {
              ctx.fillStyle = 'rgba(6, 182, 212, 0.16)';
              ctx.fillRect(xLeft + 10, cy - rowH / 2 + 1, colW - 14, rowH - 2);
            }

            ctx.font = '11px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            row.entries.forEach((ent, ci) => {
              ctx.fillStyle = row.isPoc
                ? '#FCD34D'
                : row.isSinglePrint
                ? '#67E8F9'
                : ent.day !== prof.days[0]
                ? '#A5B4FC'
                : row.inVa
                ? '#93C5FD'
                : '#94A3B8';
              ctx.fillText(ent.letter, xLeft + 14 + ci * 10, cy + 4);
            });

            if (row.isPoc) {
              ctx.fillStyle = THEME.poc;
              ctx.fillText('POC', xLeft + colW - 32, cy + 4);
            } else if (row.price === prof.vah) {
              ctx.fillStyle = '#60A5FA';
              ctx.fillText('VAH', xLeft + colW - 32, cy + 4);
            } else if (row.price === prof.val) {
              ctx.fillStyle = '#60A5FA';
              ctx.fillText('VAL', xLeft + colW - 32, cy + 4);
            }
          }
        });
      } else if (module === 'dom') {
        const rows = simDom.rows;
        const headerH = 30;
        const rowH = Math.min(28, Math.floor((h - headerH - 16) / Math.max(1, rows.length)));
        const cols = [0.14, 0.18, 0.22, 0.18, 0.14, 0.14].map((p) => Math.floor(w * p));
        const starts: number[] = [];
        let acc = 0;
        for (const c of cols) {
          starts.push(acc);
          acc += c;
        }

        ctx.fillStyle = THEME.surface;
        ctx.fillRect(0, 0, w, headerH);
        const hdr = ['Vol', 'Bids', 'Precio', 'Asks', 'Venta', 'Compra'];
        ctx.font = '600 11px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = THEME.textMuted;
        hdr.forEach((lbl, i) => {
          ctx.textAlign = i === 2 ? 'center' : 'right';
          ctx.fillText(lbl, i === 2 ? starts[i] + cols[i] / 2 : starts[i] + cols[i] - 8, 19);
        });

        const maxBook = Math.max(1, ...rows.map((r) => Math.max(r.bid, r.ask)));
        const maxVol = Math.max(1, ...rows.map((r) => r.vol));
        const maxTr = Math.max(1, ...rows.map((r) => Math.max(r.sell, r.buy)));

        ctx.font = '11px "JetBrains Mono", monospace';
        rows.forEach((r, i) => {
          const y = headerH + i * rowH;
          const ty = y + rowH / 2 + 4;
          if (r.vol > 0) {
            const bw = (r.vol / maxVol) * (cols[0] - 8);
            ctx.fillStyle = 'rgba(59,130,246,0.22)';
            ctx.fillRect(starts[0] + cols[0] - bw, y + 2, bw, rowH - 4);
            ctx.fillStyle = THEME.textMuted;
            ctx.textAlign = 'right';
            ctx.fillText(r.vol.toFixed(0), starts[0] + cols[0] - 8, ty);
          }
          if (r.bid > 0) {
            const bw = (r.bid / maxBook) * (cols[1] - 8);
            ctx.fillStyle = r.isBestBid ? THEME.buyStrong : THEME.buyFill;
            ctx.fillRect(starts[1] + cols[1] - bw, y + 2, bw, rowH - 4);
            ctx.fillStyle = '#86EFAC';
            ctx.textAlign = 'right';
            ctx.fillText(r.bid.toFixed(0), starts[1] + cols[1] - 8, ty);
          }
          ctx.fillStyle = r.isBestBid ? '#86EFAC' : r.isBestAsk ? '#FCA5A5' : '#E6EDF3';
          ctx.textAlign = 'center';
          ctx.fillText(String(r.price), starts[2] + cols[2] / 2, ty);
          if (r.ask > 0) {
            const bw = (r.ask / maxBook) * (cols[3] - 8);
            ctx.fillStyle = r.isBestAsk ? THEME.sellStrong : THEME.sellFill;
            ctx.fillRect(starts[3], y + 2, bw, rowH - 4);
            ctx.fillStyle = '#FCA5A5';
            ctx.textAlign = 'right';
            ctx.fillText(r.ask.toFixed(0), starts[3] + cols[3] - 8, ty);
          }
          if (r.sell > 0) {
            const bw = (r.sell / maxTr) * (cols[4] - 8);
            ctx.fillStyle = 'rgba(239,68,68,0.24)';
            ctx.fillRect(starts[4] + cols[4] - bw, y + 2, bw, rowH - 4);
            ctx.fillStyle = '#FCA5A5';
            ctx.textAlign = 'right';
            ctx.fillText(r.sell.toFixed(0), starts[4] + cols[4] - 8, ty);
          }
          if (r.buy > 0) {
            const bw = (r.buy / maxTr) * (cols[5] - 8);
            ctx.fillStyle = 'rgba(34,197,94,0.24)';
            ctx.fillRect(starts[5] + cols[5] - bw, y + 2, bw, rowH - 4);
            ctx.fillStyle = '#86EFAC';
            ctx.textAlign = 'right';
            ctx.fillText(r.buy.toFixed(0), starts[5] + cols[5] - 8, ty);
          }
        });
      } else if (module === 'backtest') {
        const visible = BT_FRAMES.slice(0, btIdx + 1);
        const padL = 40;
        const padR = 72;
        const padT = 36;
        const padB = 34;
        const chartW = w - padL - padR;
        const chartH = h - padT - padB;

        const minP = 95060;
        const maxP = 95330;
        const pToY = (p: number) => padT + ((maxP - p) / (maxP - minP)) * chartH;

        ctx.strokeStyle = THEME.grid;
        ctx.lineWidth = 1;
        for (let p = 95100; p <= 95300; p += 50) {
          const y = Math.round(pToY(p)) + 0.5;
          ctx.beginPath();
          ctx.moveTo(padL, y);
          ctx.lineTo(padL + chartW, y);
          ctx.stroke();
          ctx.fillStyle = THEME.textMuted;
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(String(p), padL + chartW + 8, y + 3);
        }

        // Hidden future region shading (zero look-ahead)
        const slotW = chartW / BT_FRAMES.length;
        const futureX = padL + visible.length * slotW;
        if (futureX < padL + chartW) {
          ctx.fillStyle = 'rgba(15, 20, 29, 0.72)';
          ctx.fillRect(futureX, padT, padL + chartW - futureX, chartH);
          ctx.strokeStyle = '#F59E0B';
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          ctx.moveTo(futureX, padT);
          ctx.lineTo(futureX, padT + chartH);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#F59E0B';
          ctx.font = '11px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('Futuro oculto (sin sesgo)', futureX + (padL + chartW - futureX) / 2, padT + chartH / 2);
        }

        visible.forEach((f, i) => {
          const x = padL + i * slotW + 8;
          const cw = Math.max(46, slotW - 16);
          const yH = pToY(f.h);
          const yL = pToY(f.l);
          const yO = pToY(f.o);
          const yC = pToY(f.c);
          const bull = f.c >= f.o;

          ctx.strokeStyle = bull ? THEME.buy : THEME.sell;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x + 4, yH);
          ctx.lineTo(x + 4, yL);
          ctx.stroke();
          ctx.fillStyle = bull ? THEME.buy : THEME.sell;
          ctx.fillRect(x + 2, Math.min(yO, yC), 4, Math.max(4, Math.abs(yC - yO)));

          const boxTop = Math.min(yO, yC) - 6;
          const boxH = Math.max(36, Math.abs(yC - yO) + 12);
          ctx.fillStyle = f.imb ? 'rgba(34, 197, 94, 0.22)' : 'rgba(239, 68, 68, 0.16)';
          ctx.fillRect(x + 10, boxTop, cw - 12, boxH);
          ctx.strokeStyle = f.imb ? '#22C55E' : '#1D2535';
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 10, boxTop, cw - 12, boxH);

          ctx.fillStyle = '#E6EDF3';
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.textAlign = 'center';
          ctx.fillText(`${f.sell}×${f.buy}`, x + 10 + (cw - 12) / 2, boxTop + boxH / 2 + 3);
          ctx.fillStyle = THEME.textMuted;
          ctx.fillText(f.t, x + cw / 2, padT + chartH + 18);
        });

        const cur = visible[visible.length - 1];
        if (btPos) {
          const ey = pToY(btPos.entry);
          ctx.strokeStyle = btPos.side === 'long' ? '#22C55E' : '#EF4444';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([5, 3]);
          ctx.beginPath();
          ctx.moveTo(padL, ey);
          ctx.lineTo(padL + chartW, ey);
          ctx.stroke();
          ctx.setLineDash([]);
          const pnl = btPos.side === 'long' ? cur.c - btPos.entry : btPos.entry - cur.c;
          ctx.fillStyle = pnl >= 0 ? '#86EFAC' : '#FCA5A5';
          ctx.font = '600 11px "JetBrains Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillText(
            `${btPos.side.toUpperCase()} @ ${btPos.entry} · P&L ${pnl >= 0 ? '+' : ''}${pnl} USD`,
            padL + 8,
            ey - 6
          );
        }

        ctx.fillStyle = '#FBBF24';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`REPLAY ${cur.t} UTC · ${btSpeed}x · Precio ${cur.c}`, padL, 20);
      } else if (module === 'titan') {
        const boxW = Math.min(200, (w - 140) / 3);
        const boxH = 150;
        const cy = h / 2 - boxH / 2;
        const x1 = 36;
        const x2 = w / 2 - boxW / 2;
        const x3 = w - 36 - boxW;

        const drawNode = (x: number, title: string, sub: string, lines: string[], stroke: string) => {
          ctx.beginPath();
          ctx.roundRect(x, cy, boxW, boxH, 8);
          ctx.fillStyle = '#0F141D';
          ctx.fill();
          ctx.strokeStyle = stroke;
          ctx.lineWidth = 1.5;
          ctx.stroke();

          ctx.fillStyle = '#E6EDF3';
          ctx.font = '600 12.5px "Plus Jakarta Sans", sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText(title, x + 14, cy + 26);

          ctx.fillStyle = '#38BDF8';
          ctx.font = '10px "JetBrains Mono", monospace';
          ctx.fillText(sub, x + 14, cy + 44);

          ctx.fillStyle = '#94A3B8';
          ctx.font = '10.5px "Plus Jakarta Sans", sans-serif';
          lines.forEach((ln, idx) => {
            ctx.fillText(`• ${ln}`, x + 14, cy + 72 + idx * 22);
          });
        };

        // Connectors + Animated Packet
        const drawLink = (sx: number, ex: number, y: number, color: string, reverse: boolean) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx, y);
          ctx.lineTo(ex, y);
          ctx.stroke();

          const t = reverse ? 1 - phase : phase;
          const px = sx + (ex - sx) * t;
          ctx.beginPath();
          ctx.arc(px, y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        };

        drawLink(x1 + boxW, x2, cy + 48, '#38BDF8', false);
        drawLink(x2 + boxW, x3, cy + 48, '#22C55E', false);
        drawLink(x2 + boxW, x3, cy + 105, '#F59E0B', true);
        drawLink(x1 + boxW, x2, cy + 105, '#F59E0B', true);

        drawNode(
          x1,
          'OFLOW Terminal',
          'Worker + Canvas 2D',
          ['Telemetría Footprint/DOM', 'Niveles TPO & VWAP', 'Alertas y Backtesting'],
          '#38BDF8'
        );
        drawNode(
          x2,
          'Puente Titán v1',
          TITAN_PROTOCOL_ID,
          ['postMessage (iframe)', 'BroadcastChannel', 'SDK + /api/titan/contract'],
          titanPulseDir === 'outbound' ? '#22C55E' : '#F59E0B'
        );
        drawNode(
          x3,
          'Aplicación Titán',
          'Host / Orquestador',
          ['Recibe flujo orderflow', 'Envía contexto y niveles', 'Sincroniza alertas'],
          '#A855F7'
        );

        ctx.fillStyle = '#CBD5E1';
        ctx.font = '11px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillText(`Último mensaje activo: ${titanLastEvent}`, w / 2, h - 24);
      }

      if (module === 'titan') {
        raf = requestAnimationFrame(draw);
      }
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [
    module,
    size,
    simFootprintRows,
    fpMode,
    fpPartial,
    simTpoProfiles,
    simDom,
    btIdx,
    btSpeed,
    btPos,
    titanPulseDir,
    titanLastEvent,
  ]);

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-hidden">
      {/* Top Manual Navigation Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[#0F141D] border-b border-[#1D2535] text-xs shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-semibold">Manual de Usuario · Guía Operativa e Integración Titán</h1>
          <span className="text-[11px] text-amber-400/90">
            Terminal de análisis (no ejecuta órdenes reales en exchanges)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
          {MODULE_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setModule(t.id)}
              className={`px-2.5 py-1 rounded-sm transition-colors whitespace-nowrap ${
                module === t.id ? 'bg-blue-600 text-white font-medium' : 'text-[#8B97AB] hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main 2-Zone Interactive Sandbox + Guide */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Interactive Visual Stage */}
        <div className="flex-1 min-w-0 flex flex-col min-h-[380px]">
          {(module === 'footprint' ||
            module === 'tpo' ||
            module === 'dom' ||
            module === 'backtest' ||
            module === 'titan') && (
            <>
              <div ref={stageRef} className="relative flex-1 min-h-[300px]">
                <canvas ref={canvasRef} className="block w-full h-full" />
              </div>

              {/* Dynamic Interactive Simulator Controls */}
              <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 bg-[#0F141D] border-t border-[#1D2535] text-xs shrink-0">
                {module === 'footprint' && (
                  <>
                    <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
                      {(['bid_ask', 'delta', 'volume'] as FootprintMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setFpMode(m)}
                          className={`px-2 py-0.5 rounded-sm ${
                            fpMode === m ? 'bg-[#1E293B] text-white' : 'text-[#8B97AB]'
                          }`}
                        >
                          {m === 'bid_ask' ? 'Venta×Compra' : m === 'delta' ? 'Delta' : 'Volumen'}
                        </button>
                      ))}
                    </div>

                    <label className="flex items-center gap-2">
                      <span className="text-[#8B97AB]">Agresión compradora:</span>
                      <input
                        type="range"
                        min={10}
                        max={80}
                        value={buySurge}
                        onChange={(e) => setBuySurge(Number(e.target.value))}
                        className="accent-emerald-500"
                      />
                      <span className="font-mono-tabular w-12">{buySurge} BTC</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => setFpPartial((p) => !p)}
                      className={`px-2.5 py-1 rounded border ${
                        fpPartial
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                          : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                      }`}
                    >
                      Cobertura: {fpPartial ? 'Parcial 3/4' : 'Completa 4/4'}
                    </button>
                  </>
                )}

                {module === 'tpo' && (
                  <>
                    <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
                      {(
                        [
                          { id: 'balance', label: 'Día en Balance (D)' },
                          { id: 'trend_up', label: 'Impulso Alcista (P)' },
                          { id: 'trend_down', label: 'Impulso Bajista (b)' },
                        ] as const
                      ).map((sc) => (
                        <button
                          key={sc.id}
                          type="button"
                          onClick={() => setTpoScenario(sc.id)}
                          className={`px-2.5 py-0.5 rounded-sm ${
                            tpoScenario === sc.id ? 'bg-[#1E293B] text-white' : 'text-[#8B97AB]'
                          }`}
                        >
                          {sc.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => setTpoMerged((m) => !m)}
                      className={`px-2.5 py-1 rounded border ${
                        tpoMerged
                          ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
                          : 'border-[#1D2535] bg-[#0B0E14] text-[#8B97AB]'
                      }`}
                    >
                      {tpoMerged ? 'Separar perfiles' : 'Simular Unir perfiles'}
                    </button>
                  </>
                )}

                {module === 'dom' && (
                  <>
                    <label className="flex items-center gap-2">
                      <span className="text-[#8B97AB]">Desfase Bybit vs Ref:</span>
                      <input
                        type="range"
                        min={-15}
                        max={15}
                        value={domSkew}
                        onChange={(e) => setDomSkew(Number(e.target.value))}
                        className="accent-blue-500"
                      />
                      <span className="font-mono-tabular w-16">
                        {domSkew >= 0 ? `+${domSkew}` : domSkew} USD
                      </span>
                    </label>

                    <label className="flex items-center gap-2">
                      <span className="text-[#8B97AB]">Muro Ask 61515:</span>
                      <input
                        type="range"
                        min={20}
                        max={260}
                        value={askWall}
                        onChange={(e) => setAskWall(Number(e.target.value))}
                        className="accent-red-500"
                      />
                      <span className="font-mono-tabular w-14">{askWall} BTC</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => setDomAlign((a) => !a)}
                      className={`px-2.5 py-1 rounded border ${
                        domAlign
                          ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
                          : 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      Alineación: {domAlign ? 'Sí (sin cruce)' : 'No (crudo)'}
                    </button>
                  </>
                )}

                {module === 'backtest' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (btIdx >= BT_FRAMES.length - 1) setBtIdx(0);
                        setBtPlaying((p) => !p);
                      }}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                    >
                      {btPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                      <span>{btPlaying ? 'Pausar' : 'Reproducir'}</span>
                    </button>

                    <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
                      {[1, 5, 30, 60].map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => setBtSpeed(sp)}
                          className={`px-2 py-0.5 rounded-sm font-mono-tabular ${
                            btSpeed === sp ? 'bg-blue-600 text-white' : 'text-[#8B97AB]'
                          }`}
                        >
                          {sp}x
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        const price = BT_FRAMES[btIdx].c;
                        setBtPos((prev) => (prev ? null : { side: 'long', entry: price }));
                      }}
                      className="px-2.5 py-1 rounded border border-blue-500/50 bg-blue-500/15 text-blue-300"
                    >
                      {btPos ? 'Cerrar Long práctica' : 'Simular Long aquí'}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setBtPlaying(false);
                        setBtIdx(0);
                        setBtPos(null);
                      }}
                      className="flex items-center gap-1 px-2 py-1 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reiniciar</span>
                    </button>
                  </>
                )}

                {module === 'titan' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setTitanPulseDir('inbound');
                        setTitanLastEvent('titan:ping → oflow:pong');
                        bridge?.simulateInbound({
                          protocol: TITAN_PROTOCOL_ID,
                          type: 'titan:ping',
                          nonce: String(Date.now()).slice(-4),
                        });
                      }}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-amber-500/50 bg-amber-500/15 text-amber-300"
                    >
                      <Send className="w-3 h-3" />
                      <span>Simular Ping desde Titán</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setTitanPulseDir('outbound');
                        setTitanLastEvent('oflow:market_telemetry emitido');
                        bridge?.simulateInbound({
                          protocol: TITAN_PROTOCOL_ID,
                          type: 'titan:request_snapshot',
                        });
                      }}
                      className="px-2.5 py-1 rounded border border-sky-500/50 bg-sky-500/15 text-sky-300"
                    >
                      Emitir snapshot a Titán
                    </button>

                    <button
                      type="button"
                      disabled={lastPrice === null}
                      onClick={() => {
                        if (lastPrice === null) return;
                        setTitanPulseDir('inbound');
                        setTitanLastEvent(`titan:draw_level @ ${Math.round(lastPrice)}`);
                        bridge?.simulateInbound({
                          protocol: TITAN_PROTOCOL_ID,
                          type: 'titan:draw_level',
                          payload: { kind: 'hline', price: Math.round(lastPrice), label: 'Titán' },
                        });
                      }}
                      className="px-2.5 py-1 rounded border border-[#1D2535] bg-[#0B0E14] text-[#E6EDF3] disabled:opacity-40"
                    >
                      Dibujar nivel desde Titán
                    </button>
                  </>
                )}
              </div>
            </>
          )}

          {module === 'macro' && (
            <div className="flex-1 p-5 overflow-y-auto space-y-4">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'short_squeeze', label: 'Escenario: Squeeze de Shorts' },
                    { id: 'long_sweep', label: 'Escenario: Barrido de Longs' },
                    { id: 'range', label: 'Escenario: Rango / Rotación' },
                    { id: 'fomc', label: 'Escenario: Evento FOMC / Tasas' },
                  ] as const
                ).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setMacroRegime(r.id)}
                    className={`px-3 py-1.5 text-xs rounded border ${
                      macroRegime === r.id
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-[#1D2535] bg-[#0F141D] text-[#8B97AB] hover:text-white'
                    }`}
                  >
                    {r.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded border border-[#1D2535] bg-[#0F141D] space-y-2">
                  <div className="text-xs font-semibold text-amber-300">Liquidaciones≈ y Mapa de Liquidez</div>
                  <p className="text-xs text-[#CBD5E1] leading-relaxed">
                    {macroRegime === 'short_squeeze' &&
                      'Gran concentración de niveles abiertos estimados por encima del precio (shorts 25x–100x). Si el Footprint confirma desequilibrios compradores apilados al romper el VAH, el precio suele acelerar hacia ese imán.'}
                    {macroRegime === 'long_sweep' &&
                      'Clúster denso de liquidaciones long estimadas bajo pdLow o VAL. Busca barrido rápido con absorción compradora en el Footprint antes de considerar giros.'}
                    {macroRegime === 'range' &&
                      'Liquidez simétrica arriba y abajo. Prioriza compras en VAL/pdLow con delta positivo y ventas en VAH/pdHigh cuando aparezca absorción en el DOM.'}
                    {macroRegime === 'fomc' &&
                      'Antes de decisiones FOMC en Tasas Fed, los libros de órdenes reducen profundidad. Evita operar rupturas sin confirmación de liquidez real tras el comunicado.'}
                  </p>
                </div>

                <div className="p-4 rounded border border-[#1D2535] bg-[#0F141D] space-y-2">
                  <div className="text-xs font-semibold text-sky-300">Posicionamiento y Heatmap Cripto</div>
                  <p className="text-xs text-[#CBD5E1] leading-relaxed">
                    {macroRegime === 'short_squeeze' &&
                      'Percentil bajo de cuentas long (< P25) y Δ 24h negativo indican multitud posicionada en corto. El Heatmap muestra líderes Layer 1 rotando al alza.'}
                    {macroRegime === 'long_sweep' &&
                      'Cuentas top en > P85 Long con Δ 24h saturado: riesgo elevado de desapalancamiento violento si pierde el dVWAP≈.'}
                    {macroRegime === 'range' &&
                      'Posicionamiento neutral (P40–P60) y dispersión mixta en el Heatmap sectorial. Opera rotaciones hacia el POC diario.'}
                    {macroRegime === 'fomc' &&
                      'Revisa en Mercados el DXY y el rendimiento US 10Y junto a la tasa implícita≈ de Kalshi para detectar divergencias entre tasas y cripto.'}
                  </p>
                </div>
              </div>
            </div>
          )}

          {module === 'workflow' && (
            <div className="flex-1 p-5 overflow-y-auto space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {[
                  {
                    id: 's1',
                    title: 'Paso 1 · Contexto Diario (TPO + Niveles + Macro)',
                    desc: 'Localiza pdHigh, pdLow, dVWAP≈, pwVWAP≈ y el Área de Valor (VAH/VAL) del TPO de 30m. Verifica si el día está en balance o ruptura de IB.',
                  },
                  {
                    id: 's2',
                    title: 'Paso 2 · Imán de Liquidez y Liquidaciones≈',
                    desc: 'Consulta Liquidaciones≈ y Mapa de Liquidez para identificar dónde descansan los muros reales de órdenes límite y zonas de barrido.',
                  },
                  {
                    id: 's3',
                    title: 'Paso 3 · Gatillo en Footprint + DOM',
                    desc: 'Espera que el precio alcance tu nivel clave. Busca absorción en el DOM y desequilibrio diagonal 3× en el Footprint con cobertura 4/4.',
                  },
                  {
                    id: 's4',
                    title: 'Paso 4 · Trazado, Alertas, Backtest y Ejecución Externa',
                    desc: 'Marca invalidación y objetivo con las herramientas de dibujo, crea Alertas de precio, practica en Backtesting y ejecuta tu orden en tu exchange.',
                  },
                ].map((step) => {
                  const done = Boolean(checkedSteps[step.id]);
                  return (
                    <button
                      key={step.id}
                      type="button"
                      onClick={() => setCheckedSteps((prev) => ({ ...prev, [step.id]: !prev[step.id] }))}
                      className={`text-left p-3.5 rounded border transition-colors ${
                        done
                          ? 'border-emerald-500/50 bg-emerald-500/10'
                          : 'border-[#1D2535] bg-[#0F141D] hover:border-[#2C3A52]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5">
                        <span className="text-xs font-semibold text-[#E6EDF3]">{step.title}</span>
                        <span className={`text-[11px] font-mono-tabular ${done ? 'text-emerald-400' : 'text-[#8B97AB]'}`}>
                          {done ? '[LISTO]' : '[PENDIENTE]'}
                        </span>
                      </div>
                      <p className="text-xs text-[#94A3B8] leading-relaxed">{step.desc}</p>
                    </button>
                  );
                })}
              </div>

              <div className="rounded border border-[#1D2535] bg-[#0F141D] overflow-hidden">
                <div className="px-3.5 py-2 border-b border-[#1D2535] text-xs font-semibold">
                  Controles rápidos del terminal
                </div>
                <table className="w-full text-xs">
                  <tbody className="divide-y divide-[#151C29]">
                    {[
                      ['Footprint · Arrastrar', 'Desplaza tiempo y precio libremente'],
                      ['Footprint · Rueda / Rueda en eje', 'Cambia ancho de vela / escala de precio (auto-ajusta celda ~14 px)'],
                      ['Footprint · Doble clic', 'Añade o elimina una línea horizontal persistente'],
                      ['Barra lateral derecha', 'Herramientas: cursor, línea horizontal, tendencia, rectángulo y texto'],
                      ['TPO · Clic sobre un perfil', 'Abre menú contextual: Unir con siguiente, Unir todos, Separar, Letras/Bloques'],
                      ['DOM · Rueda o arrastre / Doble clic', 'Desplaza la escalera de precios / Re-centra al mid en vivo'],
                      ['Barra superior · Backtesting', 'Carga datos históricos del worker y reproduce de 0.5x a 120x'],
                      ['Pestaña superior · Titán', 'Configura el puente bidireccional y prueba comandos en vivo'],
                    ].map(([k, v]) => (
                      <tr key={k}>
                        <td className="py-2 px-3.5 font-mono-tabular text-sky-300 w-64">{k}</td>
                        <td className="py-2 px-3.5 text-[#CBD5E1]">{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Right: Explanatory Operational Guide */}
        <aside className="w-full lg:w-[400px] border-t lg:border-t-0 lg:border-l border-[#1D2535] bg-[#0F141D] p-4 overflow-y-auto shrink-0 space-y-4 text-xs leading-relaxed">
          {module === 'footprint' && (
            <>
              <h2 className="text-base font-semibold">Cómo usar el panel Footprint</h2>
              <p className="text-[#CBD5E1]">
                El Footprint desglosa cada vela por precio: a la izquierda{' '}
                <strong className="text-red-400">Venta agresiva</strong> (cruza el Bid) y a la derecha{' '}
                <strong className="text-emerald-400">Compra agresiva</strong> (cruza el Ask).
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <h3 className="font-semibold text-[#E6EDF3]">Lectura paso a paso</h3>
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">1. Desequilibrio diagonal (≥ 3×):</strong> mueve el deslizador
                    superior. Cuando <em>Compra[r] ≥ 3 × Venta[r−1]</em> y supera la mediana de volumen de la vela,
                    confirma iniciativa real. Tres niveles apilados forman una zona fuerte de soporte/resistencia.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">2. Absorción en extremos:</strong> volumen alto en el{' '}
                    <span className="text-amber-300">POC</span> extremo sin avance del precio delata órdenes límite
                    absorbiendo la agresión.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">3. Regla de cobertura y CVD:</strong> activa <em>Parcial 3/4</em>{' '}
                    para ver cómo OFLOW pausa el CVD cuando falta un exchange, evitando falsas divergencias.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">4. Modos y tipos de gráfico:</strong> en la barra superior puedes
                    alternar entre <em>Venta×Compra</em>, <em>Delta</em>, <em>Volumen</em>, o cambiar a{' '}
                    <em>Heikin Ashi</em> y <em>Perfil de volumen</em>.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'tpo' && (
            <>
              <h2 className="text-base font-semibold">Cómo leer el TPO y Niveles Clave</h2>
              <p className="text-[#CBD5E1]">
                El TPO agrupa velas de 30 minutos del exchange de referencia por día UTC usando las letras{' '}
                <span className="font-mono-tabular">A–Z</span> (00:00–12:59) y{' '}
                <span className="font-mono-tabular">a–v</span> (13:00–23:59).
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <h3 className="font-semibold text-[#E6EDF3]">Uso operativo</h3>
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">Área de Valor (70 %) — VAH y VAL:</strong> en días en balance
                    (D), los rechazos en VAH/VAL tienden a rotar hacia el <span className="text-amber-300">POC</span>.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Balance Inicial (IB = A + B):</strong> barra vertical cian de la
                    primera hora UTC. Rupturas limpias fuera del IB anticipan días tendenciales (P o b).
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Single Prints y Unir perfiles:</strong> filas con una sola letra
                    muestran desplazamiento rápido. Haz clic sobre un perfil en el terminal para unir días laterales y
                    revelar el POC compuesto.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Niveles clave automáticos:</strong> el Footprint traza{' '}
                    <em>pdHigh</em>, <em>pdLow</em>, <em>dVWAP≈</em>, <em>pwVWAP≈</em> y <em>dPOC≈</em> como referencias
                    institucionales diarias y semanales.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'dom' && (
            <>
              <h2 className="text-base font-semibold">Uso táctico del DOM Agregado</h2>
              <p className="text-[#CBD5E1]">
                El DOM suma liquidez pasiva (<strong className="text-emerald-400">Bids</strong> y{' '}
                <strong className="text-red-400">Asks</strong>) y ejecuciones recientes (
                <strong className="text-red-400">Venta</strong> / <strong className="text-emerald-400">Compra</strong>) de
                los exchanges activos.
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">Alineación instantánea en libro:</strong> mueve el desfase a +12
                    USD y desactiva la alineación para observar por qué el desfase instantáneo garantiza{' '}
                    <span className="font-mono-tabular">Best Bid &lt; Best Ask</span> al combinar exchanges con primas
                    distintas.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Confirmación de muro real:</strong> cuando entran compras fuertes
                    en la columna <em>Compra</em> contra un muro de Ask (ej. 120 BTC) y el muro no retrocede, confirma
                    absorción pasiva institucional antes de un giro.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'backtest' && (
            <>
              <h2 className="text-base font-semibold">Cómo practicar con Backtesting</h2>
              <p className="text-[#CBD5E1]">
                El motor de <strong>Backtesting</strong> captura los datos históricos reales almacenados en el Web Worker
                (hasta 720 minutos de Footprint, ticks detallados y velas históricas) y los reproduce sobre el panel
                Footprint sin sesgo de futuro.
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <h3 className="font-semibold text-[#E6EDF3]">Flujo recomendado de práctica</h3>
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">1. Cargar e ir al Footprint:</strong> pulsa{' '}
                    <em>Backtesting</em> en la barra superior y usa <em>Inicio Footprint</em> para saltar donde empiezan
                    los datos tick a tick.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">2. Velocidades y paso a paso:</strong> acelera zonas lentas a{' '}
                    <em>30x–120x</em>, y baja a <em>0.5x–2x</em> o usa <em>+10s / +1m / +1v</em> cuando el precio
                    toque <em>dVWAP≈</em> o <em>pdHigh</em>.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">3. Práctica Long/Short con SL/TP:</strong> define cantidad y % de
                    SL/TP en la barra de Backtesting; las líneas se dibujan sobre el Footprint y el registro calcula tu
                    winrate y P&amp;L simulado.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">4. Exportar / Importar sesiones:</strong> guarda sesiones largas en
                    un archivo <code>.json</code> para repetir los mismos escenarios de entrenamiento cuando quieras.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'macro' && (
            <>
              <h2 className="text-base font-semibold">Contexto, Liquidaciones≈ y Agente IA</h2>
              <p className="text-[#CBD5E1]">
                Combina el flujo micro del Footprint con el contexto estructural antes de tomar decisiones.
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">Liquidaciones≈ y Mapa de Liquidez:</strong> identifican clústeres
                    de stops estimados y liquidez en libro acumulada en tiempo real.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Posicionamiento, Mercados y Tasas Fed:</strong> vigila percentiles
                    de cuentas top, correlación con DXY / US 10Y y probabilidades implícitas≈ FOMC.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Agente IA:</strong> abre el panel lateral para consultar contexto
                    MTF, TPO y notas del Diario, o solicitar líneas/zonas que tú confirmas antes de dibujarse.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'workflow' && (
            <>
              <h2 className="text-base font-semibold">Protocolo operativo completo</h2>
              <p className="text-[#CBD5E1]">
                OFLOW organiza la lectura de mercado de arriba hacia abajo: contexto macro y TPO primero, liquidez después
                y confirmación final en Footprint/DOM.
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <ul className="space-y-2 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">No operes velas parciales:</strong> revisa el pie de estado; si un
                    exchange cae, el pie avisa qué falta y las velas muestran <em>Parcial n/m</em>.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Alertas y Dibujos persistentes:</strong> usa la barra derecha para
                    marcar niveles y las Alertas para recibir aviso instantáneo al tocar un precio objetivo.
                  </li>
                </ul>
              </div>
            </>
          )}

          {module === 'titan' && (
            <>
              <h2 className="text-base font-semibold">Integración bidireccional con Titán</h2>
              <p className="text-[#CBD5E1]">
                OFLOW implementa el protocolo estándar <span className="font-mono-tabular text-sky-300">oflow-titan-v1</span>{' '}
                para integrarse como módulo analítico dentro o junto a la aplicación mayor <strong>Titán</strong>.
              </p>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <h3 className="font-semibold text-[#E6EDF3]">Qué envía OFLOW a Titán</h3>
                <ul className="space-y-1.5 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">Telemetría en vivo / backtest:</strong> precio, OHLCV, delta, POC,
                    desequilibrios de compra/venta, CVD (solo si cobertura completa), niveles TPO/VWAP, muros del DOM y
                    salud por exchange.
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Eventos instantáneos:</strong> alertas disparadas, dibujos nuevos y
                    operaciones de práctica en Backtesting.
                  </li>
                </ul>
              </div>
              <div className="space-y-2 border-t border-[#1D2535] pt-3">
                <h3 className="font-semibold text-[#E6EDF3]">Qué recibe OFLOW desde Titán</h3>
                <ul className="space-y-1.5 text-[#94A3B8]">
                  <li>
                    <strong className="text-[#E6EDF3]">Comandos validados:</strong> cambiar moneda/temporalidad/pestaña (
                    <code>titan:set_context</code>), dibujar niveles o zonas (<code>titan:draw_level</code>), crear alertas (
                    <code>titan:create_alert</code>), centrar el DOM (<code>titan:focus_price</code>) y controlar el
                    Backtesting (<code>titan:backtest_control</code>).
                  </li>
                  <li>
                    <strong className="text-[#E6EDF3]">Canales y contrato:</strong> soporta <code>postMessage</code> (iframe),{' '}
                    <code>BroadcastChannel</code> (pestañas), <code>window.__OFLOW_TITAN_BRIDGE__</code> y el endpoint{' '}
                    <code>/api/titan/contract</code>. Configúralo desde el botón superior <strong>Titán</strong>.
                  </li>
                </ul>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
