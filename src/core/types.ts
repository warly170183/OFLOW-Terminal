import type { TitanConfig } from '../integration/titanProtocol';

export type ExId = 'okx' | 'binance' | 'bybit' | 'hyper';

export type SymbolId = 'BTC' | 'ETH' | 'SOL';

export type FootprintTimeframe = '1m' | '5m' | '15m';

export type FootprintMode = 'bid_ask' | 'delta' | 'volume';

export type ChartType =
  | 'footprint'
  | 'candles'
  | 'hollow_candles'
  | 'heikin_ashi'
  | 'session_vp';

export type DrawingTool = 'cursor' | 'hline' | 'trend' | 'rect' | 'text';

export type WorkspaceTab =
  | 'terminal'
  | 'liquidation'
  | 'liquidity'
  | 'positioning'
  | 'markets'
  | 'fed'
  | 'heatmap'
  | 'architecture'
  | 'manual';

export type UnitMode = 'base' | 'usd';

export type DomWindow = '1m' | '5m' | '15m' | 'all';

export interface Trade {
  ex: ExId;
  t: number; // UTC ms
  price: number;
  qty: number; // base currency
  buy: boolean; // true = aggressive buyer
}

export interface Candle {
  t: number; // UTC ms open time
  o: number;
  h: number;
  l: number;
  c: number;
  v: number; // base currency volume
}

export interface BookState {
  bids: Map<number, number>;
  asks: Map<number, number>;
  ready: boolean;
}

export interface Coverage {
  from?: number;
  gaps: [number, number][];
  downSince?: number;
}

// minuteMs -> exchange -> basePriceIdx -> [aggressiveSell, aggressiveBuy]
export type TradeStore = Map<number, Partial<Record<ExId, Map<number, [number, number]>>>>;

export type ExchangeStatus = 'connecting' | 'live' | 'reconnecting' | 'down' | 'disabled';

export interface ExchangeHealth {
  ex: ExId;
  status: ExchangeStatus;
  enabled: boolean;
  delayMs: number | null;
  lastMsgAt: number | null;
  tradeCount: number;
  bookReady: boolean;
  absent: boolean;
  error?: string;
  coverage: Coverage;
}

export interface FootprintRow {
  price: number;
  sell: number;
  buy: number;
  vol: number;
  delta: number;
  buyImbalance: boolean;
  sellImbalance: boolean;
}

export interface CandleCoverageSummary {
  covered: number;
  total: number;
  complete: boolean;
  missing: ExId[];
}

export interface FootprintCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  delta: number;
  pocPrice: number | null;
  rows: FootprintRow[];
  coverage: CandleCoverageSummary;
}

export interface TpoLetterEntry {
  letter: string;
  day: string;
  periodIdx: number;
}

export interface TpoRow {
  price: number;
  entries: TpoLetterEntry[];
  count: number;
  inVa: boolean;
  isPoc: boolean;
  isSinglePrint: boolean;
}

export interface TpoProfile {
  id: string;
  label: string;
  days: string[];
  startTime: number;
  endTime: number;
  high: number;
  low: number;
  open: number;
  close: number;
  poc: number | null;
  vah: number | null;
  val: number | null;
  ibHigh: number | null;
  ibLow: number | null;
  totalTpos: number;
  rows: TpoRow[];
}

export interface KeyLevels {
  pdHigh: number | null;
  pdLow: number | null;
  dVwap: number | null;
  pwVwap: number | null;
  dPoc: number | null;
}

export interface DomRow {
  price: number;
  vol: number;
  bid: number;
  ask: number;
  sell: number;
  buy: number;
  isBestBid: boolean;
  isBestAsk: boolean;
}

export interface DomSnapshot {
  step: number;
  bestBid: number | null;
  bestAsk: number | null;
  midRef: number | null;
  rows: DomRow[];
  offsets: Partial<Record<ExId, { instant: number; ema: number }>>;
}

export interface LiquidityHeatColumn {
  t: number;
  mid: number;
  bids: [number, number][]; // [price, qty]
  asks: [number, number][];
  buyVol: number;
  sellVol: number;
}

export type BacktestSpeed = 0.5 | 1 | 2 | 5 | 10 | 30 | 60 | 120;

export interface WorkerHistoryStats {
  minutes: number;
  trades: number;
  candles1m: number;
  candles5m: number;
  earliestMs: number | null;
  footprintEarliestMs: number | null;
  latestMs: number | null;
}

export interface BacktestStatus {
  active: boolean;
  loaded: boolean;
  playing: boolean;
  speed: BacktestSpeed;
  symbol: SymbolId | null;
  startMs: number;
  footprintStartMs: number;
  endMs: number;
  cursorMs: number;
  tradeCount: number;
  minuteCount: number;
  candleCount: number;
  capturedAt: number;
}

export interface WorkerSnapshot {
  symbol: SymbolId;
  refEx: ExId;
  timeframe: FootprintTimeframe;
  baseStep: number;
  cellStep: number;
  tpoStep: number;
  domStep: number;
  alignEnabled: boolean;
  domWindow: DomWindow;
  lastPrice: number | null;
  footprint: FootprintCandle[];
  cvd: (number | null)[];
  tpo: TpoProfile[];
  levels: KeyLevels;
  dom: DomSnapshot;
  liquiditySlice: LiquidityHeatColumn | null;
  health: Record<ExId, ExchangeHealth>;
  absentExchanges: ExId[];
  ts: number;
  historyStats?: WorkerHistoryStats;
  backtest?: BacktestStatus;
}

export interface TrendDrawing {
  id: string;
  type: 'trend';
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  color?: string;
}

export interface RectDrawing {
  id: string;
  type: 'rect';
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  label?: string;
  color?: string;
}

export interface TextDrawing {
  id: string;
  type: 'text';
  t: number;
  p: number;
  text: string;
  color?: string;
}

export type ChartDrawing = TrendDrawing | RectDrawing | TextDrawing;

export interface PriceAlert {
  id: string;
  symbol: SymbolId;
  price: number;
  condition: 'above' | 'below';
  note?: string;
  triggered: boolean;
  createdAt: number;
}

export interface LayoutVisibility {
  footprint: boolean;
  tpo: boolean;
  dom: boolean;
}

export interface UserSettings {
  symbol: SymbolId;
  refEx: ExId;
  timeframe: FootprintTimeframe;
  footprintMode: FootprintMode;
  chartType: ChartType;
  unitMode: UnitMode;
  alignEnabled: boolean;
  domWindow: DomWindow;
  tpoShowLetters: boolean;
  tpoMergedGroups: string[][];
  enabledExchanges: Record<ExId, boolean>;
  horizontalLines: Record<SymbolId, number[]>;
  drawings: Record<SymbolId, ChartDrawing[]>;
  alerts: PriceAlert[];
  journalNotes: string[];
  layout: LayoutVisibility;
  domStepMultiplier: number;
  titan: TitanConfig;
}
