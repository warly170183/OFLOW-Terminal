import { floorPriceToIdx, idxToPrice } from './math';
import type { LiquidityHeatColumn } from './types';

export interface LiquidityHeatBin {
  price: number;
  qty: number;
  isBid: boolean;
}

export interface LiquidityHistoryBuffer {
  startedAt: number | null;
  columns: LiquidityHeatColumn[];
  maxColumns: number;
}

export function createLiquidityBuffer(maxColumns = 240): LiquidityHistoryBuffer {
  return {
    startedAt: null,
    columns: [],
    maxColumns,
  };
}

export function pushLiquiditySlice(
  buf: LiquidityHistoryBuffer,
  slice: LiquidityHeatColumn,
  minIntervalMs = 500
): LiquidityHistoryBuffer {
  if (buf.startedAt === null) {
    buf.startedAt = slice.t;
  }
  const last = buf.columns[buf.columns.length - 1];
  if (last && slice.t - last.t < minIntervalMs) {
    // Accumulate trades in the active column and replace book snapshot
    last.mid = slice.mid;
    last.bids = slice.bids;
    last.asks = slice.asks;
    last.buyVol += slice.buyVol;
    last.sellVol += slice.sellVol;
    return buf;
  }

  buf.columns.push(slice);
  if (buf.columns.length > buf.maxColumns) {
    buf.columns.shift();
  }
  return buf;
}

export function binLiquidityColumn(
  col: LiquidityHeatColumn,
  step: number
): Map<number, { bid: number; ask: number }> {
  const out = new Map<number, { bid: number; ask: number }>();
  for (const [p, q] of col.bids) {
    const idx = floorPriceToIdx(p, step);
    const cur = out.get(idx);
    if (!cur) out.set(idx, { bid: q, ask: 0 });
    else cur.bid += q;
  }
  for (const [p, q] of col.asks) {
    const idx = floorPriceToIdx(p, step);
    const cur = out.get(idx);
    if (!cur) out.set(idx, { bid: 0, ask: q });
    else cur.ask += q;
  }
  return out;
}

export function computeLiquidityRange(
  columns: LiquidityHeatColumn[],
  step: number
): { minPrice: number; maxPrice: number; maxQty: number } {
  let minP = Infinity;
  let maxP = -Infinity;
  let maxQty = 0;

  for (const col of columns) {
    const binned = binLiquidityColumn(col, step);
    for (const [idx, v] of binned) {
      const p = idxToPrice(idx, step);
      if (p < minP) minP = p;
      if (p > maxP) maxP = p;
      const total = v.bid + v.ask;
      if (total > maxQty) maxQty = total;
    }
  }

  return {
    minPrice: minP === Infinity ? 0 : minP,
    maxPrice: maxP === -Infinity ? 0 : maxP,
    maxQty,
  };
}
