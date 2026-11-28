import { applyBookDelta, applyBookSnapshot, createBookState } from '../core/book';
import type { BookState, Candle, SymbolId, Trade } from '../core/types';
import {
  CONNECT_TIMEOUT_MS,
  fetchJsonWithFallback,
  type FeedCallbacks,
  getExchangeSymbol,
  nextBackoffMs,
  SilenceWatchdog,
} from './base';

export interface BybitTradeRaw {
  T: number; // ms timestamp
  s: string;
  S: 'Buy' | 'Sell';
  v: string; // size in base
  p: string;
}

export interface BybitOrderbookMsgRaw {
  topic?: string;
  type?: 'snapshot' | 'delta';
  ts?: number;
  data?: {
    s?: string;
    b: [string, string][];
    a: [string, string][];
    u: number;
    seq?: number;
  };
}

export function parseBybitTrades(rows: BybitTradeRaw[]): Trade[] {
  const out: Trade[] = [];
  for (const r of rows) {
    const price = Number(r.p);
    const qty = Number(r.v);
    const t = Number(r.T);
    if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(t)) continue;
    out.push({
      ex: 'bybit',
      t,
      price,
      qty,
      buy: r.S === 'Buy',
    });
  }
  return out;
}

export function parseBybitOrderbookMsg(msg: BybitOrderbookMsgRaw, book: BookState): boolean {
  const d = msg.data;
  if (!d) return false;
  const bids: [number, number][] = d.b.map((b) => [Number(b[0]), Number(b[1])]);
  const asks: [number, number][] = d.a.map((a) => [Number(a[0]), Number(a[1])]);

  // §5.3: snapshot resets (also if u === 1); delta size 0 deletes
  if (msg.type === 'snapshot' || d.u === 1) {
    applyBookSnapshot(book, bids, asks);
    return true;
  }

  if (msg.type === 'delta' && book.ready) {
    applyBookDelta(book, bids, asks);
    return true;
  }

  return false;
}

/**
 * Bybit kline list is reverse chronological order (§5.5)
 */
export function parseBybitKlines(rows: string[][]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const t = Number(r[0]);
    const o = Number(r[1]);
    const h = Number(r[2]);
    const l = Number(r[3]);
    const c = Number(r[4]);
    const v = Number(r[5]);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(v)) continue;
    out.push({ t, o, h, l, c, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

export class BybitFeed {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: SilenceWatchdog;
  private stopped = false;
  private attempt = 0;
  private book: BookState = createBookState();
  private sym: string;

  constructor(symbol: SymbolId, private cb: FeedCallbacks) {
    this.sym = getExchangeSymbol('bybit', symbol);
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

    const ws = new WebSocket('wss://stream.bybit.com/v5/public/linear');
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
      this.cb.onStatus('live');
      this.watchdog.touch();

      ws.send(
        JSON.stringify({
          op: 'subscribe',
          args: [`publicTrade.${this.sym}`, `orderbook.200.${this.sym}`],
        })
      );

      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ op: 'ping' }));
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      if (this.stopped) return;
      this.watchdog.touch();
      try {
        const msg = JSON.parse(String(ev.data)) as {
          op?: string;
          topic?: string;
          type?: 'snapshot' | 'delta';
          data?: unknown;
        };
        if (msg.op === 'pong' || msg.op === 'subscribe') return;

        if (msg.topic?.startsWith('publicTrade.') && Array.isArray(msg.data)) {
          const trades = parseBybitTrades(msg.data as BybitTradeRaw[]);
          if (trades.length > 0) {
            const now = Date.now();
            this.cb.onLatency(Math.max(0, now - trades[trades.length - 1].t));
            this.cb.onTrades(trades);
          }
        } else if (msg.topic?.startsWith('orderbook.')) {
          if (parseBybitOrderbookMsg(msg as BybitOrderbookMsgRaw, this.book)) {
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
    const specs: { interval: string; tf: '1m' | '5m' | '30m' | '1h'; limit: number }[] = [
      { interval: '1', tf: '1m', limit: 240 },
      { interval: '5', tf: '5m', limit: 300 },
      { interval: '30', tf: '30m', limit: 240 },
      { interval: '60', tf: '1h', limit: 240 },
    ];
    await Promise.all(
      specs.map(async ({ interval, tf, limit }) => {
        const path = `/v5/market/kline?category=linear&symbol=${this.sym}&interval=${interval}&limit=${limit}`;
        try {
          const json = await fetchJsonWithFallback<{ result?: { list?: string[][] } }>(
            `https://api.bybit.com${path}`,
            `/api/rest/bybit?path=${encodeURIComponent(path)}`
          );
          const list = json.result?.list;
          if (Array.isArray(list)) {
            this.cb.onCandles?.(tf, parseBybitKlines(list));
          }
        } catch {
          // Non-fatal
        }
      })
    );
  }
}
