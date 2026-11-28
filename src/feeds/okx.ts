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

export interface OkxTradeRaw {
  instId?: string;
  tradeId: string;
  px: string;
  sz: string;
  side: 'buy' | 'sell';
  ts: string;
  count?: string;
}

export interface OkxBookDataRaw {
  asks: [string, string, ...string[]][];
  bids: [string, string, ...string[]][];
  ts: string;
  seqId: number;
  prevSeqId?: number;
}

export interface OkxBookMsgRaw {
  arg?: { channel?: string; instId?: string };
  action?: 'snapshot' | 'update';
  data?: OkxBookDataRaw[];
}

export function defaultOkxContractMultiplier(symbol: SymbolId): number {
  switch (symbol) {
    case 'BTC':
      return 0.01;
    case 'ETH':
      return 0.1;
    case 'SOL':
      return 1;
  }
}

export function parseOkxTrades(rows: OkxTradeRaw[], contractMult: number): Trade[] {
  const out: Trade[] = [];
  for (const r of rows) {
    const price = Number(r.px);
    const sz = Number(r.sz);
    const t = Number(r.ts);
    if (!Number.isFinite(price) || !Number.isFinite(sz) || !Number.isFinite(t)) continue;
    out.push({
      ex: 'okx',
      t,
      price,
      qty: sz * contractMult,
      buy: r.side === 'buy',
    });
  }
  return out;
}

export function parseOkxBookMessage(
  msg: OkxBookMsgRaw,
  book: BookState,
  lastSeqId: number | null
): { ok: boolean; seqId: number | null; updated: boolean } {
  const d = msg.data?.[0];
  if (!d) return { ok: true, seqId: lastSeqId, updated: false };

  const bids: [number, number][] = d.bids.map((b) => [Number(b[0]), Number(b[1])]);
  const asks: [number, number][] = d.asks.map((a) => [Number(a[0]), Number(a[1])]);

  if (msg.action === 'snapshot') {
    applyBookSnapshot(book, bids, asks);
    return { ok: true, seqId: d.seqId, updated: true };
  }

  // Heartbeat / no-change update
  if (d.prevSeqId === d.seqId && bids.length === 0 && asks.length === 0) {
    return { ok: true, seqId: d.seqId, updated: false };
  }

  if (lastSeqId !== null && d.prevSeqId !== lastSeqId) {
    return { ok: false, seqId: lastSeqId, updated: false };
  }

  applyBookDelta(book, bids, asks);
  return { ok: true, seqId: d.seqId, updated: true };
}

/**
 * OKX candle rows: [ts, o, h, l, c, vol, volCcy, volCcyQuote, confirm]
 * Per §5.5: use volCcy (index 6) for base currency volume.
 */
export function parseOkxCandles(rows: string[][]): Candle[] {
  const out: Candle[] = [];
  for (const r of rows) {
    const t = Number(r[0]);
    const o = Number(r[1]);
    const h = Number(r[2]);
    const l = Number(r[3]);
    const c = Number(r[4]);
    const v = Number(r[6] ?? r[5]);
    if (!Number.isFinite(t) || !Number.isFinite(o) || !Number.isFinite(v)) continue;
    out.push({ t, o, h, l, c, v });
  }
  return out.sort((a, b) => a.t - b.t);
}

export class OkxFeed {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: SilenceWatchdog;
  private stopped = false;
  private attempt = 0;
  private book: BookState = createBookState();
  private lastSeqId: number | null = null;
  private contractMult: number;
  private instId: string;
  private firstLiveTradeId: number | null = null;
  private histFetched = false;

  constructor(symbol: SymbolId, private cb: FeedCallbacks) {
    this.instId = getExchangeSymbol('okx', symbol);
    this.contractMult = defaultOkxContractMultiplier(symbol);
    this.watchdog = new SilenceWatchdog(() => this.handleDrop('Silencio > 35s'));
  }

  async start(): Promise<void> {
    this.stopped = false;
    this.cb.onStatus('connecting');
    void this.fetchInstrumentSpec();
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
    this.lastSeqId = null;

    const ws = new WebSocket('wss://ws.okx.com:8443/ws/v5/public');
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
          args: [
            { channel: 'trades', instId: this.instId },
            { channel: 'books', instId: this.instId },
          ],
        })
      );

      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send('ping');
        }
      }, 20000);
    };

    ws.onmessage = (ev) => {
      if (this.stopped) return;
      this.watchdog.touch();
      if (ev.data === 'pong') return;

      try {
        const msg = JSON.parse(String(ev.data)) as {
          event?: string;
          arg?: { channel?: string };
          action?: 'snapshot' | 'update';
          data?: unknown[];
        };
        if (msg.event) return;

        if (msg.arg?.channel === 'trades' && Array.isArray(msg.data)) {
          const rawRows = msg.data as OkxTradeRaw[];
          const trades = parseOkxTrades(rawRows, this.contractMult);
          if (trades.length > 0) {
            const now = Date.now();
            this.cb.onLatency(Math.max(0, now - trades[trades.length - 1].t));
            this.cb.onTrades(trades);

            if (this.firstLiveTradeId === null && rawRows[0]) {
              const tid = Number(rawRows[0].tradeId);
              const cnt = Number(rawRows[0].count ?? '1');
              if (Number.isFinite(tid)) {
                this.firstLiveTradeId = tid - (Number.isFinite(cnt) ? cnt : 1) + 1;
                if (!this.histFetched) {
                  this.histFetched = true;
                  void this.fetchHistoricalTrades(this.firstLiveTradeId);
                }
              }
            }
          }
        } else if (msg.arg?.channel === 'books') {
          const res = parseOkxBookMessage(msg as OkxBookMsgRaw, this.book, this.lastSeqId);
          if (!res.ok) {
            this.handleDrop('Desfase de secuencia books');
            return;
          }
          this.lastSeqId = res.seqId;
          if (res.updated) {
            this.cb.onBookUpdate(this.book);
          }
        }
      } catch {
        // Ignore malformed frames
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

  private async fetchInstrumentSpec(): Promise<void> {
    const path = `/api/v5/public/instruments?instType=SWAP&instId=${encodeURIComponent(this.instId)}`;
    try {
      const json = await fetchJsonWithFallback<{ data?: { ctVal?: string; ctMult?: string }[] }>(
        `https://www.okx.com${path}`,
        `/api/rest/okx?path=${encodeURIComponent(path)}`
      );
      const item = json.data?.[0];
      if (item?.ctVal && item?.ctMult) {
        const val = Number(item.ctVal) * Number(item.ctMult);
        if (Number.isFinite(val) && val > 0) this.contractMult = val;
      }
    } catch {
      // Keep default multiplier
    }
  }

  async fetchInitialCandles(): Promise<void> {
    const specs: { bar: string; tf: '1m' | '5m' | '30m' | '1h'; limit: number }[] = [
      { bar: '1m', tf: '1m', limit: 240 },
      { bar: '5m', tf: '5m', limit: 300 },
      { bar: '30m', tf: '30m', limit: 240 },
      { bar: '1H', tf: '1h', limit: 240 },
    ];
    await Promise.all(
      specs.map(async ({ bar, tf, limit }) => {
        const path = `/api/v5/market/candles?instId=${encodeURIComponent(this.instId)}&bar=${bar}&limit=${limit}`;
        try {
          const json = await fetchJsonWithFallback<{ data?: string[][] }>(
            `https://www.okx.com${path}`,
            `/api/rest/okx?path=${encodeURIComponent(path)}`
          );
          if (Array.isArray(json.data)) {
            const candles = parseOkxCandles(json.data);
            this.cb.onCandles?.(tf, candles);
          }
        } catch {
          // Non-fatal
        }
      })
    );
  }

  private async fetchHistoricalTrades(beforeTradeId: number): Promise<void> {
    let cursor = beforeTradeId;
    const collected: Trade[] = [];
    for (let page = 0; page < 4; page++) {
      if (this.stopped) return;
      const path = `/api/v5/market/history-trades?instId=${encodeURIComponent(this.instId)}&type=1&after=${cursor}&limit=100`;
      try {
        const json = await fetchJsonWithFallback<{ data?: OkxTradeRaw[] }>(
          `https://www.okx.com${path}`,
          `/api/rest/okx?path=${encodeURIComponent(path)}`
        );
        const rows = json.data ?? [];
        if (rows.length === 0) break;
        const parsed = parseOkxTrades(rows, this.contractMult);
        collected.push(...parsed);
        const oldest = rows[rows.length - 1];
        const nextId = Number(oldest.tradeId);
        if (!Number.isFinite(nextId) || nextId >= cursor) break;
        cursor = nextId;
      } catch {
        break;
      }
    }
    if (collected.length > 0 && !this.stopped) {
      collected.sort((a, b) => a.t - b.t);
      this.cb.onTrades(collected, true);
      this.cb.onCoverageHist?.(collected[0].t, collected[collected.length - 1].t);
    }
  }
}
