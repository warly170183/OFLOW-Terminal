import { FunctionDeclaration, GoogleGenAI, Type, type Content } from '@google/genai';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { TITAN_PROTOCOL_CONTRACT } from './src/integration/titanProtocol';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);

const OKX_ALLOW = [
  '/api/v5/market/candles',
  '/api/v5/market/history-candles',
  '/api/v5/market/history-trades',
  '/api/v5/public/instruments',
];
const BINANCE_ALLOW = [
  '/fapi/v1/depth',
  '/fapi/v1/klines',
  '/fapi/v1/aggTrades',
  '/fapi/v1/exchangeInfo',
];
const BYBIT_ALLOW = ['/v5/market/kline', '/v5/market/orderbook', '/v5/market/instruments-info'];
const HYPER_ALLOW_TYPES = new Set(['candleSnapshot', 'meta', 'l2Book']);

function isAllowedPath(rawPath: string, allowList: string[]): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  const [pathname] = rawPath.split('?');
  return allowList.some((prefix) => pathname === prefix);
}

const SECTOR_MAP: Record<string, string> = {
  BTC: 'Layer 1',
  ETH: 'Layer 1',
  SOL: 'Layer 1',
  BNB: 'Layer 1',
  ADA: 'Layer 1',
  AVAX: 'Layer 1',
  TON: 'Layer 1',
  SUI: 'Layer 1',
  TRX: 'Layer 1',
  DOT: 'Layer 1',
  NEAR: 'Layer 1',
  APT: 'Layer 1',
  ARB: 'Layer 2',
  OP: 'Layer 2',
  POL: 'Layer 2',
  STRK: 'Layer 2',
  MNT: 'Layer 2',
  XRP: 'Payments',
  XLM: 'Payments',
  LTC: 'Payments',
  BCH: 'Payments',
  AAVE: 'DeFi',
  UNI: 'DeFi',
  MKR: 'DeFi',
  CRV: 'DeFi',
  LDO: 'DeFi',
  LINK: 'DeFi',
  ENA: 'DeFi',
  HYPE: 'DeFi',
  TAO: 'AI & Compute',
  RENDER: 'AI & Compute',
  FET: 'AI & Compute',
  WLD: 'AI & Compute',
  DOGE: 'Meme',
  SHIB: 'Meme',
  PEPE: 'Meme',
  WIF: 'Meme',
  BONK: 'Meme',
};

async function fetchYahooChart(symbol: string): Promise<{ price: number; prevClose: number; chgPct: number } | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5d&interval=1d`;
    const r = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      chart?: {
        result?: Array<{
          meta?: { regularMarketPrice?: number; chartPreviousClose?: number; previousClose?: number };
        }>;
      };
    };
    const meta = j.chart?.result?.[0]?.meta;
    const price = meta?.regularMarketPrice;
    const prev = meta?.chartPreviousClose ?? meta?.previousClose;
    if (!Number.isFinite(price) || !Number.isFinite(prev) || !price || !prev) return null;
    return {
      price,
      prevClose: prev,
      chgPct: ((price - prev) / prev) * 100,
    };
  } catch {
    return null;
  }
}

async function fetchFredLatest(seriesId: string): Promise<{ date: string; value: number } | null> {
  try {
    const r = await fetch(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}`, {
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) return null;
    const csv = await r.text();
    const lines = csv.trim().split('\n');
    for (let i = lines.length - 1; i >= 1; i--) {
      const [date, valStr] = lines[i].split(',');
      const value = Number(valStr);
      if (date && Number.isFinite(value)) {
        return { date, value };
      }
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchFedData() {
  const [effr, tarLower, tarUpper, kalshiRes] = await Promise.all([
    fetchFredLatest('DFF'),
    fetchFredLatest('DFEDTARL'),
    fetchFredLatest('DFEDTARU'),
    fetch('https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXFED&status=open&limit=100', {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(7000),
    })
      .then(async (r) => (r.ok ? ((await r.json()) as { markets?: unknown[] }) : null))
      .catch(() => null),
  ]);

  let markets = (kalshiRes?.markets ?? []) as Array<{
    ticker?: string;
    title?: string;
    subtitle?: string;
    yes_bid?: number;
    yes_ask?: number;
    last_price?: number;
    expiration_time?: string;
    close_time?: string;
    strike_type?: string;
    floor_strike?: number;
    cap_strike?: number;
  }>;

  if (markets.length === 0) {
    // Fallback to legacy FED ticker if KXFED returned empty
    const legacy = await fetch(
      'https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=FED&status=open&limit=100',
      { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(7000) }
    )
      .then(async (r) => (r.ok ? ((await r.json()) as { markets?: typeof markets }) : null))
      .catch(() => null);
    markets = legacy?.markets ?? [];
  }

  return {
    fetchedAt: Date.now(),
    targetLower: tarLower?.value ?? null,
    targetUpper: tarUpper?.value ?? null,
    effectiveRate: effr?.value ?? null,
    fredDate: effr?.date ?? tarUpper?.date ?? null,
    kalshiCount: markets.length,
    markets: markets.slice(0, 80).map((m) => ({
      ticker: m.ticker ?? '',
      title: m.title ?? '',
      subtitle: m.subtitle ?? '',
      yesMid:
        m.yes_bid !== undefined && m.yes_ask !== undefined
          ? (m.yes_bid + m.yes_ask) / 2
          : (m.last_price ?? 0),
      closeTime: m.close_time ?? m.expiration_time ?? '',
      floorStrike: m.floor_strike ?? null,
      capStrike: m.cap_strike ?? null,
    })),
  };
}

const AGENT_TOOLS: FunctionDeclaration[] = [
  {
    name: 'read_mtf_context',
    description: 'Lee el contexto actual multitemporal (símbolo, precio actual, niveles clave pdHigh/pdLow/dVWAP/pwVWAP/dPOC, resumen de velas Footprint y CVD).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        timeframe: { type: Type.STRING, description: 'Temporalidad actual (1m, 5m, 15m)' },
      },
    },
  },
  {
    name: 'read_tpo',
    description: 'Lee los perfiles diarios TPO de 30m (POC, VAH, VAL, Balance Inicial IB y single prints).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        days: { type: Type.INTEGER, description: 'Cantidad de perfiles recientes a inspeccionar' },
      },
    },
  },
  {
    name: 'read_journal_notes',
    description: 'Lee las notas del diario personal del usuario guardadas en la sesión.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        limit: { type: Type.INTEGER, description: 'Máximo de notas a devolver' },
      },
    },
  },
  {
    name: 'read_economic_calendar',
    description: 'Lee las expectativas de tasas de la Fed (FRED / Kalshi) y próximas reuniones FOMC.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scope: { type: Type.STRING, description: 'Alcance del calendario (fomc)' },
      },
    },
  },
  {
    name: 'draw_horizontal_line',
    description: 'Propone dibujar una línea horizontal de análisis en el gráfico Footprint a un precio específico (requiere confirmación del usuario).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        price: { type: Type.NUMBER, description: 'Nivel de precio exacto' },
        label: { type: Type.STRING, description: 'Etiqueta o motivo técnico de la línea' },
      },
      required: ['price', 'label'],
    },
  },
  {
    name: 'draw_rectangle',
    description: 'Propone dibujar un rectángulo de zona de liquidez o valor entre dos precios y un rango temporal (requiere confirmación del usuario).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        priceTop: { type: Type.NUMBER, description: 'Precio superior de la zona' },
        priceBottom: { type: Type.NUMBER, description: 'Precio inferior de la zona' },
        label: { type: Type.STRING, description: 'Descripción breve de la zona' },
      },
      required: ['priceTop', 'priceBottom', 'label'],
    },
  },
];

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Read-only public market data CORS proxy (no keys, strictly allowlisted paths)
  app.get('/api/rest/okx', async (req, res) => {
    const targetPath = String(req.query.path || '');
    if (!isAllowedPath(targetPath, OKX_ALLOW)) {
      res.status(400).json({ error: 'Disallowed OKX public path' });
      return;
    }
    try {
      const upstream = await fetch(`https://www.okx.com${targetPath}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'OKX proxy error' });
    }
  });

  app.get('/api/rest/binance', async (req, res) => {
    const targetPath = String(req.query.path || '');
    if (!isAllowedPath(targetPath, BINANCE_ALLOW)) {
      res.status(400).json({ error: 'Disallowed Binance public path' });
      return;
    }
    try {
      const upstream = await fetch(`https://fapi.binance.com${targetPath}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Binance proxy error' });
    }
  });

  app.get('/api/rest/bybit', async (req, res) => {
    const targetPath = String(req.query.path || '');
    if (!isAllowedPath(targetPath, BYBIT_ALLOW)) {
      res.status(400).json({ error: 'Disallowed Bybit public path' });
      return;
    }
    try {
      const upstream = await fetch(`https://api.bybit.com${targetPath}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Bybit proxy error' });
    }
  });

  app.post('/api/rest/hyperliquid', async (req, res) => {
    const body = req.body;
    if (!body || typeof body !== 'object' || !HYPER_ALLOW_TYPES.has(String(body.type || ''))) {
      res.status(400).json({ error: 'Disallowed Hyperliquid info request type' });
      return;
    }
    try {
      const upstream = await fetch('https://api.hyperliquid.xyz/info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
      const text = await upstream.text();
      res.status(upstream.status).type('application/json').send(text);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Hyperliquid proxy error' });
    }
  });

  // Historical candles for Liquidation Heatmap lookbacks (12h .. 1Y)
  app.get('/api/market/candles', async (req, res) => {
    const symbol = String(req.query.symbol || 'BTC').toUpperCase();
    const range = String(req.query.range || '7D');
    const ex = String(req.query.ex || 'okx');

    const mapRange: Record<string, { barOkx: string; hlInterval: string; lookbackMs: number; limit: number }> = {
      '12h': { barOkx: '5m', hlInterval: '5m', lookbackMs: 12 * 3600_000, limit: 144 },
      '1D': { barOkx: '15m', hlInterval: '15m', lookbackMs: 24 * 3600_000, limit: 96 },
      '3D': { barOkx: '30m', hlInterval: '30m', lookbackMs: 3 * 86400_000, limit: 144 },
      '7D': { barOkx: '1H', hlInterval: '1h', lookbackMs: 7 * 86400_000, limit: 168 },
      '1M': { barOkx: '4H', hlInterval: '4h', lookbackMs: 30 * 86400_000, limit: 180 },
      '3M': { barOkx: '1D', hlInterval: '1d', lookbackMs: 90 * 86400_000, limit: 90 },
      '6M': { barOkx: '1D', hlInterval: '1d', lookbackMs: 180 * 86400_000, limit: 180 },
      '1Y': { barOkx: '2D', hlInterval: '1d', lookbackMs: 365 * 86400_000, limit: 185 },
    };
    const cfg = mapRange[range] ?? mapRange['7D'];
    const now = Date.now();

    try {
      if (ex === 'hyper') {
        const r = await fetch('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'candleSnapshot',
            req: { coin: symbol, interval: cfg.hlInterval, startTime: now - cfg.lookbackMs, endTime: now },
          }),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) throw new Error(`Hyperliquid HTTP ${r.status}`);
        const rows = (await r.json()) as Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>;
        const candles = rows
          .map((x) => ({
            t: Number(x.t),
            o: Number(x.o),
            h: Number(x.h),
            l: Number(x.l),
            c: Number(x.c),
            v: Number(x.v),
          }))
          .sort((a, b) => a.t - b.t);
        res.json({ source: 'Hyperliquid', candles });
        return;
      }

      // Default OKX public swap candles (or fallback from Bybit)
      const instId = `${symbol}-USDT-SWAP`;
      const okxUrl = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(instId)}&bar=${cfg.barOkx}&limit=${cfg.limit}`;
      const r = await fetch(okxUrl, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(`OKX HTTP ${r.status}`);
      const json = (await r.json()) as { data?: string[][] };
      const candles = (json.data ?? [])
        .map((c) => ({
          t: Number(c[0]),
          o: Number(c[1]),
          h: Number(c[2]),
          l: Number(c[3]),
          c: Number(c[4]),
          v: Number(c[6] ?? c[5]),
        }))
        .sort((a, b) => a.t - b.t);
      res.json({ source: 'OKX', candles });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Candles fetch failed', candles: [] });
    }
  });

  // Top trader positioning across major coins (OKX public rubik stat API)
  app.get('/api/market/positioning', async (req, res) => {
    const windowDays = String(req.query.window || '7D') === '30D' ? 30 : 7;
    const period = windowDays === 30 ? '1D' : '4H';
    const limit = windowDays === 30 ? 30 : 42;
    const coins = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'ADA', 'AVAX'];

    const results = await Promise.all(
      coins.map(async (coin) => {
        try {
          const url = `https://www.okx.com/api/v5/rubik/stat/contracts/long-short-account-ratio?ccy=${coin}&period=${period}&limit=${limit}`;
          const r = await fetch(url, { signal: AbortSignal.timeout(7000) });
          if (!r.ok) return { coin, error: `HTTP ${r.status}`, series: [] };
          const j = (await r.json()) as { data?: [string, string][] };
          const raw = (j.data ?? [])
            .map(([ts, ratioStr]) => {
              const ratio = Number(ratioStr);
              const longPct = (ratio / (1 + ratio)) * 100;
              return { t: Number(ts), longPct };
            })
            .filter((p) => Number.isFinite(p.longPct))
            .sort((a, b) => a.t - b.t);

          if (raw.length === 0) return { coin, error: 'Sin datos', series: [] };

          const sortedVals = [...raw.map((p) => p.longPct)].sort((a, b) => a - b);
          const median = sortedVals[Math.floor(sortedVals.length / 2)];
          const current = raw[raw.length - 1].longPct;
          const idx24h = Math.max(0, raw.length - (windowDays === 30 ? 2 : 7));
          const prev24h = raw[idx24h].longPct;
          const rank = sortedVals.filter((v) => v <= current).length / sortedVals.length;

          return {
            coin,
            source: 'OKX',
            current,
            median,
            delta24h: current - prev24h,
            percentile: Math.round(rank * 100),
            series: raw,
          };
        } catch (err) {
          return { coin, error: err instanceof Error ? err.message : 'Error', series: [] };
        }
      })
    );

    res.json({ fetchedAt: Date.now(), windowDays, items: results });
  });

  // Crypto Heatmap (OKX public SWAP tickers + 24h notional volume)
  app.get('/api/market/heatmap', async (_req, res) => {
    try {
      const r = await fetch('https://www.okx.com/api/v5/market/tickers?instType=SWAP', {
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`OKX HTTP ${r.status}`);
      const json = (await r.json()) as {
        data?: Array<{ instId: string; last: string; sodUtc0: string; open24h: string; volCcy24h: string }>;
      };

      const tiles = (json.data ?? [])
        .filter((t) => t.instId.endsWith('-USDT-SWAP'))
        .map((t) => {
          const sym = t.instId.replace('-USDT-SWAP', '');
          const last = Number(t.last);
          const open24h = Number(t.open24h);
          const volBase = Number(t.volCcy24h);
          const notional24h = Number.isFinite(last * volBase) ? last * volBase : 0;
          const chg24h = open24h > 0 ? ((last - open24h) / open24h) * 100 : 0;
          return {
            symbol: sym,
            sector: SECTOR_MAP[sym] ?? 'Altcoins',
            last,
            chg24h,
            notional24h,
          };
        })
        .filter((x) => x.notional24h > 5_000_000 && Number.isFinite(x.chg24h))
        .sort((a, b) => b.notional24h - a.notional24h)
        .slice(0, 48);

      res.json({ fetchedAt: Date.now(), source: 'OKX USDT-SWAP', tiles });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Heatmap error', tiles: [] });
    }
  });

  // World Markets (Indices, FX, Commodities, US Yields, Crypto 24h)
  app.get('/api/market/world', async (_req, res) => {
    const specs: Array<{ category: string; symbol: string; name: string; unit?: string }> = [
      { category: 'Indices', symbol: '^GSPC', name: 'S&P 500' },
      { category: 'Indices', symbol: '^IXIC', name: 'NASDAQ Composite' },
      { category: 'Indices', symbol: '^DJI', name: 'Dow Jones Industrial' },
      { category: 'Indices', symbol: '^FTSE', name: 'FTSE 100' },
      { category: 'Indices', symbol: '^GDAXI', name: 'DAX 40' },
      { category: 'Indices', symbol: '^N225', name: 'Nikkei 225' },
      { category: 'Indices', symbol: '^VIX', name: 'CBOE Volatility Index' },
      { category: 'FX', symbol: 'DX-Y.NYB', name: 'US Dollar Index (DXY)' },
      { category: 'FX', symbol: 'EURUSD=X', name: 'EUR / USD' },
      { category: 'FX', symbol: 'GBPUSD=X', name: 'GBP / USD' },
      { category: 'FX', symbol: 'USDJPY=X', name: 'USD / JPY' },
      { category: 'FX', symbol: 'USDCNH=X', name: 'USD / CNH' },
      { category: 'Commodities', symbol: 'GC=F', name: 'Gold' },
      { category: 'Commodities', symbol: 'SI=F', name: 'Silver' },
      { category: 'Commodities', symbol: 'CL=F', name: 'WTI Crude Oil' },
      { category: 'Commodities', symbol: 'BZ=F', name: 'Brent Crude' },
      { category: 'Commodities', symbol: 'NG=F', name: 'Natural Gas' },
      { category: 'Commodities', symbol: 'HG=F', name: 'Copper' },
      { category: 'Rates', symbol: '^IRX', name: 'US 13-Week T-Bill' },
      { category: 'Rates', symbol: '^FVX', name: 'US 5-Year Yield' },
      { category: 'Rates', symbol: '^TNX', name: 'US 10-Year Yield' },
      { category: 'Rates', symbol: '^TYX', name: 'US 30-Year Yield' },
    ];

    const [yahooResults, okxTickers] = await Promise.all([
      Promise.all(
        specs.map(async (s) => {
          const q = await fetchYahooChart(s.symbol);
          return {
            category: s.category,
            symbol: s.symbol.replace('=X', '').replace('=F', '').replace('^', ''),
            name: s.name,
            price: q?.price ?? null,
            chgPct: q?.chgPct ?? null,
          };
        })
      ),
      fetch('https://www.okx.com/api/v5/market/tickers?instType=SPOT', {
        signal: AbortSignal.timeout(7000),
      })
        .then(async (r) => (r.ok ? ((await r.json()) as { data?: Array<{ instId: string; last: string; open24h: string }> }) : null))
        .catch(() => null),
    ]);

    const cryptoIds = ['BTC-USDT', 'ETH-USDT', 'SOL-USDT', 'XRP-USDT', 'BNB-USDT', 'ADA-USDT'];
    const cryptoRows = cryptoIds.map((id) => {
      const hit = okxTickers?.data?.find((d) => d.instId === id);
      const price = hit ? Number(hit.last) : null;
      const open = hit ? Number(hit.open24h) : null;
      const chgPct = price && open && open > 0 ? ((price - open) / open) * 100 : null;
      return {
        category: 'Crypto',
        symbol: id.replace('-USDT', ''),
        name: id.replace('-USDT', ' / USDT'),
        price,
        chgPct,
      };
    });

    res.json({
      fetchedAt: Date.now(),
      items: [...yahooResults, ...cryptoRows],
    });
  });

  // Fed Rate Expectations (FRED + Kalshi public API)
  app.get('/api/market/fed', async (_req, res) => {
    try {
      const data = await fetchFedData();
      res.json(data);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Fed feed error' });
    }
  });

  // Server-side AI Agent endpoint (Gemini 4 Hydrogen + schema tools, no order execution)
  app.post('/api/agent/chat', async (req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY no configurada en el entorno del servidor. Configúrala en Settings > Secrets.',
      });
      return;
    }

    const { prompt, context, history } = req.body as {
      prompt?: string;
      context?: {
        symbol?: string;
        timeframe?: string;
        lastPrice?: number | null;
        levels?: Record<string, number | null>;
        footprintSummary?: unknown[];
        cvdLatest?: number | null;
        tpoProfiles?: unknown[];
        journalNotes?: string[];
      };
      history?: Array<{ role: 'user' | 'model'; text: string }>;
    };

    if (!prompt || typeof prompt !== 'string') {
      res.status(400).json({ error: 'Prompt requerido' });
      return;
    }

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
        },
      });

      const contents: Content[] = [];
      if (Array.isArray(history)) {
        for (const h of history.slice(-8)) {
          contents.push({ role: h.role, parts: [{ text: h.text }] });
        }
      }
      contents.push({ role: 'user', parts: [{ text: prompt }] });

      const systemInstruction = [
        'Eres el analista cuantitativo de orderflow de OFLOW Terminal.',
        'Reglas estrictas:',
        '1. Nunca sugieras ni ejecutes órdenes ni señales directas de compra/venta ("Trade"). Solo lectura y análisis estructural objetivo.',
        '2. Marca cualquier nivel aproximado con ≈ (ej. dVWAP≈, dPOC≈).',
        '3. Antes de responder sobre el mercado, usa las herramientas read_mtf_context, read_tpo, read_journal_notes o read_economic_calendar según sea necesario.',
        '4. Cuando el usuario pida marcar niveles o zonas en el gráfico, usa draw_horizontal_line o draw_rectangle (quedarán pendientes de confirmación explícita del usuario).',
        '5. Responde en español conciso, técnico y directo.',
      ].join('\n');

      const toolTrace: Array<{ name: string; args: Record<string, unknown> }> = [];
      const proposedDrawings: Array<
        | { id: string; kind: 'hline'; price: number; label: string }
        | { id: string; kind: 'rect'; priceTop: number; priceBottom: number; label: string }
      > = [];

      let response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: AGENT_TOOLS }],
        },
      });

      // Tool-calling loop (max 4 rounds)
      for (let step = 0; step < 4; step++) {
        const calls = response.functionCalls;
        if (!calls || calls.length === 0) break;

        const prevContent = response.candidates?.[0]?.content;
        if (!prevContent) break;
        contents.push(prevContent);

        const responseParts = [];
        for (const call of calls) {
          const name = call.name ?? '';
          const args = (call.args ?? {}) as Record<string, unknown>;
          toolTrace.push({ name, args });

          let resultPayload: unknown = { ok: true };

          if (name === 'read_mtf_context') {
            resultPayload = {
              symbol: context?.symbol ?? 'BTC',
              timeframe: context?.timeframe ?? '5m',
              lastPrice: context?.lastPrice ?? null,
              levels: context?.levels ?? {},
              cvdLatest: context?.cvdLatest ?? null,
              recentFootprint: context?.footprintSummary ?? [],
            };
          } else if (name === 'read_tpo') {
            const days = Math.max(1, Number(args.days ?? 3));
            resultPayload = {
              profiles: (context?.tpoProfiles ?? []).slice(-days),
            };
          } else if (name === 'read_journal_notes') {
            const limit = Math.max(1, Number(args.limit ?? 10));
            resultPayload = {
              notes: (context?.journalNotes ?? []).slice(-limit),
            };
          } else if (name === 'read_economic_calendar') {
            resultPayload = await fetchFedData();
          } else if (name === 'draw_horizontal_line') {
            const price = Number(args.price);
            const label = String(args.label ?? 'Nivel IA');
            if (Number.isFinite(price)) {
              proposedDrawings.push({
                id: `ai-hl-${Date.now()}-${proposedDrawings.length}`,
                kind: 'hline',
                price,
                label,
              });
              resultPayload = { queuedForUserConfirmation: true, price, label };
            } else {
              resultPayload = { error: 'Precio inválido' };
            }
          } else if (name === 'draw_rectangle') {
            const priceTop = Number(args.priceTop);
            const priceBottom = Number(args.priceBottom);
            const label = String(args.label ?? 'Zona IA');
            if (Number.isFinite(priceTop) && Number.isFinite(priceBottom)) {
              proposedDrawings.push({
                id: `ai-rect-${Date.now()}-${proposedDrawings.length}`,
                kind: 'rect',
                priceTop: Math.max(priceTop, priceBottom),
                priceBottom: Math.min(priceTop, priceBottom),
                label,
              });
              resultPayload = { queuedForUserConfirmation: true, priceTop, priceBottom, label };
            } else {
              resultPayload = { error: 'Precios inválidos' };
            }
          }

          responseParts.push({
            functionResponse: {
              id: call.id,
              name,
              response: { result: resultPayload },
            },
          });
        }

        contents.push({ role: 'user', parts: responseParts });
        response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction,
            tools: [{ functionDeclarations: AGENT_TOOLS }],
          },
        });
      }

      res.json({
        reply: response.text ?? 'Sin respuesta textual.',
        toolTrace,
        proposedDrawings,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Error consultando al modelo Gemini',
      });
    }
  });

  // Formal integration contract for parent/companion application Titán
  app.get('/api/titan/contract', (_req, res) => {
    res.json({
      ...TITAN_PROTOCOL_CONTRACT,
      status: 'ready',
      serverTimeUtc: new Date().toISOString(),
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OFLOW Terminal server listening on http://0.0.0.0:${PORT}`);
  });
}

createServer();
