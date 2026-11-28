import type { CandleCoverageSummary, Coverage, ExId, FootprintCandle } from './types';

export function createCoverage(): Coverage {
  return {
    from: undefined,
    gaps: [],
    downSince: undefined,
  };
}

export function recordTradeCoverage(cov: Coverage, t: number): Coverage {
  let from = cov.from;
  if (from === undefined || t < from) {
    from = t;
  }

  let gaps = cov.gaps;
  let downSince = cov.downSince;

  if (downSince !== undefined) {
    if (t > downSince) {
      gaps = [...gaps, [downSince, t]];
    }
    downSince = undefined;
  }

  return { from, gaps, downSince };
}

export function markHistoricalCoverage(cov: Coverage, histFrom: number, histTo: number): Coverage {
  const from = cov.from === undefined ? histFrom : Math.min(cov.from, histFrom);
  // Remove any gaps completely covered by [histFrom, histTo], or trim overlapping gaps
  const nextGaps: [number, number][] = [];
  for (const [gStart, gEnd] of cov.gaps) {
    if (gEnd <= histFrom || gStart >= histTo) {
      nextGaps.push([gStart, gEnd]);
    } else {
      if (gStart < histFrom) nextGaps.push([gStart, histFrom]);
      if (gEnd > histTo) nextGaps.push([histTo, gEnd]);
    }
  }
  return {
    from,
    gaps: nextGaps,
    downSince: cov.downSince,
  };
}

export function markDownCoverage(cov: Coverage, lastTradeAt: number | undefined, fallbackNow: number): Coverage {
  if (cov.downSince !== undefined) return cov;
  const downFrom = lastTradeAt ?? fallbackNow;
  return {
    from: cov.from,
    gaps: cov.gaps,
    downSince: downFrom,
  };
}

/**
 * A candle [candleStart, candleEnd) is complete for an exchange iff:
 * 1) coverage.from <= candleStart
 * 2) no gap overlaps [candleStart, candleEnd)
 * 3) exchange is not down during the candle (downSince === undefined || downSince >= candleEnd)
 */
export function isCandleComplete(cov: Coverage | undefined, candleStart: number, candleEnd: number): boolean {
  if (!cov || cov.from === undefined) return false;
  if (cov.from > candleStart) return false;
  if (cov.downSince !== undefined && cov.downSince < candleEnd) return false;

  for (const [gStart, gEnd] of cov.gaps) {
    if (gStart < candleEnd && gEnd > candleStart) {
      return false;
    }
  }
  return true;
}

export function summarizeCandleCoverage(
  coverages: Partial<Record<ExId, Coverage>>,
  enabledExchanges: ExId[],
  candleStart: number,
  candleEnd: number
): CandleCoverageSummary {
  const total = enabledExchanges.length;
  let covered = 0;
  const missing: ExId[] = [];

  for (const ex of enabledExchanges) {
    if (isCandleComplete(coverages[ex], candleStart, candleEnd)) {
      covered += 1;
    } else {
      missing.push(ex);
    }
  }

  return {
    covered,
    total,
    complete: total > 0 && covered === total,
    missing,
  };
}

/**
 * CVD sums delta strictly over visible complete candles (§6.6).
 * Incomplete candles produce null so incomplete data is never presented as complete.
 */
export function computeVisibleCvd(candles: FootprintCandle[]): (number | null)[] {
  let acc = 0;
  return candles.map((c) => {
    if (!c.coverage.complete) return null;
    acc += c.delta;
    return acc;
  });
}
