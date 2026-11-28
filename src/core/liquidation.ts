import { ceilStep125, floorPriceToIdx, idxToPrice } from './math';
import type { Candle } from './types';

export type LeverageTier = 'all' | 'tier1' | 'tier2' | 'tier3';

export interface LiquidationBand {
  price: number;
  longLiqUsd: number;
  shortLiqUsd: number;
  totalUsd: number;
}

export interface LiquidationColumn {
  t: number;
  c: number;
  bands: Map<number, number>; // priceIdx -> estimated USD liquidation cluster
  longDeltaUsd: number;
  shortDeltaUsd: number;
}

export interface LiquidationResult {
  step: number;
  minPrice: number;
  maxPrice: number;
  maxIntensity: number;
  columns: LiquidationColumn[];
  openLevels: LiquidationBand[];
  aboveTotalUsd: number;
  belowTotalUsd: number;
}

const TIER_LEVERAGES: Record<LeverageTier, number[]> = {
  all: [5, 10, 25, 50, 100],
  tier1: [100, 50],
  tier2: [25, 10],
  tier3: [10, 5],
};

/**
 * Estimates liquidation clusters from public OHLCV candles and assumed leverage tiers (§10).
 * Explicitly an estimate, NOT exchange liquidation data.
 */
export function estimateLiquidationHeatmap(
  candles: Candle[],
  tier: LeverageTier = 'all',
  decayPerBar = 0.96
): LiquidationResult {
  if (candles.length === 0) {
    return {
      step: 10,
      minPrice: 0,
      maxPrice: 0,
      maxIntensity: 0,
      columns: [],
      openLevels: [],
      aboveTotalUsd: 0,
      belowTotalUsd: 0,
    };
  }

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.l < minP) minP = c.l;
    if (c.h > maxP) maxP = c.h;
  }

  const lastClose = candles[candles.length - 1].c;
  const leverageList = TIER_LEVERAGES[tier];
  const maxLev = Math.max(...leverageList);
  const paddingPct = Math.min(0.28, Math.max(0.03, 1.15 / Math.min(...leverageList)));
  const minPrice = minP * (1 - paddingPct * 0.45);
  const maxPrice = maxP * (1 + paddingPct * 0.45);
  const step = ceilStep125((maxPrice - minPrice) / 72);

  // Rolling pool of estimated resting liquidation levels
  const longPool = new Map<number, number>(); // below price
  const shortPool = new Map<number, number>(); // above price

  const columns: LiquidationColumn[] = [];
  let maxIntensity = 0;

  for (const c of candles) {
    // 1) Decay & sweep levels crossed by [c.l, c.h]
    let longSwept = 0;
    let shortSwept = 0;

    for (const [idx, val] of longPool) {
      const p = idxToPrice(idx, step);
      if (p >= c.l) {
        longSwept += val;
        longPool.delete(idx);
      } else {
        const next = val * decayPerBar;
        if (next < 100) longPool.delete(idx);
        else longPool.set(idx, next);
      }
    }

    for (const [idx, val] of shortPool) {
      const p = idxToPrice(idx, step);
      if (p <= c.h) {
        shortSwept += val;
        shortPool.delete(idx);
      } else {
        const next = val * decayPerBar;
        if (next < 100) shortPool.delete(idx);
        else shortPool.set(idx, next);
      }
    }

    // 2) Add estimated new open positions across leverage tiers from candle notional volume
    const typical = (c.h + c.l + c.c) / 3;
    const notionalUsd = c.v * typical;
    const bullRatio = c.h > c.l ? (c.c - c.l) / (c.h - c.l) : 0.5;
    const sharePerLev = notionalUsd / leverageList.length;

    for (const lev of leverageList) {
      const liqDist = 0.9 / lev; // ~90% margin maintenance threshold
      const longLiqPrice = typical * (1 - liqDist);
      const shortLiqPrice = typical * (1 + liqDist);

      const longIdx = floorPriceToIdx(longLiqPrice, step);
      const shortIdx = floorPriceToIdx(shortLiqPrice, step);

      const longAdd = sharePerLev * (0.35 + 0.65 * bullRatio);
      const shortAdd = sharePerLev * (0.35 + 0.65 * (1 - bullRatio));

      longPool.set(longIdx, (longPool.get(longIdx) ?? 0) + longAdd);
      shortPool.set(shortIdx, (shortPool.get(shortIdx) ?? 0) + shortAdd);
    }

    const colBands = new Map<number, number>();
    for (const [idx, val] of longPool) {
      colBands.set(idx, (colBands.get(idx) ?? 0) + val);
    }
    for (const [idx, val] of shortPool) {
      colBands.set(idx, (colBands.get(idx) ?? 0) + val);
    }

    for (const val of colBands.values()) {
      if (val > maxIntensity) maxIntensity = val;
    }

    columns.push({
      t: c.t,
      c: c.c,
      bands: colBands,
      longDeltaUsd: -longSwept,
      shortDeltaUsd: shortSwept,
    });
  }

  // Final open levels summary
  const allIndices = new Set<number>([...longPool.keys(), ...shortPool.keys()]);
  const openLevels: LiquidationBand[] = [];
  let aboveTotalUsd = 0;
  let belowTotalUsd = 0;

  for (const idx of allIndices) {
    const price = idxToPrice(idx, step);
    const longLiqUsd = longPool.get(idx) ?? 0;
    const shortLiqUsd = shortPool.get(idx) ?? 0;
    const totalUsd = longLiqUsd + shortLiqUsd;
    if (price > lastClose) aboveTotalUsd += totalUsd;
    else belowTotalUsd += totalUsd;
    openLevels.push({ price, longLiqUsd, shortLiqUsd, totalUsd });
  }

  openLevels.sort((a, b) => b.price - a.price);
  void maxLev;

  return {
    step,
    minPrice,
    maxPrice,
    maxIntensity,
    columns,
    openLevels,
    aboveTotalUsd,
    belowTotalUsd,
  };
}
