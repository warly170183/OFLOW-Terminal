/**
 * Returns the smallest 1-2-5 step >= target.
 * E.g., 0.95 -> 1, 0.032 -> 0.05, 0.002 -> 0.002, 12 -> 20.
 */
export function ceilStep125(target: number): number {
  if (!Number.isFinite(target) || target <= 0) return 0.01;
  const exp = Math.floor(Math.log10(target));
  const pow10 = Math.pow(10, exp);
  const norm = target / pow10;
  const eps = 1e-12;
  let mult = 10;
  if (norm <= 1 + eps) mult = 1;
  else if (norm <= 2 + eps) mult = 2;
  else if (norm <= 5 + eps) mult = 5;
  return Number((mult * pow10).toPrecision(10));
}

/**
 * Base price step: closest 1-2-5 step above or equal to price * 0.00001.
 */
export function baseStepForPrice(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 0.1;
  return ceilStep125(price * 0.00001);
}

/**
 * Auto cell step for Footprint: 1-2-5 step yielding rows of ~14px, never below baseStep.
 */
export function autoCellStep(pxPerPriceUnit: number, baseStep: number, targetRowPx = 14): number {
  if (!Number.isFinite(pxPerPriceUnit) || pxPerPriceUnit <= 0) return baseStep;
  const raw = targetRowPx / pxPerPriceUnit;
  return Math.max(baseStep, ceilStep125(raw));
}

/**
 * Auto row step for TPO: 1-2-5 step above or equal to price * 0.0008.
 */
export function autoTpoStep(price: number): number {
  if (!Number.isFinite(price) || price <= 0) return 10;
  return ceilStep125(price * 0.0008);
}

export function priceToIdx(price: number, step: number): number {
  return Math.round(price / step);
}

export function floorPriceToIdx(price: number, step: number): number {
  return Math.floor((price + 1e-12) / step);
}

export function ceilPriceToIdx(price: number, step: number): number {
  return Math.ceil((price - 1e-12) / step);
}

export function idxToPrice(idx: number, step: number): number {
  return Number((idx * step).toPrecision(12));
}

export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 2;
  const s = step.toString();
  if (s.includes('e-')) {
    return Number(s.split('e-')[1]);
  }
  const dot = s.indexOf('.');
  return dot === -1 ? 0 : s.length - dot - 1;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}
