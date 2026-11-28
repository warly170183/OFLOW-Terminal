import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, RotateCcw, SkipForward } from 'lucide-react';
import type { ExId, WorkerSnapshot } from '../../core/types';
import { setupHiDpiCanvas, THEME } from '../shared/canvas';

interface ArchitectureViewProps {
  snapshot: WorkerSnapshot | null;
}

type ArchNodeId =
  | 'exchanges'
  | 'feeds'
  | 'worker'
  | 'core'
  | 'coverage'
  | 'canvas'
  | 'server';

interface ArchNodeSpec {
  id: ArchNodeId;
  title: string;
  subtitle: string;
  files: string[];
  summary: string;
  details: string[];
  invariants: string[];
}

const NODES: Record<ArchNodeId, ArchNodeSpec> = {
  exchanges: {
    id: 'exchanges',
    title: '1. Endpoints Públicos (4 Exchanges)',
    subtitle: 'WebSocket + REST sin claves ni cuentas',
    files: ['wss://ws.okx.com:8443/ws/v5/public', 'wss://fstream.binance.com/market|public', 'wss://stream.bybit.com/v5/public/linear', 'wss://api.hyperliquid.xyz/ws'],
    summary:
      'Fuentes públicas de perpetuos USDT (OKX, Binance USDⓈ-M, Bybit linear) y perpetuo de Hyperliquid. Ninguna petición requiere autenticación ni API keys.',
    details: [
      'OKX: trades + books (400 niveles), volumen convertido vía ctVal × ctMult.',
      'Binance: rutas separadas /market (@aggTrade, m=true → venta) y /public (@depth@100ms).',
      'Bybit: publicTrade + orderbook.200 con reinicio en snapshot o u === 1.',
      'Hyperliquid: trades (descarta previas a la suscripción) + l2Book completo por mensaje.',
    ],
    invariants: ['Solo endpoints públicos', 'Tiempo interno en ms UTC', 'Volumen en moneda base'],
  },
  feeds: {
    id: 'feeds',
    title: '2. Adaptadores y Reconexión (src/feeds/)',
    subtitle: 'Sincronización de libro y watchdog 35s',
    files: ['src/feeds/base.ts', 'src/feeds/okx.ts', 'src/feeds/binance.ts', 'src/feeds/bybit.ts', 'src/feeds/hyperliquid.ts'],
    summary:
      'Cada exchange corre en un adaptador independiente con verificación estricta de secuencia de libro y tolerancia a fallos aislados.',
    details: [
      'Backoff exponencial de 1 s a 30 s, límite de conexión de 8 s y watchdog de silencio de 35 s.',
      'OKX exige prevSeqId == último seqId; Binance sincroniza buffer WS + snapshot REST (/fapi/v1/depth) verificando pu == u anterior.',
      'Empalme histórico sin duplicados antes del primer tradeId / aggTradeId en vivo.',
      'Si un exchange cae o bloquea por región (403/451), los demás continúan sin interrupción.',
    ],
    invariants: ['Un exchange caído no detiene a los demás', 'Fallback CORS automático vía proxy REST'],
  },
  worker: {
    id: 'worker',
    title: '3. Web Worker y TradeStore (src/worker/)',
    subtitle: 'Ingesta fuera del hilo UI · Retención 720 min · 10 Hz',
    files: ['src/worker/market.worker.ts', 'src/core/footprint.ts'],
    summary:
      'Toda la ingesta WebSocket, agregación por minuto/precio y alineación entre exchanges se ejecuta en un Web Worker dedicado para mantener la interfaz fluida a 60 fps.',
    details: [
      'TradeStore: Map<minuto, Partial<Record<ExId, Map<idxBase, [venta, compra]>>>> con retención en memoria de 720 minutos (12 h).',
      'Paso base de precio: paso 1-2-5 más cercano por arriba a precio × 0,00001.',
      'Alineación de precios: desfase = mid_referencia − mid_exchange. Instantáneo para libro (evita cruces) y EMA α=0,1 cada 500 ms para operaciones.',
      'Emite WorkerSnapshot a la interfaz como máximo 10 veces por segundo (100 ms), enviando únicamente las filas visibles.',
    ],
    invariants: ['La interfaz no calcula', 'Emisión throttled ≤ 10 Hz', 'Memoria acotada a 720 min'],
  },
  core: {
    id: 'core',
    title: '4. Núcleo Matemático Puro (src/core/)',
    subtitle: 'Funciones puras deterministas verificadas en Vitest',
    files: ['src/core/math.ts', 'src/core/footprint.ts', 'src/core/tpo.ts', 'src/core/levels.ts', 'src/core/book.ts', 'src/core/liquidation.ts', 'src/core/chartTypes.ts'],
    summary:
      'Contiene toda la lógica cuantitativa sin efectos secundarios ni dependencias del DOM, validada por pruebas unitarias y fixtures por exchange.',
    details: [
      'Footprint: celda auto 1-2-5 (~14 px), POC, Delta, desequilibrio diagonal 3× con filtro de mediana y existencia de fila vecina.',
      'TPO: velas de 30m en UTC, letras A–Z y a–v, POC centrado en empates, Área de Valor 70 %, Balance Inicial (A+B), single prints y unión/separación de días.',
      'Niveles clave: pdHigh/pdLow exactos de referencia; dVWAP≈, pwVWAP≈ y dPOC≈ marcados con ≈.',
      'Liquidaciones≈ y Tipos de gráfico: modelo estimado de apalancamientos (no datos del exchange), Heikin Ashi y Perfil de Volumen de Sesión.',
    ],
    invariants: ['Todo dato aproximado se marca con ≈', 'Todo modelo se etiqueta como «estimado»'],
  },
  coverage: {
    id: 'coverage',
    title: '5. Motor de Cobertura y CVD (src/core/coverage.ts)',
    subtitle: 'Integridad temporal y detección de huecos',
    files: ['src/core/coverage.ts'],
    summary:
      'Garantiza que ningún dato incompleto se presente como completo. Registra inicio de cobertura, huecos de desconexión y ausencias.',
    details: [
      'Una vela [inicio, fin) está completa para un exchange si coverage.from ≤ inicio, ningún hueco solapa el rango y downSince no cae dentro.',
      'Las velas incompletas muestran explícitamente «Parcial n/m» indicando cuántos exchanges activos la cubren.',
      'Los exchanges que nunca entregaron datos se anuncian como «Ausente» en el pie de estado.',
      'El CVD acumula delta exclusivamente sobre velas visibles completas, cortando la línea ante cualquier hueco.',
    ],
    invariants: ['Nunca presentar como completo un dato incompleto', 'CVD suma solo velas completas'],
  },
  canvas: {
    id: 'canvas',
    title: '6. Paneles Canvas 2D y UI React (src/panels/, src/ui/)',
    subtitle: 'Renderizado HiDPI < 16 ms y persistencia localStorage',
    files: ['src/panels/footprint/FootprintCanvas.tsx', 'src/panels/tpo/TpoCanvas.tsx', 'src/panels/dom/DomCanvas.tsx', 'src/ui/TopBar.tsx', 'src/ui/AgentDrawer.tsx', 'src/settings/storage.ts'],
    summary:
      'React gestiona únicamente barras, pestañas, menús y persistencia segura en localStorage; los tres paneles principales dibujan directamente sobre Canvas 2D escalado por DPR.',
    details: [
      'Footprint, TPO y DOM comparten una única vista en 3 columnas (≥ 980 px) o pestañas móviles (< 980 px).',
      'Señalización dual: compra/venta y bids/asks se distinguen siempre por posición izquierda/derecha y signo (+/-), nunca solo por color.',
      'Herramientas de dibujo (líneas, tendencia, rectángulos, texto) y alertas de precio persistentes.',
    ],
    invariants: ['Dibujo < 16 ms con 4 exchanges', 'Sin botón Trade ni envío de órdenes'],
  },
  server: {
    id: 'server',
    title: '7. Servidor Express + Agente IA (server.ts)',
    subtitle: 'Proxy REST público y Gemini con herramientas tipadas',
    files: ['server.ts', 'src/ui/AgentDrawer.tsx'],
    summary:
      'Sirve el cliente Vite/SPA en el puerto 3000, provee rutas proxy estrictamente públicas (allowlist sin claves) para evitar bloqueos CORS y aloja el Agente IA.',
    details: [
      'Proxy público /api/rest/{okx,binance,bybit,hyperliquid} y agregadores /api/market/{positioning,heatmap,world,fed,candles}.',
      'Agente IA (/api/agent/chat) con gemini-4-hydrogen en servidor usando GEMINI_API_KEY (nunca expuesta al navegador).',
      'Herramientas con esquema: read_mtf_context, read_tpo, read_journal_notes, read_economic_calendar, draw_horizontal_line y draw_rectangle.',
      'Los dibujos propuestos por el agente exigen confirmación explícita del usuario y cuentan con límite de consultas por sesión.',
    ],
    invariants: ['Ninguna clave en el navegador', 'Cero herramientas de ejecución de órdenes'],
  },
};

const STAGE_ORDER: ArchNodeId[] = ['exchanges', 'feeds', 'worker', 'core', 'coverage', 'canvas'];

const EX_META: { id: ExId; label: string; color: string }[] = [
  { id: 'okx', label: 'OKX', color: '#38BDF8' },
  { id: 'binance', label: 'Binance', color: '#F59E0B' },
  { id: 'bybit', label: 'Bybit', color: '#A855F7' },
  { id: 'hyper', label: 'Hyperliquid', color: '#22C55E' },
];

export const ArchitectureView: React.FC<ArchitectureViewProps> = ({ snapshot }) => {
  const [selectedNode, setSelectedNode] = useState<ArchNodeId>('worker');
  const [playing, setPlaying] = useState(true);
  const [simDown, setSimDown] = useState<Record<ExId, boolean>>({
    okx: false,
    binance: false,
    bybit: false,
    hyper: false,
  });
  const [simAlign, setSimAlign] = useState(true);
  const [activeStageIdx, setActiveStageIdx] = useState<number | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: 480 });

  const simRef = useRef({ simDown, simAlign, playing, selectedNode, activeStageIdx });
  simRef.current = { simDown, simAlign, playing, selectedNode, activeStageIdx };

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute node hitboxes dynamically from canvas dimensions
  const layoutBoxes = useMemo(() => {
    const w = Math.max(640, size.w);
    const h = Math.max(420, size.h);
    const padX = 24;
    const colW = (w - padX * 2) / 4;

    return {
      w,
      h,
      exchanges: EX_META.map((ex, i) => ({
        ...ex,
        x: padX,
        y: 34 + i * ((h - 140) / 4),
        w: Math.min(150, colW * 0.78),
        h: 46,
      })),
      server: {
        id: 'server' as ArchNodeId,
        x: padX,
        y: h - 78,
        w: Math.min(150, colW * 0.78),
        h: 52,
      },
      feeds: {
        id: 'feeds' as ArchNodeId,
        x: padX + colW * 1.0,
        y: 52,
        w: Math.min(168, colW * 0.85),
        h: h - 150,
      },
      worker: {
        id: 'worker' as ArchNodeId,
        x: padX + colW * 2.02,
        y: 44,
        w: Math.min(182, colW * 0.88),
        h: (h - 108) * 0.56,
      },
      coverage: {
        id: 'coverage' as ArchNodeId,
        x: padX + colW * 2.02,
        y: 44 + (h - 108) * 0.62,
        w: Math.min(182, colW * 0.88),
        h: (h - 108) * 0.38,
      },
      core: {
        id: 'core' as ArchNodeId,
        x: padX + colW * 3.04,
        y: 44,
        w: Math.min(182, colW * 0.88),
        h: (h - 108) * 0.48,
      },
      canvas: {
        id: 'canvas' as ArchNodeId,
        x: padX + colW * 3.04,
        y: 44 + (h - 108) * 0.54,
        w: Math.min(182, colW * 0.88),
        h: (h - 108) * 0.46,
      },
    };
  }, [size]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let raf = 0;
    let phase = 0;
    let lastTs = performance.now();

    const drawRoundBox = (
      ctx: CanvasRenderingContext2D,
      x: number,
      y: number,
      w: number,
      h: number,
      r: number,
      fill: string,
      stroke: string,
      lineWidth = 1
    ) => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fillStyle = fill;
      ctx.fill();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.stroke();
    };

    const drawFlowLine = (
      ctx: CanvasRenderingContext2D,
      x1: number,
      y1: number,
      x2: number,
      y2: number,
      color: string,
      active: boolean,
      particleOffset: number
    ) => {
      const mx = (x1 + x2) / 2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.bezierCurveTo(mx, y1, mx, y2, x2, y2);
      ctx.strokeStyle = active ? color : 'rgba(245, 158, 11, 0.35)';
      ctx.lineWidth = active ? 1.75 : 1.25;
      if (!active) ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      if (active) {
        // 2 animated pulses along cubic bezier
        for (let p = 0; p < 2; p++) {
          const t = (particleOffset + p * 0.5) % 1;
          const u = 1 - t;
          const px = u * u * u * x1 + 3 * u * u * t * mx + 3 * u * t * t * mx + t * t * t * x2;
          const py = u * u * u * y1 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y2;
          ctx.beginPath();
          ctx.arc(px, py, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        }
      }
    };

    const render = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      if (simRef.current.playing) {
        phase = (phase + dt * 0.45) % 1;
      }

      const { w, h } = size;
      const ctx = setupHiDpiCanvas(canvas, w, h);
      if (!ctx) return;

      ctx.fillStyle = THEME.bg;
      ctx.fillRect(0, 0, w, h);

      // Subtle architectural grid
      ctx.strokeStyle = 'rgba(29, 37, 53, 0.35)';
      ctx.lineWidth = 1;
      for (let gx = 0; gx < w; gx += 32) {
        ctx.beginPath();
        ctx.moveTo(gx, 0);
        ctx.lineTo(gx, h);
        ctx.stroke();
      }
      for (let gy = 0; gy < h; gy += 32) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(w, gy);
        ctx.stroke();
      }

      const b = layoutBoxes;
      const { simDown: downMap, simAlign: aligned, selectedNode: sel, activeStageIdx: stIdx } = simRef.current;
      const highlightedNode = stIdx !== null ? STAGE_ORDER[stIdx] : sel;
      const activeExCount = EX_META.filter((e) => !downMap[e.id]).length;
      const allComplete = activeExCount === 4;

      // 1) Draw edges + particles
      b.exchanges.forEach((ex, i) => {
        const isUp = !downMap[ex.id];
        const targetY = b.feeds.y + 32 + i * ((b.feeds.h - 64) / 3);
        drawFlowLine(ctx, ex.x + ex.w, ex.y + ex.h / 2, b.feeds.x, targetY, ex.color, isUp, (phase + i * 0.17) % 1);
      });

      // Server -> Canvas/Agent & Feeds (REST proxy)
      drawFlowLine(
        ctx,
        b.server.x + b.server.w,
        b.server.y + b.server.h / 2,
        b.feeds.x,
        b.feeds.y + b.feeds.h - 14,
        '#64748B',
        true,
        (phase + 0.3) % 1
      );

      // Feeds -> Worker
      drawFlowLine(
        ctx,
        b.feeds.x + b.feeds.w,
        b.feeds.y + b.feeds.h * 0.35,
        b.worker.x,
        b.worker.y + b.worker.h * 0.45,
        activeExCount > 0 ? '#38BDF8' : '#EF4444',
        activeExCount > 0,
        phase
      );

      // Feeds -> Coverage
      drawFlowLine(
        ctx,
        b.feeds.x + b.feeds.w,
        b.feeds.y + b.feeds.h * 0.75,
        b.coverage.x,
        b.coverage.y + b.coverage.h * 0.5,
        allComplete ? '#22C55E' : '#F59E0B',
        activeExCount > 0,
        (phase + 0.25) % 1
      );

      // Worker <-> Core
      drawFlowLine(
        ctx,
        b.worker.x + b.worker.w,
        b.worker.y + b.worker.h * 0.5,
        b.core.x,
        b.core.y + b.core.h * 0.5,
        '#60A5FA',
        activeExCount > 0,
        (phase + 0.1) % 1
      );

      // Coverage -> Canvas (CVD gating)
      drawFlowLine(
        ctx,
        b.coverage.x + b.coverage.w,
        b.coverage.y + b.coverage.h * 0.5,
        b.canvas.x,
        b.canvas.y + b.canvas.h * 0.35,
        allComplete ? '#22C55E' : '#F59E0B',
        activeExCount > 0,
        (phase + 0.4) % 1
      );

      // Core -> Canvas (10Hz snapshot)
      drawFlowLine(
        ctx,
        b.core.x + b.core.w / 2,
        b.core.y + b.core.h,
        b.canvas.x + b.canvas.w / 2,
        b.canvas.y,
        '#A855F7',
        activeExCount > 0,
        (phase + 0.6) % 1
      );

      // 2) Draw Exchange boxes
      b.exchanges.forEach((ex) => {
        const isDown = downMap[ex.id];
        const isSel = highlightedNode === 'exchanges';
        const liveHealth = snapshot?.health[ex.id];
        drawRoundBox(
          ctx,
          ex.x,
          ex.y,
          ex.w,
          ex.h,
          6,
          isDown ? 'rgba(245, 158, 11, 0.08)' : '#0F141D',
          isSel ? '#3B82F6' : isDown ? '#F59E0B' : '#1D2535',
          isSel ? 2 : 1
        );
        ctx.fillStyle = isDown ? '#F59E0B' : '#E6EDF3';
        ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(ex.label, ex.x + 10, ex.y + 18);

        ctx.fillStyle = isDown ? '#FBBF24' : '#8B97AB';
        ctx.font = '10px "JetBrains Mono", monospace';
        const liveTxt = isDown
          ? 'CORTE SIMULADO'
          : liveHealth?.status === 'live'
          ? `LIVE · ${liveHealth.delayMs ?? 0}ms`
          : 'WS + REST público';
        ctx.fillText(liveTxt, ex.x + 10, ex.y + 34);
      });

      // Server box
      drawRoundBox(
        ctx,
        b.server.x,
        b.server.y,
        b.server.w,
        b.server.h,
        6,
        '#0F141D',
        highlightedNode === 'server' ? '#3B82F6' : '#1D2535',
        highlightedNode === 'server' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 11.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Express + Gemini', b.server.x + 10, b.server.y + 20);
      ctx.fillStyle = '#8B97AB';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('/api/rest & /agent', b.server.x + 10, b.server.y + 37);

      // Feeds box
      drawRoundBox(
        ctx,
        b.feeds.x,
        b.feeds.y,
        b.feeds.w,
        b.feeds.h,
        6,
        '#0F141D',
        highlightedNode === 'feeds' ? '#3B82F6' : '#1D2535',
        highlightedNode === 'feeds' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Adaptadores', b.feeds.x + 12, b.feeds.y + 22);
      ctx.fillStyle = '#8B97AB';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('src/feeds/*.ts', b.feeds.x + 12, b.feeds.y + 38);
      ['Backoff 1s–30s', 'Watchdog 35s', 'Sync libro seq/pu', 'ctVal × ctMult'].forEach((line, idx) => {
        ctx.fillStyle = '#CBD5E1';
        ctx.font = '10.5px "Plus Jakarta Sans", sans-serif';
        ctx.fillText(`• ${line}`, b.feeds.x + 12, b.feeds.y + 68 + idx * 24);
      });

      // Worker box
      drawRoundBox(
        ctx,
        b.worker.x,
        b.worker.y,
        b.worker.w,
        b.worker.h,
        6,
        '#0F141D',
        highlightedNode === 'worker' ? '#3B82F6' : '#1D2535',
        highlightedNode === 'worker' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Web Worker + Almacén', b.worker.x + 12, b.worker.y + 22);
      ctx.fillStyle = '#38BDF8';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('TradeStore 720 min · 10 Hz', b.worker.x + 12, b.worker.y + 38);
      ctx.fillStyle = aligned ? '#86EFAC' : '#94A3B8';
      ctx.font = '10.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(
        aligned ? 'Alineación: ON (EMA 500ms + inst.)' : 'Alineación: OFF (precios crudos)',
        b.worker.x + 12,
        b.worker.y + 62
      );
      ctx.fillStyle = '#8B97AB';
      ctx.fillText(
        `Paso base: ${snapshot?.baseStep ?? 1} · Celda: ${snapshot?.cellStep ?? 5}`,
        b.worker.x + 12,
        b.worker.y + 82
      );

      // Coverage box
      drawRoundBox(
        ctx,
        b.coverage.x,
        b.coverage.y,
        b.coverage.w,
        b.coverage.h,
        6,
        allComplete ? '#0F141D' : 'rgba(245, 158, 11, 0.08)',
        highlightedNode === 'coverage' ? '#3B82F6' : allComplete ? '#1D2535' : '#F59E0B',
        highlightedNode === 'coverage' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Cobertura y CVD', b.coverage.x + 12, b.coverage.y + 22);
      ctx.fillStyle = allComplete ? '#22C55E' : '#F59E0B';
      ctx.font = '11px "JetBrains Mono", monospace';
      ctx.fillText(
        allComplete ? 'Completa 4/4 · CVD activo' : `Parcial ${activeExCount}/4 · CVD pausado`,
        b.coverage.x + 12,
        b.coverage.y + 44
      );
      ctx.fillStyle = '#8B97AB';
      ctx.font = '10px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Registra huecos y ausentes', b.coverage.x + 12, b.coverage.y + 64);

      // Core box
      drawRoundBox(
        ctx,
        b.core.x,
        b.core.y,
        b.core.w,
        b.core.h,
        6,
        '#0F141D',
        highlightedNode === 'core' ? '#3B82F6' : '#1D2535',
        highlightedNode === 'core' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Núcleo Puro (src/core/)', b.core.x + 12, b.core.y + 22);
      ctx.fillStyle = '#8B97AB';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('27 tests verdes en Vitest', b.core.x + 12, b.core.y + 38);
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '10.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('• Footprint + Imbalance 3×', b.core.x + 12, b.core.y + 60);
      ctx.fillText('• TPO 30m + VA 70% + IB', b.core.x + 12, b.core.y + 78);
      ctx.fillText('• DOM + Liquidaciones≈', b.core.x + 12, b.core.y + 96);

      // Canvas box
      drawRoundBox(
        ctx,
        b.canvas.x,
        b.canvas.y,
        b.canvas.w,
        b.canvas.h,
        6,
        '#0F141D',
        highlightedNode === 'canvas' ? '#3B82F6' : '#1D2535',
        highlightedNode === 'canvas' ? 2 : 1
      );
      ctx.fillStyle = '#E6EDF3';
      ctx.font = '600 12px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('Canvas 2D + React UI', b.canvas.x + 12, b.canvas.y + 22);
      ctx.fillStyle = '#A855F7';
      ctx.font = '10px "JetBrains Mono", monospace';
      ctx.fillText('Render < 16 ms · HiDPI', b.canvas.x + 12, b.canvas.y + 38);
      ctx.fillStyle = '#CBD5E1';
      ctx.font = '10.5px "Plus Jakarta Sans", sans-serif';
      ctx.fillText('• Solo filas visibles', b.canvas.x + 12, b.canvas.y + 60);
      ctx.fillText('• localStorage try/catch', b.canvas.x + 12, b.canvas.y + 78);
      ctx.fillText('• Sin cálculo en interfaz', b.canvas.x + 12, b.canvas.y + 96);

      if (simRef.current.playing || stIdx !== null) {
        raf = requestAnimationFrame(render);
      }
    };

    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [layoutBoxes, size, snapshot, playing, simDown, simAlign, selectedNode, activeStageIdx]);

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const b = layoutBoxes;

    const hit = (box: { x: number; y: number; w: number; h: number }) =>
      x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;

    if (b.exchanges.some((ex) => hit(ex))) {
      setSelectedNode('exchanges');
      setActiveStageIdx(null);
    } else if (hit(b.server)) {
      setSelectedNode('server');
      setActiveStageIdx(null);
    } else if (hit(b.feeds)) {
      setSelectedNode('feeds');
      setActiveStageIdx(null);
    } else if (hit(b.worker)) {
      setSelectedNode('worker');
      setActiveStageIdx(null);
    } else if (hit(b.coverage)) {
      setSelectedNode('coverage');
      setActiveStageIdx(null);
    } else if (hit(b.core)) {
      setSelectedNode('core');
      setActiveStageIdx(null);
    } else if (hit(b.canvas)) {
      setSelectedNode('canvas');
      setActiveStageIdx(null);
    }
  };

  const activeSpec = NODES[activeStageIdx !== null ? STAGE_ORDER[activeStageIdx] : selectedNode];

  return (
    <div className="flex flex-col h-full w-full bg-[#0B0E14] text-[#E6EDF3] overflow-hidden">
      {/* Top Interactive Controls Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 bg-[#0F141D] border-b border-[#1D2535] text-xs shrink-0">
        <div className="flex items-center gap-3">
          <h1 className="text-sm font-semibold">Arquitectura de OFLOW Terminal</h1>
          <span className="text-[#8B97AB]">Haz clic en cualquier bloque para inspeccionar su código y reglas</span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPlaying((p) => !p)}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#1D2535] bg-[#0B0E14] hover:bg-[#161D2B]"
          >
            {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{playing ? 'Pausar flujo' : 'Reanudar flujo'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = activeStageIdx === null ? 0 : (activeStageIdx + 1) % STAGE_ORDER.length;
              setActiveStageIdx(next);
              setSelectedNode(STAGE_ORDER[next]);
            }}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-[#1D2535] bg-[#0B0E14] hover:bg-[#161D2B]"
          >
            <SkipForward className="w-3.5 h-3.5" />
            <span>Paso a paso</span>
          </button>

          <button
            type="button"
            onClick={() => setSimAlign((a) => !a)}
            className={`px-2.5 py-1 rounded border transition-colors ${
              simAlign
                ? 'border-blue-500/60 bg-blue-500/15 text-blue-300'
                : 'border-[#1D2535] bg-[#0B0E14] text-[#8B97AB]'
            }`}
          >
            Simular Alineación: {simAlign ? 'Sí' : 'No'}
          </button>

          <button
            type="button"
            onClick={() => {
              setSimDown({ okx: false, binance: false, bybit: false, hyper: false });
              setSimAlign(true);
              setActiveStageIdx(null);
              setPlaying(true);
            }}
            className="flex items-center gap-1 px-2 py-1 rounded border border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white"
            title="Restablecer simulación"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main 2-Zone Sandbox Layout */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Left/Top: Dynamic Interactive Diagram + Fault Simulator */}
        <div className="flex-1 min-w-0 flex flex-col min-h-[380px]">
          <div ref={stageRef} className="relative flex-1 min-h-[340px]">
            <canvas
              ref={canvasRef}
              onClick={handleCanvasClick}
              className="block w-full h-full cursor-pointer"
            />
          </div>

          {/* Exchange Fault Simulation Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-[#0F141D] border-t border-[#1D2535] text-xs shrink-0">
            <span className="text-[#8B97AB]">
              Simular caída de exchange (observa el impacto en Cobertura y CVD):
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {EX_META.map((ex) => {
                const isDown = simDown[ex.id];
                return (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => setSimDown((prev) => ({ ...prev, [ex.id]: !prev[ex.id] }))}
                    className={`px-2.5 py-1 rounded border font-mono-tabular transition-colors ${
                      isDown
                        ? 'border-amber-500/60 bg-amber-500/15 text-amber-300'
                        : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    {ex.label}: {isDown ? 'Caído' : 'Activo'}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Inspector & Concept Deck */}
        <aside className="w-full lg:w-[400px] border-t lg:border-t-0 lg:border-l border-[#1D2535] bg-[#0F141D] p-4 overflow-y-auto shrink-0 space-y-4">
          <div className="flex flex-wrap gap-1">
            {(Object.keys(NODES) as ArchNodeId[]).map((nid) => (
              <button
                key={nid}
                type="button"
                onClick={() => {
                  setSelectedNode(nid);
                  setActiveStageIdx(null);
                }}
                className={`px-2 py-1 text-[11px] rounded border transition-colors ${
                  activeSpec.id === nid
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-[#1D2535] bg-[#0B0E14] text-[#8B97AB] hover:text-white'
                }`}
              >
                {NODES[nid].title.split('.')[0]}
              </button>
            ))}
          </div>

          <div className="space-y-2 border-b border-[#1D2535] pb-3">
            <h2 className="text-base font-semibold text-[#E6EDF3]">{activeSpec.title}</h2>
            <p className="text-xs text-sky-400">{activeSpec.subtitle}</p>
            <p className="text-xs leading-relaxed text-[#CBD5E1]">{activeSpec.summary}</p>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#E6EDF3]">Mecanismo técnico</h3>
            <ul className="space-y-1.5 text-xs text-[#94A3B8] leading-relaxed">
              {activeSpec.details.map((d, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-blue-400 shrink-0">•</span>
                  <span>{d}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[#E6EDF3]">Archivos / Rutas</h3>
            <div className="space-y-1 font-mono-tabular text-[11px] text-[#8B97AB] bg-[#0B0E14] border border-[#1D2535] rounded p-2.5">
              {activeSpec.files.map((f) => (
                <div key={f} className="truncate">{f}</div>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <h3 className="text-xs font-semibold text-[#E6EDF3]">Reglas e invariantes</h3>
            <div className="space-y-1">
              {activeSpec.invariants.map((inv) => (
                <div
                  key={inv}
                  className="text-[11px] px-2.5 py-1.5 rounded border border-[#1D2535] bg-[#0B0E14] text-emerald-300"
                >
                  {inv}
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
