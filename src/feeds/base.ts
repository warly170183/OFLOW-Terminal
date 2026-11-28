import type { BookState, Candle, ExId, ExchangeStatus, SymbolId, Trade } from '../core/types';

export const CONNECT_TIMEOUT_MS = 8000;
export const SILENCE_TIMEOUT_MS = 35000;
export const MIN_BACKOFF_MS = 1000;
export const MAX_BACKOFF_MS = 30000;

export function getExchangeSymbol(ex: ExId, symbol: SymbolId): string {
  switch (ex) {
    case 'okx':
      return `${symbol}-USDT-SWAP`;
    case 'binance':
      return `${symbol}USDT`;
    case 'bybit':
      return `${symbol}USDT`;
    case 'hyper':
      return symbol;
  }
}

export function nextBackoffMs(attempt: number): number {
  const raw = MIN_BACKOFF_MS * Math.pow(2, Math.max(0, attempt));
  return Math.min(MAX_BACKOFF_MS, raw);
}

export interface FeedCallbacks {
  onTrades: (trades: Trade[], isHistorical?: boolean) => void;
  onBookUpdate: (book: BookState) => void;
  onStatus: (status: ExchangeStatus, error?: string) => void;
  onLatency: (delayMs: number) => void;
  onCandles?: (tf: '1m' | '5m' | '30m' | '1h', candles: Candle[]) => void;
  onCoverageHist?: (fromMs: number, toMs: number) => void;
}

export async function fetchJsonWithFallback<T>(
  directUrl: string,
  proxyUrl: string,
  init?: RequestInit
): Promise<T> {
  try {
    const res = await fetch(directUrl, {
      ...init,
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      return (await res.json()) as T;
    }
    // If regional/CORS proxy is needed on 403/451 or other failure, try proxy once
    const proxyRes = await fetch(proxyUrl, {
      ...init,
      signal: AbortSignal.timeout(8000),
    });
    if (!proxyRes.ok) {
      throw new Error(`HTTP ${res.status}/${proxyRes.status}`);
    }
    return (await proxyRes.json()) as T;
  } catch {
    const proxyRes = await fetch(proxyUrl, {
      ...init,
      signal: AbortSignal.timeout(8000),
    });
    if (!proxyRes.ok) {
      throw new Error(`HTTP ${proxyRes.status}`);
    }
    return (await proxyRes.json()) as T;
  }
}

export class SilenceWatchdog {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly timeoutMs: number;
  private readonly onTimeout: () => void;

  constructor(onTimeout: () => void, timeoutMs = SILENCE_TIMEOUT_MS) {
    this.onTimeout = onTimeout;
    this.timeoutMs = timeoutMs;
  }

  touch(): void {
    this.clear();
    this.timer = setTimeout(() => {
      this.onTimeout();
    }, this.timeoutMs);
  }

  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
