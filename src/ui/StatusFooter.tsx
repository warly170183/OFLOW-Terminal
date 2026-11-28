import React from 'react';
import type { ExId, ExchangeHealth } from '../core/types';

interface StatusFooterProps {
  health: Record<ExId, ExchangeHealth> | null;
  enabledExchanges: Record<ExId, boolean>;
  onToggleExchange: (ex: ExId) => void;
}

const EX_ORDER: ExId[] = ['okx', 'binance', 'bybit', 'hyper'];

const EX_NAMES: Record<ExId, string> = {
  okx: 'OKX',
  binance: 'Binance',
  bybit: 'Bybit',
  hyper: 'Hyperliquid',
};

function statusLabel(h: ExchangeHealth | undefined, enabled: boolean): { text: string; colorClass: string; dotClass: string } {
  if (!enabled || !h || h.status === 'disabled') {
    return { text: 'Desactivado', colorClass: 'text-[#526075]', dotClass: 'bg-[#526075]' };
  }
  if (h.status === 'live') {
    return { text: 'En vivo', colorClass: 'text-emerald-400', dotClass: 'bg-emerald-400' };
  }
  if (h.status === 'reconnecting') {
    return {
      text: h.absent ? 'Ausente · Reconectando' : 'Reconectando',
      colorClass: 'text-amber-400',
      dotClass: 'bg-amber-400',
    };
  }
  if (h.status === 'down') {
    return { text: 'Caído', colorClass: 'text-red-400', dotClass: 'bg-red-400' };
  }
  return {
    text: h.absent ? 'Conectando (ausente)' : 'Conectando',
    colorClass: 'text-sky-400',
    dotClass: 'bg-sky-400',
  };
}

export const StatusFooter: React.FC<StatusFooterProps> = ({
  health,
  enabledExchanges,
  onToggleExchange,
}) => {
  const missingExchanges = EX_ORDER.filter((ex) => {
    if (!enabledExchanges[ex]) return false;
    const h = health?.[ex];
    return !h || h.absent || h.status === 'reconnecting' || h.status === 'down';
  });

  return (
    <footer className="flex flex-wrap items-center justify-between gap-3 px-3 py-1.5 bg-[#0F141D] border-t border-[#1D2535] text-[11px] shrink-0">
      <div className="flex flex-wrap items-center gap-4">
        {EX_ORDER.map((ex) => {
          const enabled = enabledExchanges[ex];
          const h = health?.[ex];
          const st = statusLabel(h, enabled);
          const delayText = enabled && h?.delayMs !== null && h?.delayMs !== undefined ? `${h.delayMs} ms` : '—';

          return (
            <div key={ex} className="flex items-center gap-2">
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label={`Activar o desactivar ${EX_NAMES[ex]}`}
                onClick={() => onToggleExchange(ex)}
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 ${
                  enabled ? 'bg-blue-600' : 'bg-[#232B3B]'
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                    enabled ? 'translate-x-3.5' : 'translate-x-0.5'
                  }`}
                />
              </button>

              <span className={`font-medium ${enabled ? 'text-[#E6EDF3]' : 'text-[#526075]'}`}>
                {EX_NAMES[ex]}
              </span>

              <span className="inline-flex items-center gap-1.5">
                <span className={`inline-block w-1.5 h-1.5 rounded-full ${st.dotClass}`} aria-hidden="true" />
                <span className={st.colorClass}>{st.text}</span>
              </span>

              <span className="font-mono-tabular text-[#8B97AB]">{delayText}</span>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-2 text-[#8B97AB]">
        {missingExchanges.length > 0 ? (
          <span className="text-amber-400">
            Faltan: {missingExchanges.map((e) => EX_NAMES[e]).join(', ')}
          </span>
        ) : (
          <span>Cobertura completa activa</span>
        )}
        <span aria-hidden="true">·</span>
        <span>Solo datos públicos · UTC</span>
      </div>
    </footer>
  );
};
