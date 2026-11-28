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

export interface BinanceAggTradeRaw {
  e?: string;
  E?: number;
  s?: string;
  a: number; // aggTradeId
  p: string;
  q: string;
  T: number; // trade time
  m: boolean; // true = buyer is market maker -> seller is aggressor
}

export interface BinanceDepthDiffRaw {
  e?: string;
  E?: number;
  T?: number;
  U: number;
  u: number;
  pu: number;
  b: [string, string][];
  a: [string, string][];
}

export interface BinanceDepthSnapshotRaw {
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

export function parseBinanceAggTrade(raw: BinanceAggTradeRaw): Trade | null {
  const price = Number(raw.p);
  const qty = Number(raw.q);
  const t = Number(raw.T);
  if (!Number.isFinite(price) || !Number.isFinite(qty) || !Number.isFinite(t)) return null;
  return {
    ex: 'binance',
    t,
    price,
    qty,
    buy: !raw.m, // m=true -> seller is aggressor (§5.2)
  };
}

export function parseBinanceKlines(rows: (string | number)[][]): Candle[] {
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

/**
 * Binance Futures depth synchronization state machine (§5.3):
 * 1) Buffer events until REST snapshot is loaded
 * 2) Discard events with u < lastUpdateId
 * 3) First applied event must satisfy U <= lastUpdateId <= u
 * 4) Subsequent events must satisfy pu === prevU; otherwise out-of-sync
 */
export class BinanceDepthSync {
  private buffer: BinanceDepthDiffRaw[] = [];
  private synced = false;
  private prevU: number | null = null;
  public readonly book: BookState = createBookState();

  reset(): void {
    this.buffer = [];
    this.synced = false;
    this.prevU = null;
    this.book.bids.clear();
    this.book.asks.clear();
    this.book.ready = false;
  }

  onDiff(ev: BinanceDepthDiffRaw): { ok: boolean; updated: boolean } {
    if (!this.synced) {
      this.buffer.push(ev);
      if (this.buffer.length > 2000) this.buffer.shift();
      return { ok: true, updated: false };
    }

    if (this.prevU !== null && ev.pu !== this.prevU) {
      return { ok: false, updated: false };
    }

    this.applyDiff(ev);
    return { ok: true, updated: true };
  }

  applySnapshot(snap: BinanceDepthSnapshotRaw): { ok: boolean; updated: boolean } {
    const bids: [number, number][] = snap.bids.map((b) => [Number(b[0]), Number(b[1])]);
    const asks: [number, number][] = snap.asks.map((a) => [Number(a[0]), Number(a[1])]);
    applyBookSnapshot(this.book, bids, asks);

    const lastUpdateId = snap.lastUpdateId;
    const valid = this.buffer.filter((e) => e.u >= lastUpdateId);
    this.buffer = [];

    if (valid.length === 0) {
      // Snapshot is newer than all buffered deltas; wait for next delta with U <= lastUpdateId + 1 or accept
      this.synced = true;
      this.prevU = null;
      return { ok: true, updated: true };
    }

    const first = valid[0];
    if (!(first.U <= lastUpdateId && first.u >= lastUpdateId)) {
      if (first.U > lastUpdateId) {
        // Snapshot too old compared to buffer
        this.book.ready = false;
        return { ok: false, updated: false };
      }
    }

    for (let i = 0; i < valid.length; i++) {
      const ev = valid[i];
      if (i > 0 && this.prevU !== null && ev.pu !== this.prevU) {
        this.book.ready = false;
        return { ok: false, updated: false };
      }
      this.applyDiff(ev);
    }

    this.synced = true;
    return { ok: true, updated: true };
  }

  private applyDiff(ev: BinanceDepthDiffRaw): void {
    const bids: [number, number][] = ev.b.map((b) => [Number(b[0]), Number(b[1])]);
    const asks: [number, number][] = ev.a.map((a) => [Number(a[0]), Number(a[1])]);
    applyBookDelta(this.book, bids, asks);
    this.prevU = ev.u;
  }
}

export class BinanceFeed {
  private tradeWs: WebSocket | null = null;
  private depthWs: WebSocket | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: SilenceWatchdog;
  private stopped = false;
  private attempt = 0;
  private depthSync = new BinanceDepthSync();
  private symUpper: string;
  private symLower: string;
  private pendingTrades: Trade[] = [];
  private firstLiveAggId: number | null = null;
  private histFetched = false;
  private snapshotInFlight = false;

  constructor(symbol: SymbolId, private cb: FeedCallbacks) {
    this.symUpper = getExchangeSymbol('binance', symbol);
    this.symLower = this.symUpper.toLowerCase();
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
    this.closeSockets();
    this.cb.onStatus('disabled');
  }

  private cleanupTimers(): void {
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

  private closeSockets(): void {
    for (const ws of [this.tradeWs, this.depthWs]) {
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }
    this.tradeWs = null;
    this.depthWs = null;
  }

  private connect(): void {
    if (this.stopped) return;
    this.cleanupTimers();
    this.closeSockets();
    this.depthSync.reset();
    this.pendingTrades = [];
    this.snapshotInFlight = false;

    // §5.2: /market/stream for @aggTrade, /public/stream for @depth@100ms
    const tradeWs = new WebSocket(`wss://fstream.binance.com/market/stream?streams=${this.symLower}@aggTrade`);
    const depthWs = new WebSocket(`wss://fstream.binance.com/public/stream?streams=${this.symLower}@depth@100ms`);
    this.tradeWs = tradeWs;
    this.depthWs = depthWs;

    this.connectTimer = setTimeout(() => {
      if (tradeWs.readyState !== WebSocket.OPEN && depthWs.readyState !== WebSocket.OPEN) {
        this.handleDrop('Tiempo de conexión agotado');
      }
    }, CONNECT_TIMEOUT_MS);

    tradeWs.onopen = () => {
      if (this.stopped) return;
      if (this.connectTimer) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.attempt = 0;
      this.cb.onStatus('live');
      this.watchdog.touch();
    };

    depthWs.onopen = () => {
      if (this.stopped) return;
      this.watchdog.touch();
      void this.loadDepthSnapshot();
    };

    tradeWs.onmessage = (ev) => {
      if (this.stopped) return;
      this.watchdog.touch();
      try {
        const envelope = JSON.parse(String(ev.data)) as { data?: BinanceAggTradeRaw } | BinanceAggTradeRaw;
        const raw = 'data' in envelope && envelope.data ? envelope.data : (envelope as BinanceAggTradeRaw);
        if (!raw || raw.p === undefined) return;
        const trade = parseBinanceAggTrade(raw);
        if (!trade) return;

        const now = Date.now();
        this.cb.onLatency(Math.max(0, now - trade.t));

        if (this.firstLiveAggId === null && Number.isFinite(raw.a)) {
          this.firstLiveAggId = raw.a;
          if (!this.histFetched) {
            this.histFetched = true;
            void this.fetchHistoricalTrades(raw.a);
          }
        }

        // §5.3: Do not count trades until book is ready
        if (!this.depthSync.book.ready) {
          this.pendingTrades.push(trade);
          if (this.pendingTrades.length > 5000) this.pendingTrades.shift();
          return;
        }

        if (this.pendingTrades.length > 0) {
          this.cb.onTrades([...this.pendingTrades, trade]);
          this.pendingTrades = [];
        } else {
          this.cb.onTrades([trade]);
        }
      } catch {
        // ignore
      }
    };

    depthWs.onmessage = (ev) => {
      if (this.stopped) return;
      this.watchdog.touch();
      try {
        const envelope = JSON.parse(String(ev.data)) as { data?: BinanceDepthDiffRaw } | BinanceDepthDiffRaw;
        const raw = 'data' in envelope && envelope.data ? envelope.data : (envelope as BinanceDepthDiffRaw);
        if (!raw || !raw.b || !raw.a) return;

        const res = this.depthSync.onDiff(raw);
        if (!res.ok) {
          this.depthSync.reset();
          void this.loadDepthSnapshot();
          return;
        }
        if (res.updated) {
          this.cb.onBookUpdate(this.depthSync.book);
        }
      } catch {
        // ignore
      }
    };

    tradeWs.onclose = () => {
      if (!this.stopped) this.handleDrop('Stream aggTrade cerrado');
    };
    depthWs.onclose = () => {
      if (!this.stopped) this.handleDrop('Stream depth cerrado');
    };
  }

  private async loadDepthSnapshot(): Promise<void> {
    if (this.stopped || this.snapshotInFlight) return;
    this.snapshotInFlight = true;
    const path = `/fapi/v1/depth?symbol=${this.symUpper}&limit=1000`;
    try {
      const snap = await fetchJsonWithFallback<BinanceDepthSnapshotRaw>(
        `https://fapi.binance.com${path}`,
        `/api/rest/binance?path=${encodeURIComponent(path)}`
      );
      if (this.stopped) return;
      const res = this.depthSync.applySnapshot(snap);
      if (!res.ok) {
        this.snapshotInFlight = false;
        setTimeout(() => {
          if (!this.stopped) void this.loadDepthSnapshot();
        }, 500);
        return;
      }
      this.cb.onBookUpdate(this.depthSync.book);
      if (this.depthSync.book.ready && this.pendingTrades.length > 0) {
        this.cb.onTrades(this.pendingTrades);
        this.pendingTrades = [];
      }
    } catch {
      // REST might be geo-restricted (451); keep depth WS status visible
    } finally {
      this.snapshotInFlight = false;
    }
  }

  private handleDrop(reason: string): void {
    if (this.stopped) return;
    this.cleanupTimers();
    this.closeSockets();
    this.cb.onStatus('reconnecting', reason);
    const delay = nextBackoffMs(this.attempt++);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  async fetchInitialCandles(): Promise<void> {
    const specs: { interval: string; tf: '1m' | '5m' | '30m' | '1h'; limit: number }[] = [
      { interval: '1m', tf: '1m', limit: 240 },
      { interval: '5m', tf: '5m', limit: 300 },
      { interval: '30m', tf: '30m', limit: 240 },
      { interval: '1h', tf: '1h', limit: 240 },
    ];
    await Promise.all(
      specs.map(async ({ interval, tf, limit }) => {
        const path = `/fapi/v1/klines?symbol=${this.symUpper}&interval=${interval}&limit=${limit}`;
        try {
          const rows = await fetchJsonWithFallback<(string | number)[][]>(
            `https://fapi.binance.com${path}`,
            `/api/rest/binance?path=${encodeURIComponent(path)}`
          );
          if (Array.isArray(rows)) {
            this.cb.onCandles?.(tf, parseBinanceKlines(rows));
          }
        } catch {
          // Non-fatal
        }
      })
    );
  }

  private async fetchHistoricalTrades(firstAggId: number): Promise<void> {
    const fromId = Math.max(0, firstAggId - 1000);
    const path = `/fapi/v1/aggTrades?symbol=${this.symUpper}&fromId=${fromId}&limit=1000`;
    try {
      const rows = await fetchJsonWithFallback<BinanceAggTradeRaw[]>(
        `https://fapi.binance.com${path}`,
        `/api/rest/binance?path=${encodeURIComponent(path)}`
      );
      if (!Array.isArray(rows)) return;
      const beforeLive = rows.filter((r) => r.a < firstAggId);
      const parsed = beforeLive.map(parseBinanceAggTrade).filter((t): t is Trade => t !== null);
      if (parsed.length > 0 && !this.stopped) {
        parsed.sort((a, b) => a.t - b.t);
        this.cb.onTrades(parsed, true);
        this.cb.onCoverageHist?.(parsed[0].t, parsed[parsed.length - 1].t);
      }
    } catch {
      // Non-fatal
    }
  }
}
