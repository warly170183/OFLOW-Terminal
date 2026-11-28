import React from 'react';
import { Bell, Bot, Link2 } from 'lucide-react';
import type { SymbolId, WorkspaceTab } from '../core/types';

interface WorkspaceTabsProps {
  activeTab: WorkspaceTab;
  symbol: SymbolId;
  agentOpen: boolean;
  alertCount: number;
  triggeredCount: number;
  titanEnabled: boolean;
  onSelectTab: (tab: WorkspaceTab) => void;
  onToggleAgent: () => void;
  onOpenAlerts: () => void;
  onOpenTitan: () => void;
}

export const WorkspaceTabs: React.FC<WorkspaceTabsProps> = ({
  activeTab,
  symbol,
  agentOpen,
  alertCount,
  triggeredCount,
  titanEnabled,
  onSelectTab,
  onToggleAgent,
  onOpenAlerts,
  onOpenTitan,
}) => {
  const tabs: { id: WorkspaceTab; label: string }[] = [
    { id: 'terminal', label: `${symbol}/USDT` },
    { id: 'liquidation', label: 'Liquidaciones≈' },
    { id: 'liquidity', label: 'Mapa de Liquidez' },
    { id: 'positioning', label: 'Posicionamiento' },
    { id: 'markets', label: 'Mercados' },
    { id: 'fed', label: 'Tasas Fed' },
    { id: 'heatmap', label: 'Heatmap Cripto' },
    { id: 'architecture', label: 'Arquitectura' },
    { id: 'manual', label: 'Manual de Usuario' },
  ];

  return (
    <div className="flex items-center justify-between gap-4 px-3 h-10 bg-[#090C11] border-b border-[#1D2535] shrink-0 overflow-x-auto">
      <div className="flex items-center gap-1 min-w-0">
        <span className="text-xs font-bold tracking-tight text-[#E6EDF3] mr-2 whitespace-nowrap shrink-0">
          OFLOW
        </span>

        <nav aria-label="Espacios de trabajo" className="flex items-center gap-0.5">
          {tabs.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => onSelectTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-t transition-colors whitespace-nowrap shrink-0 border-b-2 ${
                  active
                    ? 'bg-[#0F141D] text-[#E6EDF3] border-blue-500'
                    : 'text-[#8B97AB] hover:text-[#E6EDF3] border-transparent hover:bg-[#0F141D]/60'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={onOpenAlerts}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
            triggeredCount > 0
              ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
              : 'border-[#1D2535] bg-[#0F141D] text-[#8B97AB] hover:text-[#E6EDF3]'
          }`}
          title="Alertas de precio"
        >
          <Bell className="w-3.5 h-3.5" />
          <span>Alertas{alertCount > 0 ? ` (${alertCount})` : ''}</span>
        </button>

        <button
          type="button"
          onClick={onOpenTitan}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
            titanEnabled
              ? 'border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20'
              : 'border-[#1D2535] bg-[#0F141D] text-[#8B97AB] hover:text-[#E6EDF3]'
          }`}
          title="Conexión e intercambio de datos con Titán"
        >
          <Link2 className="w-3.5 h-3.5" />
          <span>Titán</span>
        </button>

        <button
          type="button"
          onClick={onToggleAgent}
          className={`flex items-center gap-1.5 px-2.5 py-1 text-xs rounded border transition-colors whitespace-nowrap shrink-0 ${
            agentOpen
              ? 'border-blue-500/70 bg-blue-600 text-white'
              : 'border-[#1D2535] bg-[#0F141D] text-[#E6EDF3] hover:bg-[#161D2B]'
          }`}
        >
          <Bot className="w-3.5 h-3.5" />
          <span>Agente IA</span>
        </button>
      </div>
    </div>
  );
};
