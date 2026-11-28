import React, { useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import {
  computeUnrealizedPnl,
  summarizeBacktestPerformance,
  type BacktestClosedTrade,
  type BacktestPosition,
} from '../core/backtest';
import type {
  BacktestSpeed,
  BacktestStatus,
  FootprintTimeframe,
  SymbolId,
  WorkerHistoryStats,
} from '../core/types';
import { formatPrice } from '../panels/shared/canvas';

const SPEEDS: BacktestSpeed[] = [0.5, 1, 2, 5, 10, 30, 60, 120];

interface BacktestBarProps {
  symbol: SymbolId;
  timeframe: FootprintTimeframe;
  baseStep: number;
  lastPrice: number | null;
  backtest: BacktestStatus | undefined;
  historyStats: WorkerHistoryStats | undefined;
  position: BacktestPosition | null;
  closedTrades: BacktestClosedTrade[];
  errorMsg: string | null;
  onLoadWorkerHistory: (startAtFootprint: boolean) => void;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (cursorMs: number) => void;
  onStep: (deltaMs: number) => void;
  onChangeSpeed: (speed: BacktestSpeed) => void;
  onExport: () => void;
  onImport: (jsonText: string) => void;
  onExit: () => void;
  onOpenPosition: (side: 'long' | 'short', qty: number, slPct: number | null, tpPct: number | null) => void;
  onClosePosition: () => void;
  onResetPractice: () => void;
  onClearError: () => void;
}

function tfMs(tf: FootprintTimeframe): number {
  return tf === '1m' ? 60_000 : tf === '5m' ? 300_000 : 900_000;
}

function fmtUtcFull(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss} UTC`;
}

export const BacktestBar: React.FC<BacktestBarProps> = ({
  symbol,
  timeframe,
  baseStep,
  lastPrice,
  backtest,
  historyStats,
  position,
  closedTrades,
  errorMsg,
  onLoadWorkerHistory,
  onPlay,
  onPause,
  onSeek,
  onStep,
  onChangeSpeed,
  onExport,
  onImport,
  onExit,
  onOpenPosition,
  onClosePosition,
  onResetPractice,
  onClearError,
}) => {
  const [qty, setQty] = useState<string>(symbol === 'BTC' ? '0.5' : symbol === 'ETH' ? '5' : '50');
  const [slPct, setSlPct] = useState<string>('0.4');
  const [tpPct, setTpPct] = useState<string>('0.8');
  const [showTrades, setShowTrades] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loaded = Boolean(backtest?.loaded);
  const playing = Boolean(backtest?.playing);
  const speed = backtest?.speed ?? 10;
  const startMs = backtest?.startMs ?? historyStats?.earliestMs ?? Date.now();
  const endMs = backtest?.endMs ?? historyStats?.latestMs ?? startMs;
  const footprintStartMs = backtest?.footprintStartMs ?? historyStats?.footprintEarliestMs ?? startMs;
  const cursorMs = backtest?.cursorMs ?? endMs;
  const span = Math.max(1, endMs - startMs);
  const fpPct = Math.max(0, Math.min(100, ((footprintStartMs - startMs) / span) * 100));

  const candleDelta = tfMs(timeframe);
  const perf = summarizeBacktestPerformance(closedTrades);
  const unrealized = position && lastPrice !== null ? computeUnrealizedPnl(position, lastPrice) : null;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onImport(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const parseNumOrNull = (v: string): number | null => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  return (
    <div className="bg-[#0B0E14] border-b border-amber-500/40 text-xs shrink-0">
      {/* Row 1: Worker History Source & Playback Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-[#111722] border-b border-[#1D2535]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-amber-300 tracking-tight">BACKTESTING</span>
          <span className="text-[#8B97AB] font-mono-tabular">
            Worker: {backtest?.minuteCount ?? historyStats?.minutes ?? 0}m Footprint ·{' '}
            {(backtest?.tradeCount ?? historyStats?.trades ?? 0).toLocaleString()} ticks ·{' '}
            {backtest?.candleCount ?? historyStats?.candles5m ?? 0} velas
          </span>

          <button
            type="button"
            onClick={() => onLoadWorkerHistory(true)}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#E6EDF3] hover:bg-[#161D2B]"
            title="Capturar historial actual guardado en el worker"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Cargar historial</span>
          </button>

          {loaded && (
            <button
              type="button"
              onClick={() => onSeek(Math.min(endMs, footprintStartMs + candleDelta))}
              className="px-2 py-0.5 rounded border border-blue-500/40 bg-blue-500/10 text-blue-300 hover:bg-blue-500/20"
              title="Saltar al inicio de datos granulares Footprint"
            >
              Inicio Footprint
            </button>
          )}
        </div>

        {/* Transport + Speed */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={!loaded}
            onClick={() => onStep(-candleDelta)}
            className="flex items-center gap-0.5 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#CBD5E1] hover:text-white disabled:opacity-40"
            title={`Retroceder 1 vela (${timeframe})`}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>1v</span>
          </button>

          <button
            type="button"
            disabled={!loaded}
            onClick={playing ? onPause : onPlay}
            className={`flex items-center gap-1 px-2.5 py-0.5 rounded border font-medium disabled:opacity-40 ${
              playing
                ? 'border-amber-500/60 bg-amber-500/20 text-amber-200'
                : 'border-emerald-500/60 bg-emerald-500/20 text-emerald-200'
            }`}
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? 'Pausar' : 'Reproducir'}</span>
          </button>

          <button
            type="button"
            disabled={!loaded}
            onClick={() => onStep(10_000)}
            className="px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#CBD5E1] hover:text-white font-mono-tabular disabled:opacity-40"
            title="Avanzar 10 segundos"
          >
            +10s
          </button>
          <button
            type="button"
            disabled={!loaded}
            onClick={() => onStep(60_000)}
            className="px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#CBD5E1] hover:text-white font-mono-tabular disabled:opacity-40"
            title="Avanzar 1 minuto"
          >
            +1m
          </button>
          <button
            type="button"
            disabled={!loaded}
            onClick={() => onStep(candleDelta)}
            className="flex items-center gap-0.5 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#CBD5E1] hover:text-white disabled:opacity-40"
            title={`Avanzar 1 vela (${timeframe})`}
          >
            <span>1v</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <div className="flex items-center gap-0.5 bg-[#0B0E14] p-0.5 rounded border border-[#1D2535] ml-1">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => onChangeSpeed(sp)}
                className={`px-1.5 py-0.5 rounded-sm font-mono-tabular text-[11px] transition-colors ${
                  speed === sp
                    ? 'bg-blue-600 text-white font-medium'
                    : 'text-[#8B97AB] hover:text-white'
                }`}
              >
                {sp}x
              </button>
            ))}
          </div>
        </div>

        {/* Export / Import / Exit */}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onExport}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
            title="Exportar sesión histórica del worker (.json)"
          >
            <Download className="w-3 h-3" />
            <span>Exportar</span>
          </button>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
            title="Importar sesión histórica (.json)"
          >
            <Upload className="w-3 h-3" />
            <span>Importar</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            onChange={handleFileChange}
            className="hidden"
          />

          <button
            type="button"
            onClick={onExit}
            className="flex items-center gap-1 px-2.5 py-0.5 rounded border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20"
          >
            <X className="w-3.5 h-3.5" />
            <span>Volver a Vivo</span>
          </button>
        </div>
      </div>

      {/* Row 2: Scrubber + Practice Strategy Simulator */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-1.5 bg-[#0D121B]">
        {/* Scrubber */}
        <div className="flex items-center gap-2.5 flex-1 min-w-[260px]">
          <span className="font-mono-tabular text-[11px] text-amber-300 shrink-0">
            {fmtUtcFull(cursorMs)}
          </span>

          <div className="relative flex-1 flex items-center">
            <div
              className="pointer-events-none absolute top-1/2 -translate-y-1/2 h-2.5 w-0.5 bg-emerald-400/80 z-10"
              style={{ left: `${fpPct}%` }}
              title="Inicio de datos Footprint granulares"
            />
            <input
              type="range"
              aria-label="Posición temporal del backtesting"
              min={startMs}
              max={endMs}
              step={1000}
              value={cursorMs}
              disabled={!loaded || startMs >= endMs}
              onChange={(e) => onSeek(Number(e.target.value))}
              className="w-full accent-amber-400 cursor-pointer"
            />
          </div>

          <span className="font-mono-tabular text-[11px] text-[#8B97AB] shrink-0">
            {fmtUtcFull(endMs)}
          </span>
        </div>

        {/* Strategy Practice Simulator (Local only) */}
        <div className="flex flex-wrap items-center gap-2 border-l border-[#1D2535] pl-3">
          <span className="text-[11px] text-[#8B97AB]">Práctica ({symbol}):</span>

          <label className="flex items-center gap-1 text-[11px] text-[#8B97AB]">
            <span>Cant</span>
            <input
              type="number"
              min="0.01"
              step="any"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-14 bg-[#0B0E14] border border-[#1D2535] rounded px-1.5 py-0.5 text-[11px] font-mono-tabular text-[#E6EDF3]"
            />
          </label>

          <label className="flex items-center gap-1 text-[11px] text-[#8B97AB]">
            <span>SL%</span>
            <input
              type="number"
              min="0"
              step="0.1"
              value={slPct}
              onChange={(e) => setSlPct(e.target.value)}
              className="w-12 bg-[#0B0E14] border border-[#1D2535] rounded px-1.5 py-0.5 text-[11px] font-mono-tabular text-[#E6EDF3]"
            />
          </label>

          <label className="flex items-center gap-1 text-[11px] text-[#8B97AB]">
            <span>TP%</span>
            <input
              type="number"
              min="0"
              step="0.1"
              value={tpPct}
              onChange={(e) => setTpPct(e.target.value)}
              className="w-12 bg-[#0B0E14] border border-[#1D2535] rounded px-1.5 py-0.5 text-[11px] font-mono-tabular text-[#E6EDF3]"
            />
          </label>

          {!position ? (
            <>
              <button
                type="button"
                disabled={!loaded || lastPrice === null}
                onClick={() =>
                  onOpenPosition(
                    'long',
                    Math.max(0.001, Number(qty) || 1),
                    parseNumOrNull(slPct),
                    parseNumOrNull(tpPct)
                  )
                }
                className="px-2.5 py-0.5 rounded border border-emerald-500/60 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 font-medium disabled:opacity-40"
              >
                Long práctica
              </button>
              <button
                type="button"
                disabled={!loaded || lastPrice === null}
                onClick={() =>
                  onOpenPosition(
                    'short',
                    Math.max(0.001, Number(qty) || 1),
                    parseNumOrNull(slPct),
                    parseNumOrNull(tpPct)
                  )
                }
                className="px-2.5 py-0.5 rounded border border-red-500/60 bg-red-500/15 text-red-300 hover:bg-red-500/25 font-medium disabled:opacity-40"
              >
                Short práctica
              </button>
            </>
          ) : (
            <div className="flex items-center gap-2 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14]">
              <span
                className={`font-mono-tabular font-semibold ${
                  position.side === 'long' ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {position.side.toUpperCase()} {position.qty} @ {formatPrice(position.entryPrice, baseStep)}
              </span>
              {unrealized && (
                <span
                  className={`font-mono-tabular ${
                    unrealized.pnlUsd >= 0 ? 'text-emerald-300' : 'text-red-300'
                  }`}
                >
                  {unrealized.pnlUsd >= 0 ? '+' : ''}
                  {unrealized.pnlUsd.toFixed(2)} USD ({unrealized.pnlPct >= 0 ? '+' : ''}
                  {unrealized.pnlPct.toFixed(2)}%)
                </span>
              )}
              <button
                type="button"
                onClick={onClosePosition}
                className="px-2 py-0.5 rounded bg-[#1E293B] text-white hover:bg-[#334155]"
              >
                Cerrar
              </button>
            </div>
          )}

          <span className="font-mono-tabular text-[11px] text-[#CBD5E1] pl-2 border-l border-[#1D2535]">
            Ops: {closedTrades.length} · Win: {perf.winRate.toFixed(0)}% ·{' '}
            <span className={perf.totalPnlUsd >= 0 ? 'text-emerald-400' : 'text-red-400'}>
              {perf.totalPnlUsd >= 0 ? '+' : ''}
              {perf.totalPnlUsd.toFixed(2)} USD
            </span>
          </span>

          <button
            type="button"
            onClick={() => setShowTrades((s) => !s)}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
            title="Ver registro de operaciones de práctica"
          >
            <List className="w-3 h-3" />
            <span>Registro</span>
          </button>

          {closedTrades.length > 0 && (
            <button
              type="button"
              onClick={onResetPractice}
              className="p-1 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
              title="Reiniciar estadísticas de práctica"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="flex items-center justify-between px-3 py-1 bg-red-500/15 border-t border-red-500/40 text-red-200 text-[11px]">
          <span>{errorMsg}</span>
          <button type="button" onClick={onClearError} className="hover:text-white">
            Cerrar
          </button>
        </div>
      )}

      {showTrades && (
        <div className="max-h-40 overflow-y-auto border-t border-[#1D2535] bg-[#0B0E14] px-3 py-2">
          {closedTrades.length === 0 ? (
            <div className="text-[11px] text-[#8B97AB]">
              Aún no hay operaciones de práctica cerradas en esta sesión de backtesting.
            </div>
          ) : (
            <table className="w-full text-[11px] font-mono-tabular">
              <thead>
                <tr className="text-left text-[#8B97AB] border-b border-[#1D2535]">
                  <th className="py-1">Lado</th>
                  <th className="py-1">Cant</th>
                  <th className="py-1">Entrada</th>
                  <th className="py-1">Salida</th>
                  <th className="py-1">Motivo</th>
                  <th className="py-1 text-right">P&L USD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#151C29]">
                {closedTrades.map((tr) => (
                  <tr key={tr.id}>
                    <td className={`py-1 ${tr.side === 'long' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {tr.side.toUpperCase()}
                    </td>
                    <td className="py-1">{tr.qty}</td>
                    <td className="py-1">
                      {formatPrice(tr.entryPrice, baseStep)} ({fmtUtcFull(tr.entryTime).slice(0, 8)})
                    </td>
                    <td className="py-1">
                      {formatPrice(tr.exitPrice, baseStep)} ({fmtUtcFull(tr.exitTime).slice(0, 8)})
                    </td>
                    <td className="py-1 uppercase text-[#8B97AB]">{tr.reason}</td>
                    <td className={`py-1 text-right ${tr.pnlUsd >= 0 ? 'text-emerald-300' : 'text-red-300'}`}>
                      {tr.pnlUsd >= 0 ? '+' : ''}
                      {tr.pnlUsd.toFixed(2)} ({tr.pnlPct >= 0 ? '+' : ''}
                      {tr.pnlPct.toFixed(2)}%)
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
};
