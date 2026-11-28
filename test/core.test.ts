import { describe, expect, it } from 'vitest';
import {
  aggregateDom,
  applyBookDelta,
  applyBookSnapshot,
  createBookState,
  getBestBidAsk,
  isBookCrossed,
  updateAlignmentEma,
} from '../src/core/book';
import {
  computeVisibleCvd,
  createCoverage,
  isCandleComplete,
  markDownCoverage,
  recordTradeCoverage,
  summarizeCandleCoverage,
} from '../src/core/coverage';
import { addTradeToStore, applyDiagonalImbalances, buildFootprintCandles } from '../src/core/footprint';
import { computeKeyLevels } from '../src/core/levels';
import { autoCellStep, autoTpoStep, baseStepForPrice, ceilStep125, median } from '../src/core/math';
import { buildDailyTpoProfiles, getTpoLetter } from '../src/core/tpo';
import { computeHeikinAshi, computeSessionVolumeProfile } from '../src/core/chartTypes';
import { estimateLiquidationHeatmap } from '../src/core/liquidation';
import { binLiquidityColumn, createLiquidityBuffer, pushLiquiditySlice } from '../src/core/liquidityMap';
import {
  buildBacktestSnapshot,
  captureBacktestDataset,
  checkSlTpTrigger,
  closeBacktestPosition,
  computeUnrealizedPnl,
  deserializeBacktestDataset,
  serializeBacktestDataset,
  summarizeBacktestPerformance,
} from '../src/core/backtest';
import {
  TITAN_PROTOCOL_ID,
  buildTitanTelemetry,
  isOriginAllowed,
  parseTitanInboundCommand,
} from '../src/integration/titanProtocol';
import type { Candle, Trade, TradeStore } from '../src/core/types';

describe('core/math', () => {
  it('computes closest 1-2-5 step above or equal', () => {
    expect(ceilStep125(0.95)).toBe(1);
    expect(ceilStep125(1.0)).toBe(1);
    expect(ceilStep125(1.01)).toBe(2);
    expect(ceilStep125(2.01)).toBe(5);
    expect(ceilStep125(5.01)).toBe(10);
    expect(ceilStep125(0.032)).toBe(0.05);
  });

  it('computes baseStepForPrice and auto steps', () => {
    expect(baseStepForPrice(95000)).toBe(1);
    expect(baseStepForPrice(3200)).toBe(0.05);
    expect(autoTpoStep(95000)).toBe(100);
    expect(autoCellStep(0.5, 1, 14)).toBe(50);
    expect(autoCellStep(100, 1, 14)).toBe(1); // never smaller than baseStep
  });

  it('computes median', () => {
    expect(median([])).toBe(0);
    expect(median([10])).toBe(10);
    expect(median([5, 1, 9])).toBe(5);
    expect(median([10, 2, 4, 8])).toBe(6);
  });
});

describe('core/coverage', () => {
  it('tracks completeness, gaps, and downSince', () => {
    const t0 = Date.UTC(2026, 10, 27, 12, 0, 0);
    const t1 = t0 + 60000;
    let cov = createCoverage();
    cov = recordTradeCoverage(cov, t0);
    expect(isCandleComplete(cov, t0, t1)).toBe(true);
    expect(isCandleComplete(cov, t0 - 60000, t0)).toBe(false);

    // Drop at t0 + 20s -> candle [t0, t1) is incomplete
    cov = markDownCoverage(cov, t0 + 20000, t0 + 25000);
    expect(isCandleComplete(cov, t0, t1)).toBe(false);

    // Reconnect at t1 + 10s -> creates gap [t0+20s, t1+10s], overlapping both [t0,t1) and [t1, t1+60s)
    cov = recordTradeCoverage(cov, t1 + 10000);
    expect(isCandleComplete(cov, t0, t1)).toBe(false);
    expect(isCandleComplete(cov, t1, t1 + 60000)).toBe(false);
    expect(isCandleComplete(cov, t1 + 60000, t1 + 120000)).toBe(true);
  });

  it('gates CVD strictly to complete candles', () => {
    const t0 = Date.UTC(2026, 10, 27, 12, 0, 0);
    const store: TradeStore = new Map();
    addTradeToStore(store, { ex: 'okx', t: t0 + 1000, price: 95000, qty: 2, buy: true }, 1);
    addTradeToStore(store, { ex: 'okx', t: t0 + 61000, price: 95005, qty: 1, buy: false }, 1);

    let covOkx = createCoverage();
    covOkx = recordTradeCoverage(covOkx, t0); // covers candle 0 and candle 1

    let covBin = createCoverage();
    covBin = recordTradeCoverage(covBin, t0 + 60000); // covers only candle 1, NOT candle 0

    const candles = buildFootprintCandles({
      store,
      baseStep: 1,
      cellStep: 1,
      timeframeMs: 60000,
      enabledExchanges: ['okx', 'binance'],
      coverages: { okx: covOkx, binance: covBin },
      refCandles: [],
    });

    expect(candles).toHaveLength(2);
    expect(candles[0].coverage).toEqual({
      covered: 1,
      total: 2,
      complete: false,
      missing: ['binance'],
    });
    expect(candles[1].coverage.complete).toBe(true);
    expect(computeVisibleCvd(candles)).toEqual([null, -1]);
  });

  it('summarizes partial coverage cleanly', () => {
    const t0 = 1000000;
    const covA = recordTradeCoverage(createCoverage(), t0);
    const summary = summarizeCandleCoverage({ okx: covA }, ['okx', 'bybit', 'hyper'], t0, t0 + 60000);
    expect(summary.covered).toBe(1);
    expect(summary.total).toBe(3);
    expect(summary.complete).toBe(false);
    expect(summary.missing).toEqual(['bybit', 'hyper']);
  });
});

describe('core/footprint & diagonal imbalances', () => {
  it('computes diagonal buy/sell imbalances with median filter and existing neighbor requirement', () => {
    const rowMap = new Map<number, { sell: number; buy: number }>([
      [100, { sell: 2, buy: 1 }],   // vol 3 (below neighbor of 101)
      [101, { sell: 1, buy: 8 }],   // vol 9 -> buy=8 >= 3*sell[100]=6 -> BUY IMBALANCE
      [102, { sell: 12, buy: 2 }],  // vol 14 -> sell=12 >= 3*buy[103]=9? Let's make 103 buy=3 -> SELL IMBALANCE
      [103, { sell: 2, buy: 3 }],   // vol 5
    ]);
    // sorted vols: [3, 5, 9, 14] -> median = (5+9)/2 = 7
    const rows = applyDiagonalImbalances(rowMap, 10);
    expect(rows[0].buyImbalance).toBe(false); // no neighbor 99
    expect(rows[1].buyImbalance).toBe(true);  // vol 9 >= 7 and 8 >= 3*2
    expect(rows[2].sellImbalance).toBe(true); // vol 14 >= 7 and 12 >= 3*3
    expect(rows[3].sellImbalance).toBe(false); // no neighbor 104
  });

  it('prunes trade store beyond 720 minutes retention', () => {
    const store: TradeStore = new Map();
    const tOld = Date.UTC(2026, 10, 27, 0, 0, 0);
    const tNow = tOld + 725 * 60000;
    addTradeToStore(store, { ex: 'okx', t: tOld, price: 95000, qty: 1, buy: true }, 1, 720, tOld);
    addTradeToStore(store, { ex: 'okx', t: tNow, price: 95100, qty: 1, buy: true }, 1, 720, tNow);
    expect(store.size).toBe(1);
    expect(store.has(tNow)).toBe(true);
  });
});

describe('core/tpo', () => {
  it('maps UTC half-hours to A-Z and a-v', () => {
    expect(getTpoLetter(Date.UTC(2026, 10, 27, 0, 0))).toBe('A');
    expect(getTpoLetter(Date.UTC(2026, 10, 27, 0, 30))).toBe('B');
    expect(getTpoLetter(Date.UTC(2026, 10, 27, 12, 30))).toBe('Z');
    expect(getTpoLetter(Date.UTC(2026, 10, 27, 13, 0))).toBe('a');
    expect(getTpoLetter(Date.UTC(2026, 10, 27, 23, 30))).toBe('v');
  });

  it('computes POC, 70% Value Area, Initial Balance, and Single Prints matching manual calculation', () => {
    const day = Date.UTC(2026, 10, 27, 0, 0);
    const step = 10;
    // Construct 6 half-hour candles (A..F):
    // Rows: 100, 110, 120, 130, 140, 150, 160
    const candles: Candle[] = [
      { t: day + 0 * 1800000, o: 120, h: 140, l: 120, c: 130, v: 10 }, // A: 120, 130, 140 (IB low 120, high 140)
      { t: day + 1 * 1800000, o: 130, h: 150, l: 110, c: 140, v: 10 }, // B: 110..150 (IB low 110, high 150)
      { t: day + 2 * 1800000, o: 130, h: 135, l: 120, c: 130, v: 10 }, // C: 120, 130
      { t: day + 3 * 1800000, o: 130, h: 135, l: 120, c: 125, v: 10 }, // D: 120, 130
      { t: day + 4 * 1800000, o: 130, h: 165, l: 130, c: 160, v: 10 }, // E: 130, 140, 150, 160
      { t: day + 5 * 1800000, o: 100, h: 105, l: 100, c: 100, v: 10 }, // F: 100
    ];
    // Letter counts per row:
    // 160: E (1) -> extreme top
    // 150: B, E (2) -> 2nd from top
    // 140: A, B, E (3)
    // 130: A, B, C, D, E (5) -> POC!
    // 120: A, B, C, D (4)
    // 110: B (1) -> 2nd from bottom (excluded from single prints!)
    // 100: F (1) -> extreme bottom
    // Total TPOs = 1 + 2 + 3 + 5 + 4 + 1 + 1 = 17. 70% of 17 = 11.9
    // VA start: [130] (5) -> compare 140(3) vs 120(4) -> add 120 => 9 -> compare 140(3) vs 110(1) -> add 140 => 12 >= 11.9!
    // So VAL = 120, VAH = 140, POC = 130, IB = [110, 150]
    const profiles = buildDailyTpoProfiles(candles, step);
    expect(profiles).toHaveLength(1);
    const p = profiles[0];
    expect(p.poc).toBe(130);
    expect(p.val).toBe(120);
    expect(p.vah).toBe(140);
    expect(p.ibLow).toBe(110);
    expect(p.ibHigh).toBe(150);
    expect(p.totalTpos).toBe(17);
    // Single prints exclude 2 extreme rows on each side (100,110 and 150,160)
    expect(p.rows.some((r) => r.isSinglePrint)).toBe(false);
  });

  it('merges daily profiles while preserving each day letters and splits them back cleanly', () => {
    const d1 = Date.UTC(2026, 10, 26, 0, 0);
    const d2 = Date.UTC(2026, 10, 27, 0, 0);
    const candles: Candle[] = [
      { t: d1, o: 100, h: 110, l: 100, c: 110, v: 5 },
      { t: d2, o: 100, h: 110, l: 100, c: 110, v: 5 },
    ];
    const merged = buildDailyTpoProfiles(candles, 10, [['2026-11-26', '2026-11-27']]);
    expect(merged).toHaveLength(1);
    expect(merged[0].days).toEqual(['2026-11-26', '2026-11-27']);
    expect(merged[0].rows[0].entries).toHaveLength(2);

    const split = buildDailyTpoProfiles(candles, 10, []);
    expect(split).toHaveLength(2);
  });
});

describe('core/levels', () => {
  it('computes pdHigh, pdLow, dVWAP, pwVWAP, and dPOC', () => {
    // 2026-11-27 is a Friday
    const now = Date.UTC(2026, 10, 27, 10, 0);
    const prevDay = Date.UTC(2026, 10, 26, 12, 0);
    const today = Date.UTC(2026, 10, 27, 8, 0);
    // Previous week Monday = 2026-11-16
    const prevWeek = Date.UTC(2026, 10, 18, 14, 0);

    const levels = computeKeyLevels({
      nowMs: now,
      candles30m: [{ t: prevDay, o: 94000, h: 96000, l: 93000, c: 95000, v: 100 }],
      candles5m: [
        { t: today, o: 95000, h: 95200, l: 95000, c: 95100, v: 50 },
        { t: today + 300000, o: 95100, h: 95100, l: 95000, c: 95050, v: 150 },
      ],
      candles1h: [{ t: prevWeek, o: 91000, h: 92000, l: 90000, c: 91000, v: 200 }],
      step: 50,
    });

    expect(levels.pdHigh).toBe(96000);
    expect(levels.pdLow).toBe(93000);
    expect(levels.pwVwap).toBe(91000);
    expect(levels.dVwap).not.toBeNull();
    expect(levels.dPoc).not.toBeNull();
  });
});

describe('core/book & DOM aggregation', () => {
  it('updates book snapshots/deltas and detects crossing', () => {
    const book = createBookState();
    applyBookSnapshot(book, [[100, 5], [99, 10]], [[101, 4], [102, 8]]);
    expect(getBestBidAsk(book)).toEqual({ bestBid: 100, bestAsk: 101, mid: 100.5, isCrossed: false });

    applyBookDelta(book, [[100, 0]], [[101, 2]]);
    expect(getBestBidAsk(book).bestBid).toBe(99);
    expect(isBookCrossed(book)).toBe(false);
  });

  it('aligns books with instantaneous offset and trades with EMA offset without crossing', () => {
    const okxBook = createBookState();
    applyBookSnapshot(okxBook, [[1000, 2]], [[1002, 2]]); // mid = 1001

    const bybitBook = createBookState();
    applyBookSnapshot(bybitBook, [[1010, 3]], [[1012, 3]]); // mid = 1011 -> instant offset = -10

    const store: TradeStore = new Map();
    const now = Date.UTC(2026, 10, 27, 12, 0);
    addTradeToStore(store, { ex: 'bybit', t: now, price: 1011, qty: 5, buy: true }, 1, 720, now);

    const ema = updateAlignmentEma(0, -10, 0.1);
    expect(ema).toBe(-1);

    const dom = aggregateDom({
      books: { okx: okxBook, bybit: bybitBook },
      enabledExchanges: ['okx', 'bybit'],
      refEx: 'okx',
      step: 1,
      baseStep: 1,
      alignEnabled: true,
      emaOffsets: { bybit: ema },
      store,
      windowStartMs: now - 60000,
      nowMs: now,
      visibleLevelsEachSide: 5,
    });

    expect(dom.bestBid).toBe(1000);
    expect(dom.bestAsk).toBe(1002);
    expect(dom.bestBid! < dom.bestAsk!).toBe(true);
    const bidRow = dom.rows.find((r) => r.price === 1000);
    expect(bidRow?.bid).toBe(5); // 2 + 3 aligned
  });
});

describe('core/chartTypes, liquidation, liquidityMap', () => {
  it('computes Heikin Ashi candles and Session Volume Profile', () => {
    const candles: Candle[] = [
      { t: 1000, o: 100, h: 110, l: 95, c: 105, v: 20 },
      { t: 2000, o: 105, h: 120, l: 102, c: 115, v: 30 },
    ];
    const ha = computeHeikinAshi(candles);
    expect(ha).toHaveLength(2);
    expect(ha[0].o).toBe(102.5);
    expect(ha[0].c).toBe(102.5);
    expect(ha[1].o).toBe(102.5);
    expect(ha[1].c).toBe(110.5);

    const fpCandles = buildFootprintCandles({
      store: new Map(),
      baseStep: 1,
      cellStep: 5,
      timeframeMs: 1000,
      enabledExchanges: [],
      coverages: {},
      refCandles: candles,
    });
    const vp = computeSessionVolumeProfile(fpCandles, 5);
    expect(vp.bins.length).toBeGreaterThan(0);
    expect(vp.poc).not.toBeNull();
  });

  it('estimates liquidation heatmap levels and open totals', () => {
    const candles: Candle[] = [
      { t: 1000, o: 95000, h: 95500, l: 94500, c: 95200, v: 120 },
      { t: 2000, o: 95200, h: 95800, l: 95000, c: 95600, v: 150 },
    ];
    const res = estimateLiquidationHeatmap(candles, 'all');
    expect(res.columns).toHaveLength(2);
    expect(res.openLevels.length).toBeGreaterThan(0);
    expect(res.aboveTotalUsd + res.belowTotalUsd).toBeGreaterThan(0);
  });

  it('maintains bounded ring buffer for live liquidity heatmap', () => {
    let buf = createLiquidityBuffer(2);
    buf = pushLiquiditySlice(buf, { t: 1000, mid: 100, bids: [[99, 5]], asks: [[101, 4]], buyVol: 1, sellVol: 0 }, 500);
    buf = pushLiquiditySlice(buf, { t: 1200, mid: 100, bids: [[99, 6]], asks: [[101, 3]], buyVol: 2, sellVol: 1 }, 500);
    expect(buf.columns).toHaveLength(1); // merged within 500ms
    expect(buf.columns[0].buyVol).toBe(3);

    buf = pushLiquiditySlice(buf, { t: 2000, mid: 101, bids: [[100, 8]], asks: [[102, 4]], buyVol: 0, sellVol: 1 }, 500);
    buf = pushLiquiditySlice(buf, { t: 3000, mid: 102, bids: [[101, 2]], asks: [[103, 5]], buyVol: 1, sellVol: 0 }, 500);
    expect(buf.columns).toHaveLength(2); // capped at maxColumns=2

    const binned = binLiquidityColumn(buf.columns[0], 1);
    expect(binned.get(100)?.bid).toBe(8);
  });
});

describe('core/backtest', () => {
  it('captures worker history, replays with zero look-ahead bias, and serializes cleanly', () => {
    const t0 = Date.UTC(2026, 10, 27, 12, 0, 0);
    const t1 = t0 + 60_000;
    const store: TradeStore = new Map();
    const trades: Trade[] = [
      { ex: 'okx', t: t0 + 5_000, price: 95000, qty: 2, buy: true },
      { ex: 'okx', t: t0 + 25_000, price: 95020, qty: 3, buy: true },
      { ex: 'okx', t: t0 + 50_000, price: 95050, qty: 1, buy: false }, // future relative to cursor at +30s
      { ex: 'okx', t: t1 + 10_000, price: 95100, qty: 4, buy: true },
    ];
    for (const tr of trades) {
      addTradeToStore(store, tr, 1, 720, t1 + 10_000);
    }

    let covOkx = createCoverage();
    covOkx = recordTradeCoverage(covOkx, t0);

    const emptyTfs = { '1m': [] as Candle[], '5m': [] as Candle[], '30m': [] as Candle[], '1h': [] as Candle[] };
    const candlesByEx = {
      okx: {
        '1m': [
          { t: t0, o: 95000, h: 95060, l: 94990, c: 95050, v: 6 },
          { t: t1, o: 95050, h: 95120, l: 95040, c: 95100, v: 4 },
        ],
        '5m': [{ t: t0, o: 95000, h: 95120, l: 94990, c: 95100, v: 10 }],
        '30m': [{ t: Date.UTC(2026, 10, 27, 12, 0), o: 95000, h: 95120, l: 94990, c: 95100, v: 10 }],
        '1h': [{ t: Date.UTC(2026, 10, 27, 12, 0), o: 95000, h: 95120, l: 94990, c: 95100, v: 10 }],
      },
      binance: { ...emptyTfs },
      bybit: { ...emptyTfs },
      hyper: { ...emptyTfs },
    };

    const ds = captureBacktestDataset({
      symbol: 'BTC',
      refEx: 'okx',
      baseStep: 1,
      enabledExchanges: ['okx'],
      coverages: {
        okx: covOkx,
        binance: createCoverage(),
        bybit: createCoverage(),
        hyper: createCoverage(),
      },
      emaOffsets: {},
      store,
      recordedTrades: trades,
      candlesByEx,
      nowMs: t1 + 15_000,
    });

    const healthDummy = {
      okx: { ex: 'okx' as const, status: 'live' as const, enabled: true, delayMs: 5, lastMsgAt: t1, tradeCount: 4, bookReady: true, absent: false, coverage: covOkx },
      binance: { ex: 'binance' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
      bybit: { ex: 'bybit' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
      hyper: { ex: 'hyper' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
    };

    // At t0 + 30s: must NOT leak 95050 or 95100
    const snapMid = buildBacktestSnapshot(ds, t0 + 30_000, {
      refEx: 'okx',
      timeframe: '1m',
      alignEnabled: true,
      domWindow: '5m',
      domStepMultiplier: 5,
      domCenterPrice: null,
      pxPerPriceUnit: 0.8,
      visibleCandleCount: 12,
      tpoMergedGroups: [],
      enabledExchanges: { okx: true, binance: false, bybit: false, hyper: false },
      playing: true,
      speed: 10,
      health: healthDummy,
    });

    expect(snapMid.lastPrice).toBe(95020);
    expect(snapMid.footprint).toHaveLength(1);
    expect(snapMid.footprint[0].h).toBe(95020);
    expect(snapMid.footprint[0].delta).toBe(5);
    expect(snapMid.backtest?.active).toBe(true);

    // At t1 + 15s: both candles visible, total delta = 2+3-1+4 = 8
    const snapEnd = buildBacktestSnapshot(ds, t1 + 15_000, {
      refEx: 'okx',
      timeframe: '1m',
      alignEnabled: true,
      domWindow: '5m',
      domStepMultiplier: 5,
      domCenterPrice: null,
      pxPerPriceUnit: 0.8,
      visibleCandleCount: 12,
      tpoMergedGroups: [],
      enabledExchanges: { okx: true, binance: false, bybit: false, hyper: false },
      playing: false,
      speed: 10,
      health: healthDummy,
    });
    expect(snapEnd.lastPrice).toBe(95100);
    expect(snapEnd.footprint).toHaveLength(2);
    expect(snapEnd.cvd).toEqual([4, 8]);

    // Round-trip serialization
    const restored = deserializeBacktestDataset(serializeBacktestDataset(ds));
    expect(restored.symbol).toBe('BTC');
    expect(restored.recordedTrades).toHaveLength(4);
    expect(restored.store.size).toBe(2);
  });

  it('evaluates practice positions, SL/TP triggers, and performance summary', () => {
    const pos = {
      id: 'p1',
      side: 'long' as const,
      qty: 2,
      entryPrice: 95000,
      entryTime: 1000,
      slPrice: 94500,
      tpPrice: 95800,
    };
    expect(computeUnrealizedPnl(pos, 95400)).toEqual({
      pnlUsd: 800,
      pnlPct: (800 / 190000) * 100,
    });
    expect(checkSlTpTrigger(pos, 95400, 94900, 95900)).toEqual({ reason: 'tp', exitPrice: 95800 });
    expect(checkSlTpTrigger(pos, 94400)).toEqual({ reason: 'sl', exitPrice: 94500 });

    const c1 = closeBacktestPosition(pos, 95800, 2000, 'tp');
    const c2 = closeBacktestPosition({ ...pos, id: 'p2', side: 'short' }, 95200, 3000, 'manual');
    const summary = summarizeBacktestPerformance([c1, c2]);
    expect(summary.winCount).toBe(1);
    expect(summary.lossCount).toBe(1);
    expect(summary.winRate).toBe(50);
    expect(summary.totalPnlUsd).toBe(1200);
  });
});

describe('integration/titanProtocol', () => {
  it('validates allowed origins strictly', () => {
    expect(isOriginAllowed('https://titan.app', ['*'])).toBe(true);
    expect(isOriginAllowed('https://titan.app', ['https://titan.app'])).toBe(true);
    expect(isOriginAllowed('https://evil.app', ['https://titan.app'])).toBe(false);
    expect(isOriginAllowed('null', ['https://titan.app'])).toBe(false);
    expect(isOriginAllowed('', ['https://titan.app'])).toBe(false);
  });

  it('parses valid inbound Titán commands and rejects malformed payloads', () => {
    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:set_context',
        payload: { symbol: 'ETH', timeframe: '5m', activeTab: 'terminal', alignEnabled: false },
      })
    ).toEqual({
      protocol: TITAN_PROTOCOL_ID,
      type: 'titan:set_context',
      payload: { symbol: 'ETH', refEx: undefined, timeframe: '5m', alignEnabled: false, activeTab: 'terminal' },
    });

    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:draw_level',
        payload: { kind: 'hline', price: 96000, label: 'Titán Target' },
      })
    ).toMatchObject({
      protocol: TITAN_PROTOCOL_ID,
      type: 'titan:draw_level',
      payload: { kind: 'hline', price: 96000, label: 'Titán Target' },
    });

    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:create_alert',
        payload: { price: 95500, condition: 'above', note: 'Breakout' },
      })
    ).toMatchObject({
      type: 'titan:create_alert',
      payload: { price: 95500, condition: 'above', note: 'Breakout' },
    });

    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:backtest_control',
        payload: { action: 'play', speed: 30 },
      })
    ).toEqual({
      protocol: TITAN_PROTOCOL_ID,
      type: 'titan:backtest_control',
      payload: { action: 'play', speed: 30 },
    });

    // Reject wrong protocol, unknown action, or non-finite numbers
    expect(parseTitanInboundCommand({ protocol: 'other', type: 'titan:ping' })).toBeNull();
    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:create_alert',
        payload: { price: Number.NaN, condition: 'above' },
      })
    ).toBeNull();
    expect(
      parseTitanInboundCommand({
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:backtest_control',
        payload: { action: 'invalid_action' },
      })
    ).toBeNull();
  });

  it('builds telemetry packet with orderflow walls, levels, and strict cvdLatest gating', () => {
    const t0 = Date.UTC(2026, 10, 27, 12, 0, 0);
    const cov = recordTradeCoverage(createCoverage(), t0);
    const emptyHealth = {
      okx: { ex: 'okx' as const, status: 'live' as const, enabled: true, delayMs: 12, lastMsgAt: t0, tradeCount: 5, bookReady: true, absent: false, coverage: cov },
      binance: { ex: 'binance' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
      bybit: { ex: 'bybit' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
      hyper: { ex: 'hyper' as const, status: 'disabled' as const, enabled: false, delayMs: null, lastMsgAt: null, tradeCount: 0, bookReady: false, absent: true, coverage: createCoverage() },
    };

    const packet = buildTitanTelemetry(
      {
        ts: t0 + 15000,
        symbol: 'BTC',
        refEx: 'okx',
        timeframe: '1m',
        baseStep: 1,
        cellStep: 10,
        tpoStep: 100,
        domStep: 10,
        alignEnabled: true,
        domWindow: '5m',
        lastPrice: 95120,
        health: emptyHealth,
        absentExchanges: ['binance', 'bybit', 'hyper'],
        liquiditySlice: null,
        footprint: [
          {
            t: t0,
            o: 95000,
            h: 95150,
            l: 94980,
            c: 95120,
            v: 40,
            delta: 12,
            pocPrice: 95100,
            coverage: { covered: 1, total: 2, complete: false, missing: ['binance'] },
            rows: [
              { price: 95100, buy: 22, sell: 8, vol: 30, delta: 14, buyImbalance: true, sellImbalance: false },
              { price: 95000, buy: 4, sell: 6, vol: 10, delta: -2, buyImbalance: false, sellImbalance: false },
            ],
          },
        ],
        cvd: [null],
        tpo: [
          {
            id: '2026-11-27',
            label: '2026-11-27',
            days: ['2026-11-27'],
            startTime: t0,
            endTime: t0 + 86400000,
            high: 95400,
            low: 94800,
            open: 95000,
            close: 95120,
            poc: 95100,
            vah: 95300,
            val: 94900,
            ibHigh: 95200,
            ibLow: 94950,
            totalTpos: 20,
            rows: [],
          },
        ],
        levels: { pdHigh: 96000, pdLow: 94000, dVwap: 95050, pwVwap: 93800, dPoc: 95100 },
        dom: {
          bestBid: 95119,
          bestAsk: 95121,
          midRef: 95120,
          step: 10,
          offsets: {},
          rows: [
            { price: 95100, vol: 30, bid: 18, ask: 0, buy: 22, sell: 8, isBestBid: false, isBestAsk: false },
            { price: 95119, vol: 6, bid: 4, ask: 0, buy: 4, sell: 2, isBestBid: true, isBestAsk: false },
            { price: 95121, vol: 5, bid: 0, ask: 6, buy: 2, sell: 3, isBestBid: false, isBestAsk: true },
            { price: 95150, vol: 15, bid: 0, ask: 27, buy: 5, sell: 10, isBestBid: false, isBestAsk: false },
          ],
        },
        historyStats: {
          minutes: 1,
          trades: 2,
          candles1m: 1,
          candles5m: 1,
          earliestMs: t0,
          footprintEarliestMs: t0,
          latestMs: t0 + 15000,
        },
      },
      { orderflow: true, levels: true, alertsAndDrawings: true, backtest: true }
    );

    expect(packet.mode).toBe('live');
    expect(packet.footprint?.pocPrice).toBe(95100);
    expect(packet.footprint?.buyImbalancePrices).toEqual([95100]);
    expect(packet.footprint?.cvdLatest).toBeNull();
    expect(packet.dom?.topBidWall).toEqual({ price: 95100, qty: 18 });
    expect(packet.dom?.topAskWall).toEqual({ price: 95150, qty: 27 });
    expect(packet.levels?.tpoPoc).toBe(95100);
    expect(packet.levels?.pdHigh).toBe(96000);
  });
});



