import {
  isOriginAllowed,
  parseTitanInboundCommand,
  TITAN_BRIDGE_VERSION,
  TITAN_BROADCAST_CHANNEL,
  TITAN_CUSTOM_EVENT,
  TITAN_PROTOCOL_ID,
  type OfowOutboundEvent,
  type TitanConfig,
  type TitanInboundCommand,
  type TitanTelemetryPacket,
} from './titanProtocol';

export interface TitanLogEntry {
  id: string;
  direction: 'outbound' | 'inbound';
  channel: 'postMessage' | 'broadcast' | 'sdk' | 'internal';
  type: string;
  ts: number;
  summary: string;
  payload: unknown;
}

export interface GlobalOflowTitanHandle {
  protocol: string;
  version: string;
  getLatestTelemetry: () => TitanTelemetryPacket | null;
  dispatchCommand: (cmd: unknown) => boolean;
  subscribe: (fn: (ev: OfowOutboundEvent) => void) => () => void;
}

declare global {
  interface Window {
    __OFLOW_TITAN_BRIDGE__?: GlobalOflowTitanHandle;
  }
}

export class TitanBridgeClient {
  private config: TitanConfig;
  private channel: BroadcastChannel | null = null;
  private latestTelemetry: TitanTelemetryPacket | null = null;
  private logs: TitanLogEntry[] = [];
  private listeners = new Set<(ev: OfowOutboundEvent) => void>();
  private logListeners = new Set<() => void>();
  private onCommand: (cmd: TitanInboundCommand, sourceChannel: TitanLogEntry['channel']) => void;
  private attached = false;

  constructor(
    initialConfig: TitanConfig,
    onCommand: (cmd: TitanInboundCommand, sourceChannel: TitanLogEntry['channel']) => void
  ) {
    this.config = initialConfig;
    this.onCommand = onCommand;
  }

  updateConfig(next: TitanConfig): void {
    this.config = next;
  }

  getStatus(): {
    enabled: boolean;
    embeddedInIframe: boolean;
    hasOpener: boolean;
    broadcastSupported: boolean;
    latestTelemetry: TitanTelemetryPacket | null;
    logs: TitanLogEntry[];
  } {
    return {
      enabled: this.config.enabled,
      embeddedInIframe: typeof window !== 'undefined' && window.parent !== window,
      hasOpener: typeof window !== 'undefined' && Boolean(window.opener),
      broadcastSupported: typeof BroadcastChannel !== 'undefined',
      latestTelemetry: this.latestTelemetry,
      logs: this.logs,
    };
  }

  subscribeLogs(fn: () => void): () => void {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  private pushLog(entry: Omit<TitanLogEntry, 'id'>): void {
    this.logs = [
      { ...entry, id: `tl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}` },
      ...this.logs,
    ].slice(0, 25);
    for (const fn of this.logListeners) fn();
  }

  start(): void {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;

    window.addEventListener('message', this.handleWindowMessage);

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        this.channel = new BroadcastChannel(TITAN_BROADCAST_CHANNEL);
        this.channel.onmessage = (ev: MessageEvent) => {
          this.handleRawInbound(ev.data, 'broadcast');
        };
      } catch {
        this.channel = null;
      }
    }

    window.__OFLOW_TITAN_BRIDGE__ = {
      protocol: TITAN_PROTOCOL_ID,
      version: TITAN_BRIDGE_VERSION,
      getLatestTelemetry: () => this.latestTelemetry,
      dispatchCommand: (raw: unknown) => this.handleRawInbound(raw, 'sdk'),
      subscribe: (fn: (ev: OfowOutboundEvent) => void) => {
        this.listeners.add(fn);
        return () => this.listeners.delete(fn);
      },
    };

    this.emit({
      protocol: TITAN_PROTOCOL_ID,
      version: TITAN_BRIDGE_VERSION,
      type: 'oflow:ready',
      ts: Date.now(),
      capabilities: [
        'market_telemetry',
        'footprint_imbalances',
        'tpo_levels',
        'dom_walls',
        'alerts_sync',
        'drawings_sync',
        'backtest_control',
      ],
    });
  }

  stop(): void {
    if (!this.attached || typeof window === 'undefined') return;
    this.attached = false;
    window.removeEventListener('message', this.handleWindowMessage);
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (window.__OFLOW_TITAN_BRIDGE__) {
      delete window.__OFLOW_TITAN_BRIDGE__;
    }
  }

  private handleWindowMessage = (ev: MessageEvent): void => {
    if (!this.config.enabled) return;
    if (!isOriginAllowed(ev.origin, this.config.allowedOrigins)) return;
    this.handleRawInbound(ev.data, 'postMessage');
  };

  simulateInbound(cmd: TitanInboundCommand): boolean {
    return this.handleRawInbound(cmd, 'internal');
  }

  private handleRawInbound(raw: unknown, sourceChannel: TitanLogEntry['channel']): boolean {
    if (!this.config.enabled) return false;
    const cmd = parseTitanInboundCommand(raw);
    if (!cmd) return false;

    this.pushLog({
      direction: 'inbound',
      channel: sourceChannel,
      type: cmd.type,
      ts: Date.now(),
      summary: this.summarizeInbound(cmd),
      payload: cmd,
    });

    this.onCommand(cmd, sourceChannel);
    return true;
  }

  emit(event: OfowOutboundEvent): void {
    if (!this.config.enabled) return;

    if (event.type === 'oflow:market_telemetry') {
      this.latestTelemetry = event;
    }

    const targetOrigin = this.config.targetOrigin || '*';
    if (typeof window !== 'undefined') {
      if (window.parent && window.parent !== window) {
        try {
          window.parent.postMessage(event, targetOrigin);
        } catch {
          // Ignore origin mismatch errors
        }
      }
      if (window.opener) {
        try {
          window.opener.postMessage(event, targetOrigin);
        } catch {
          // Ignore origin mismatch errors
        }
      }
      try {
        window.dispatchEvent(new CustomEvent(TITAN_CUSTOM_EVENT, { detail: event }));
      } catch {
        // Ignore
      }
    }

    if (this.channel) {
      try {
        this.channel.postMessage(event);
      } catch {
        // Ignore
      }
    }

    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Ignore subscriber error
      }
    }

    // Log meaningful events (throttle telemetry logs so log table stays readable)
    const shouldLog =
      event.type !== 'oflow:market_telemetry' ||
      this.logs.length === 0 ||
      this.logs[0].type !== 'oflow:market_telemetry' ||
      Date.now() - this.logs[0].ts > 4000;

    if (shouldLog) {
      this.pushLog({
        direction: 'outbound',
        channel: typeof window !== 'undefined' && window.parent !== window ? 'postMessage' : 'broadcast',
        type: event.type,
        ts: event.ts,
        summary: this.summarizeOutbound(event),
        payload: event,
      });
    } else {
      for (const fn of this.logListeners) fn();
    }
  }

  private summarizeInbound(cmd: TitanInboundCommand): string {
    switch (cmd.type) {
      case 'titan:set_context':
        return `Contexto: ${cmd.payload.symbol ?? '—'} ${cmd.payload.timeframe ?? ''} ${cmd.payload.activeTab ?? ''}`.trim();
      case 'titan:draw_level':
        return `Dibujar ${cmd.payload.kind}: ${cmd.payload.price ?? `${cmd.payload.priceBottom}-${cmd.payload.priceTop}`}`;
      case 'titan:create_alert':
        return `Alerta ${cmd.payload.condition} ${cmd.payload.price}`;
      case 'titan:focus_price':
        return `Centrar DOM en ${cmd.payload.price ?? 'vivo'}`;
      case 'titan:backtest_control':
        return `Backtest: ${cmd.payload.action}`;
      default:
        return cmd.type;
    }
  }

  private summarizeOutbound(ev: OfowOutboundEvent): string {
    switch (ev.type) {
      case 'oflow:market_telemetry':
        return `${ev.symbol} ${ev.timeframe} (${ev.mode}) · ${ev.lastPrice ?? '—'} · Δ ${ev.footprint?.delta.toFixed(2) ?? '—'}`;
      case 'oflow:alert_triggered':
        return `Alerta disparada ${ev.symbol} @ ${ev.price}`;
      case 'oflow:drawing_added':
        return `Dibujo sincronizado en ${ev.symbol}`;
      case 'oflow:backtest_trade':
        return `Backtest ${ev.action} ${ev.symbol}`;
      case 'oflow:ack':
        return `ACK ${ev.commandType} (${ev.ok ? 'OK' : 'Error'})`;
      default:
        return ev.type;
    }
  }
}
