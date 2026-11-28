import { floorPriceToIdx, idxToPrice } from './math';
import type { Candle, TpoLetterEntry, TpoProfile, TpoRow } from './types';

export const TPO_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuv';

export function utcDayKey(tsMs: number): string {
  return new Date(tsMs).toISOString().slice(0, 10);
}

export function getTpoPeriodIndex(tsMs: number): number {
  const d = new Date(tsMs);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return Math.max(0, Math.min(47, Math.floor(mins / 30)));
}

export function getTpoLetter(tsMs: number): string {
  return TPO_LETTERS[getTpoPeriodIndex(tsMs)];
}

interface DayGroup {
  id: string;
  label: string;
  days: string[];
  candles: Candle[];
}

/**
 * Builds daily 30m TPO profiles (§6.3):
 * - Letters A-Z (00:00-12:59 UTC) and a-v (13:00-23:59 UTC)
 * - POC: row with most letters (tie-breaker: closest to range midpoint)
 * - 70% Value Area: starting from POC, add adjacent row with more letters (tie-breaker: upper)
 * - IB: periods A and B
 * - Single prints: interior rows with 1 letter, excluding 2 extreme rows on each side
 * - Merge profiles preserves letters of each day
 */
export function buildDailyTpoProfiles(
  candles30m: Candle[],
  step: number,
  mergedGroups: string[][] = []
): TpoProfile[] {
  if (candles30m.length === 0 || step <= 0) return [];

  const byDay = new Map<string, Candle[]>();
  const sortedCandles = [...candles30m].sort((a, b) => a.t - b.t);

  for (const c of sortedCandles) {
    const day = utcDayKey(c.t);
    let list = byDay.get(day);
    if (!list) {
      list = [];
      byDay.set(day, list);
    }
    list.push(c);
  }

  const allDays = Array.from(byDay.keys()).sort();
  const dayToGroupIdx = new Map<string, number>();
  mergedGroups.forEach((grp, idx) => {
    for (const d of grp) dayToGroupIdx.set(d, idx);
  });

  const groups: DayGroup[] = [];
  const addedGroupIndices = new Set<number>();

  for (const day of allDays) {
    const gIdx = dayToGroupIdx.get(day);
    if (gIdx !== undefined) {
      if (!addedGroupIndices.has(gIdx)) {
        addedGroupIndices.add(gIdx);
        const daysInGroup = mergedGroups[gIdx].filter((d) => byDay.has(d)).sort();
        if (daysInGroup.length > 0) {
          const candles = daysInGroup.flatMap((d) => byDay.get(d)!).sort((a, b) => a.t - b.t);
          groups.push({
            id: daysInGroup.join('+'),
            label: daysInGroup.length > 1
              ? `${daysInGroup[0].slice(5)}..${daysInGroup[daysInGroup.length - 1].slice(5)}`
              : daysInGroup[0].slice(5),
            days: daysInGroup,
            candles,
          });
        }
      }
    } else {
      groups.push({
        id: day,
        label: day.slice(5),
        days: [day],
        candles: byDay.get(day)!,
      });
    }
  }

  return groups.map((group) => computeSingleTpoProfile(group, step));
}

function computeSingleTpoProfile(group: DayGroup, step: number): TpoProfile {
  const rowEntries = new Map<number, TpoLetterEntry[]>();
  let minIdx = Infinity;
  let maxIdx = -Infinity;
  let ibHigh: number | null = null;
  let ibLow: number | null = null;
  let high = -Infinity;
  let low = Infinity;

  for (const c of group.candles) {
    const day = utcDayKey(c.t);
    const periodIdx = getTpoPeriodIndex(c.t);
    const letter = TPO_LETTERS[periodIdx];

    if (c.h > high) high = c.h;
    if (c.l < low) low = c.l;

    // IB = periods A (0) and B (1) of the first day in the profile
    if (day === group.days[0] && (periodIdx === 0 || periodIdx === 1)) {
      ibHigh = ibHigh === null ? c.h : Math.max(ibHigh, c.h);
      ibLow = ibLow === null ? c.l : Math.min(ibLow, c.l);
    }

    const lowIdx = floorPriceToIdx(c.l, step);
    const highIdx = floorPriceToIdx(c.h, step);
    if (lowIdx < minIdx) minIdx = lowIdx;
    if (highIdx > maxIdx) maxIdx = highIdx;

    for (let idx = lowIdx; idx <= highIdx; idx++) {
      let list = rowEntries.get(idx);
      if (!list) {
        list = [];
        rowEntries.set(idx, list);
      }
      // Avoid duplicate entry for same day + period if duplicate candle exists
      if (!list.some((e) => e.day === day && e.periodIdx === periodIdx)) {
        list.push({ letter, day, periodIdx });
      }
    }
  }

  const sortedIndices: number[] = [];
  if (minIdx !== Infinity && maxIdx !== -Infinity) {
    for (let idx = minIdx; idx <= maxIdx; idx++) {
      if (rowEntries.has(idx)) sortedIndices.push(idx);
    }
  }

  const totalTpos = sortedIndices.reduce((acc, idx) => acc + (rowEntries.get(idx)?.length ?? 0), 0);

  // POC: row with most letters; tie-breaker: closest to center of profile
  let pocPos = -1;
  if (sortedIndices.length > 0) {
    const midIdx = (sortedIndices[0] + sortedIndices[sortedIndices.length - 1]) / 2;
    let maxCount = -1;
    let bestDist = Infinity;

    sortedIndices.forEach((idx, pos) => {
      const count = rowEntries.get(idx)?.length ?? 0;
      const dist = Math.abs(idx - midIdx);
      if (count > maxCount || (count === maxCount && dist < bestDist)) {
        maxCount = count;
        bestDist = dist;
        pocPos = pos;
      }
    });
  }

  // 70% Value Area: expand from POC adding contiguous row with more letters (tie: upper)
  const inVaPos = new Set<number>();
  if (pocPos !== -1) {
    inVaPos.add(pocPos);
    let vaCount = rowEntries.get(sortedIndices[pocPos])?.length ?? 0;
    const target = totalTpos * 0.7;
    let lo = pocPos - 1;
    let hi = pocPos + 1;

    while (vaCount < target && (lo >= 0 || hi < sortedIndices.length)) {
      const upCount = hi < sortedIndices.length ? (rowEntries.get(sortedIndices[hi])?.length ?? 0) : -1;
      const downCount = lo >= 0 ? (rowEntries.get(sortedIndices[lo])?.length ?? 0) : -1;

      if (upCount >= downCount && hi < sortedIndices.length) {
        inVaPos.add(hi);
        vaCount += upCount;
        hi += 1;
      } else if (lo >= 0) {
        inVaPos.add(lo);
        vaCount += downCount;
        lo -= 1;
      } else {
        break;
      }
    }
  }

  // Single prints: interior rows with 1 letter, excluding 2 extreme rows on each side
  const rows: TpoRow[] = sortedIndices.map((idx, pos) => {
    const entries = rowEntries.get(idx) ?? [];
    const count = entries.length;
    const isInterior = pos >= 2 && pos <= sortedIndices.length - 3;
    const isSinglePrint = isInterior && count === 1;
    return {
      price: idxToPrice(idx, step),
      entries,
      count,
      inVa: inVaPos.has(pos),
      isPoc: pos === pocPos,
      isSinglePrint,
    };
  });

  let val: number | null = null;
  let vah: number | null = null;
  for (const r of rows) {
    if (r.inVa) {
      if (val === null || r.price < val) val = r.price;
      if (vah === null || r.price > vah) vah = r.price;
    }
  }

  const poc = pocPos !== -1 ? rows[pocPos].price : null;

  return {
    id: group.id,
    label: group.label,
    days: group.days,
    startTime: group.candles[0]?.t ?? 0,
    endTime: group.candles[group.candles.length - 1]?.t ?? 0,
    high: high === -Infinity ? 0 : high,
    low: low === Infinity ? 0 : low,
    open: group.candles[0]?.o ?? 0,
    close: group.candles[group.candles.length - 1]?.c ?? 0,
    poc,
    vah,
    val,
    ibHigh,
    ibLow,
    totalTpos,
    rows,
  };
}
