import { floorPriceToIdx, idxToPrice } from './math';
import type { Candle, KeyLevels } from './types';

export function utcDayStart(tsMs: number): number {
  const d = new Date(tsMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Returns UTC Monday 00:00:00.000 of the week containing tsMs.
 */
export function utcWeekStart(tsMs: number): number {
  const dayStart = utcDayStart(tsMs);
  const dow = new Date(dayStart).getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffFromMonday = dow === 0 ? 6 : dow - 1;
  return dayStart - diffFromMonday * 86400000;
}

export function computeVwap(candles: Candle[]): number | null {
  let num = 0;
  let den = 0;
  for (const c of candles) {
    if (c.v <= 0) continue;
    const tp = (c.h + c.l + c.c) / 3;
    num += tp * c.v;
    den += c.v;
  }
  return den > 0 ? num / den : null;
}

/**
 * Approximates daily POC by uniformly distributing each 5m candle's volume
 * across all price rows between its low and high (§6.4).
 */
export function computeApproxDailyPoc(candles5mToday: Candle[], step: number): number | null {
  if (candles5mToday.length === 0 || step <= 0) return null;
  const volByIdx = new Map<number, number>();

  for (const c of candles5mToday) {
    if (c.v <= 0) continue;
    const lowIdx = floorPriceToIdx(c.l, step);
    const highIdx = floorPriceToIdx(c.h, step);
    const count = Math.max(1, highIdx - lowIdx + 1);
    const share = c.v / count;
    for (let idx = lowIdx; idx <= highIdx; idx++) {
      volByIdx.set(idx, (volByIdx.get(idx) ?? 0) + share);
    }
  }

  let bestIdx: number | null = null;
  let maxVol = -1;
  for (const [idx, v] of volByIdx) {
    if (v > maxVol) {
      maxVol = v;
      bestIdx = idx;
    }
  }
  return bestIdx !== null ? idxToPrice(bestIdx, step) : null;
}

export interface ComputeKeyLevelsParams {
  nowMs: number;
  candles30m: Candle[];
  candles5m: Candle[];
  candles1h: Candle[];
  step: number;
}

/**
 * Computes Key Levels (§6.4):
 * - pdHigh / pdLow: previous UTC day's 30m candles (exact for ref exchange)
 * - dVWAP≈: today's UTC 5m candles
 * - pwVWAP≈: previous UTC week's 1h candles (Monday UTC)
 * - dPOC≈: today's 5m candle volume distributed between low and high
 */
export function computeKeyLevels(params: ComputeKeyLevelsParams): KeyLevels {
  const { nowMs, candles30m, candles5m, candles1h, step } = params;
  const todayStart = utcDayStart(nowMs);
  const prevDayStart = todayStart - 86400000;

  const prevDay30m = candles30m.filter((c) => c.t >= prevDayStart && c.t < todayStart);
  let pdHigh: number | null = null;
  let pdLow: number | null = null;
  for (const c of prevDay30m) {
    pdHigh = pdHigh === null ? c.h : Math.max(pdHigh, c.h);
    pdLow = pdLow === null ? c.l : Math.min(pdLow, c.l);
  }

  const today5m = candles5m.filter((c) => c.t >= todayStart && c.t <= nowMs);
  const dVwap = computeVwap(today5m);
  const dPoc = computeApproxDailyPoc(today5m, step);

  const curWeekStart = utcWeekStart(nowMs);
  const prevWeekStart = curWeekStart - 7 * 86400000;
  const prevWeek1h = candles1h.filter((c) => c.t >= prevWeekStart && c.t < curWeekStart);
  const pwVwap = computeVwap(prevWeek1h);

  return {
    pdHigh,
    pdLow,
    dVwap,
    pwVwap,
    dPoc,
  };
}
