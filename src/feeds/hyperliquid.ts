import { applyBookSnapshot, createBookState } from '../core/book';
import type { BookState, Candle, SymbolId, Trade } from '../core/types';
import {
  CONNECT_TIMEOUT_MS,
  fetchJsonWithFallback,
  type FeedCallbacks,
  getExchangeSymbol,
  nextBackoffMs,
  SilenceWatchdog,
} from './base';

export interface HyperTradeRaw {
  coin: string;
  side: 'B' | 'A'; // B = buy, A = sell
  px: string;
  sz: string;
  time: number;
  tid?: number;
}

export interface HyperL2LevelRaw {
  px: string;
  sz: string;
  n: number;
}

export interface HyperL2BookRaw {
  coin: string;
  time: number;
  levels: [HyperL2LevelRaw[], HyperL2LevelRaw[]]; // [bids, asks]
}

export interface HyperCandleRaw {
  t: number;
  T?: number;
  o: string;
  h: string;
  l: string;
  c: string;
  v: string;
}

/**
 * §5.4: On Hyperliquid, discard trades older than subscription timestamp.
 */
export function parseHyperTrades(rows: HyperTradeRaw[], subscribedAtMs: number): Trade[] {
  const out: Trade[] = [];
  for (const r of rows) {
    if (r.time < subscribedAtMs) continue;
    const price = Number(r.px);
    const qty = Number(r.sz);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(r.time)) continue;
    out.push({
      ex: 'hyper',
      t: r.time,
      price,
      qty,
      buy: r.side === 'B',
    });
  }
  return out;
}

/**
 * §5.3: Each l2Book message replaces the entire book.
 */
export function parseHyperL2Book(raw: HyperL2BookRaw, book: BookState): boolean {
  if (!raw?.levels || raw.levels.length < 2) return false;
  const bids: [number, number][] = raw.levels[0].map((l) => [Number(l.px), Number(l.sz)]);
  const asks: [number, number][] = raw.levels[1].map((l) => [Number(l.px), Number(l.sz)]);
  applyBookSnapshot(book, bids, asks);
  return true;
}

export function parseHyperCandles(rows: HyperCandleRaw[]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const t = Number(r.t);
    const o = Number(r.o);
    const h = Number(r.h);
    const l = Number(r.l);
    const c = Number(r.c);
    const v = Number(r.v);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(v)) continue;
    out.push({ t, o, h, l, c, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

export class HyperliquidFeed {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: SilenceWatchdog;
  private stopped = false;
  private attempt = 0;
  private book: BookState = createBookState();
  private coin: string;
  private subscribedAtMs = 0;

  constructor(symbol: SymbolId, private cb: FeedCallbacks) {
    this.coin = getExchangeSymbol('hyper', symbol);
    this.watchdog = new SilenceWatchdog(() => this.handleDrop('Silencio > 35s'));
  }

  start(): void {
    this.stopped = false;
    this.cb.onStatus('connecting');
    void this.fetchInitialCandles();
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.cleanupTimers();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.cb.onStatus('disabled');
  }

  private cleanupTimers(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.connectTimer) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.watchdog.clear();
  }

  private connect(): void {
    if (this.stopped) return;
    this.cleanupTimers();
    this.book = createBookState();

    const ws = new WebSocket('wss://api.hyperliquid.xyz/ws');
    this.ws = ws;

    this.connectTimer = setTimeout(() => {
      if (ws.readyState !== WebSocket.OPEN) {
        ws.close();
        this.handleDrop('Tiempo de conexión agotado');
      }
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      if (this.stopped) return;
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.attempt = 0;
      this.subscribedAtMs = Date.now();
      this.cb.onStatus('live');
      this.watchdog.touch();

      ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin: this.coin } }));
      ws.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: this.coin } }));

      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ method: 'ping' }));
        }
      }, 25000);
    };

    ws.onmessage = (ev) => {
      if (this.stopped) return;
      this.watchdog.touch();
      try {
        const msg = JSON.parse(String(ev.data)) as { channel?: string; data?: unknown };
        if (msg.channel === 'pong' || msg.channel === 'subscriptionResponse') return;

        if (msg.channel === 'trades' && Array.isArray(msg.data)) {
          const trades = parseHyperTrades(msg.data as HyperTradeRaw[], this.subscribedAtMs);
          if (trades.length > 0) {
            const now = Date.now();
            this.cb.onLatency(Math.max(0, now - trades[trades.length - 1].t));
            this.cb.onTrades(trades);
          }
        } else if (msg.channel === 'l2Book' && msg.data) {
          const rawBook = msg.data as HyperL2BookRaw;
          if (parseHyperL2Book(rawBook, this.book)) {
            this.cb.onBookUpdate(this.book);
          }
        }
      } catch {
        // ignore
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };

    ws.onclose = () => {
      if (!this.stopped) {
        this.handleDrop('Conexión cerrada');
      }
    };
  }

  private handleDrop(reason: string): void {
    if (this.stopped) return;
    this.cleanupTimers();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onerror = null;
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.cb.onStatus('reconnecting', reason);
    const delay = nextBackoffMs(this.attempt++);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  async fetchInitialCandles(): Promise<void> {
    const now = Date.now();
    const specs: { interval: string; tf: '1m' | '5m' | '30m' | '1h'; lookbackMs: number }[] = [
      { interval: '1m', tf: '1m', lookbackMs: 4 * 3600 * 1000 },
      { interval: '5m', tf: '5m', lookbackMs: 26 * 3600 * 1000 },
      { interval: '30m', tf: '30m', lookbackMs: 5 * 24 * 3600 * 1000 },
      { interval: '1h', tf: '1h', lookbackMs: 14 * 24 * 3600 * 1000 },
    ];
    await Promise.all(
      specs.map(async ({ interval, tf, lookbackMs }) => {
        const payload = {
          type: 'candleSnapshot',
          req: { coin: this.coin, interval, startTime: now - lookbackMs, endTime: now },
        };
        try {
          const rows = await fetchJsonWithFallback<HyperCandleRaw[]>(
            'https://api.hyperliquid.xyz/info',
            '/api/rest/hyperliquid',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            }
          );
          if (Array.isArray(rows)) {
            this.cb.onCandles?.(tf, parseHyperCandles(rows));
          }
        } catch {
          // Non-fatal
        }
      })
    );
  }
}
