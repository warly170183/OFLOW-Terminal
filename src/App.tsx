import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  checkSlTpTrigger,
  closeBacktestPosition,
  type BacktestClosedTrade,
  type BacktestPosition,
} from './core/backtest';
import { createLiquidityBuffer, pushLiquiditySlice, type LiquidityHistoryBuffer } from './core/liquidityMap';
import type {
  BacktestSpeed,
  ChartDrawing,
  DrawingTool,
  ExId,
  LiquidityHeatColumn,
  PriceAlert,
  UserSettings,
  WorkerSnapshot,
  WorkspaceTab,
} from './core/types';
import { DomCanvas } from './panels/dom/DomCanvas';
import { ArchitectureView } from './panels/docs/ArchitectureView';
import { UserManualView } from './panels/docs/UserManualView';
import { FedRateView } from './panels/fed/FedRateView';
import { FootprintCanvas } from './panels/footprint/FootprintCanvas';
import { CryptoHeatmapView } from './panels/heatmap/CryptoHeatmapView';
import { LiquidationView } from './panels/liquidation/LiquidationView';
import { LiquidityHeatmapView } from './panels/liquidity/LiquidityHeatmapView';
import { WorldMarketsView } from './panels/markets/WorldMarketsView';
import { PositioningView } from './panels/positioning/PositioningView';
import { TpoCanvas } from './panels/tpo/TpoCanvas';
import { TitanBridgeClient } from './integration/titanBridge';
import {
  buildTitanTelemetry,
  TITAN_BRIDGE_VERSION,
  TITAN_PROTOCOL_ID,
  type TitanInboundCommand,
} from './integration/titanProtocol';
import { loadSettings, saveSettings } from './settings/storage';
import { AgentDrawer } from './ui/AgentDrawer';
import { AlertsModal } from './ui/AlertsModal';
import { BacktestBar } from './ui/BacktestBar';
import { DrawingToolbar } from './ui/DrawingToolbar';
import { MobileTabs, type MobilePanelTab } from './ui/MobileTabs';
import { StatusFooter } from './ui/StatusFooter';
import { TitanModal } from './ui/TitanModal';
import { TopBar } from './ui/TopBar';
import { WorkspaceTabs } from './ui/WorkspaceTabs';
import type { WorkerInboundMessage, WorkerOutboundMessage } from './worker/market.worker';

export default function App() {
  const [settings, setSettings] = useState<UserSettings>(() => loadSettings());
  const [snapshot, setSnapshot] = useState<WorkerSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('terminal');
  const [mobileTab, setMobileTab] = useState<MobilePanelTab>('footprint');
  const [domCenterPrice, setDomCenterPrice] = useState<number | null>(null);
  const [activeTool, setActiveTool] = useState<DrawingTool>('cursor');
  const [agentOpen, setAgentOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);
  const [titanOpen, setTitanOpen] = useState(false);
  const [alertToast, setAlertToast] = useState<string | null>(null);

  const [backtestOpen, setBacktestOpen] = useState(false);
  const [backtestPosition, setBacktestPosition] = useState<BacktestPosition | null>(null);
  const [backtestClosedTrades, setBacktestClosedTrades] = useState<BacktestClosedTrade[]>([]);
  const [backtestError, setBacktestError] = useState<string | null>(null);
  const backtestPosRef = useRef<BacktestPosition | null>(null);
  backtestPosRef.current = backtestPosition;

  const [liquidityHistory, setLiquidityHistory] = useState<LiquidityHeatColumn[]>([]);
  const [liquidityStartedAt, setLiquidityStartedAt] = useState<number | null>(null);
  const liquidityBufRef = useRef<LiquidityHistoryBuffer>(createLiquidityBuffer(220));

  const workerRef = useRef<Worker | null>(null);
  const titanBridgeRef = useRef<TitanBridgeClient | null>(null);
  const lastTitanEmitRef = useRef(0);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const scaleRef = useRef({ pxPerPriceUnit: 0.7, visibleCandleCount: 16 });
  const initSentRef = useRef(false);

  const updateSettings = useCallback((patch: Partial<UserSettings>) => {
    setSettings((prev) => {
      const next: UserSettings = {
        ...prev,
        ...patch,
      };
      if (patch.symbol && patch.symbol !== prev.symbol) {
        setDomCenterPrice(null);
        liquidityBufRef.current = createLiquidityBuffer(220);
        setLiquidityHistory([]);
        setLiquidityStartedAt(null);
        setBacktestOpen(false);
        setBacktestPosition(null);
        setBacktestClosedTrades([]);
      }
      saveSettings(next);
      return next;
    });
  }, []);

  // Spawn dedicated Web Worker once
  useEffect(() => {
    const worker = new Worker(new URL('./worker/market.worker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (ev: MessageEvent<WorkerOutboundMessage>) => {
      const msg = ev.data;
      if ('kind' in msg) {
        if (msg.kind === 'backtest_export') {
          const blob = new Blob([msg.json], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = msg.filename;
          a.click();
          URL.revokeObjectURL(url);
        } else if (msg.kind === 'backtest_error') {
          setBacktestError(msg.error);
        }
        return;
      }

      const snap = msg;
      setSnapshot(snap);

      const activePos = backtestPosRef.current;
      if (snap.backtest?.active && activePos && snap.lastPrice !== null) {
        const lastC = snap.footprint[snap.footprint.length - 1];
        const useCandleExtremes = lastC && lastC.t >= activePos.entryTime;
        const hit = checkSlTpTrigger(
          activePos,
          snap.lastPrice,
          useCandleExtremes ? lastC.l : undefined,
          useCandleExtremes ? lastC.h : undefined
        );
        if (hit) {
          const closed = closeBacktestPosition(activePos, hit.exitPrice, snap.ts, hit.reason);
          setBacktestPosition(null);
          setBacktestClosedTrades((prev) => [closed, ...prev]);
          if (settingsRef.current.titan.streams.backtest) {
            titanBridgeRef.current?.emit({
              protocol: TITAN_PROTOCOL_ID,
              version: TITAN_BRIDGE_VERSION,
              type: 'oflow:backtest_trade',
              ts: snap.ts,
              action: 'close',
              symbol: snap.symbol,
              trade: closed,
            });
          }
        }
      }

      const nowMs = Date.now();
      if (settingsRef.current.titan.enabled && nowMs - lastTitanEmitRef.current >= 500) {
        lastTitanEmitRef.current = nowMs;
        const pkt = buildTitanTelemetry(snap, settingsRef.current.titan.streams);
        titanBridgeRef.current?.emit(pkt);
      }

      if (snap.liquiditySlice) {
        const nextBuf = pushLiquiditySlice(liquidityBufRef.current, snap.liquiditySlice, 500);
        liquidityBufRef.current = nextBuf;
        setLiquidityStartedAt(nextBuf.startedAt);
        setLiquidityHistory([...nextBuf.columns]);
      }
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
      initSentRef.current = false;
    };
  }, []);

  // Bidirectional Titán Bridge lifecycle
  useEffect(() => {
    const handleInbound = (cmd: TitanInboundCommand) => {
      const s = settingsRef.current;
      const snap = snapshotRef.current;

      switch (cmd.type) {
        case 'titan:hello':
          titanBridgeRef.current?.emit({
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
          break;
        case 'titan:ping':
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:pong',
            ts: Date.now(),
            nonce: cmd.nonce,
          });
          break;
        case 'titan:request_snapshot':
          if (snap) {
            titanBridgeRef.current?.emit(buildTitanTelemetry(snap, s.titan.streams));
          }
          break;
        case 'titan:set_context': {
          const patch: Partial<UserSettings> = {};
          if (cmd.payload.symbol) patch.symbol = cmd.payload.symbol;
          if (cmd.payload.refEx) patch.refEx = cmd.payload.refEx;
          if (cmd.payload.timeframe) patch.timeframe = cmd.payload.timeframe;
          if (cmd.payload.alignEnabled !== undefined) patch.alignEnabled = cmd.payload.alignEnabled;
          if (Object.keys(patch).length > 0) updateSettings(patch);
          if (cmd.payload.activeTab) setActiveTab(cmd.payload.activeTab);
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:ack',
            ts: Date.now(),
            commandType: cmd.type,
            ok: true,
          });
          break;
        }
        case 'titan:draw_level': {
          const targetSym = cmd.payload.symbol ?? s.symbol;
          if (cmd.payload.kind === 'hline' && cmd.payload.price !== undefined) {
            const cur = s.horizontalLines[targetSym] ?? [];
            if (!cur.includes(cmd.payload.price)) {
              updateSettings({
                horizontalLines: {
                  ...s.horizontalLines,
                  [targetSym]: [...cur, cmd.payload.price],
                },
              });
            }
          } else if (
            cmd.payload.kind === 'rect' &&
            cmd.payload.priceTop !== undefined &&
            cmd.payload.priceBottom !== undefined
          ) {
            const curD = s.drawings[targetSym] ?? [];
            updateSettings({
              drawings: {
                ...s.drawings,
                [targetSym]: [
                  ...curD,
                  {
                    id: `titan-rect-${Date.now()}`,
                    type: 'rect',
                    t1: 0,
                    p1: cmd.payload.priceTop,
                    t2: 0,
                    p2: cmd.payload.priceBottom,
                    label: cmd.payload.label ?? 'Zona Titán',
                    color: cmd.payload.color,
                  },
                ],
              },
            });
          }
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:ack',
            ts: Date.now(),
            commandType: cmd.type,
            ok: true,
          });
          break;
        }
        case 'titan:create_alert': {
          const targetSym = cmd.payload.symbol ?? s.symbol;
          updateSettings({
            alerts: [
              ...s.alerts,
              {
                id: `titan-al-${Date.now()}`,
                symbol: targetSym,
                price: cmd.payload.price,
                condition: cmd.payload.condition,
                note: cmd.payload.note ?? 'Titán',
                triggered: false,
                createdAt: Date.now(),
              },
            ],
          });
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:ack',
            ts: Date.now(),
            commandType: cmd.type,
            ok: true,
          });
          break;
        }
        case 'titan:focus_price':
          setDomCenterPrice(cmd.payload.price);
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:ack',
            ts: Date.now(),
            commandType: cmd.type,
            ok: true,
          });
          break;
        case 'titan:backtest_control': {
          const act = cmd.payload.action;
          if (act === 'load') {
            setBacktestOpen(true);
            workerRef.current?.postMessage({ type: 'backtest_load', startAtFootprint: true });
          } else if (act === 'play') {
            if (cmd.payload.speed) {
              workerRef.current?.postMessage({ type: 'backtest_speed', speed: cmd.payload.speed });
            }
            workerRef.current?.postMessage({ type: 'backtest_play' });
          } else if (act === 'pause') {
            workerRef.current?.postMessage({ type: 'backtest_pause' });
          } else if (act === 'exit') {
            setBacktestOpen(false);
            setBacktestPosition(null);
            workerRef.current?.postMessage({ type: 'backtest_exit' });
          }
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:ack',
            ts: Date.now(),
            commandType: cmd.type,
            ok: true,
          });
          break;
        }
      }
    };

    const bridge = new TitanBridgeClient(settingsRef.current.titan, handleInbound);
    titanBridgeRef.current = bridge;
    bridge.start();
    return () => {
      bridge.stop();
      titanBridgeRef.current = null;
    };
  }, [updateSettings]);

  useEffect(() => {
    titanBridgeRef.current?.updateConfig(settings.titan);
  }, [settings.titan]);

  // Live price alert trigger check
  useEffect(() => {
    const lp = snapshot?.lastPrice;
    const sym = snapshot?.symbol;
    if (lp === null || lp === undefined || !sym) return;

    const hits = settings.alerts.filter(
      (a) =>
        !a.triggered &&
        a.symbol === sym &&
        ((a.condition === 'above' && lp >= a.price) || (a.condition === 'below' && lp <= a.price))
    );
    if (hits.length > 0) {
      const hitIds = new Set(hits.map((h) => h.id));
      const updated = settings.alerts.map((a) => (hitIds.has(a.id) ? { ...a, triggered: true } : a));
      updateSettings({ alerts: updated });
      setAlertToast(`Alerta ${sym}: ${lp} (${hits[0].note ?? hits[0].price})`);
      if (settings.titan.streams.alertsAndDrawings) {
        for (const h of hits) {
          titanBridgeRef.current?.emit({
            protocol: TITAN_PROTOCOL_ID,
            version: TITAN_BRIDGE_VERSION,
            type: 'oflow:alert_triggered',
            ts: Date.now(),
            symbol: sym,
            price: lp,
            alert: { ...h, triggered: true },
          });
        }
      }
    }
  }, [snapshot?.lastPrice, snapshot?.symbol, settings.alerts, settings.titan.streams.alertsAndDrawings, updateSettings]);

  const postWorkerConfig = useCallback(
    (s: UserSettings, centerPrice: number | null) => {
      const w = workerRef.current;
      if (!w) return;
      const msg: WorkerInboundMessage = {
        type: initSentRef.current ? 'config' : 'init',
        symbol: s.symbol,
        refEx: s.refEx,
        timeframe: s.timeframe,
        alignEnabled: s.alignEnabled,
        domWindow: s.domWindow,
        domStepMultiplier: s.domStepMultiplier,
        domCenterPrice: centerPrice,
        pxPerPriceUnit: scaleRef.current.pxPerPriceUnit,
        visibleCandleCount: scaleRef.current.visibleCandleCount,
        tpoMergedGroups: s.tpoMergedGroups,
        enabledExchanges: s.enabledExchanges,
      };
      initSentRef.current = true;
      w.postMessage(msg);
    },
    []
  );

  useEffect(() => {
    postWorkerConfig(settings, domCenterPrice);
  }, [settings, domCenterPrice, postWorkerConfig]);

  const handleScaleChange = useCallback(
    (pxPerPriceUnit: number, visibleCandleCount: number) => {
      const prev = scaleRef.current;
      if (
        Math.abs(prev.pxPerPriceUnit - pxPerPriceUnit) < 0.0001 &&
        prev.visibleCandleCount === visibleCandleCount
      ) {
        return;
      }
      scaleRef.current = { pxPerPriceUnit, visibleCandleCount };
      postWorkerConfig(settings, domCenterPrice);
    },
    [settings, domCenterPrice, postWorkerConfig]
  );

  const handleToggleLine = useCallback(
    (price: number) => {
      const current = settings.horizontalLines[settings.symbol] ?? [];
      const tol = (snapshot?.baseStep ?? 1) * 1.5;
      const existingIdx = current.findIndex((p) => Math.abs(p - price) <= tol);
      const nextList =
        existingIdx >= 0
          ? current.filter((_, idx) => idx !== existingIdx)
          : [...current, price];

      updateSettings({
        horizontalLines: {
          ...settings.horizontalLines,
          [settings.symbol]: nextList,
        },
      });
      if (existingIdx < 0 && settings.titan.streams.alertsAndDrawings) {
        titanBridgeRef.current?.emit({
          protocol: TITAN_PROTOCOL_ID,
          version: TITAN_BRIDGE_VERSION,
          type: 'oflow:drawing_added',
          ts: Date.now(),
          symbol: settings.symbol,
          drawing: { kind: 'hline', price },
        });
      }
    },
    [settings, snapshot?.baseStep, updateSettings]
  );

  const handleAddDrawing = useCallback(
    (drawing: ChartDrawing) => {
      const current = settings.drawings[settings.symbol] ?? [];
      updateSettings({
        drawings: {
          ...settings.drawings,
          [settings.symbol]: [...current, drawing],
        },
      });
      if (settings.titan.streams.alertsAndDrawings) {
        titanBridgeRef.current?.emit({
          protocol: TITAN_PROTOCOL_ID,
          version: TITAN_BRIDGE_VERSION,
          type: 'oflow:drawing_added',
          ts: Date.now(),
          symbol: settings.symbol,
          drawing,
        });
      }
    },
    [settings, updateSettings]
  );

  const handleClearDrawings = useCallback(() => {
    updateSettings({
      horizontalLines: {
        ...settings.horizontalLines,
        [settings.symbol]: [],
      },
      drawings: {
        ...settings.drawings,
        [settings.symbol]: [],
      },
    });
  }, [settings, updateSettings]);

  const handleToggleExchange = useCallback(
    (ex: ExId) => {
      updateSettings({
        enabledExchanges: {
          ...settings.enabledExchanges,
          [ex]: !settings.enabledExchanges[ex],
        },
      });
    },
    [settings.enabledExchanges, updateSettings]
  );

  const sendBacktestMsg = useCallback((msg: WorkerInboundMessage) => {
    workerRef.current?.postMessage(msg);
  }, []);

  const handleToggleBacktest = useCallback(() => {
    const currentlyActive = backtestOpen || Boolean(snapshot?.backtest?.active);
    if (currentlyActive) {
      setBacktestOpen(false);
      setBacktestPosition(null);
      setBacktestError(null);
      sendBacktestMsg({ type: 'backtest_exit' });
    } else {
      setBacktestOpen(true);
      setBacktestError(null);
      sendBacktestMsg({ type: 'backtest_load', startAtFootprint: true });
    }
  }, [backtestOpen, snapshot?.backtest?.active, sendBacktestMsg]);

  const handleOpenPracticePos = useCallback(
    (side: 'long' | 'short', qty: number, slPct: number | null, tpPct: number | null) => {
      const price = snapshot?.lastPrice;
      if (price === null || price === undefined) return;
      const slPrice =
        slPct !== null
          ? side === 'long'
            ? price * (1 - slPct / 100)
            : price * (1 + slPct / 100)
          : null;
      const tpPrice =
        tpPct !== null
          ? side === 'long'
            ? price * (1 + tpPct / 100)
            : price * (1 - tpPct / 100)
          : null;
      const newPos: BacktestPosition = {
        id: `bt-pos-${Date.now()}`,
        side,
        qty,
        entryPrice: price,
        entryTime: snapshot?.ts ?? Date.now(),
        slPrice,
        tpPrice,
      };
      setBacktestPosition(newPos);
      if (settings.titan.streams.backtest) {
        titanBridgeRef.current?.emit({
          protocol: TITAN_PROTOCOL_ID,
          version: TITAN_BRIDGE_VERSION,
          type: 'oflow:backtest_trade',
          ts: Date.now(),
          action: 'open',
          symbol: settings.symbol,
          trade: newPos,
        });
      }
    },
    [snapshot?.lastPrice, snapshot?.ts, settings.symbol, settings.titan.streams.backtest]
  );

  const handleClosePracticePos = useCallback(() => {
    if (!backtestPosition || snapshot?.lastPrice === null || snapshot?.lastPrice === undefined) return;
    const closed = closeBacktestPosition(
      backtestPosition,
      snapshot.lastPrice,
      snapshot.ts,
      'manual'
    );
    setBacktestPosition(null);
    setBacktestClosedTrades((prev) => [closed, ...prev]);
    if (settings.titan.streams.backtest) {
      titanBridgeRef.current?.emit({
        protocol: TITAN_PROTOCOL_ID,
        version: TITAN_BRIDGE_VERSION,
        type: 'oflow:backtest_trade',
        ts: Date.now(),
        action: 'close',
        symbol: settings.symbol,
        trade: closed,
      });
    }
  }, [backtestPosition, snapshot?.lastPrice, snapshot?.ts, settings.symbol, settings.titan.streams.backtest]);

  const desktopGridCols = useMemo(() => {
    const { footprint, tpo, dom } = settings.layout;
    const cols: string[] = [];
    if (footprint) cols.push('minmax(0,50fr)');
    if (tpo) cols.push('minmax(0,26fr)');
    if (dom) cols.push('minmax(0,24fr)');
    return cols.join(' ');
  }, [settings.layout]);

  const currentLines = settings.horizontalLines[settings.symbol] ?? [];
  const currentDrawings = settings.drawings[settings.symbol] ?? [];
  const triggeredAlerts = settings.alerts.filter((a) => a.triggered).length;
  const showBacktestBar = backtestOpen || Boolean(snapshot?.backtest?.active);

  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-[#0B0E14] text-[#E6EDF3]">
      <WorkspaceTabs
        activeTab={activeTab}
        symbol={settings.symbol}
        agentOpen={agentOpen}
        alertCount={settings.alerts.length}
        triggeredCount={triggeredAlerts}
        titanEnabled={settings.titan.enabled}
        onSelectTab={setActiveTab}
        onToggleAgent={() => setAgentOpen((o) => !o)}
        onOpenAlerts={() => setAlertsOpen(true)}
        onOpenTitan={() => setTitanOpen(true)}
      />

      {activeTab === 'terminal' ? (
        <>
          <TopBar
            settings={settings}
            lastPrice={snapshot?.lastPrice ?? null}
            baseStep={snapshot?.baseStep ?? 1}
            backtestActive={showBacktestBar}
            onUpdate={updateSettings}
            onToggleBacktest={handleToggleBacktest}
          />

          {showBacktestBar && (
            <BacktestBar
              symbol={settings.symbol}
              timeframe={settings.timeframe}
              baseStep={snapshot?.baseStep ?? 1}
              lastPrice={snapshot?.lastPrice ?? null}
              backtest={snapshot?.backtest}
              historyStats={snapshot?.historyStats}
              position={backtestPosition}
              closedTrades={backtestClosedTrades}
              errorMsg={backtestError}
              onLoadWorkerHistory={(startAtFp) =>
                sendBacktestMsg({ type: 'backtest_load', startAtFootprint: startAtFp })
              }
              onPlay={() => sendBacktestMsg({ type: 'backtest_play' })}
              onPause={() => sendBacktestMsg({ type: 'backtest_pause' })}
              onSeek={(cursorMs) => sendBacktestMsg({ type: 'backtest_seek', cursorMs })}
              onStep={(deltaMs) => sendBacktestMsg({ type: 'backtest_step', deltaMs })}
              onChangeSpeed={(speed: BacktestSpeed) =>
                sendBacktestMsg({ type: 'backtest_speed', speed })
              }
              onExport={() => sendBacktestMsg({ type: 'backtest_export_request' })}
              onImport={(payload) => sendBacktestMsg({ type: 'backtest_import', payload })}
              onExit={handleToggleBacktest}
              onOpenPosition={handleOpenPracticePos}
              onClosePosition={handleClosePracticePos}
              onResetPractice={() => {
                setBacktestPosition(null);
                setBacktestClosedTrades([]);
              }}
              onClearError={() => setBacktestError(null)}
            />
          )}

          <MobileTabs active={mobileTab} onChange={setMobileTab} />

          <div className="flex-1 min-h-0 flex overflow-hidden">
            <main
              className="flex-1 min-w-0 min-h-0 flex min-[980px]:grid"
              style={{ gridTemplateColumns: desktopGridCols || '1fr' }}
            >
              {settings.layout.footprint && (
                <section
                  aria-label="Panel Footprint"
                  className={`h-full min-h-0 min-w-0 flex-1 border-r border-[#1D2535] ${
                    mobileTab === 'footprint' ? 'block' : 'hidden min-[980px]:block'
                  }`}
                >
                  <FootprintCanvas
                    snapshot={snapshot}
                    mode={settings.footprintMode}
                    chartType={settings.chartType}
                    unitMode={settings.unitMode}
                    activeTool={activeTool}
                    horizontalLines={currentLines}
                    drawings={currentDrawings}
                    alerts={settings.alerts}
                    backtestPosition={backtestPosition}
                    onToggleLine={handleToggleLine}
                    onAddDrawing={handleAddDrawing}
                    onToolUsed={() => setActiveTool('cursor')}
                    onScaleChange={handleScaleChange}
                  />
                </section>
              )}

              {settings.layout.tpo && (
                <section
                  aria-label="Panel TPO"
                  className={`h-full min-h-0 min-w-0 flex-1 border-r border-[#1D2535] ${
                    mobileTab === 'tpo' ? 'block' : 'hidden min-[980px]:block'
                  }`}
                >
                  <TpoCanvas
                    snapshot={snapshot}
                    showLetters={settings.tpoShowLetters}
                    mergedGroups={settings.tpoMergedGroups}
                    onToggleLetters={() => updateSettings({ tpoShowLetters: !settings.tpoShowLetters })}
                    onUpdateMergedGroups={(groups) => updateSettings({ tpoMergedGroups: groups })}
                  />
                </section>
              )}

              {settings.layout.dom && (
                <section
                  aria-label="Panel DOM"
                  className={`h-full min-h-0 min-w-0 flex-1 ${
                    mobileTab === 'dom' ? 'block' : 'hidden min-[980px]:block'
                  }`}
                >
                  <DomCanvas
                    snapshot={snapshot}
                    unitMode={settings.unitMode}
                    domWindow={settings.domWindow}
                    domCenterPrice={domCenterPrice}
                    domStepMultiplier={settings.domStepMultiplier}
                    onChangeDomCenter={setDomCenterPrice}
                    onChangeDomWindow={(domWindow) => updateSettings({ domWindow })}
                    onChangeDomStepMultiplier={(domStepMultiplier) =>
                      updateSettings({ domStepMultiplier })
                    }
                  />
                </section>
              )}
            </main>

            <DrawingToolbar
              activeTool={activeTool}
              drawingCount={currentLines.length + currentDrawings.length}
              onSelectTool={setActiveTool}
              onClearDrawings={handleClearDrawings}
            />

            <AgentDrawer
              open={agentOpen}
              snapshot={snapshot}
              journalNotes={settings.journalNotes}
              onClose={() => setAgentOpen(false)}
              onAddJournalNote={(note) =>
                updateSettings({ journalNotes: [...settings.journalNotes, note] })
              }
              onConfirmHorizontalLine={(price) => {
                if (!currentLines.includes(price)) {
                  updateSettings({
                    horizontalLines: {
                      ...settings.horizontalLines,
                      [settings.symbol]: [...currentLines, price],
                    },
                  });
                }
              }}
              onConfirmRectangle={handleAddDrawing}
            />
          </div>
        </>
      ) : (
        <main className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 min-h-0">
            {activeTab === 'liquidation' && <LiquidationView defaultSymbol={settings.symbol} />}
            {activeTab === 'liquidity' && (
              <LiquidityHeatmapView
                snapshot={snapshot}
                history={liquidityHistory}
                startedAt={liquidityStartedAt}
              />
            )}
            {activeTab === 'positioning' && <PositioningView />}
            {activeTab === 'markets' && <WorldMarketsView />}
            {activeTab === 'fed' && <FedRateView />}
            {activeTab === 'heatmap' && (
              <CryptoHeatmapView
                onSelectSymbol={(sym) => {
                  updateSettings({ symbol: sym });
                  setActiveTab('terminal');
                }}
              />
            )}
            {activeTab === 'architecture' && <ArchitectureView snapshot={snapshot} />}
            {activeTab === 'manual' && (
              <UserManualView
                bridge={titanBridgeRef.current}
                lastPrice={snapshot?.lastPrice ?? null}
              />
            )}
          </div>

          <AgentDrawer
            open={agentOpen}
            snapshot={snapshot}
            journalNotes={settings.journalNotes}
            onClose={() => setAgentOpen(false)}
            onAddJournalNote={(note) =>
              updateSettings({ journalNotes: [...settings.journalNotes, note] })
            }
            onConfirmHorizontalLine={(price) => {
              if (!currentLines.includes(price)) {
                updateSettings({
                  horizontalLines: {
                    ...settings.horizontalLines,
                    [settings.symbol]: [...currentLines, price],
                  },
                });
              }
            }}
            onConfirmRectangle={handleAddDrawing}
          />
        </main>
      )}

      <StatusFooter
        health={snapshot?.health ?? null}
        enabledExchanges={settings.enabledExchanges}
        onToggleExchange={handleToggleExchange}
      />

      <AlertsModal
        open={alertsOpen}
        symbol={settings.symbol}
        lastPrice={snapshot?.lastPrice ?? null}
        alerts={settings.alerts}
        onClose={() => setAlertsOpen(false)}
        onAddAlert={(al: PriceAlert) => updateSettings({ alerts: [...settings.alerts, al] })}
        onDeleteAlert={(id) =>
          updateSettings({ alerts: settings.alerts.filter((a) => a.id !== id) })
        }
      />

      <TitanModal
        open={titanOpen}
        config={settings.titan}
        bridge={titanBridgeRef.current}
        lastPrice={snapshot?.lastPrice ?? null}
        onUpdateConfig={(titan) => updateSettings({ titan })}
        onClose={() => setTitanOpen(false)}
      />

      {alertToast && (
        <div className="fixed bottom-12 right-4 z-50 flex items-center gap-3 px-3.5 py-2 rounded border border-amber-500/60 bg-[#131924] text-xs text-amber-200 shadow-xl">
          <span>{alertToast}</span>
          <button
            type="button"
            onClick={() => setAlertToast(null)}
            className="text-[#8B97AB] hover:text-white"
          >
            Cerrar
          </button>
        </div>
      )}
    </div>
  );
}
