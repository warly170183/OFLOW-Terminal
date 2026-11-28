import type { BacktestClosedTrade, BacktestPosition } from '../core/backtest';
import type {
  BacktestSpeed,
  ChartDrawing,
  ExId,
  FootprintTimeframe,
  PriceAlert,
  SymbolId,
  WorkerSnapshot,
  WorkspaceTab,
} from '../core/types';

export const TITAN_BRIDGE_VERSION = '1.0.0';
export const TITAN_PROTOCOL_ID = 'oflow-titan-v1';
export const TITAN_BROADCAST_CHANNEL = 'oflow-titan-v1';
export const TITAN_CUSTOM_EVENT = 'oflow:titan';

export interface TitanStreamFlags {
  orderflow: boolean;
  levels: boolean;
  alertsAndDrawings: boolean;
  backtest: boolean;
}

export interface TitanConfig {
  enabled: boolean;
  targetOrigin: string;
  allowedOrigins: string[];
  streams: TitanStreamFlags;
}

export const DEFAULT_TITAN_CONFIG: TitanConfig = {
  enabled: true,
  targetOrigin: '*',
  allowedOrigins: ['*'],
  streams: {
    orderflow: true,
    levels: true,
    alertsAndDrawings: true,
    backtest: true,
  },
};

export interface TitanTelemetryPacket {
  protocol: typeof TITAN_PROTOCOL_ID;
  version: string;
  type: 'oflow:market_telemetry';
  ts: number;
  mode: 'live' | 'backtest';
  symbol: SymbolId;
  refEx: ExId;
  timeframe: FootprintTimeframe;
  lastPrice: number | null;
  footprint?: {
    candleTime: number;
    o: number;
    h: number;
    l: number;
    c: number;
    v: number;
    delta: number;
    pocPrice: number | null;
    buyImbalancePrices: number[];
    sellImbalancePrices: number[];
    cvdLatest: number | null;
    coverage: { covered: number; total: number; complete: boolean };
  } | null;
  levels?: {
    pdHigh: number | null;
    pdLow: number | null;
    dVwap: number | null;
    pwVwap: number | null;
    dPoc: number | null;
    tpoPoc: number | null;
    tpoVah: number | null;
    tpoVal: number | null;
    tpoIbHigh: number | null;
    tpoIbLow: number | null;
  };
  dom?: {
    bestBid: number | null;
    bestAsk: number | null;
    midRef: number | null;
    topBidWall: { price: number; qty: number } | null;
    topAskWall: { price: number; qty: number } | null;
  };
  health: Record<ExId, { status: string; delayMs: number | null; absent: boolean }>;
}

export type OfowOutboundEvent =
  | TitanTelemetryPacket
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:ready';
      ts: number;
      capabilities: string[];
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:pong';
      ts: number;
      nonce?: string;
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:alert_triggered';
      ts: number;
      symbol: SymbolId;
      price: number;
      alert: PriceAlert;
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:drawing_added';
      ts: number;
      symbol: SymbolId;
      drawing: { kind: 'hline'; price: number } | ChartDrawing;
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:backtest_trade';
      ts: number;
      action: 'open' | 'close';
      symbol: SymbolId;
      trade: BacktestPosition | BacktestClosedTrade;
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      version: string;
      type: 'oflow:ack';
      ts: number;
      commandType: string;
      ok: boolean;
      detail?: string;
    };

export type TitanInboundCommand =
  | { protocol: typeof TITAN_PROTOCOL_ID; type: 'titan:hello'; nonce?: string }
  | { protocol: typeof TITAN_PROTOCOL_ID; type: 'titan:ping'; nonce?: string }
  | { protocol: typeof TITAN_PROTOCOL_ID; type: 'titan:request_snapshot' }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      type: 'titan:set_context';
      payload: {
        symbol?: SymbolId;
        refEx?: ExId;
        timeframe?: FootprintTimeframe;
        alignEnabled?: boolean;
        activeTab?: WorkspaceTab;
      };
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      type: 'titan:draw_level';
      payload: {
        symbol?: SymbolId;
        kind: 'hline' | 'rect';
        price?: number;
        priceTop?: number;
        priceBottom?: number;
        label?: string;
        color?: string;
      };
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      type: 'titan:create_alert';
      payload: {
        symbol?: SymbolId;
        price: number;
        condition: 'above' | 'below';
        note?: string;
      };
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      type: 'titan:focus_price';
      payload: { price: number | null };
    }
  | {
      protocol: typeof TITAN_PROTOCOL_ID;
      type: 'titan:backtest_control';
      payload: { action: 'load' | 'play' | 'pause' | 'exit'; speed?: BacktestSpeed };
    };

export function isOriginAllowed(origin: string, allowedOrigins: string[]): boolean {
  if (!allowedOrigins || allowedOrigins.length === 0) return true;
  if (allowedOrigins.includes('*')) return true;
  if (!origin || origin === 'null') return false;
  return allowedOrigins.includes(origin);
}

const VALID_SYMBOLS = new Set<SymbolId>(['BTC', 'ETH', 'SOL']);
const VALID_EX = new Set<ExId>(['okx', 'binance', 'bybit', 'hyper']);
const VALID_TFS = new Set<FootprintTimeframe>(['1m', '5m', '15m']);
const VALID_TABS = new Set<WorkspaceTab>([
  'terminal',
  'liquidation',
  'liquidity',
  'positioning',
  'markets',
  'fed',
  'heatmap',
  'architecture',
  'manual',
]);
const VALID_SPEEDS = new Set<BacktestSpeed>([0.5, 1, 2, 5, 10, 30, 60, 120]);

export function parseTitanInboundCommand(raw: unknown): TitanInboundCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.protocol !== TITAN_PROTOCOL_ID || typeof obj.type !== 'string') return null;

  switch (obj.type) {
    case 'titan:hello':
    case 'titan:ping':
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: obj.type,
        nonce: typeof obj.nonce === 'string' ? obj.nonce : undefined,
      };
    case 'titan:request_snapshot':
      return { protocol: TITAN_PROTOCOL_ID, type: 'titan:request_snapshot' };
    case 'titan:set_context': {
      const p = (obj.payload ?? {}) as Record<string, unknown>;
      if (typeof p !== 'object' || p === null) return null;
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:set_context',
        payload: {
          symbol: VALID_SYMBOLS.has(p.symbol as SymbolId) ? (p.symbol as SymbolId) : undefined,
          refEx: VALID_EX.has(p.refEx as ExId) ? (p.refEx as ExId) : undefined,
          timeframe: VALID_TFS.has(p.timeframe as FootprintTimeframe)
            ? (p.timeframe as FootprintTimeframe)
            : undefined,
          alignEnabled: typeof p.alignEnabled === 'boolean' ? p.alignEnabled : undefined,
          activeTab: VALID_TABS.has(p.activeTab as WorkspaceTab)
            ? (p.activeTab as WorkspaceTab)
            : undefined,
        },
      };
    }
    case 'titan:draw_level': {
      const p = (obj.payload ?? {}) as Record<string, unknown>;
      if (p.kind !== 'hline' && p.kind !== 'rect') return null;
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:draw_level',
        payload: {
          symbol: VALID_SYMBOLS.has(p.symbol as SymbolId) ? (p.symbol as SymbolId) : undefined,
          kind: p.kind,
          price: typeof p.price === 'number' && Number.isFinite(p.price) ? p.price : undefined,
          priceTop:
            typeof p.priceTop === 'number' && Number.isFinite(p.priceTop) ? p.priceTop : undefined,
          priceBottom:
            typeof p.priceBottom === 'number' && Number.isFinite(p.priceBottom)
              ? p.priceBottom
              : undefined,
          label: typeof p.label === 'string' ? p.label.slice(0, 60) : undefined,
          color: typeof p.color === 'string' ? p.color.slice(0, 32) : undefined,
        },
      };
    }
    case 'titan:create_alert': {
      const p = (obj.payload ?? {}) as Record<string, unknown>;
      if (typeof p.price !== 'number' || !Number.isFinite(p.price)) return null;
      if (p.condition !== 'above' && p.condition !== 'below') return null;
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:create_alert',
        payload: {
          symbol: VALID_SYMBOLS.has(p.symbol as SymbolId) ? (p.symbol as SymbolId) : undefined,
          price: p.price,
          condition: p.condition,
          note: typeof p.note === 'string' ? p.note.slice(0, 80) : undefined,
        },
      };
    }
    case 'titan:focus_price': {
      const p = (obj.payload ?? {}) as Record<string, unknown>;
      if (p.price !== null && (typeof p.price !== 'number' || !Number.isFinite(p.price))) return null;
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:focus_price',
        payload: { price: p.price },
      };
    }
    case 'titan:backtest_control': {
      const p = (obj.payload ?? {}) as Record<string, unknown>;
      if (p.action !== 'load' && p.action !== 'play' && p.action !== 'pause' && p.action !== 'exit') {
        return null;
      }
      return {
        protocol: TITAN_PROTOCOL_ID,
        type: 'titan:backtest_control',
        payload: {
          action: p.action,
          speed: VALID_SPEEDS.has(p.speed as BacktestSpeed) ? (p.speed as BacktestSpeed) : undefined,
        },
      };
    }
    default:
      return null;
  }
}

export function buildTitanTelemetry(
  snapshot: WorkerSnapshot,
  streams: TitanStreamFlags
): TitanTelemetryPacket {
  const lastCandle = snapshot.footprint[snapshot.footprint.length - 1] ?? null;
  const latestCvd =
    snapshot.cvd.length > 0 ? snapshot.cvd[snapshot.cvd.length - 1] : null;
  const latestTpo = snapshot.tpo[snapshot.tpo.length - 1] ?? null;

  let topBidWall: { price: number; qty: number } | null = null;
  let topAskWall: { price: number; qty: number } | null = null;
  for (const row of snapshot.dom.rows) {
    if (row.bid > 0 && (!topBidWall || row.bid > topBidWall.qty)) {
      topBidWall = { price: row.price, qty: row.bid };
    }
    if (row.ask > 0 && (!topAskWall || row.ask > topAskWall.qty)) {
      topAskWall = { price: row.price, qty: row.ask };
    }
  }

  const packet: TitanTelemetryPacket = {
    protocol: TITAN_PROTOCOL_ID,
    version: TITAN_BRIDGE_VERSION,
    type: 'oflow:market_telemetry',
    ts: snapshot.ts,
    mode: snapshot.backtest?.active ? 'backtest' : 'live',
    symbol: snapshot.symbol,
    refEx: snapshot.refEx,
    timeframe: snapshot.timeframe,
    lastPrice: snapshot.lastPrice,
    health: {
      okx: {
        status: snapshot.health.okx.status,
        delayMs: snapshot.health.okx.delayMs,
        absent: snapshot.health.okx.absent,
      },
      binance: {
        status: snapshot.health.binance.status,
        delayMs: snapshot.health.binance.delayMs,
        absent: snapshot.health.binance.absent,
      },
      bybit: {
        status: snapshot.health.bybit.status,
        delayMs: snapshot.health.bybit.delayMs,
        absent: snapshot.health.bybit.absent,
      },
      hyper: {
        status: snapshot.health.hyper.status,
        delayMs: snapshot.health.hyper.delayMs,
        absent: snapshot.health.hyper.absent,
      },
    },
  };

  if (streams.orderflow) {
    packet.footprint = lastCandle
      ? {
          candleTime: lastCandle.t,
          o: lastCandle.o,
          h: lastCandle.h,
          l: lastCandle.l,
          c: lastCandle.c,
          v: lastCandle.v,
          delta: lastCandle.delta,
          pocPrice: lastCandle.pocPrice,
          buyImbalancePrices: lastCandle.rows.filter((r) => r.buyImbalance).map((r) => r.price),
          sellImbalancePrices: lastCandle.rows.filter((r) => r.sellImbalance).map((r) => r.price),
          cvdLatest: latestCvd,
          coverage: {
            covered: lastCandle.coverage.covered,
            total: lastCandle.coverage.total,
            complete: lastCandle.coverage.complete,
          },
        }
      : null;

    packet.dom = {
      bestBid: snapshot.dom.bestBid,
      bestAsk: snapshot.dom.bestAsk,
      midRef: snapshot.dom.midRef,
      topBidWall,
      topAskWall,
    };
  }

  if (streams.levels) {
    packet.levels = {
      pdHigh: snapshot.levels.pdHigh,
      pdLow: snapshot.levels.pdLow,
      dVwap: snapshot.levels.dVwap,
      pwVwap: snapshot.levels.pwVwap,
      dPoc: snapshot.levels.dPoc,
      tpoPoc: latestTpo?.poc ?? null,
      tpoVah: latestTpo?.vah ?? null,
      tpoVal: latestTpo?.val ?? null,
      tpoIbHigh: latestTpo?.ibHigh ?? null,
      tpoIbLow: latestTpo?.ibLow ?? null,
    };
  }

  return packet;
}

export const TITAN_PROTOCOL_CONTRACT = {
  protocol: TITAN_PROTOCOL_ID,
  version: TITAN_BRIDGE_VERSION,
  transports: [
    'window.postMessage (parent/opener iframe)',
    `BroadcastChannel("${TITAN_BROADCAST_CHANNEL}")`,
    `window.CustomEvent("${TITAN_CUSTOM_EVENT}")`,
    'window.__OFLOW_TITAN_BRIDGE__',
  ],
  outboundEvents: [
    'oflow:ready',
    'oflow:pong',
    'oflow:market_telemetry',
    'oflow:alert_triggered',
    'oflow:drawing_added',
    'oflow:backtest_trade',
    'oflow:ack',
  ],
  inboundCommands: [
    'titan:hello',
    'titan:ping',
    'titan:request_snapshot',
    'titan:set_context',
    'titan:draw_level',
    'titan:create_alert',
    'titan:focus_price',
    'titan:backtest_control',
  ],
};
