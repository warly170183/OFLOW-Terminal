import React, { useState } from 'react';
import { X } from 'lucide-react';
import type { PriceAlert, SymbolId } from '../core/types';

interface AlertsModalProps {
  open: boolean;
  symbol: SymbolId;
  lastPrice: number | null;
  alerts: PriceAlert[];
  onClose: () => void;
  onAddAlert: (alert: PriceAlert) => void;
  onDeleteAlert: (id: string) => void;
}

export const AlertsModal: React.FC<AlertsModalProps> = ({
  open,
  symbol,
  lastPrice,
  alerts,
  onClose,
  onAddAlert,
  onDeleteAlert,
}) => {
  const [priceInput, setPriceInput] = useState<string>(lastPrice ? String(Math.round(lastPrice)) : '');
  const [condition, setCondition] = useState<'above' | 'below'>('above');
  const [note, setNote] = useState<string>('');

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const p = Number(priceInput);
    if (!Number.isFinite(p) || p <= 0) return;
    onAddAlert({
      id: `al-${Date.now()}`,
      symbol,
      price: p,
      condition,
      note: note.trim() || undefined,
      triggered: false,
      createdAt: Date.now(),
    });
    setNote('');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">
      <div className="w-full max-w-md rounded-md border border-[#243045] bg-[#0F141D] text-[#E6EDF3] shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[#1D2535]">
          <h2 className="text-sm font-semibold">Alertas de precio ({symbol})</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar alertas"
            className="text-[#8B97AB] hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-3 border-b border-[#1D2535] text-xs">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1">
              <span className="text-[#8B97AB] block">Condición</span>
              <select
                value={condition}
                onChange={(e) => setCondition(e.target.value as 'above' | 'below')}
                className="w-full bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1.5 text-[#E6EDF3]"
              >
                <option value="above">Cruza por encima (≥)</option>
                <option value="below">Cruza por debajo (≤)</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="text-[#8B97AB] block">Precio ({symbol})</span>
              <input
                type="number"
                step="any"
                required
                value={priceInput}
                onChange={(e) => setPriceInput(e.target.value)}
                placeholder={lastPrice ? String(lastPrice) : '95000'}
                className="w-full bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1.5 text-[#E6EDF3] font-mono-tabular"
              />
            </label>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Nota opcional (ej. VAH o pdHigh)"
              className="flex-1 bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1.5 text-[#E6EDF3]"
            />
            <button
              type="submit"
              className="px-3 py-1.5 rounded bg-blue-600 text-white font-medium hover:bg-blue-500 whitespace-nowrap"
            >
              Crear alerta
            </button>
          </div>
        </form>

        <div className="max-h-60 overflow-y-auto p-3 space-y-2 text-xs">
          {alerts.length === 0 ? (
            <div className="text-center py-4 text-[#8B97AB]">Sin alertas configuradas</div>
          ) : (
            alerts.map((al) => (
              <div
                key={al.id}
                className={`flex items-center justify-between px-3 py-2 rounded border ${
                  al.triggered
                    ? 'border-amber-500/50 bg-amber-500/10'
                    : 'border-[#1D2535] bg-[#0B0E14]'
                }`}
              >
                <div>
                  <div className="font-mono-tabular font-semibold">
                    {al.symbol} {al.condition === 'above' ? '≥' : '≤'} {al.price}
                    {al.triggered && (
                      <span className="ml-2 text-amber-400 font-sans text-[11px]">Activada</span>
                    )}
                  </div>
                  {al.note && <div className="text-[11px] text-[#8B97AB]">{al.note}</div>}
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteAlert(al.id)}
                  className="text-[#8B97AB] hover:text-red-400 px-1.5 py-0.5"
                >
                  Eliminar
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
