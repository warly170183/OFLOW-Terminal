import React, { useEffect, useState } from 'react';
import { Check, Copy, Link2, Send, X } from 'lucide-react';
import type { TitanBridgeClient, TitanLogEntry } from '../integration/titanBridge';
import {
  TITAN_BROADCAST_CHANNEL,
  TITAN_PROTOCOL_ID,
  type TitanConfig,
  type TitanInboundCommand,
  type TitanTelemetryPacket,
} from '../integration/titanProtocol';

interface TitanModalProps {
  open: boolean;
  config: TitanConfig;
  bridge: TitanBridgeClient | null;
  lastPrice: number | null;
  onUpdateConfig: (next: TitanConfig) => void;
  onClose: () => void;
}

export const TitanModal: React.FC<TitanModalProps> = ({
  open,
  config,
  bridge,
  lastPrice,
  onUpdateConfig,
  onClose,
}) => {
  const [, setTick] = useState(0);
  const [originDraft, setOriginDraft] = useState(config.targetOrigin);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOriginDraft(config.targetOrigin);
  }, [config.targetOrigin]);

  useEffect(() => {
    if (!open || !bridge) return;
    return bridge.subscribeLogs(() => setTick((t) => t + 1));
  }, [open, bridge]);

  if (!open) return null;

  const status = bridge?.getStatus();
  const latest: TitanTelemetryPacket | null = status?.latestTelemetry ?? null;
  const logs: TitanLogEntry[] = status?.logs ?? [];

  const sendSimCommand = (cmd: TitanInboundCommand) => {
    bridge?.simulateInbound(cmd);
  };

  const snippet = `// Integración desde Titán hacia OFLOW (${TITAN_PROTOCOL_ID})
const channel = new BroadcastChannel('${TITAN_BROADCAST_CHANNEL}');
channel.onmessage = (ev) => {
  if (ev.data?.type === 'oflow:market_telemetry') {
    console.log('Telemetría OFLOW:', ev.data);
  }
};
// Enviar comando hacia OFLOW (iframe o pestaña hermana):
iframeRef.current?.contentWindow?.postMessage({
  protocol: '${TITAN_PROTOCOL_ID}',
  type: 'titan:set_context',
  payload: { symbol: 'ETH', timeframe: '5m' }
}, '*');`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="flex flex-col w-full max-w-4xl max-h-[88vh] rounded border border-[#1D2535] bg-[#0F141D] text-[#E6EDF3] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#1D2535] bg-[#0B0E14]">
          <div className="flex items-center gap-2.5">
            <Link2 className="w-4 h-4 text-sky-400" />
            <h2 className="text-sm font-semibold">Puente de Integración con Titán ({TITAN_PROTOCOL_ID})</h2>
            <span
              className={`text-[11px] font-mono-tabular px-2 py-0.5 rounded border ${
                config.enabled
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-[#1D2535] bg-[#0F141D] text-[#8B97AB]'
              }`}
            >
              {config.enabled ? 'Activo' : 'Pausado'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#8B97AB] hover:text-white rounded"
            aria-label="Cerrar panel Titán"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* Left: Config & Bidirectional Test */}
          <div className="space-y-4">
            <div className="p-3 rounded border border-[#1D2535] bg-[#0B0E14] space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#E6EDF3]">Estado y Canales Activos</span>
                <button
                  type="button"
                  onClick={() => onUpdateConfig({ ...config, enabled: !config.enabled })}
                  className={`px-2.5 py-1 rounded border font-medium ${
                    config.enabled
                      ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                      : 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {config.enabled ? 'Puente Habilitado' : 'Puente Deshabilitado'}
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] text-[#94A3B8]">
                <div className="p-2 rounded border border-[#1D2535] bg-[#0F141D]">
                  Iframe Host: {status?.embeddedInIframe ? 'Detectado' : 'Standalone'}
                </div>
                <div className="p-2 rounded border border-[#1D2535] bg-[#0F141D]">
                  BroadcastChannel: {status?.broadcastSupported ? 'Activo' : 'No soportado'}
                </div>
                <div className="p-2 rounded border border-[#1D2535] bg-[#0F141D]">
                  SDK Global: window.__OFLOW_TITAN_BRIDGE__
                </div>
                <div className="p-2 rounded border border-[#1D2535] bg-[#0F141D]">
                  Contrato REST: /api/titan/contract
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="block text-[11px] text-[#8B97AB]">
                  Origen permitido / destino postMessage (* o URL exacta de Titán)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={originDraft}
                    onChange={(e) => setOriginDraft(e.target.value)}
                    placeholder="*"
                    className="flex-1 bg-[#0F141D] border border-[#1D2535] rounded px-2.5 py-1 font-mono-tabular text-xs text-[#E6EDF3]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const clean = originDraft.trim() || '*';
                      onUpdateConfig({
                        ...config,
                        targetOrigin: clean,
                        allowedOrigins: [clean],
                      });
                    }}
                    className="px-3 py-1 rounded bg-blue-600 text-white hover:bg-blue-500"
                  >
                    Aplicar
                  </button>
                </div>
              </div>

              <div className="space-y-1.5 pt-1">
                <span className="block text-[11px] text-[#8B97AB]">Flujos enviados hacia Titán</span>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      ['orderflow', 'Orderflow (Footprint/DOM)'],
                      ['levels', 'Niveles (TPO/VWAP)'],
                      ['alertsAndDrawings', 'Alertas y Dibujos'],
                      ['backtest', 'Eventos Backtesting'],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center gap-2 p-2 rounded border border-[#1D2535] bg-[#0F141D] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={config.streams[key]}
                        onChange={(e) =>
                          onUpdateConfig({
                            ...config,
                            streams: { ...config.streams, [key]: e.target.checked },
                          })
                        }
                        className="accent-blue-500"
                      />
                      <span className="text-[11px]">{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* Simulator for Titán -> OFLOW inbound commands */}
            <div className="p-3 rounded border border-[#1D2535] bg-[#0B0E14] space-y-2.5">
              <div className="font-semibold text-[#E6EDF3]">
                Probar comandos entrantes (Titán → OFLOW)
              </div>
              <p className="text-[11px] text-[#8B97AB]">
                Ejecuta comandos reales del protocolo como si Titán los enviara por postMessage o BroadcastChannel:
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    sendSimCommand({
                      protocol: TITAN_PROTOCOL_ID,
                      type: 'titan:ping',
                      nonce: String(Date.now()).slice(-4),
                    })
                  }
                  className="flex items-center gap-1 px-2.5 py-1 rounded border border-[#1D2535] bg-[#0F141D] hover:bg-[#161D2B]"
                >
                  <Send className="w-3 h-3 text-sky-400" />
                  <span>Ping / Handshake</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    sendSimCommand({
                      protocol: TITAN_PROTOCOL_ID,
                      type: 'titan:set_context',
                      payload: { timeframe: '5m', alignEnabled: true },
                    })
                  }
                  className="px-2.5 py-1 rounded border border-[#1D2535] bg-[#0F141D] hover:bg-[#161D2B]"
                >
                  Fijar 5m + Alineación
                </button>
                <button
                  type="button"
                  disabled={lastPrice === null}
                  onClick={() => {
                    if (lastPrice === null) return;
                    sendSimCommand({
                      protocol: TITAN_PROTOCOL_ID,
                      type: 'titan:draw_level',
                      payload: {
                        kind: 'hline',
                        price: Math.round(lastPrice),
                        label: 'Nivel Titán',
                      },
                    });
                  }}
                  className="px-2.5 py-1 rounded border border-[#1D2535] bg-[#0F141D] hover:bg-[#161D2B] disabled:opacity-40"
                >
                  Marcar nivel actual desde Titán
                </button>
              </div>
            </div>

            {/* Integration Snippet */}
            <div className="p-3 rounded border border-[#1D2535] bg-[#0B0E14] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#E6EDF3]">Snippet receptor en Titán</span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(snippet);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1800);
                  }}
                  className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0F141D] text-[11px] hover:text-white"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? 'Copiado' : 'Copiar'}</span>
                </button>
              </div>
              <pre className="p-2 rounded bg-[#0F141D] border border-[#1D2535] font-mono-tabular text-[10.5px] text-sky-200 overflow-x-auto">
                {snippet}
              </pre>
            </div>
          </div>

          {/* Right: Live Telemetry Inspector & Traffic Log */}
          <div className="space-y-4">
            <div className="p-3 rounded border border-[#1D2535] bg-[#0B0E14] space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#E6EDF3]">Último paquete emitido a Titán</span>
                <span className="font-mono-tabular text-[11px] text-[#8B97AB]">
                  {latest ? new Date(latest.ts).toISOString().slice(11, 19) + ' UTC' : 'Esperando datos'}
                </span>
              </div>
              <pre className="max-h-56 overflow-auto p-2.5 rounded bg-[#0F141D] border border-[#1D2535] font-mono-tabular text-[10.5px] text-emerald-200">
                {latest ? JSON.stringify(latest, null, 2) : '// Sin telemetría emitida aún'}
              </pre>
            </div>

            <div className="p-3 rounded border border-[#1D2535] bg-[#0B0E14] space-y-2">
              <span className="font-semibold text-[#E6EDF3] block">Registro bidireccional en vivo</span>
              <div className="max-h-52 overflow-y-auto divide-y divide-[#151C29] border border-[#1D2535] rounded bg-[#0F141D]">
                {logs.length === 0 ? (
                  <div className="p-3 text-[11px] text-[#8B97AB]">Sin eventos registrados aún.</div>
                ) : (
                  logs.map((l) => (
                    <div key={l.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`font-mono-tabular shrink-0 ${
                            l.direction === 'outbound' ? 'text-sky-400' : 'text-amber-300'
                          }`}
                        >
                          {l.direction === 'outbound' ? 'OFLOW→TITÁN' : 'TITÁN→OFLOW'}
                        </span>
                        <span className="truncate text-[#CBD5E1]">{l.summary}</span>
                      </div>
                      <span className="font-mono-tabular text-[#8B97AB] shrink-0">
                        {new Date(l.ts).toISOString().slice(11, 19)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
