import React from 'react';
import { Minus, MousePointer, Square, Trash2, TrendingUp, Type } from 'lucide-react';
import type { DrawingTool } from '../core/types';

interface DrawingToolbarProps {
  activeTool: DrawingTool;
  drawingCount: number;
  onSelectTool: (tool: DrawingTool) => void;
  onClearDrawings: () => void;
}

export const DrawingToolbar: React.FC<DrawingToolbarProps> = ({
  activeTool,
  drawingCount,
  onSelectTool,
  onClearDrawings,
}) => {
  const tools: { id: DrawingTool; label: string; icon: React.ReactNode }[] = [
    { id: 'cursor', label: 'Cursor / Pan', icon: <MousePointer className="w-4 h-4" /> },
    { id: 'hline', label: 'Línea horizontal', icon: <Minus className="w-4 h-4" /> },
    { id: 'trend', label: 'Línea de tendencia', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'rect', label: 'Rectángulo de zona', icon: <Square className="w-4 h-4" /> },
    { id: 'text', label: 'Anotación de texto', icon: <Type className="w-4 h-4" /> },
  ];

  return (
    <aside
      aria-label="Herramientas de dibujo"
      className="flex flex-col items-center py-2 px-1 gap-1.5 bg-[#0F141D] border-l border-[#1D2535] shrink-0"
    >
      {tools.map((t) => {
        const active = activeTool === t.id;
        return (
          <button
            key={t.id}
            type="button"
            onClick={() => onSelectTool(t.id)}
            title={t.label}
            aria-label={t.label}
            className={`w-8 h-8 flex items-center justify-center rounded transition-colors ${
              active
                ? 'bg-blue-600 text-white'
                : 'text-[#8B97AB] hover:text-[#E6EDF3] hover:bg-[#1A2232]'
            }`}
          >
            {t.icon}
          </button>
        );
      })}

      <div className="w-5 h-px bg-[#1D2535] my-1" />

      <button
        type="button"
        onClick={onClearDrawings}
        disabled={drawingCount === 0}
        title={`Borrar dibujos (${drawingCount})`}
        aria-label="Borrar todos los dibujos"
        className="w-8 h-8 flex items-center justify-center rounded text-[#8B97AB] hover:text-red-400 hover:bg-[#1A2232] disabled:opacity-30 disabled:pointer-events-none transition-colors"
      >
        <Trash2 className="w-4 h-4" />
      </button>
    </aside>
  );
};
