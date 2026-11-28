import { ceilPriceToIdx, floorPriceToIdx, idxToPrice, priceToIdx } from './math';
import type { BookState, DomRow, DomSnapshot, ExId, TradeStore } from './types';

export function createBookState(): BookState {
  return {
    bids: new Map(),
    asks: new Map(),
    ready: false,
  };
}

export function applyBookSnapshot(
  book: BookState,
  bids: [number, number][],
  asks: [number, number][]
): BookState {
  book.bids.clear();
  book.asks.clear();
  for (const [price, qty] of bids) {
    if (qty > 0 && Number.isFinite(price)) book.bids.set(price, qty);
  }
  for (const [price, qty] of asks) {
    if (qty > 0 && Number.isFinite(price)) book.asks.set(price, qty);
  }
  book.ready = true;
  return book;
}

export function applyBookDelta(
  book: BookState,
  bids: [number, number][],
  asks: [number, number][]
): BookState {
  for (const [price, qty] of bids) {
    if (!Number.isFinite(price)) continue;
    if (qty <= 0) book.bids.delete(price);
    else book.bids.set(price, qty);
  }
  for (const [price, qty] of asks) {
    if (!Number.isFinite(price)) continue;
    if (qty <= 0) book.asks.delete(price);
    else book.asks.set(price, qty);
  }
  return book;
}

export function getBestBidAsk(book: BookState): {
  bestBid: number | null;
  bestAsk: number | null;
  mid: number | null;
  isCrossed: boolean;
} {
  if (!book.ready) {
    return { bestBid: null, bestAsk: null, mid: null, isCrossed: false };
  }

  let bestBid: number | null = null;
  for (const [p, q] of book.bids) {
    if (q > 0 && (bestBid === null || p > bestBid)) bestBid = p;
  }

  let bestAsk: number | null = null;
  for (const [p, q] of book.asks) {
    if (q > 0 && (bestAsk === null || p < bestAsk)) bestAsk = p;
  }

  const mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : null;
  const isCrossed = bestBid !== null && bestAsk !== null && bestBid >= bestAsk;

  return { bestBid, bestAsk, mid, isCrossed };
}

export function isBookCrossed(book: BookState): boolean {
  return getBestBidAsk(book).isCrossed;
}

export function updateAlignmentEma(prevEma: number | undefined, instantOffset: number, alpha = 0.1): number {
  if (prevEma === undefined || !Number.isFinite(prevEma)) return instantOffset;
  return prevEma * (1 - alpha) + instantOffset * alpha;
}

export interface AggregateDomParams {
  books: Partial<Record<ExId, BookState>>;
  enabledExchanges: ExId[];
  refEx: ExId;
  step: number;
  baseStep: number;
  alignEnabled: boolean;
  emaOffsets: Partial<Record<ExId, number>>;
  store: TradeStore;
  windowStartMs: number;
  nowMs: number;
  visibleLevelsEachSide?: number;
  centerPrice?: number | null;
}

/**
 * Aggregates orderbooks and trade volumes into DOM rows (§6.5):
 * - Bids grouped downward, asks grouped upward by step
 * - Alignment: offset = mid_ref - mid_ex
 *   - Book uses instantaneous offset (smoothed offset can cross aggregated book)
 *   - Trades (Venta/Compra & Vol) use EMA offset
 */
export function aggregateDom(params: AggregateDomParams): DomSnapshot {
  const {
    books,
    enabledExchanges,
    refEx,
    step,
    baseStep,
    alignEnabled,
    emaOffsets,
    store,
    windowStartMs,
    nowMs,
    visibleLevelsEachSide = 45,
    centerPrice,
  } = params;

  const refBook = books[refEx];
  const refBbo = refBook ? getBestBidAsk(refBook) : { bestBid: null, bestAsk: null, mid: null, isCrossed: false };
  let midRef = refBbo.mid;

  // Fallback midRef if reference exchange is down/unavailable
  if (midRef === null) {
    for (const ex of enabledExchanges) {
      const b = books[ex];
      if (b) {
        const bbo = getBestBidAsk(b);
        if (bbo.mid !== null) {
          midRef = bbo.mid;
          break;
        }
      }
    }
  }

  const offsets: Partial<Record<ExId, { instant: number; ema: number }>> = {};
  const bidMap = new Map<number, number>();
  const askMap = new Map<number, number>();

  for (const ex of enabledExchanges) {
    const book = books[ex];
    if (!book || !book.ready) continue;

    const bbo = getBestBidAsk(book);
    let instant = 0;
    if (alignEnabled && midRef !== null && bbo.mid !== null && ex !== refEx) {
      instant = midRef - bbo.mid;
    }
    const ema = alignEnabled ? (emaOffsets[ex] ?? instant) : 0;
    offsets[ex] = { instant, ema };

    for (const [p, q] of book.bids) {
      if (q <= 0) continue;
      const idx = floorPriceToIdx(p + instant, step);
      bidMap.set(idx, (bidMap.get(idx) ?? 0) + q);
    }

    for (const [p, q] of book.asks) {
      if (q <= 0) continue;
      const idx = ceilPriceToIdx(p + instant, step);
      askMap.set(idx, (askMap.get(idx) ?? 0) + q);
    }
  }

  // Prevent crossing at exact boundary idx if rounding collided
  let bestBidIdx: number | null = null;
  for (const [idx, qty] of bidMap) {
    if (qty > 0 && (bestBidIdx === null || idx > bestBidIdx)) bestBidIdx = idx;
  }
  let bestAskIdx: number | null = null;
  for (const [idx, qty] of askMap) {
    if (qty > 0 && (bestAskIdx === null || idx < bestAskIdx)) bestAskIdx = idx;
  }

  const volAllMap = new Map<number, number>();
  const sellWinMap = new Map<number, number>();
  const buyWinMap = new Map<number, number>();

  const startMinute = Math.floor(windowStartMs / 60000) * 60000;
  const endMinute = Math.floor(nowMs / 60000) * 60000;

  for (const [minuteTs, exMap] of store) {
    const inWindow = minuteTs >= startMinute && minuteTs <= endMinute;
    for (const ex of enabledExchanges) {
      const priceMap = exMap[ex];
      if (!priceMap) continue;
      const tradeOffset = alignEnabled && ex !== refEx ? (emaOffsets[ex] ?? offsets[ex]?.instant ?? 0) : 0;

      for (const [baseIdx, [sell, buy]] of priceMap) {
        const rawPrice = idxToPrice(baseIdx, baseStep) + tradeOffset;
        const domIdx = priceToIdx(rawPrice, step);
        const total = sell + buy;
        volAllMap.set(domIdx, (volAllMap.get(domIdx) ?? 0) + total);
        if (inWindow) {
          sellWinMap.set(domIdx, (sellWinMap.get(domIdx) ?? 0) + sell);
          buyWinMap.set(domIdx, (buyWinMap.get(domIdx) ?? 0) + buy);
        }
      }
    }
  }

  const anchorPrice = centerPrice ?? midRef ?? (bestBidIdx !== null ? idxToPrice(bestBidIdx, step) : null);
  const rows: DomRow[] = [];

  if (anchorPrice !== null) {
    const centerIdx = priceToIdx(anchorPrice, step);
    const maxIdx = centerIdx + visibleLevelsEachSide;
    const minIdx = centerIdx - visibleLevelsEachSide;

    for (let idx = maxIdx; idx >= minIdx; idx--) {
      rows.push({
        price: idxToPrice(idx, step),
        vol: volAllMap.get(idx) ?? 0,
        bid: bidMap.get(idx) ?? 0,
        ask: askMap.get(idx) ?? 0,
        sell: sellWinMap.get(idx) ?? 0,
        buy: buyWinMap.get(idx) ?? 0,
        isBestBid: bestBidIdx === idx,
        isBestAsk: bestAskIdx === idx,
      });
    }
  }

  return {
    step,
    bestBid: bestBidIdx !== null ? idxToPrice(bestBidIdx, step) : null,
    bestAsk: bestAskIdx !== null ? idxToPrice(bestAskIdx, step) : null,
    midRef,
    rows,
    offsets,
  };
}
