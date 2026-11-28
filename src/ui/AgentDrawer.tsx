import React, { useState } from 'react';
import { Check, Send, X } from 'lucide-react';
import type { ChartDrawing, WorkerSnapshot } from '../core/types';

export interface ProposedDrawing {
  id: string;
  kind: 'hline' | 'rect';
  price?: number;
  priceTop?: number;
  priceBottom?: number;
  label: string;
}

interface AgentMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  toolTrace?: Array<{ name: string; args: Record<string, unknown> }>;
  proposals?: ProposedDrawing[];
}

interface AgentDrawerProps {
  open: boolean;
  snapshot: WorkerSnapshot | null;
  journalNotes: string[];
  onClose: () => void;
  onAddJournalNote: (note: string) => void;
  onConfirmHorizontalLine: (price: number) => void;
  onConfirmRectangle: (drawing: ChartDrawing) => void;
}

const MAX_SESSION_REQUESTS = 30;

export const AgentDrawer: React.FC<AgentDrawerProps> = ({
  open,
  snapshot,
  journalNotes,
  onClose,
  onAddJournalNote,
  onConfirmHorizontalLine,
  onConfirmRectangle,
}) => {
  const [tab, setTab] = useState<'chat' | 'journal'>('chat');
  const [input, setInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [requestsUsed, setRequestsUsed] = useState(0);
  const [resolvedIds, setResolvedIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const sendPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || busy) return;
    if (requestsUsed >= MAX_SESSION_REQUESTS) {
      setError(`Límite de presupuesto de sesión alcanzado (${MAX_SESSION_REQUESTS}/${MAX_SESSION_REQUESTS}).`);
      return;
    }

    setError(null);
    const userMsg: AgentMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text: trimmed,
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setBusy(true);

    try {
      const validCvd = snapshot?.cvd.filter((v): v is number => v !== null) ?? [];
      const context = {
        symbol: snapshot?.symbol ?? 'BTC',
        timeframe: snapshot?.timeframe ?? '5m',
        lastPrice: snapshot?.lastPrice ?? null,
        levels: snapshot?.levels ?? {},
        cvdLatest: validCvd.length > 0 ? validCvd[validCvd.length - 1] : null,
        footprintSummary: (snapshot?.footprint ?? []).slice(-10).map((c) => ({
          t: new Date(c.t).toISOString(),
          o: c.o,
          h: c.h,
          l: c.l,
          c: c.c,
          v: Number(c.v.toFixed(3)),
          delta: Number(c.delta.toFixed(3)),
          poc: c.pocPrice,
          complete: c.coverage.complete,
        })),
        tpoProfiles: (snapshot?.tpo ?? []).map((p) => ({
          label: p.label,
          poc: p.poc,
          vah: p.vah,
          val: p.val,
          ibHigh: p.ibHigh,
          ibLow: p.ibLow,
          high: p.high,
          low: p.low,
        })),
        journalNotes,
      };

      const res = await fetch('/api/agent/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          context,
          history: messages.map((m) => ({ role: m.role, text: m.text })),
        }),
      });

      const data = (await res.json()) as {
        reply?: string;
        toolTrace?: Array<{ name: string; args: Record<string, unknown> }>;
        proposedDrawings?: ProposedDrawing[];
        error?: string;
      };

      if (!res.ok || data.error) {
        setError(data.error ?? `Error HTTP ${res.status}`);
      } else {
        setRequestsUsed((n) => n + 1);
        setMessages((prev) => [
          ...prev,
          {
            id: `m-${Date.now()}`,
            role: 'model',
            text: data.reply ?? '',
            toolTrace: data.toolTrace,
            proposals: data.proposedDrawings,
          },
        ]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error de red');
    } finally {
      setBusy(false);
    }
  };

  const acceptProposal = (p: ProposedDrawing) => {
    if (p.kind === 'hline' && p.price !== undefined) {
      onConfirmHorizontalLine(p.price);
    } else if (p.kind === 'rect' && p.priceTop !== undefined && p.priceBottom !== undefined) {
      onConfirmRectangle({
        id: p.id,
        type: 'rect',
        t1: 0,
        t2: 0,
        p1: p.priceTop,
        p2: p.priceBottom,
        label: p.label,
      });
    }
    setResolvedIds((prev) => new Set(prev).add(p.id));
  };

  const rejectProposal = (id: string) => {
    setResolvedIds((prev) => new Set(prev).add(id));
  };

  return (
    <aside
      aria-label="Agente de análisis IA"
      className="flex flex-col w-80 sm:w-96 h-full border-l border-[#1D2535] bg-[#0F141D] text-[#E6EDF3] shrink-0"
    >
      <div className="flex items-center justify-between px-3 py-2 border-b border-[#1D2535]">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold">Agente de Análisis</span>
          <span className="text-[11px] text-[#8B97AB] font-mono-tabular">
            {requestsUsed}/{MAX_SESSION_REQUESTS}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[#0B0E14] rounded border border-[#1D2535] p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setTab('chat')}
              className={`px-2 py-0.5 rounded-sm ${tab === 'chat' ? 'bg-[#1E293B] text-white' : 'text-[#8B97AB]'}`}
            >
              Chat
            </button>
            <button
              type="button"
              onClick={() => setTab('journal')}
              className={`px-2 py-0.5 rounded-sm ${tab === 'journal' ? 'bg-[#1E293B] text-white' : 'text-[#8B97AB]'}`}
            >
              Diario ({journalNotes.length})
            </button>
          </div>
          <button type="button" onClick={onClose} aria-label="Cerrar agente" className="text-[#8B97AB] hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {tab === 'journal' ? (
        <div className="flex-1 flex flex-col p-3 gap-3 overflow-y-auto text-xs">
          <p className="text-[11px] text-[#8B97AB]">
            Notas locales que el agente puede consultar mediante <span className="font-mono-tabular">read_journal_notes</span>.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (noteInput.trim()) {
                onAddJournalNote(noteInput.trim());
                setNoteInput('');
              }
            }}
            className="flex gap-1.5"
          >
            <input
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder="Añadir nota de sesión..."
              className="flex-1 bg-[#0B0E14] border border-[#1D2535] rounded px-2 py-1.5 text-xs focus:outline-none focus:border-blue-500"
            />
            <button type="submit" className="px-2.5 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-500">
              Guardar
            </button>
          </form>

          <div className="space-y-2">
            {journalNotes.map((n, i) => (
              <div key={i} className="p-2.5 rounded border border-[#1D2535] bg-[#0B0E14] text-[#E6EDF3]">
                {n}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
            {messages.length === 0 && (
              <div className="space-y-2">
                <p className="text-[11px] text-[#8B97AB]">
                  Analiza contexto multitemporal, perfiles TPO, diario y calendario FOMC. Cualquier dibujo propuesto requiere tu confirmación.
                </p>
                <div className="space-y-1.5 pt-1">
                  {[
                    'Prepara la sesión: resume niveles clave y estructura TPO actual',
                    'Revisa el contexto MTF, CVD y dibuja líneas en pdHigh y pdLow',
                    'Resume expectativas de tasas Fed y notas del diario',
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => void sendPrompt(q)}
                      className="w-full text-left p-2 rounded border border-[#1D2535] bg-[#0B0E14] hover:border-blue-500/50 text-[#E6EDF3] transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((m) => (
              <div
                key={m.id}
                className={`rounded p-2.5 ${
                  m.role === 'user'
                    ? 'bg-blue-600/20 border border-blue-500/30 ml-6'
                    : 'bg-[#0B0E14] border border-[#1D2535] mr-2'
                }`}
              >
                {m.toolTrace && m.toolTrace.length > 0 && (
                  <div className="mb-2 space-y-1 text-[10px] font-mono-tabular text-[#8B97AB]">
                    {m.toolTrace.map((t, idx) => (
                      <div key={idx} className="truncate">
                        {t.name}({JSON.stringify(t.args)})
                      </div>
                    ))}
                  </div>
                )}

                <div className="whitespace-pre-wrap leading-relaxed text-[#E6EDF3]">{m.text}</div>

                {m.proposals && m.proposals.length > 0 && (
                  <div className="mt-2.5 space-y-1.5 border-t border-[#1D2535] pt-2">
                    {m.proposals.map((p) => {
                      const done = resolvedIds.has(p.id);
                      return (
                        <div
                          key={p.id}
                          className="flex items-center justify-between gap-2 p-2 rounded border border-[#243045] bg-[#131924]"
                        >
                          <div className="min-w-0">
                            <div className="font-medium truncate">{p.label}</div>
                            <div className="text-[10px] font-mono-tabular text-[#8B97AB]">
                              {p.kind === 'hline'
                                ? `Línea @ ${p.price}`
                                : `Zona ${p.priceBottom} – ${p.priceTop}`}
                            </div>
                          </div>
                          {done ? (
                            <span className="text-[10px] text-[#8B97AB] shrink-0">Aplicado</span>
                          ) : (
                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() => acceptProposal(p)}
                                title="Confirmar dibujo"
                                className="p-1 rounded bg-emerald-600/80 hover:bg-emerald-600 text-white"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => rejectProposal(p.id)}
                                title="Descartar"
                                className="p-1 rounded bg-[#1E293B] hover:bg-red-600/70 text-[#8B97AB] hover:text-white"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}

            {busy && (
              <div className="text-[11px] text-[#8B97AB] animate-pulse">Analizando datos y herramientas...</div>
            )}
            {error && (
              <div className="p-2 rounded border border-red-500/40 bg-red-500/10 text-[11px] text-red-300">
                {error}
              </div>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void sendPrompt(input);
            }}
            className="p-2.5 border-t border-[#1D2535] flex items-center gap-1.5"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder={`Pregunta sobre ${snapshot?.symbol ?? 'BTC'}...`}
              className="flex-1 bg-[#0B0E14] border border-[#1D2535] rounded px-2.5 py-1.5 text-xs text-[#E6EDF3] focus:outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={busy || !input.trim()}
              aria-label="Enviar consulta"
              className="p-1.5 rounded bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-40"
            >
              <Send className="w-3.5 h-3.5" />
            </button>
          </form>
        </>
      )}
    </aside>
  );
};
