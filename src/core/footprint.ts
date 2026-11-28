import { summarizeCandleCoverage } from './coverage';
import { idxToPrice, median, priceToIdx } from './math';
import type {
  Candle,
  Coverage,
  ExId,
  FootprintCandle,
  FootprintRow,
  Trade,
  TradeStore,
} from './types';

export const RETENTION_MINUTES = 720;

export function addTradeToStore(
  store: TradeStore,
  trade: Trade,
  baseStep: number,
  retentionMinutes = RETENTION_MINUTES,
  nowMs = trade.t
): void {
  const minuteTs = Math.floor(trade.t / 60000) * 60000;
  let exMap = store.get(minuteTs);
  if (!exMap) {
    exMap = {};
    store.set(minuteTs, exMap);
  }
  let priceMap = exMap[trade.ex];
  if (!priceMap) {
    priceMap = new Map();
    exMap[trade.ex] = priceMap;
  }
  const idx = priceToIdx(trade.price, baseStep);
  const cell = priceMap.get(idx);
  if (!cell) {
    priceMap.set(idx, trade.buy ? [0, trade.qty] : [trade.qty, 0]);
  } else {
    if (trade.buy) cell[1] += trade.qty;
    else cell[0] += trade.qty;
  }

  const cutoff = Math.floor(nowMs / 60000) * 60000 - retentionMinutes * 60000;
  for (const k of store.keys()) {
    if (k < cutoff) store.delete(k);
  }
}

export function pruneTradeStore(
  store: TradeStore,
  nowMs: number,
  retentionMinutes = RETENTION_MINUTES
): void {
  const cutoff = Math.floor(nowMs / 60000) * 60000 - retentionMinutes * 60000;
  for (const k of store.keys()) {
    if (k < cutoff) store.delete(k);
  }
}

export interface BuildFootprintParams {
  store: TradeStore;
  baseStep: number;
  cellStep: number;
  timeframeMs: number;
  enabledExchanges: ExId[];
  coverages: Partial<Record<ExId, Coverage>>;
  refCandles: Candle[];
  alignEnabled?: boolean;
  emaOffsets?: Partial<Record<ExId, number>>;
  refEx?: ExId;
}

/**
 * Computes diagonal imbalances on a candle's sorted rows (§6.2):
 * - Buy imbalance at row r if buy[r] >= 3 * sell[r-1] and neighbor r-1 exists
 * - Sell imbalance at row r if sell[r] >= 3 * buy[r+1] and neighbor r+1 exists
 * - Minimum volume threshold: median of non-empty cell volumes in the candle
 */
export function applyDiagonalImbalances(rowMap: Map<number, { sell: number; buy: number }>, cellStep: number): FootprintRow[] {
  const indices = Array.from(rowMap.keys()).sort((a, b) => a - b);
  const vols: number[] = [];
  for (const idx of indices) {
    const cell = rowMap.get(idx)!;
    const v = cell.sell + cell.buy;
    if (v > 0) vols.push(v);
  }
  const minVol = median(vols);

  return indices.map((idx) => {
    const cell = rowMap.get(idx)!;
    const vol = cell.sell + cell.buy;
    const delta = cell.buy - cell.sell;
    const below = rowMap.get(idx - 1);
    const above = rowMap.get(idx + 1);

    const buyImbalance =
      below !== undefined &&
      vol >= minVol &&
      cell.buy > 0 &&
      cell.buy >= 3 * below.sell;

    const sellImbalance =
      above !== undefined &&
      vol >= minVol &&
      cell.sell > 0 &&
      cell.sell >= 3 * above.buy;

    return {
      price: idxToPrice(idx, cellStep),
      sell: cell.sell,
      buy: cell.buy,
      vol,
      delta,
      buyImbalance,
      sellImbalance,
    };
  });
}

export function buildFootprintCandles(params: BuildFootprintParams): FootprintCandle[] {
  const {
    store,
    baseStep,
    cellStep,
    timeframeMs,
    enabledExchanges,
    coverages,
    refCandles,
    alignEnabled = false,
    emaOffsets = {},
    refEx,
  } = params;

  // Group trades by candle open time
  const candleTradeRows = new Map<number, Map<number, { sell: number; buy: number }>>();
  const candleTimes = new Set<number>();

  for (const c of refCandles) {
    const bucket = Math.floor(c.t / timeframeMs) * timeframeMs;
    candleTimes.add(bucket);
  }

  for (const [minuteTs, exMap] of store) {
    const bucket = Math.floor(minuteTs / timeframeMs) * timeframeMs;
    candleTimes.add(bucket);

    let rowMap = candleTradeRows.get(bucket);
    if (!rowMap) {
      rowMap = new Map();
      candleTradeRows.set(bucket, rowMap);
    }

    for (const ex of enabledExchanges) {
      const priceMap = exMap[ex];
      if (!priceMap) continue;
      const offset = alignEnabled && ex !== refEx ? (emaOffsets[ex] ?? 0) : 0;

      for (const [baseIdx, [sell, buy]] of priceMap) {
        if (sell === 0 && buy === 0) continue;
        const price = idxToPrice(baseIdx, baseStep) + offset;
        const cellIdx = priceToIdx(price, cellStep);
        const existing = rowMap.get(cellIdx);
        if (!existing) {
          rowMap.set(cellIdx, { sell, buy });
        } else {
          existing.sell += sell;
          existing.buy += buy;
        }
      }
    }
  }

  // Merge refCandles into timeframe buckets (e.g., if refCandles are 1m and timeframe is 5m/15m)
  const refBucketMap = new Map<number, Candle>();
  for (const rc of refCandles) {
    const bucket = Math.floor(rc.t / timeframeMs) * timeframeMs;
    const prev = refBucketMap.get(bucket);
    if (!prev) {
      refBucketMap.set(bucket, { t: bucket, o: rc.o, h: rc.h, l: rc.l, c: rc.c, v: rc.v });
    } else {
      prev.h = Math.max(prev.h, rc.h);
      prev.l = Math.min(prev.l, rc.l);
      prev.c = rc.c;
      prev.v += rc.v;
    }
  }

  const sortedTimes = Array.from(candleTimes).sort((a, b) => a - b);
  const result: FootprintCandle[] = [];

  for (const t of sortedTimes) {
    const refC = refBucketMap.get(t);
    const rowMap = candleTradeRows.get(t) ?? new Map<number, { sell: number; buy: number }>();
    const rows = applyDiagonalImbalances(rowMap, cellStep);

    let tradeVol = 0;
    let delta = 0;
    let pocPrice: number | null = null;
    let maxRowVol = -1;
    let rowLow = Infinity;
    let rowHigh = -Infinity;

    for (const r of rows) {
      tradeVol += r.vol;
      delta += r.delta;
      if (r.vol > maxRowVol) {
        maxRowVol = r.vol;
        pocPrice = r.price;
      }
      if (r.price < rowLow) rowLow = r.price;
      if (r.price > rowHigh) rowHigh = r.price;
    }

    const coverage = summarizeCandleCoverage(coverages, enabledExchanges, t, t + timeframeMs);

    // If we have neither ref candle nor any trade rows, skip
    if (!refC && rows.length === 0) continue;

    const o = refC ? refC.o : (rows[0]?.price ?? 0);
    const c = refC ? refC.c : (rows[rows.length - 1]?.price ?? o);
    const h = refC ? Math.max(refC.h, rowHigh === -Infinity ? refC.h : rowHigh) : rowHigh;
    const l = refC ? Math.min(refC.l, rowLow === Infinity ? refC.l : rowLow) : rowLow;
    const v = tradeVol > 0 ? tradeVol : (refC?.v ?? 0);

    result.push({
      t,
      o,
      h,
      l,
      c,
      v,
      delta,
      pocPrice,
      rows,
      coverage,
    });
  }

  return result;
}
