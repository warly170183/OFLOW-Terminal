import { describe, expect, it } from 'vitest';
import { createBookState, getBestBidAsk } from '../src/core/book';
import { BinanceDepthSync, parseBinanceAggTrade, parseBinanceKlines } from '../src/feeds/binance';
import { parseBybitKlines, parseBybitOrderbookMsg, parseBybitTrades } from '../src/feeds/bybit';
import { parseHyperCandles, parseHyperL2Book, parseHyperTrades } from '../src/feeds/hyperliquid';
import { defaultOkxContractMultiplier, parseOkxBookMessage, parseOkxCandles, parseOkxTrades } from '../src/feeds/okx';

describe('feeds/okx fixtures', () => {
  it('parses OKX trades with contract multiplier and aggressor side', () => {
    const trades = parseOkxTrades(
      [
        { tradeId: '10', px: '95000.5', sz: '12', side: 'buy', ts: '1700000000000' },
        { tradeId: '11', px: '95000.0', sz: '5', side: 'sell', ts: '1700000000100' },
      ],
      defaultOkxContractMultiplier('BTC') // 0.01
    );
    expect(trades).toEqual([
      { ex: 'okx', t: 1700000000000, price: 95000.5, qty: 0.12, buy: true },
      { ex: 'okx', t: 1700000000100, price: 95000.0, qty: 0.05, buy: false },
    ]);
  });

  it('validates OKX seqId continuity and rejects out-of-order updates', () => {
    const book = createBookState();
    const snapRes = parseOkxBookMessage(
      {
        action: 'snapshot',
        data: [{ bids: [['95000', '10']], asks: [['95001', '8']], ts: '100', seqId: 500 }],
      },
      book,
      null
    );
    expect(snapRes).toEqual({ ok: true, seqId: 500, updated: true });

    // Heartbeat empty update with prevSeqId === seqId passes
    const hb = parseOkxBookMessage(
      { action: 'update', data: [{ bids: [], asks: [], ts: '101', seqId: 500, prevSeqId: 500 }] },
      book,
      snapRes.seqId
    );
    expect(hb.ok).toBe(true);
    expect(hb.updated).toBe(false);

    // Valid sequential update
    const okUpd = parseOkxBookMessage(
      { action: 'update', data: [{ bids: [['95000', '12']], asks: [], ts: '102', seqId: 505, prevSeqId: 500 }] },
      book,
      hb.seqId
    );
    expect(okUpd).toEqual({ ok: true, seqId: 505, updated: true });
    expect(book.bids.get(95000)).toBe(12);

    // Out-of-sync update triggers reconnect (ok: false)
    const badUpd = parseOkxBookMessage(
      { action: 'update', data: [{ bids: [['95000', '0']], asks: [], ts: '103', seqId: 520, prevSeqId: 510 }] },
      book,
      okUpd.seqId
    );
    expect(badUpd.ok).toBe(false);
  });

  it('uses volCcy for OKX candles', () => {
    const candles = parseOkxCandles([['1700000000000', '100', '110', '95', '105', '5000', '50.5', '5000000', '1']]);
    expect(candles[0].v).toBe(50.5);
  });
});

describe('feeds/binance fixtures', () => {
  it('maps m=true to seller aggressor (buy=false)', () => {
    const sell = parseBinanceAggTrade({ a: 1, p: '95100', q: '0.25', T: 1700000000000, m: true });
    const buy = parseBinanceAggTrade({ a: 2, p: '95101', q: '0.50', T: 1700000000050, m: false });
    expect(sell?.buy).toBe(false);
    expect(buy?.buy).toBe(true);
  });

  it('synchronizes depth buffer + REST snapshot and detects pu mismatch', () => {
    const sync = new BinanceDepthSync();
    // Buffered events before snapshot
    expect(sync.onDiff({ U: 90, u: 95, pu: 89, b: [['100', '1']], a: [] }).updated).toBe(false);
    expect(sync.onDiff({ U: 98, u: 105, pu: 95, b: [['100', '3']], a: [] }).updated).toBe(false);
    expect(sync.onDiff({ U: 106, u: 110, pu: 105, b: [], a: [['101', '0']] }).updated).toBe(false);

    const res = sync.applySnapshot({
      lastUpdateId: 100,
      bids: [['100', '2']],
      asks: [['101', '5'], ['102', '4']],
    });
    expect(res).toEqual({ ok: true, updated: true });
    expect(sync.book.ready).toBe(true);
    expect(sync.book.bids.get(100)).toBe(3);
    expect(sync.book.asks.has(101)).toBe(false); // deleted by qty 0

    // Sequential pu === prevU (110) succeeds
    expect(sync.onDiff({ U: 111, u: 115, pu: 110, b: [['100', '4']], a: [] }).ok).toBe(true);
    // Broken pu !== 115 fails
    expect(sync.onDiff({ U: 120, u: 125, pu: 118, b: [['100', '1']], a: [] }).ok).toBe(false);
  });

  it('parses Binance klines', () => {
    const c = parseBinanceKlines([[1700000060000, '100', '105', '99', '102', '12.5']]);
    expect(c[0]).toEqual({ t: 1700000060000, o: 100, h: 105, l: 99, c: 102, v: 12.5 });
  });
});

describe('feeds/bybit fixtures', () => {
  it('parses Bybit trades and resets orderbook on snapshot or u === 1', () => {
    const trades = parseBybitTrades([{ T: 1700000000000, s: 'BTCUSDT', S: 'Buy', v: '0.4', p: '95200' }]);
    expect(trades[0]).toEqual({ ex: 'bybit', t: 1700000000000, price: 95200, qty: 0.4, buy: true });

    const book = createBookState();
    parseBybitOrderbookMsg(
      { topic: 'orderbook.200.BTCUSDT', type: 'snapshot', data: { b: [['95000', '2']], a: [['95002', '3']], u: 50 } },
      book
    );
    expect(book.ready).toBe(true);

    // Delta removes 95000
    parseBybitOrderbookMsg(
      { topic: 'orderbook.200.BTCUSDT', type: 'delta', data: { b: [['95000', '0'], ['94999', '4']], a: [], u: 51 } },
      book
    );
    expect(book.bids.has(95000)).toBe(false);
    expect(book.bids.get(94999)).toBe(4);

    // u === 1 resets entire book even if type='delta'
    parseBybitOrderbookMsg(
      { topic: 'orderbook.200.BTCUSDT', type: 'delta', data: { b: [['95010', '1']], a: [['95012', '1']], u: 1 } },
      book
    );
    expect(book.bids.has(94999)).toBe(false);
    expect(book.bids.get(95010)).toBe(1);
  });

  it('sorts reverse chronological Bybit klines', () => {
    const klines = parseBybitKlines([
      ['1700000060000', '101', '102', '100', '101', '5'],
      ['1700000000000', '100', '101', '99', '101', '4'],
    ]);
    expect(klines[0].t).toBe(1700000000000);
    expect(klines[1].t).toBe(1700000060000);
  });
});

describe('feeds/hyperliquid fixtures', () => {
  it('discards trades older than subscription timestamp and replaces l2Book completely', () => {
    const subAt = 1700000010000;
    const trades = parseHyperTrades(
      [
        { coin: 'BTC', side: 'B', px: '95000', sz: '0.1', time: subAt - 500 },
        { coin: 'BTC', side: 'A', px: '95005', sz: '0.2', time: subAt + 100 },
      ],
      subAt
    );
    expect(trades).toHaveLength(1);
    expect(trades[0].buy).toBe(false);

    const book = createBookState();
    parseHyperL2Book(
      {
        coin: 'BTC',
        time: subAt,
        levels: [[{ px: '95000', sz: '1.5', n: 2 }], [{ px: '95002', sz: '2.0', n: 1 }]],
      },
      book
    );
    expect(getBestBidAsk(book).bestBid).toBe(95000);

    // Next message replaces whole book
    parseHyperL2Book(
      {
        coin: 'BTC',
        time: subAt + 1000,
        levels: [[{ px: '95001', sz: '3.0', n: 1 }], [{ px: '95003', sz: '1.0', n: 1 }]],
      },
      book
    );
    expect(book.bids.has(95000)).toBe(false);
    expect(getBestBidAsk(book).bestBid).toBe(95001);
  });

  it('parses Hyperliquid candleSnapshot', () => {
    const c = parseHyperCandles([{ t: 1700000000000, o: '95000', h: '95100', l: '94900', c: '95050', v: '10.5' }]);
    expect(c[0].v).toBe(10.5);
  });
});
