import React from 'react';
import { History } from 'lucide-react';
import type {
  ChartType,
  ExId,
  FootprintMode,
  FootprintTimeframe,
  LayoutVisibility,
  SymbolId,
  UnitMode,
  UserSettings,
} from '../core/types';
import { formatPrice } from '../panels/shared/canvas';

interface TopBarProps {
  settings: UserSettings;
  lastPrice: number | null;
  baseStep: number;
  backtestActive: boolean;
  onUpdate: (patch: Partial<UserSettings>) => void;
  onToggleBacktest: () => void;
}

const EX_LABELS: Record<ExId, string> = {
  okx: 'OKX',
  binance: 'Binance',
  bybit: 'Bybit',
  hyper: 'Hyperliquid',
};

export const TopBar: React.FC<TopBarProps> = ({
  settings,
  lastPrice,
  baseStep,
  backtestActive,
  onUpdate,
  onToggleBacktest,
}) => {
  const toggleLayoutPanel = (key: keyof LayoutVisibility) => {
    const next = { ...settings.layout, [key]: !settings.layout[key] };
    if (!next.footprint && !next.tpo && !next.dom) return;
    onUpdate({ layout: next });
  };

  return (
    <header className="flex items-center justify-between gap-4 px-3 h-10 bg-[#0F141D] border-b border-[#1D2535] shrink-0 overflow-x-auto">
      <div className="flex items-center gap-3 shrink-0">
        {/* Moneda */}
        <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
          {(['BTC', 'ETH', 'SOL'] as SymbolId[]).map((sym) => (
            <button
              key={sym}
              type="button"
              onClick={() => onUpdate({ symbol: sym })}
              className={`px-2 py-0.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                settings.symbol === sym
                  ? 'bg-[#1E293B] text-[#E6EDF3]'
                  : 'text-[#8B97AB] hover:text-[#E6EDF3]'
              }`}
            >
              {sym}
            </button>
          ))}
        </div>

        {/* Referencia */}
        <label className="flex items-center gap-1.5 text-xs text-[#8B97AB] whitespace-nowrap shrink-0">
          <span>Ref</span>
          <select
            aria-label="Exchange de referencia"
            value={settings.refEx}
            onChange={(e) => onUpdate({ refEx: e.target.value as ExId })}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-0.5 text-xs text-[#E6EDF3] focus:outline-none focus:border-blue-500"
          >
            {(['okx', 'binance', 'bybit', 'hyper'] as ExId[]).map((ex) => (
              <option key={ex} value={ex}>
                {EX_LABELS[ex]}
              </option>
            ))}
          </select>
        </label>

        {/* Histórico / Temporalidad */}
        <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
          {(['1m', '5m', '15m'] as FootprintTimeframe[]).map((tf) => (
            <button
              key={tf}
              type="button"
              onClick={() => onUpdate({ timeframe: tf })}
              className={`px-2 py-0.5 text-xs font-mono-tabular rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                settings.timeframe === tf
                  ? 'bg-blue-600 text-white'
                  : 'text-[#8B97AB] hover:text-[#E6EDF3]'
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        {/* Tipo de gráfico (F5) */}
        <label className="flex items-center gap-1.5 text-xs text-[#8B97AB] whitespace-nowrap shrink-0">
          <span>Gráfico</span>
          <select
            aria-label="Tipo de gráfico"
            value={settings.chartType}
            onChange={(e) => onUpdate({ chartType: e.target.value as ChartType })}
            className="bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-0.5 text-xs text-[#E6EDF3] focus:outline-none focus:border-blue-500"
          >
            <option value="footprint">Footprint</option>
            <option value="candles">Velas</option>
            <option value="hollow_candles">Velas huecas</option>
            <option value="heikin_ashi">Heikin Ashi</option>
            <option value="session_vp">Perfil de volumen</option>
          </select>
        </label>

        {/* Modo Footprint */}
        {settings.chartType === 'footprint' && (
          <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
            {(
              [
                { id: 'bid_ask', label: 'Venta×Compra' },
                { id: 'delta', label: 'Delta' },
                { id: 'volume', label: 'Volumen' },
              ] as { id: FootprintMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onUpdate({ footprintMode: m.id })}
                className={`px-2 py-0.5 text-xs rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                  settings.footprintMode === m.id
                    ? 'bg-[#1E293B] text-[#E6EDF3]'
                    : 'text-[#8B97AB] hover:text-[#E6EDF3]'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {/* Layouts (desktop panel visibility) */}
        <div className="hidden min-[980px]:flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535] text-[11px]">
          {(
            [
              { key: 'footprint', label: 'FP' },
              { key: 'tpo', label: 'TPO' },
              { key: 'dom', label: 'DOM' },
            ] as { key: keyof LayoutVisibility; label: string }[]
          ).map((p) => (
            <button
              key={p.key}
              type="button"
              onClick={() => toggleLayoutPanel(p.key)}
              className={`px-1.5 py-0.5 rounded-sm transition-colors ${
                settings.layout[p.key]
                  ? 'bg-[#1E293B] text-[#E6EDF3]'
                  : 'text-[#526075] hover:text-[#8B97AB]'
              }`}
              title={`Mostrar u ocultar ${p.label}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Unidades */}
        <div className="flex items-center gap-1 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535]">
          {(
            [
              { id: 'base', label: settings.symbol },
              { id: 'usd', label: 'USD≈' },
            ] as { id: UnitMode; label: string }[]
          ).map((u) => (
            <button
              key={u.id}
              type="button"
              onClick={() => onUpdate({ unitMode: u.id })}
              className={`px-2 py-0.5 text-xs font-mono-tabular rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                settings.unitMode === u.id
                  ? 'bg-[#1E293B] text-[#E6EDF3]'
                  : 'text-[#8B97AB] hover:text-[#E6EDF3]'
              }`}
            >
              {u.label}
            </button>
          ))}
        </div>

        {/* Alineación */}
        <button
          type="button"
          onClick={() => onUpdate({ alignEnabled: !settings.alignEnabled })}
          className={`px-2 py-0.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
            settings.alignEnabled
              ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
              : 'border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-[#E6EDF3]'
          }`}
        >
          Alineación: {settings.alignEnabled ? 'Sí' : 'No'}
        </button>

        {/* Backtesting / Replay */}
        <button
          type="button"
          onClick={onToggleBacktest}
          className={`flex items-center gap-1.5 px-2.5 py-0.5 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
            backtestActive
              ? 'border-amber-500/70 bg-amber-500/20 text-amber-300 font-medium'
              : 'border-[#1D2535] bg-[#0B0E14] text-[#E6EDF3] hover:bg-[#161D2B]'
          }`}
          title="Cargar datos históricos del worker y reproducir sobre Footprint"
        >
          <History className="w-3.5 h-3.5" />
          <span>{backtestActive ? 'Backtesting: ON' : 'Backtesting'}</span>
        </button>

        {/* Precio actual */}
        <div className="pl-2 border-l border-[#1D2535] font-mono-tabular text-sm font-semibold text-[#E6EDF3] whitespace-nowrap shrink-0">
          {lastPrice !== null ? formatPrice(lastPrice, baseStep) : '—'}
        </div>
      </div>
    </header>
  );
};
