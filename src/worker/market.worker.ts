import {
  buildBacktestSnapshot,
  captureBacktestDataset,
  computeHistoryBounds,
  deserializeBacktestDataset,
  serializeBacktestDataset,
  type BacktestDataset,
} from '../core/backtest';
import { aggregateDom, getBestBidAsk, updateAlignmentEma } from '../core/book';
import {
  computeVisibleCvd,
  createCoverage,
  markDownCoverage,
  markHistoricalCoverage,
  recordTradeCoverage,
} from '../core/coverage';
import { addTradeToStore, buildFootprintCandles, pruneTradeStore } from '../core/footprint';
import { computeKeyLevels } from '../core/levels';
import { autoCellStep, autoTpoStep, baseStepForPrice } from '../core/math';
import { buildDailyTpoProfiles } from '../core/tpo';
import type {
  BacktestSpeed,
  BookState,
  Candle,
  Coverage,
  DomWindow,
  ExId,
  ExchangeHealth,
  ExchangeStatus,
  FootprintTimeframe,
  LiquidityHeatColumn,
  SymbolId,
  Trade,
  TradeStore,
  WorkerHistoryStats,
  WorkerSnapshot,
} from '../core/types';
import { BinanceFeed } from '../feeds/binance';
import { BybitFeed } from '../feeds/bybit';
import { HyperliquidFeed } from '../feeds/hyperliquid';
import { OkxFeed } from '../feeds/okx';

const ALL_EXCHANGES: ExId[] = ['okx', 'binance', 'bybit', 'hyper'];
const MAX_RECORDED_TRADES = 60_000;

export type WorkerInboundMessage =
  | {
      type: 'init' | 'config';
      symbol: SymbolId;
      refEx: ExId;
      timeframe: FootprintTimeframe;
      alignEnabled: boolean;
      domWindow: DomWindow;
      domStepMultiplier: number;
      domCenterPrice: number | null;
      pxPerPriceUnit: number;
      visibleCandleCount: number;
      tpoMergedGroups: string[][];
      enabledExchanges: Record<ExId, boolean>;
    }
  | { type: 'backtest_load'; startAtFootprint?: boolean }
  | { type: 'backtest_play' }
  | { type: 'backtest_pause' }
  | { type: 'backtest_seek'; cursorMs: number }
  | { type: 'backtest_step'; deltaMs: number }
  | { type: 'backtest_speed'; speed: BacktestSpeed }
  | { type: 'backtest_exit' }
  | { type: 'backtest_export_request' }
  | { type: 'backtest_import'; payload: string };

export type WorkerOutboundMessage =
  | WorkerSnapshot
  | { kind: 'backtest_export'; filename: string; json: string }
  | { kind: 'backtest_error'; error: string };

function initialBaseStep(symbol: SymbolId): number {
  switch (symbol) {
    case 'BTC':
      return 1;
    case 'ETH':
      return 0.05;
    case 'SOL':
      return 0.002;
  }
}

function timeframeToMs(tf: FootprintTimeframe): number {
  switch (tf) {
    case '1m':
      return 60_000;
    case '5m':
      return 300_000;
    case '15m':
      return 900_000;
  }
}

function domWindowToMs(w: DomWindow): number {
  switch (w) {
    case '1m':
      return 60_000;
    case '5m':
      return 300_000;
    case '15m':
      return 900_000;
    case 'all':
      return 720 * 60_000;
  }
}

class MarketWorkerEngine {
  private symbol: SymbolId = 'BTC';
  private refEx: ExId = 'okx';
  private timeframe: FootprintTimeframe = '5m';
  private alignEnabled = true;
  private domWindow: DomWindow = '5m';
  private domStepMultiplier = 5;
  private domCenterPrice: number | null = null;
  private pxPerPriceUnit = 0.8;
  private visibleCandleCount = 16;
  private tpoMergedGroups: string[][] = [];
  private enabledExchanges: Record<ExId, boolean> = {
    okx: true,
    binance: true,
    bybit: true,
    hyper: true,
  };

  private baseStep: number = initialBaseStep('BTC');
  private baseStepLocked = false;
  private lastPrice: number | null = null;

  private store: TradeStore = new Map();
  private recordedTrades: Trade[] = [];
  private books: Partial<Record<ExId, BookState>> = {};
  private coverages: Record<ExId, Coverage> = {
    okx: createCoverage(),
    binance: createCoverage(),
    bybit: createCoverage(),
    hyper: createCoverage(),
  };
  private emaOffsets: Partial<Record<ExId, number>> = {};
  private lastTradeAt: Partial<Record<ExId, number>> = {};

  private candlesByEx: Record<ExId, Record<'1m' | '5m' | '30m' | '1h', Candle[]>> = {
    okx: { '1m': [], '5m': [], '30m': [], '1h': [] },
    binance: { '1m': [], '5m': [], '30m': [], '1h': [] },
    bybit: { '1m': [], '5m': [], '30m': [], '1h': [] },
    hyper: { '1m': [], '5m': [], '30m': [], '1h': [] },
  };

  private health: Record<ExId, ExchangeHealth> = {
    okx: this.makeHealth('okx', true),
    binance: this.makeHealth('binance', true),
    bybit: this.makeHealth('bybit', true),
    hyper: this.makeHealth('hyper', true),
  };

  private feeds: Partial<Record<ExId, OkxFeed | BinanceFeed | BybitFeed | HyperliquidFeed>> = {};
  private dirty = false;
  private lastEmitMs = 0;
  private sliceBuyVol = 0;
  private sliceSellVol = 0;

  // Backtesting replay state
  private backtestDataset: BacktestDataset | null = null;
  private backtestActive = false;
  private backtestPlaying = false;
  private backtestSpeed: BacktestSpeed = 10;
  private backtestCursorMs = 0;
  private lastReplayWallMs = Date.now();

  constructor() {
    // 10 Hz snapshot emitter & backtest replay clock
    setInterval(() => {
      if (this.backtestActive && this.backtestPlaying && this.backtestDataset) {
        const nowWall = Date.now();
        const dtWall = Math.min(250, Math.max(0, nowWall - this.lastReplayWallMs));
        this.lastReplayWallMs = nowWall;
        this.backtestCursorMs = Math.min(
          this.backtestDataset.endMs,
          this.backtestCursorMs + dtWall * this.backtestSpeed
        );
        if (this.backtestCursorMs >= this.backtestDataset.endMs) {
          this.backtestPlaying = false;
        }
        this.dirty = true;
      }

      if (this.dirty || Date.now() - this.lastEmitMs >= 500) {
        this.emitSnapshot();
      }
    }, 100);

    // 500ms EMA alignment updater (alpha = 0.1 per §6.5)
    setInterval(() => {
      this.updateEmaOffsets();
    }, 500);
  }

  private makeHealth(ex: ExId, enabled: boolean): ExchangeHealth {
    return {
      ex,
      status: enabled ? 'connecting' : 'disabled',
      enabled,
      delayMs: null,
      lastMsgAt: null,
      tradeCount: 0,
      bookReady: false,
      absent: enabled,
      coverage: createCoverage(),
    };
  }

  handleMessage(msg: WorkerInboundMessage): void {
    if (msg.type === 'backtest_load') {
      this.loadBacktestFromWorker(msg.startAtFootprint ?? true);
      this.emitSnapshot();
      return;
    }
    if (msg.type === 'backtest_play') {
      if (this.backtestDataset) {
        this.backtestActive = true;
        if (this.backtestCursorMs >= this.backtestDataset.endMs) {
          this.backtestCursorMs = this.backtestDataset.footprintStartMs;
        }
        this.backtestPlaying = true;
        this.lastReplayWallMs = Date.now();
        this.emitSnapshot();
      }
      return;
    }
    if (msg.type === 'backtest_pause') {
      this.backtestPlaying = false;
      this.emitSnapshot();
      return;
    }
    if (msg.type === 'backtest_seek') {
      if (this.backtestDataset) {
        this.backtestCursorMs = Math.max(
          this.backtestDataset.startMs,
          Math.min(this.backtestDataset.endMs, msg.cursorMs)
        );
        this.emitSnapshot();
      }
      return;
    }
    if (msg.type === 'backtest_step') {
      if (this.backtestDataset) {
        this.backtestPlaying = false;
        this.backtestCursorMs = Math.max(
          this.backtestDataset.startMs,
          Math.min(this.backtestDataset.endMs, this.backtestCursorMs + msg.deltaMs)
        );
        this.emitSnapshot();
      }
      return;
    }
    if (msg.type === 'backtest_speed') {
      this.backtestSpeed = msg.speed;
      this.lastReplayWallMs = Date.now();
      this.emitSnapshot();
      return;
    }
    if (msg.type === 'backtest_exit') {
      this.backtestActive = false;
      this.backtestPlaying = false;
      this.emitSnapshot();
      return;
    }
    if (msg.type === 'backtest_export_request') {
      const ds =
        this.backtestDataset ??
        captureBacktestDataset({
          symbol: this.symbol,
          refEx: this.refEx,
          baseStep: this.baseStep,
          enabledExchanges: ALL_EXCHANGES.filter((ex) => this.enabledExchanges[ex]),
          coverages: this.coverages,
          emaOffsets: this.emaOffsets,
          store: this.store,
          recordedTrades: this.recordedTrades,
          candlesByEx: this.candlesByEx,
        });
      const stamp = new Date(ds.capturedAt).toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const outMsg: WorkerOutboundMessage = {
        kind: 'backtest_export',
        filename: `oflow-backtest-${ds.symbol}-${stamp}.json`,
        json: serializeBacktestDataset(ds),
      };
      self.postMessage(outMsg);
      return;
    }
    if (msg.type === 'backtest_import') {
      try {
        const ds = deserializeBacktestDataset(msg.payload);
        this.backtestDataset = ds;
        this.backtestActive = true;
        this.backtestPlaying = false;
        this.backtestCursorMs = Math.min(ds.endMs, ds.footprintStartMs + 60_000);
        this.emitSnapshot();
      } catch (err) {
        const errMsg: WorkerOutboundMessage = {
          kind: 'backtest_error',
          error: err instanceof Error ? err.message : 'No se pudo importar el historial',
        };
        self.postMessage(errMsg);
      }
      return;
    }

    const symbolChanged = msg.symbol !== this.symbol;
    const prevEnabled = { ...this.enabledExchanges };

    this.symbol = msg.symbol;
    this.refEx = msg.refEx;
    this.timeframe = msg.timeframe;
    this.alignEnabled = msg.alignEnabled;
    this.domWindow = msg.domWindow;
    this.domStepMultiplier = msg.domStepMultiplier;
    this.domCenterPrice = msg.domCenterPrice;
    this.pxPerPriceUnit = msg.pxPerPriceUnit;
    this.visibleCandleCount = msg.visibleCandleCount;
    this.tpoMergedGroups = msg.tpoMergedGroups;
    this.enabledExchanges = { ...msg.enabledExchanges };

    if (msg.type === 'init' || symbolChanged) {
      if (symbolChanged && this.backtestActive) {
        this.backtestActive = false;
        this.backtestPlaying = false;
        this.backtestDataset = null;
      }
      this.resetForSymbol(msg.symbol);
    } else {
      for (const ex of ALL_EXCHANGES) {
        if (prevEnabled[ex] !== this.enabledExchanges[ex]) {
          if (this.enabledExchanges[ex]) {
            this.startFeed(ex);
          } else {
            this.stopFeed(ex);
          }
        }
      }
    }

    this.dirty = true;
    this.emitSnapshot();
  }

  private loadBacktestFromWorker(startAtFootprint: boolean): void {
    const enabledList = ALL_EXCHANGES.filter((ex) => this.enabledExchanges[ex]);
    const ds = captureBacktestDataset({
      symbol: this.symbol,
      refEx: this.refEx,
      baseStep: this.baseStep,
      enabledExchanges: enabledList,
      coverages: this.coverages,
      emaOffsets: this.emaOffsets,
      store: this.store,
      recordedTrades: this.recordedTrades,
      candlesByEx: this.candlesByEx,
    });
    this.backtestDataset = ds;
    this.backtestActive = true;
    this.backtestPlaying = false;
    const tfMs = timeframeToMs(this.timeframe);
    if (startAtFootprint) {
      this.backtestCursorMs = Math.min(ds.endMs, ds.footprintStartMs + tfMs);
    } else {
      this.backtestCursorMs = Math.min(ds.endMs, ds.startMs + tfMs * 6);
    }
    this.lastReplayWallMs = Date.now();
  }

  private resetForSymbol(symbol: SymbolId): void {
    for (const ex of ALL_EXCHANGES) {
      this.stopFeed(ex);
    }
    this.store.clear();
    this.recordedTrades = [];
    this.books = {};
    this.emaOffsets = {};
    this.lastTradeAt = {};
    this.lastPrice = null;
    this.baseStep = initialBaseStep(symbol);
    this.baseStepLocked = false;

    for (const ex of ALL_EXCHANGES) {
      this.coverages[ex] = createCoverage();
      this.candlesByEx[ex] = { '1m': [], '5m': [], '30m': [], '1h': [] };
      this.health[ex] = this.makeHealth(ex, this.enabledExchanges[ex]);
      if (this.enabledExchanges[ex]) {
        this.startFeed(ex);
      }
    }
  }

  private createFeed(ex: ExId) {
    const cb = {
      onTrades: (trades: Trade[], isHistorical = false) => this.onTrades(ex, trades, isHistorical),
      onBookUpdate: (book: BookState) => this.onBookUpdate(ex, book),
      onStatus: (status: ExchangeStatus, error?: string) => this.onStatus(ex, status, error),
      onLatency: (delayMs: number) => {
        this.health[ex].delayMs = delayMs;
        this.health[ex].lastMsgAt = Date.now();
        this.dirty = true;
      },
      onCandles: (tf: '1m' | '5m' | '30m' | '1h', candles: Candle[]) => {
        this.candlesByEx[ex][tf] = candles;
        if (candles.length > 0 && this.lastPrice === null) {
          this.setBaseStepFromPrice(candles[candles.length - 1].c);
        }
        this.dirty = true;
      },
      onCoverageHist: (fromMs: number, toMs: number) => {
        this.coverages[ex] = markHistoricalCoverage(this.coverages[ex], fromMs, toMs);
        this.health[ex].coverage = this.coverages[ex];
        this.dirty = true;
      },
    };

    switch (ex) {
      case 'okx':
        return new OkxFeed(this.symbol, cb);
      case 'binance':
        return new BinanceFeed(this.symbol, cb);
      case 'bybit':
        return new BybitFeed(this.symbol, cb);
      case 'hyper':
        return new HyperliquidFeed(this.symbol, cb);
    }
  }

  private startFeed(ex: ExId): void {
    this.stopFeed(ex);
    this.health[ex] = this.makeHealth(ex, true);
    const feed = this.createFeed(ex);
    this.feeds[ex] = feed;
    void feed.start();
  }

  private stopFeed(ex: ExId): void {
    const feed = this.feeds[ex];
    if (feed) {
      feed.stop();
      delete this.feeds[ex];
    }
    this.health[ex].status = 'disabled';
    this.health[ex].enabled = false;
    this.health[ex].bookReady = false;
    delete this.books[ex];
  }

  private setBaseStepFromPrice(price: number): void {
    if (this.baseStepLocked || !Number.isFinite(price) || price <= 0) return;
    this.baseStep = baseStepForPrice(price);
    this.baseStepLocked = true;
  }

  private onTrades(ex: ExId, trades: Trade[], isHistorical: boolean): void {
    if (trades.length === 0) return;
    const now = Date.now();
    for (const tr of trades) {
      if (!this.baseStepLocked) {
        this.setBaseStepFromPrice(tr.price);
      }
      addTradeToStore(this.store, tr, this.baseStep, 720, now);
      this.recordedTrades.push(tr);
      if (!isHistorical) {
        this.coverages[ex] = recordTradeCoverage(this.coverages[ex], tr.t);
        this.lastTradeAt[ex] = Math.max(this.lastTradeAt[ex] ?? 0, tr.t);
        if (tr.buy) this.sliceBuyVol += tr.qty;
        else this.sliceSellVol += tr.qty;
        if (ex === this.refEx || this.lastPrice === null) {
          this.lastPrice = tr.price;
        }
      }
    }

    if (isHistorical) {
      this.recordedTrades.sort((a, b) => a.t - b.t);
    }

    // Trim oldest whole minutes if recordedTrades exceeds MAX_RECORDED_TRADES
    if (this.recordedTrades.length > MAX_RECORDED_TRADES) {
      const excess = this.recordedTrades.length - MAX_RECORDED_TRADES;
      const cutoffMin = Math.floor(this.recordedTrades[excess].t / 60_000) * 60_000 + 60_000;
      let dropCount = excess;
      while (dropCount < this.recordedTrades.length && this.recordedTrades[dropCount].t < cutoffMin) {
        dropCount++;
      }
      if (dropCount < this.recordedTrades.length) {
        this.recordedTrades.splice(0, dropCount);
      } else {
        this.recordedTrades.splice(0, excess);
      }
    }

    this.health[ex].tradeCount += trades.length;
    this.health[ex].absent = false;
    this.health[ex].lastMsgAt = now;
    this.health[ex].coverage = this.coverages[ex];
    this.dirty = true;
  }

  private onBookUpdate(ex: ExId, book: BookState): void {
    this.books[ex] = book;
    this.health[ex].bookReady = book.ready;
    this.health[ex].absent = false;
    this.health[ex].lastMsgAt = Date.now();
    if (this.lastPrice === null && book.ready) {
      const bbo = getBestBidAsk(book);
      if (bbo.mid !== null) {
        this.lastPrice = bbo.mid;
        this.setBaseStepFromPrice(bbo.mid);
      }
    }
    this.dirty = true;
  }

  private onStatus(ex: ExId, status: ExchangeStatus, error?: string): void {
    this.health[ex].status = status;
    this.health[ex].error = error;
    if (status === 'reconnecting' || status === 'down') {
      this.coverages[ex] = markDownCoverage(this.coverages[ex], this.lastTradeAt[ex], Date.now());
      this.health[ex].coverage = this.coverages[ex];
    }
    this.dirty = true;
  }

  private updateEmaOffsets(): void {
    const refBook = this.books[this.refEx];
    const refMid = refBook ? getBestBidAsk(refBook).mid : null;
    if (refMid === null) return;

    for (const ex of ALL_EXCHANGES) {
      if (ex === this.refEx || !this.enabledExchanges[ex]) continue;
      const b = this.books[ex];
      if (!b || !b.ready) continue;
      const mid = getBestBidAsk(b).mid;
      if (mid === null) continue;
      const instant = refMid - mid;
      this.emaOffsets[ex] = updateAlignmentEma(this.emaOffsets[ex], instant, 0.1);
    }
  }

  private pickRefCandles(tf: '1m' | '5m' | '30m' | '1h'): Candle[] {
    if (this.candlesByEx[this.refEx][tf].length > 0) {
      return this.candlesByEx[this.refEx][tf];
    }
    for (const ex of ALL_EXCHANGES) {
      if (this.enabledExchanges[ex] && this.candlesByEx[ex][tf].length > 0) {
        return this.candlesByEx[ex][tf];
      }
    }
    return [];
  }

  private buildHistoryStats(): WorkerHistoryStats {
    const bounds = computeHistoryBounds({
      store: this.store,
      recordedTrades: this.recordedTrades,
      candlesByEx: this.candlesByEx,
      refEx: this.refEx,
    });
    return {
      minutes: this.store.size,
      trades: this.recordedTrades.length,
      candles1m: bounds.candleCount1m,
      candles5m: bounds.candleCount5m,
      earliestMs: bounds.startMs,
      footprintEarliestMs: bounds.footprintStartMs,
      latestMs: bounds.endMs,
    };
  }

  private emitSnapshot(): void {
    const now = Date.now();
    this.dirty = false;
    this.lastEmitMs = now;
    pruneTradeStore(this.store, now, 720);

    const historyStats = this.buildHistoryStats();
    const healthSnapshot: Record<ExId, ExchangeHealth> = {
      okx: { ...this.health.okx },
      binance: { ...this.health.binance },
      bybit: { ...this.health.bybit },
      hyper: { ...this.health.hyper },
    };

    if (this.backtestActive && this.backtestDataset) {
      const replaySnap = buildBacktestSnapshot(this.backtestDataset, this.backtestCursorMs, {
        refEx: this.refEx,
        timeframe: this.timeframe,
        alignEnabled: this.alignEnabled,
        domWindow: this.domWindow,
        domStepMultiplier: this.domStepMultiplier,
        domCenterPrice: this.domCenterPrice,
        pxPerPriceUnit: this.pxPerPriceUnit,
        visibleCandleCount: this.visibleCandleCount,
        tpoMergedGroups: this.tpoMergedGroups,
        enabledExchanges: this.enabledExchanges,
        playing: this.backtestPlaying,
        speed: this.backtestSpeed,
        health: healthSnapshot,
        historyStats,
      });
      self.postMessage(replaySnap);
      return;
    }

    const enabledList = ALL_EXCHANGES.filter((ex) => this.enabledExchanges[ex]);
    const refPrice = this.lastPrice ?? (this.symbol === 'BTC' ? 95000 : this.symbol === 'ETH' ? 3200 : 200);
    const cellStep = autoCellStep(this.pxPerPriceUnit, this.baseStep, 14);
    const tpoStep = autoTpoStep(refPrice);
    const domStep = Number((this.baseStep * Math.max(1, this.domStepMultiplier)).toPrecision(10));

    const tfMs = timeframeToMs(this.timeframe);
    const refCandles1m = this.pickRefCandles('1m');
    const refCandles5m = this.pickRefCandles('5m');
    const refCandles30m = this.pickRefCandles('30m');
    const refCandles1h = this.pickRefCandles('1h');
    const refFootprintBase = this.timeframe === '1m' ? refCandles1m : refCandles5m;

    const allFootprint = buildFootprintCandles({
      store: this.store,
      baseStep: this.baseStep,
      cellStep,
      timeframeMs: tfMs,
      enabledExchanges: enabledList,
      coverages: this.coverages,
      refCandles: refFootprintBase,
      alignEnabled: this.alignEnabled,
      emaOffsets: this.emaOffsets,
      refEx: this.refEx,
    });

    const visibleFootprint = allFootprint.slice(-Math.max(4, this.visibleCandleCount));
    const cvd = computeVisibleCvd(visibleFootprint);

    const tpo = buildDailyTpoProfiles(refCandles30m, tpoStep, this.tpoMergedGroups);
    const levels = computeKeyLevels({
      nowMs: now,
      candles30m: refCandles30m,
      candles5m: refCandles5m,
      candles1h: refCandles1h,
      step: tpoStep,
    });

    const dom = aggregateDom({
      books: this.books,
      enabledExchanges: enabledList,
      refEx: this.refEx,
      step: domStep,
      baseStep: this.baseStep,
      alignEnabled: this.alignEnabled,
      emaOffsets: this.emaOffsets,
      store: this.store,
      windowStartMs: now - domWindowToMs(this.domWindow),
      nowMs: now,
      visibleLevelsEachSide: 45,
      centerPrice: this.domCenterPrice,
    });

    const absentExchanges = enabledList.filter((ex) => this.health[ex].absent);

    let liquiditySlice: LiquidityHeatColumn | null = null;
    if (dom.midRef !== null && dom.rows.length > 0) {
      const bids: [number, number][] = [];
      const asks: [number, number][] = [];
      for (const r of dom.rows) {
        if (r.bid > 0) bids.push([r.price, r.bid]);
        if (r.ask > 0) asks.push([r.price, r.ask]);
      }
      liquiditySlice = {
        t: now,
        mid: dom.midRef,
        bids,
        asks,
        buyVol: this.sliceBuyVol,
        sellVol: this.sliceSellVol,
      };
      this.sliceBuyVol = 0;
      this.sliceSellVol = 0;
    }

    const snapshot: WorkerSnapshot = {
      symbol: this.symbol,
      refEx: this.refEx,
      timeframe: this.timeframe,
      baseStep: this.baseStep,
      cellStep,
      tpoStep,
      domStep,
      alignEnabled: this.alignEnabled,
      domWindow: this.domWindow,
      lastPrice: this.lastPrice,
      footprint: visibleFootprint,
      cvd,
      tpo,
      levels,
      dom,
      liquiditySlice,
      health: healthSnapshot,
      absentExchanges,
      ts: now,
      historyStats,
    };

    self.postMessage(snapshot);
  }
}

const engine = new MarketWorkerEngine();

self.onmessage = (ev: MessageEvent<WorkerInboundMessage>) => {
  engine.handleMessage(ev.data);
};
