import { stepDecimals } from '../../core/math';
import type { UnitMode } from '../../core/types';

export const THEME = {
  bg: '#0B0E14',
  surface: '#0F141D',
  surfaceAlt: '#131924',
  border: '#1D2535',
  grid: '#151C29',
  text: '#E6EDF3',
  textMuted: '#8B97AB',
  textDim: '#526075',
  buy: '#22C55E',
  buyFill: 'rgba(34, 197, 94, 0.18)',
  buyStrong: 'rgba(34, 197, 94, 0.36)',
  sell: '#EF4444',
  sellFill: 'rgba(239, 68, 68, 0.18)',
  sellStrong: 'rgba(239, 68, 68, 0.36)',
  va: '#3B82F6',
  vaFill: 'rgba(59, 130, 246, 0.14)',
  poc: '#F59E0B',
  pocFill: 'rgba(245, 158, 11, 0.20)',
  singlePrint: '#06B6D4',
  line: '#A855F7',
};

export function setupHiDpiCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number
): CanvasRenderingContext2D | null {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.max(1, Math.floor(width * dpr));
  const targetH = Math.max(1, Math.floor(height * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export function formatPrice(price: number, step: number): string {
  const dec = Math.min(6, stepDecimals(step));
  return price.toFixed(dec);
}

export function formatVol(baseQty: number, unitMode: UnitMode, refPrice: number | null): string {
  const val = unitMode === 'usd' && refPrice ? baseQty * refPrice : baseQty;
  const abs = Math.abs(val);
  if (abs === 0) return '0';
  if (unitMode === 'usd') {
    if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
    if (abs >= 1_000) return `${(val / 1_000).toFixed(0)}K`;
    return val.toFixed(0);
  }
  if (abs >= 1000) return `${(val / 1000).toFixed(1)}K`;
  if (abs >= 10) return val.toFixed(1);
  if (abs >= 1) return val.toFixed(2);
  return val.toFixed(3);
}

export function formatSignedVol(baseQty: number, unitMode: UnitMode, refPrice: number | null): string {
  const prefix = baseQty > 0 ? '+' : '';
  return `${prefix}${formatVol(baseQty, unitMode, refPrice)}`;
}

export function formatUtcHm(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}
