import { aggregateDom } from './book';
import { computeVisibleCvd, createCoverage } from './coverage';
import { addTradeToStore, buildFootprintCandles } from './footprint';
import { computeKeyLevels } from './levels';
import { autoCellStep, autoTpoStep } from './math';
import { buildDailyTpoProfiles } from './tpo';
import type {
  BacktestSpeed,
  BacktestStatus,
  Coverage,
  DomWindow,
  ExId,
  ExchangeHealth,
  FootprintTimeframe,
  Candle,
  SymbolId,
  Trade,
  TradeStore,
  WorkerHistoryStats,
  WorkerSnapshot,
} from './types';

const ALL_EXCHANGES: ExId[] = ['okx', 'binance', 'bybit', 'hyper'];

export interface BacktestDataset {
  id: string;
  symbol: SymbolId;
  refEx: ExId;
  baseStep: number;
  capturedAt: number;
  startMs: number;
  footprintStartMs: number;
  endMs: number;
  tradeCount: number;
  minuteCount: number;
  candleCount: number;
  enabledExchanges: ExId[];
  coverages: Record<ExId, Coverage>;
  emaOffsets: Partial<Record<ExId, number>>;
  store: TradeStore;
  recordedTrades: Trade[];
  candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>>;
}

export interface BacktestBuildOptions {
  refEx: ExId;
  timeframe: FootprintTimeframe;
  alignEnabled: boolean;
  domWindow: DomWindow;
  domStepMultiplier: number;
  domCenterPrice: number | null;
  pxPerPriceUnit: number;
  visibleCandleCount: number;
  tpoMergedGroups: string[][];
  enabledExchanges: Record<ExId, boolean>;
  playing: boolean;
  speed: BacktestSpeed;
  health: Record<ExId, ExchangeHealth>;
  historyStats?: WorkerHistoryStats;
}

export interface BacktestPosition {
  id: string;
  side: 'long' | 'short';
  qty: number;
  entryPrice: number;
  entryTime: number;
  slPrice: number | null;
  tpPrice: number | null;
}

export interface BacktestClosedTrade {
  id: string;
  side: 'long' | 'short';
  qty: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  pnlUsd: number;
  pnlPct: number;
  reason: 'manual' | 'sl' | 'tp';
}

export function cloneTradeStore(store: TradeStore): TradeStore {
  const out: TradeStore = new Map();
  for (const [minTs, exMap] of store) {
    const nextEx: Partial<Record<ExId, Map<number, [number, number]>>> = {};
    for (const ex of ALL_EXCHANGES) {
      const pMap = exMap[ex];
      if (!pMap) continue;
      const nextP = new Map<number, [number, number]>();
      for (const [idx, cell] of pMap) {
        nextP.set(idx, [cell[0], cell[1]]);
      }
      nextEx[ex] = nextP;
    }
    out.set(minTs, nextEx);
  }
  return out;
}

export function cloneCoverage(cov: Coverage): Coverage {
  return {
    from: cov.from,
    gaps: cov.gaps.map((g) => [g[0], g[1]]),
    downSince: cov.downSince,
  };
}

export function upperBoundTrades(trades: Trade[], maxT: number): number {
  let lo = 0;
  let hi = trades.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (trades[mid].t <= maxT) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function computeHistoryBounds(params: {
  store: TradeStore;
  recordedTrades: Trade[];
  candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>>;
  refEx: ExId;
}): {
  startMs: number;
  footprintStartMs: number;
  endMs: number;
  candleCount1m: number;
  candleCount5m: number;
} {
  const { store, recordedTrades, candlesByEx, refEx } = params;
  let minCandleMs = Infinity;
  let maxCandleMs = -Infinity;

  const ref1m = candlesByEx[refEx]['1m'];
  const ref5m = candlesByEx[refEx]['5m'];
  const fallback1m = ref1m.length > 0 ? ref1m : ALL_EXCHANGES.map((e) => candlesByEx[e]['1m']).find((c) => c.length > 0) ?? [];
  const fallback5m = ref5m.length > 0 ? ref5m : ALL_EXCHANGES.map((e) => candlesByEx[e]['5m']).find((c) => c.length > 0) ?? [];

  for (const c of fallback1m) {
    if (c.t < minCandleMs) minCandleMs = c.t;
    if (c.t + 60_000 > maxCandleMs) maxCandleMs = c.t + 60_000;
  }
  for (const c of fallback5m) {
    if (c.t < minCandleMs) minCandleMs = c.t;
    if (c.t + 300_000 > maxCandleMs) maxCandleMs = c.t + 300_000;
  }

  let minStoreMs = Infinity;
  let maxStoreMs = -Infinity;
  for (const minTs of store.keys()) {
    if (minTs < minStoreMs) minStoreMs = minTs;
    if (minTs + 60_000 > maxStoreMs) maxStoreMs = minTs + 60_000;
  }

  let minTradeMs = Infinity;
  let maxTradeMs = -Infinity;
  if (recordedTrades.length > 0) {
    minTradeMs = recordedTrades[0].t;
    maxTradeMs = recordedTrades[recordedTrades.length - 1].t;
  }

  const now = Date.now();
  const footprintStartMs = Number.isFinite(minStoreMs)
    ? minStoreMs
    : Number.isFinite(minTradeMs)
    ? Math.floor(minTradeMs / 60_000) * 60_000
    : Number.isFinite(minCandleMs)
    ? minCandleMs
    : now;

  const startMs = Math.min(minCandleMs, footprintStartMs);
  const endMs = Math.max(maxCandleMs, maxStoreMs, maxTradeMs);

  return {
    startMs: Number.isFinite(startMs) ? startMs : now,
    footprintStartMs,
    endMs: Number.isFinite(endMs) ? endMs : now,
    candleCount1m: fallback1m.length,
    candleCount5m: fallback5m.length,
  };
}

export function captureBacktestDataset(params: {
  symbol: SymbolId;
  refEx: ExId;
  baseStep: number;
  enabledExchanges: ExId[];
  coverages: Record<ExId, Coverage>;
  emaOffsets: Partial<Record<ExId, number>>;
  store: TradeStore;
  recordedTrades: Trade[];
  candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>>;
  nowMs?: number;
}): BacktestDataset {
  const now = params.nowMs ?? Date.now();
  const sortedTrades = [...params.recordedTrades].sort((a, b) => a.t - b.t);
  const clonedCandles: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>> = {
    okx: {
      '1m': params.candlesByEx.okx['1m'].map((c) => ({ ...c })),
      '5m': params.candlesByEx.okx['5m'].map((c) => ({ ...c })),
      '30m': params.candlesByEx.okx['30m'].map((c) => ({ ...c })),
      '1h': params.candlesByEx.okx['1h'].map((c) => ({ ...c })),
    },
    binance: {
      '1m': params.candlesByEx.binance['1m'].map((c) => ({ ...c })),
      '5m': params.candlesByEx.binance['5m'].map((c) => ({ ...c })),
      '30m': params.candlesByEx.binance['30m'].map((c) => ({ ...c })),
      '1h': params.candlesByEx.binance['1h'].map((c) => ({ ...c })),
    },
    bybit: {
      '1m': params.candlesByEx.bybit['1m'].map((c) => ({ ...c })),
      '5m': params.candlesByEx.bybit['5m'].map((c) => ({ ...c })),
      '30m': params.candlesByEx.bybit['30m'].map((c) => ({ ...c })),
      '1h': params.candlesByEx.bybit['1h'].map((c) => ({ ...c })),
    },
    hyper: {
      '1m': params.candlesByEx.hyper['1m'].map((c) => ({ ...c })),
      '5m': params.candlesByEx.hyper['5m'].map((c) => ({ ...c })),
      '30m': params.candlesByEx.hyper['30m'].map((c) => ({ ...c })),
      '1h': params.candlesByEx.hyper['1h'].map((c) => ({ ...c })),
    },
  };

  const bounds = computeHistoryBounds({
    store: params.store,
    recordedTrades: sortedTrades,
    candlesByEx: clonedCandles,
    refEx: params.refEx,
  });

  const coverages: Record<ExId, Coverage> = {
    okx: cloneCoverage(params.coverages.okx),
    binance: cloneCoverage(params.coverages.binance),
    bybit: cloneCoverage(params.coverages.bybit),
    hyper: cloneCoverage(params.coverages.hyper),
  };

  return {
    id: `bt-${params.symbol}-${now}`,
    symbol: params.symbol,
    refEx: params.refEx,
    baseStep: params.baseStep,
    capturedAt: now,
    startMs: bounds.startMs,
    footprintStartMs: bounds.footprintStartMs,
    endMs: Math.max(bounds.startMs, bounds.endMs),
    tradeCount: sortedTrades.length,
    minuteCount: params.store.size,
    candleCount: Math.max(bounds.candleCount1m, bounds.candleCount5m),
    enabledExchanges: [...params.enabledExchanges],
    coverages,
    emaOffsets: { ...params.emaOffsets },
    store: cloneTradeStore(params.store),
    recordedTrades: sortedTrades,
    candlesByEx: clonedCandles,
  };
}

export function sliceCoverageUpTo(cov: Coverage | undefined, cursorMs: number): Coverage {
  if (!cov || cov.from === undefined || cov.from > cursorMs) {
    return createCoverage();
  }
  const gaps: [number, number][] = [];
  for (const [gs, ge] of cov.gaps) {
    if (gs <= cursorMs) {
      gaps.push([gs, Math.min(ge, cursorMs)]);
    }
  }
  return {
    from: cov.from,
    gaps,
    downSince: cov.downSince !== undefined && cov.downSince <= cursorMs ? cov.downSince : undefined,
  };
}

export function buildReplayTradeStore(
  dataset: BacktestDataset,
  cursorMs: number
): { store: TradeStore; tradesEndIdx: number; lastTradePrice: number | null } {
  const replayStore: TradeStore = new Map();
  const endIdx = upperBoundTrades(dataset.recordedTrades, cursorMs);
  const firstRecMin =
    dataset.recordedTrades.length > 0
      ? Math.floor(dataset.recordedTrades[0].t / 60_000) * 60_000
      : Infinity;
  const cursorMin = Math.floor(cursorMs / 60_000) * 60_000;

  for (const [minTs, exMap] of dataset.store) {
    if (minTs < firstRecMin && minTs <= cursorMin) {
      const nextEx: Partial<Record<ExId, Map<number, [number, number]>>> = {};
      for (const ex of ALL_EXCHANGES) {
        const pMap = exMap[ex];
        if (!pMap) continue;
        const nextP = new Map<number, [number, number]>();
        for (const [idx, cell] of pMap) {
          nextP.set(idx, [cell[0], cell[1]]);
        }
        nextEx[ex] = nextP;
      }
      replayStore.set(minTs, nextEx);
    }
  }

  const retentionMin = Math.max(
    1440,
    Math.ceil(Math.max(0, cursorMs - dataset.startMs) / 60_000) + 60
  );

  let lastTradePrice: number | null = null;
  let lastRefPrice: number | null = null;
  for (let i = 0; i < endIdx; i++) {
    const tr = dataset.recordedTrades[i];
    addTradeToStore(replayStore, tr, dataset.baseStep, retentionMin, cursorMs);
    lastTradePrice = tr.price;
    if (tr.ex === dataset.refEx) lastRefPrice = tr.price;
  }

  return {
    store: replayStore,
    tradesEndIdx: endIdx,
    lastTradePrice: lastRefPrice ?? lastTradePrice,
  };
}

/**
 * Slices a candle series up to cursorMs with zero look-ahead bias:
 * - Future candles (c.t > cursorMs) are omitted.
 * - Closed candles (c.t + tfMs <= cursorMs) keep their full OHLCV.
 * - The active forming candle derives OHLCV strictly from closed 1m sub-candles
 *   and recordedTrades with t <= cursorMs inside [c.t, cursorMs].
 */
export function sliceCandleSeriesUpTo(
  candles: Candle[],
  tfMs: number,
  cursorMs: number,
  sub1mCandles: Candle[],
  trades: Trade[],
  tradesEndIdx: number,
  refEx: ExId
): Candle[] {
  const out: Candle[] = [];
  for (const c of candles) {
    if (c.t > cursorMs) break;
    if (c.t + tfMs <= cursorMs) {
      out.push({ ...c });
      continue;
    }

    // Active forming candle [c.t, cursorMs]
    let o: number | null = null;
    let h = -Infinity;
    let l = Infinity;
    let close: number | null = null;
    let v = 0;
    let coveredUpTo = c.t;

    for (const m of sub1mCandles) {
      if (m.t >= c.t && m.t + 60_000 <= cursorMs) {
        if (o === null) o = m.o;
        if (m.h > h) h = m.h;
        if (m.l < l) l = m.l;
        close = m.c;
        v += m.v;
        if (m.t + 60_000 > coveredUpTo) coveredUpTo = m.t + 60_000;
      }
    }

    const tradeStart = upperBoundTrades(trades.slice(0, tradesEndIdx), coveredUpTo - 1);
    let anyRefTrade = false;
    for (let i = tradeStart; i < tradesEndIdx; i++) {
      if (trades[i].ex === refEx) {
        anyRefTrade = true;
        break;
      }
    }
    for (let i = tradeStart; i < tradesEndIdx; i++) {
      const tr = trades[i];
      if (anyRefTrade && tr.ex !== refEx) continue;
      if (o === null) o = tr.price;
      if (tr.price > h) h = tr.price;
      if (tr.price < l) l = tr.price;
      close = tr.price;
      v += tr.qty;
    }

    const openFinal = o ?? c.o;
    const closeFinal = close ?? openFinal;
    const highFinal = Number.isFinite(h) ? Math.max(openFinal, h) : openFinal;
    const lowFinal = Number.isFinite(l) ? Math.min(openFinal, l) : openFinal;

    out.push({
      t: c.t,
      o: openFinal,
      h: highFinal,
      l: lowFinal,
      c: closeFinal,
      v,
    });
  }
  return out;
}

function timeframeToMs(tf: FootprintTimeframe): number {
  switch (tf) {
    case '1m':
      return 60_000;
    case '5m':
      return 300_000;
    case '15m':
      return 900_000;
  }
}

function domWindowToMs(w: DomWindow): number {
  switch (w) {
    case '1m':
      return 60_000;
    case '5m':
      return 300_000;
    case '15m':
      return 900_000;
    case 'all':
      return 720 * 60_000;
  }
}

function pickDatasetCandles(
  candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>>,
  refEx: ExId,
  enabledList: ExId[],
  tf: '1m' | '5m' | '30m' | '1h'
): Candle[] {
  if (candlesByEx[refEx][tf].length > 0) return candlesByEx[refEx][tf];
  for (const ex of enabledList) {
    if (candlesByEx[ex][tf].length > 0) return candlesByEx[ex][tf];
  }
  for (const ex of ALL_EXCHANGES) {
    if (candlesByEx[ex][tf].length > 0) return candlesByEx[ex][tf];
  }
  return [];
}

export function buildBacktestSnapshot(
  dataset: BacktestDataset,
  rawCursorMs: number,
  options: BacktestBuildOptions
): WorkerSnapshot {
  const cursorMs = Math.max(dataset.startMs, Math.min(dataset.endMs, rawCursorMs));
  const enabledList = ALL_EXCHANGES.filter((ex) => options.enabledExchanges[ex]);
  const { store, tradesEndIdx, lastTradePrice } = buildReplayTradeStore(dataset, cursorMs);

  const raw1m = pickDatasetCandles(dataset.candlesByEx, options.refEx, enabledList, '1m');
  const raw5m = pickDatasetCandles(dataset.candlesByEx, options.refEx, enabledList, '5m');
  const raw30m = pickDatasetCandles(dataset.candlesByEx, options.refEx, enabledList, '30m');
  const raw1h = pickDatasetCandles(dataset.candlesByEx, options.refEx, enabledList, '1h');

  const candles1m = sliceCandleSeriesUpTo(
    raw1m,
    60_000,
    cursorMs,
    raw1m,
    dataset.recordedTrades,
    tradesEndIdx,
    options.refEx
  );
  const candles5m = sliceCandleSeriesUpTo(
    raw5m,
    300_000,
    cursorMs,
    raw1m,
    dataset.recordedTrades,
    tradesEndIdx,
    options.refEx
  );
  const candles30m = sliceCandleSeriesUpTo(
    raw30m,
    1800_000,
    cursorMs,
    raw1m,
    dataset.recordedTrades,
    tradesEndIdx,
    options.refEx
  );
  const candles1h = sliceCandleSeriesUpTo(
    raw1h,
    3600_000,
    cursorMs,
    raw1m,
    dataset.recordedTrades,
    tradesEndIdx,
    options.refEx
  );

  const slicedCoverages: Record<ExId, Coverage> = {
    okx: sliceCoverageUpTo(dataset.coverages.okx, cursorMs),
    binance: sliceCoverageUpTo(dataset.coverages.binance, cursorMs),
    bybit: sliceCoverageUpTo(dataset.coverages.bybit, cursorMs),
    hyper: sliceCoverageUpTo(dataset.coverages.hyper, cursorMs),
  };

  const refCandlesForFp = options.timeframe === '1m' ? candles1m : candles5m;
  const latestCandlePrice =
    refCandlesForFp.length > 0
      ? refCandlesForFp[refCandlesForFp.length - 1].c
      : candles1m.length > 0
      ? candles1m[candles1m.length - 1].c
      : null;
  const lastPrice = lastTradePrice ?? latestCandlePrice;

  const refPrice = lastPrice ?? (dataset.symbol === 'BTC' ? 95000 : dataset.symbol === 'ETH' ? 3200 : 200);
  const cellStep = autoCellStep(options.pxPerPriceUnit, dataset.baseStep, 14);
  const tpoStep = autoTpoStep(refPrice);
  const domStep = Number((dataset.baseStep * Math.max(1, options.domStepMultiplier)).toPrecision(10));

  const allFootprint = buildFootprintCandles({
    store,
    baseStep: dataset.baseStep,
    cellStep,
    timeframeMs: timeframeToMs(options.timeframe),
    enabledExchanges: enabledList,
    coverages: slicedCoverages,
    refCandles: refCandlesForFp,
    alignEnabled: options.alignEnabled,
    emaOffsets: dataset.emaOffsets,
    refEx: options.refEx,
  });

  const visibleFootprint = allFootprint.slice(-Math.max(4, options.visibleCandleCount));
  const cvd = computeVisibleCvd(visibleFootprint);
  const tpo = buildDailyTpoProfiles(candles30m, tpoStep, options.tpoMergedGroups);
  const levels = computeKeyLevels({
    nowMs: cursorMs,
    candles30m,
    candles5m,
    candles1h,
    step: tpoStep,
  });

  const dom = aggregateDom({
    books: {},
    enabledExchanges: enabledList,
    refEx: options.refEx,
    step: domStep,
    baseStep: dataset.baseStep,
    alignEnabled: options.alignEnabled,
    emaOffsets: dataset.emaOffsets,
    store,
    windowStartMs: cursorMs - domWindowToMs(options.domWindow),
    nowMs: cursorMs,
    visibleLevelsEachSide: 45,
    centerPrice: options.domCenterPrice ?? lastPrice,
  });

  const backtest: BacktestStatus = {
    active: true,
    loaded: true,
    playing: options.playing,
    speed: options.speed,
    symbol: dataset.symbol,
    startMs: dataset.startMs,
    footprintStartMs: dataset.footprintStartMs,
    endMs: dataset.endMs,
    cursorMs,
    tradeCount: dataset.tradeCount,
    minuteCount: dataset.minuteCount,
    candleCount: dataset.candleCount,
    capturedAt: dataset.capturedAt,
  };

  return {
    symbol: dataset.symbol,
    refEx: options.refEx,
    timeframe: options.timeframe,
    baseStep: dataset.baseStep,
    cellStep,
    tpoStep,
    domStep,
    alignEnabled: options.alignEnabled,
    domWindow: options.domWindow,
    lastPrice,
    footprint: visibleFootprint,
    cvd,
    tpo,
    levels,
    dom,
    liquiditySlice: null,
    health: options.health,
    absentExchanges: enabledList.filter((ex) => slicedCoverages[ex].from === undefined),
    ts: cursorMs,
    historyStats: options.historyStats,
    backtest,
  };
}

export interface SerializedBacktestDataset {
  version: 1;
  id: string;
  symbol: SymbolId;
  refEx: ExId;
  baseStep: number;
  capturedAt: number;
  startMs: number;
  footprintStartMs: number;
  endMs: number;
  enabledExchanges: ExId[];
  coverages: Record<ExId, Coverage>;
  emaOffsets: Partial<Record<ExId, number>>;
  storeEntries: [number, Partial<Record<ExId, [number, [number, number]][]>>][];
  recordedTrades: Trade[];
  candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>>;
}

export function serializeBacktestDataset(dataset: BacktestDataset): string {
  const storeEntries: SerializedBacktestDataset['storeEntries'] = [];
  for (const [minTs, exMap] of dataset.store) {
    const serEx: Partial<Record<ExId, [number, [number, number]][]>> = {};
    for (const ex of ALL_EXCHANGES) {
      const pMap = exMap[ex];
      if (!pMap) continue;
      serEx[ex] = Array.from(pMap.entries());
    }
    storeEntries.push([minTs, serEx]);
  }

  const payload: SerializedBacktestDataset = {
    version: 1,
    id: dataset.id,
    symbol: dataset.symbol,
    refEx: dataset.refEx,
    baseStep: dataset.baseStep,
    capturedAt: dataset.capturedAt,
    startMs: dataset.startMs,
    footprintStartMs: dataset.footprintStartMs,
    endMs: dataset.endMs,
    enabledExchanges: dataset.enabledExchanges,
    coverages: dataset.coverages,
    emaOffsets: dataset.emaOffsets,
    storeEntries,
    recordedTrades: dataset.recordedTrades,
    candlesByEx: dataset.candlesByEx,
  };
  return JSON.stringify(payload);
}

export function deserializeBacktestDataset(jsonStr: string): BacktestDataset {
  const parsed = JSON.parse(jsonStr) as SerializedBacktestDataset;
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.storeEntries) || !parsed.candlesByEx) {
    throw new Error('Formato de sesión de backtesting inválido.');
  }
  const store: TradeStore = new Map();
  for (const [minTs, serEx] of parsed.storeEntries) {
    const exMap: Partial<Record<ExId, Map<number, [number, number]>>> = {};
    for (const ex of ALL_EXCHANGES) {
      const arr = serEx[ex];
      if (Array.isArray(arr)) {
        exMap[ex] = new Map(arr);
      }
    }
    store.set(minTs, exMap);
  }

  const recordedTrades = Array.isArray(parsed.recordedTrades)
    ? [...parsed.recordedTrades].sort((a, b) => a.t - b.t)
    : [];

  const bounds = computeHistoryBounds({
    store,
    recordedTrades,
    candlesByEx: parsed.candlesByEx,
    refEx: parsed.refEx,
  });

  return {
    id: parsed.id || `bt-import-${Date.now()}`,
    symbol: parsed.symbol,
    refEx: parsed.refEx,
    baseStep: parsed.baseStep,
    capturedAt: parsed.capturedAt || Date.now(),
    startMs: parsed.startMs ?? bounds.startMs,
    footprintStartMs: parsed.footprintStartMs ?? bounds.footprintStartMs,
    endMs: parsed.endMs ?? bounds.endMs,
    tradeCount: recordedTrades.length,
    minuteCount: store.size,
    candleCount: Math.max(bounds.candleCount1m, bounds.candleCount5m),
    enabledExchanges: parsed.enabledExchanges ?? [...ALL_EXCHANGES],
    coverages: parsed.coverages,
    emaOffsets: parsed.emaOffsets ?? {},
    store,
    recordedTrades,
    candlesByEx: parsed.candlesByEx,
  };
}

export function computeUnrealizedPnl(
  pos: BacktestPosition,
  currentPrice: number
): { pnlUsd: number; pnlPct: number } {
  const diff = pos.side === 'long' ? currentPrice - pos.entryPrice : pos.entryPrice - currentPrice;
  const pnlUsd = diff * pos.qty;
  const notional = pos.entryPrice * pos.qty;
  const pnlPct = notional > 0 ? (pnlUsd / notional) * 100 : 0;
  return { pnlUsd, pnlPct };
}

export function checkSlTpTrigger(
  pos: BacktestPosition,
  currentPrice: number,
  candleLow?: number,
  candleHigh?: number
): { reason: 'sl' | 'tp'; exitPrice: number } | null {
  const lo = candleLow !== undefined ? Math.min(candleLow, currentPrice) : currentPrice;
  const hi = candleHigh !== undefined ? Math.max(candleHigh, currentPrice) : currentPrice;

  if (pos.side === 'long') {
    if (pos.slPrice !== null && lo <= pos.slPrice) {
      return { reason: 'sl', exitPrice: pos.slPrice };
    }
    if (pos.tpPrice !== null && hi >= pos.tpPrice) {
      return { reason: 'tp', exitPrice: pos.tpPrice };
    }
  } else {
    if (pos.slPrice !== null && hi >= pos.slPrice) {
      return { reason: 'sl', exitPrice: pos.slPrice };
    }
    if (pos.tpPrice !== null && lo <= pos.tpPrice) {
      return { reason: 'tp', exitPrice: pos.tpPrice };
    }
  }
  return null;
}

export function closeBacktestPosition(
  pos: BacktestPosition,
  exitPrice: number,
  exitTime: number,
  reason: 'manual' | 'sl' | 'tp'
): BacktestClosedTrade {
  const { pnlUsd, pnlPct } = computeUnrealizedPnl(pos, exitPrice);
  return {
    id: pos.id,
    side: pos.side,
    qty: pos.qty,
    entryPrice: pos.entryPrice,
    exitPrice,
    entryTime: pos.entryTime,
    exitTime,
    pnlUsd,
    pnlPct,
    reason,
  };
}

export function summarizeBacktestPerformance(trades: BacktestClosedTrade[]): {
  totalPnlUsd: number;
  winCount: number;
  lossCount: number;
  winRate: number;
} {
  let totalPnlUsd = 0;
  let winCount = 0;
  let lossCount = 0;
  for (const t of trades) {
    totalPnlUsd += t.pnlUsd;
    if (t.pnlUsd > 0) winCount++;
    else if (t.pnlUsd < 0) lossCount++;
  }
  const total = trades.length;
  const winRate = total > 0 ? (winCount / total) * 100 : 0;
  return { totalPnlUsd, winCount, lossCount, winRate };
}
