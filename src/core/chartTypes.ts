import { floorPriceToIdx, idxToPrice } from './math';
import type { Candle, FootprintCandle } from './types';

export interface HeikinAshiCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export function computeHeikinAshi(candles: Candle[]): HeikinAshiCandle[] {
  const out: HeikinAshiCandle[] = [];
  for (let i = 0; i < candles.length; i++) {
    const cur = candles[i];
    const haClose = (cur.o + cur.h + cur.l + cur.c) / 4;
    const prev = out[i - 1];
    const haOpen = prev ? (prev.o + prev.c) / 2 : (cur.o + cur.c) / 2;
    const haHigh = Math.max(cur.h, haOpen, haClose);
    const haLow = Math.min(cur.l, haOpen, haClose);
    out.push({
      t: cur.t,
      o: haOpen,
      h: haHigh,
      l: haLow,
      c: haClose,
      v: cur.v,
    });
  }
  return out;
}

export interface VolumeProfileBin {
  price: number;
  sell: number;
  buy: number;
  vol: number;
  isPoc: boolean;
  inVa: boolean;
}

/**
 * Computes a Session Volume Profile across a sequence of Footprint candles.
 */
export function computeSessionVolumeProfile(
  candles: FootprintCandle[],
  step: number
): { bins: VolumeProfileBin[]; poc: number | null; vah: number | null; val: number | null } {
  const map = new Map<number, { sell: number; buy: number }>();

  for (const c of candles) {
    if (c.rows.length > 0) {
      for (const r of c.rows) {
        const idx = floorPriceToIdx(r.price, step);
        const cur = map.get(idx);
        if (!cur) map.set(idx, { sell: r.sell, buy: r.buy });
        else {
          cur.sell += r.sell;
          cur.buy += r.buy;
        }
      }
    } else if (c.v > 0) {
      const lo = floorPriceToIdx(c.l, step);
      const hi = floorPriceToIdx(c.h, step);
      const count = Math.max(1, hi - lo + 1);
      const half = c.v / count / 2;
      for (let idx = lo; idx <= hi; idx++) {
        const cur = map.get(idx);
        if (!cur) map.set(idx, { sell: half, buy: half });
        else {
          cur.sell += half;
          cur.buy += half;
        }
      }
    }
  }

  const indices = Array.from(map.keys()).sort((a, b) => a - b);
  if (indices.length === 0) {
    return { bins: [], poc: null, vah: null, val: null };
  }

  let totalVol = 0;
  let pocPos = 0;
  let maxVol = -1;

  indices.forEach((idx, pos) => {
    const cell = map.get(idx)!;
    const v = cell.sell + cell.buy;
    totalVol += v;
    if (v > maxVol) {
      maxVol = v;
      pocPos = pos;
    }
  });

  const inVa = new Set<number>([pocPos]);
  let vaVol = map.get(indices[pocPos])!.sell + map.get(indices[pocPos])!.buy;
  const target = totalVol * 0.7;
  let lo = pocPos - 1;
  let hi = pocPos + 1;

  while (vaVol < target && (lo >= 0 || hi < indices.length)) {
    const upV = hi < indices.length ? map.get(indices[hi])!.sell + map.get(indices[hi])!.buy : -1;
    const downV = lo >= 0 ? map.get(indices[lo])!.sell + map.get(indices[lo])!.buy : -1;
    if (upV >= downV && hi < indices.length) {
      inVa.add(hi);
      vaVol += upV;
      hi += 1;
    } else if (lo >= 0) {
      inVa.add(lo);
      vaVol += downV;
      lo -= 1;
    } else {
      break;
    }
  }

  const bins: VolumeProfileBin[] = indices.map((idx, pos) => {
    const cell = map.get(idx)!;
    return {
      price: idxToPrice(idx, step),
      sell: cell.sell,
      buy: cell.buy,
      vol: cell.sell + cell.buy,
      isPoc: pos === pocPos,
      inVa: inVa.has(pos),
    };
  });

  let val: number | null = null;
  let vah: number | null = null;
  for (const b of bins) {
    if (b.inVa) {
      if (val === null || b.price < val) val = b.price;
      if (vah === null || b.price > vah) vah = b.price;
    }
  }

  return {
    bins,
    poc: bins[pocPos]?.price ?? null,
    vah,
    val,
  };
}
