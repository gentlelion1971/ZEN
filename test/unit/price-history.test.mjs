// Unit tests for the v0.2.24 price-history fetch (src/main/price-history.ts)
// and the stock-chart detection in the orchestrator: the main process
// fetches the time series itself (Yahoo Finance chart API, no key) so a
// chart never depends on the model searching the web — web_search returns
// an empty list when DuckDuckGo serves its bot-challenge page, and the
// model then reports "couldn't find any information".
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPriceChartMarkdown,
  fetchPriceHistory,
  fetchPriceHistoryWithFallback,
  parseNasdaqClose,
  parseNasdaqDate,
  parseNasdaqRows,
  priceHistoryContext,
  stripChartBlocks,
  yahooRangeForDays,
} from '../../dist/main/price-history.js';
import { parseChartSpec } from '../../src/renderer/src/components/chart-spec.ts';
import { detectPriceHistoryRequest, isChartRequest, routeChatTurn } from '../../dist/main/orchestrator.js';

// A real Yahoo chart response, trimmed: 5 trading days of NVDA closes.
function yahooResponse(symbol, closes) {
  const start = 1795392000; // 2026-11-23 00:00 UTC
  return {
    chart: {
      result: [
        {
          meta: { symbol, regularMarketPrice: closes[closes.length - 1] },
          timestamp: closes.map((_, i) => start + i * 86400),
          indicators: { quote: [{ close: closes }] },
        },
      ],
    },
  };
}

function fakeFetch(response, status = 200) {
  return async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => response,
  });
}

test('price-history: parses a Yahoo chart response into dated closes', async () => {
  const result = await fetchPriceHistory(
    'NVDA',
    30,
    fakeFetch(yahooResponse('NVDA', [170.9, 173.1, 172.4, 174.5, 150.49])),
  );
  assert.equal(result.ok, true);
  assert.equal(result.history.ticker, 'NVDA');
  assert.equal(result.history.points.length, 5);
  assert.equal(result.history.points[0].date, '2026-11-23');
  assert.equal(result.history.points[4].close, 150.49);
  assert.equal(result.history.source, 'Yahoo Finance');
});

test('price-history: skips null closes and keeps the last N trading days', async () => {
  const closes = [100, null, 102, 103, null, 105, 106, 107];
  const result = await fetchPriceHistory('AAPL', 3, fakeFetch(yahooResponse('AAPL', closes)));
  assert.equal(result.ok, true);
  assert.deepEqual(
    result.history.points.map((p) => p.close),
    [105, 106, 107],
  );
});

test('price-history: HTTP failure comes back as a plain-language error, never a throw', async () => {
  const result = await fetchPriceHistory('NVDA', 30, fakeFetch({}, 403));
  assert.equal(result.ok, false);
  assert.match(result.error, /HTTP 403/);
  assert.match(result.error, /NVDA/);
});

test('price-history: an unknown symbol (no usable points) is a plain error', async () => {
  const result = await fetchPriceHistory('FAKECO', 30, fakeFetch(yahooResponse('FAKECO', [null, null])));
  assert.equal(result.ok, false);
  assert.match(result.error, /FAKECO/);
  assert.match(result.error, /not be a listed ticker/);
});

test('price-history: a network failure names the cause instead of throwing', async () => {
  const failingFetch = async () => {
    throw new Error('fetch failed');
  };
  const result = await fetchPriceHistory('NVDA', 30, failingFetch);
  assert.equal(result.ok, false);
  assert.match(result.error, /Could not reach Yahoo Finance/);
  assert.match(result.error, /fetch failed/);
});

test('price-history: context block lists every point as Date,Close for the model', () => {
  const context = priceHistoryContext('NVIDIA', {
    ticker: 'NVDA',
    points: [
      { date: '2026-11-25', close: 173.1 },
      { date: '2026-11-27', close: 174.5 },
    ],
    source: 'Yahoo Finance',
    fetchedAt: 0,
  });
  assert.match(context, /NVIDIA \(NVDA\) from Yahoo Finance/);
  assert.match(context, /2026-11-25,173\.1/);
  assert.match(context, /2026-11-27,174\.5/);
  assert.match(context, /never invent prices/);
});

test('price-history: range covers the requested days', () => {
  assert.equal(yahooRangeForDays(5), '5d');
  assert.equal(yahooRangeForDays(30), '1mo');
  assert.equal(yahooRangeForDays(90), '3mo');
  assert.equal(yahooRangeForDays(365), '1y');
});

test('orchestrator: "stock price trend" is a chart request even without a chart noun', () => {
  assert.equal(isChartRequest('ok good, now can you show me the Nvidia stock price trend for the last 30 days?'), true);
  assert.equal(isChartRequest('show me the Tesla share price history'), true);
  // A plain price question ("what is the Nvidia price?") is NOT a chart
  // request — it needs no series.
  assert.equal(isChartRequest('what is the Nvidia stock price?'), false);
  // "the graph of a function" in a math question is still not a chart.
  assert.equal(isChartRequest('what is the graph of f(x) = x^2?'), false);
});

test('orchestrator: detectPriceHistoryRequest finds the ticker and the day count', () => {
  assert.deepEqual(detectPriceHistoryRequest('show me the Nvidia stock price trend for the last 30 days?'), {
    ticker: 'NVDA',
    company: 'NVIDIA',
    days: 30,
  });
  assert.deepEqual(detectPriceHistoryRequest('show me the Tesla share price history for the last 3 months'), {
    ticker: 'TSLA',
    company: 'Tesla',
    days: 90,
  });
  assert.deepEqual(detectPriceHistoryRequest('draw a line chart of the NVDA stock price over the last week'), {
    ticker: 'NVDA',
    company: 'NVDA',
    days: 7,
  });
  // Not a stock chart: no fetch.
  assert.equal(detectPriceHistoryRequest('Show me a bar chart of monthly sales'), null);
  assert.equal(detectPriceHistoryRequest('Draw a flowchart of the morning routine'), null);
});

test('orchestrator: a stock chart plan carries the fetch request', () => {
  const plan = routeChatTurn({ text: 'show me the Nvidia stock price trend for the last 30 days?' });
  assert.equal(plan.kind, 'chart');
  assert.deepEqual(plan.priceHistory, { ticker: 'NVDA', company: 'NVIDIA', days: 30 });
  assert.match(plan.steps[0], /Yahoo Finance/);
  const plain = routeChatTurn({ text: 'Show me a bar chart of monthly sales' });
  assert.equal(plain.kind, 'chart');
  assert.equal(plain.priceHistory, null);
});

// ---- v0.2.26: multi-source chain (Yahoo → Nasdaq) + deterministic chart ----

// A fake fetch that answers per host, so the chain can be driven through
// each path. Each side is either { status, body } or an Error to throw.
function chainFetch(yahooSide, nasdaqSide) {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    const side = String(url).includes('api.nasdaq.com') ? nasdaqSide : yahooSide;
    if (side instanceof Error) throw side;
    return {
      ok: side.status >= 200 && side.status < 300,
      status: side.status,
      json: async () => side.body,
    };
  };
  fn.calls = calls;
  return fn;
}

// A real Nasdaq historical response, trimmed: rows newest-first, closes
// with a dollar sign and commas.
function nasdaqResponse() {
  return {
    data: {
      tradesTable: {
        rows: [
          { date: '11/27/2026', close: '$150.49' },
          { date: '11/26/2026', close: '$1,234.56' },
          { date: '11/25/2026', close: '$149.30' },
        ],
      },
    },
  };
}

test('price-history: Nasdaq date/close parse (MM/DD/YYYY, $1,234.56)', () => {
  assert.equal(parseNasdaqDate('11/25/2026'), '2026-11-25');
  assert.equal(parseNasdaqDate('1/5/2026'), '2026-01-05');
  assert.equal(parseNasdaqDate('2026-11-25'), null);
  assert.equal(parseNasdaqDate('13/01/2026'), null);
  assert.equal(parseNasdaqClose('$1,234.56'), 1234.56);
  assert.equal(parseNasdaqClose('$150.49'), 150.49);
  assert.equal(parseNasdaqClose(''), null);
  assert.equal(parseNasdaqClose('n/a'), null);
});

test('price-history: Nasdaq rows come back ascending, bad rows skipped', () => {
  const points = parseNasdaqRows([
    { date: '11/27/2026', close: '$150.49' },
    { date: 'garbage', close: '$1.00' },
    { date: '11/25/2026', close: '$149.30' },
    { date: '11/26/2026' },
  ]);
  assert.deepEqual(points, [
    { date: '2026-11-25', close: 149.3 },
    { date: '2026-11-27', close: 150.49 },
  ]);
});

test('price-history: chain uses Yahoo when it works and never calls Nasdaq', async () => {
  const fetch = chainFetch(
    { status: 200, body: yahooResponse('NVDA', [170.9, 173.1, 150.49]) },
    { status: 200, body: nasdaqResponse() },
  );
  const result = await fetchPriceHistoryWithFallback('NVDA', 30, fetch);
  assert.equal(result.ok, true);
  assert.equal(result.history.source, 'Yahoo Finance');
  assert.equal(result.history.points.length, 3);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].source, 'Yahoo Finance');
  assert.equal(result.attempts[0].ok, true);
  assert.equal(fetch.calls.some((u) => u.includes('api.nasdaq.com')), false);
});

test('price-history: chain falls back to Nasdaq when Yahoo fails', async () => {
  const fetch = chainFetch(
    { status: 403, body: {} },
    { status: 200, body: nasdaqResponse() },
  );
  const result = await fetchPriceHistoryWithFallback('NVDA', 30, fetch);
  assert.equal(result.ok, true);
  assert.equal(result.history.source, 'Nasdaq');
  assert.deepEqual(
    result.history.points.map((p) => p.date),
    ['2026-11-25', '2026-11-26', '2026-11-27'],
  );
  assert.equal(result.history.points[1].close, 1234.56);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts[0].ok, false);
  assert.equal(result.attempts[1].ok, true);
});

test('price-history: chain failure names every source tried', async () => {
  const fetch = chainFetch(
    new Error('fetch failed'),
    { status: 500, body: {} },
  );
  const result = await fetchPriceHistoryWithFallback('NVDA', 30, fetch);
  assert.equal(result.ok, false);
  assert.match(result.error, /Yahoo Finance/);
  assert.match(result.error, /Nasdaq/);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.attempts.every((a) => a.ok === false), true);
});

test('price-history: deterministic chart is a valid line spec + the same table', () => {
  const history = {
    ticker: 'NVDA',
    points: [
      { date: '2026-11-23', close: 170.9 },
      { date: '2026-11-24', close: 173.1 },
      { date: '2026-11-25', close: 150.49 },
    ],
    source: 'Yahoo Finance',
    fetchedAt: 0,
  };
  const md = buildPriceChartMarkdown('NVIDIA', history);
  const fence = /```chart\n([\s\S]*?)\n```/.exec(md);
  assert.ok(fence, 'chart fence present');
  const parsed = parseChartSpec(fence[1]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec.type, 'line');
  assert.deepEqual(parsed.spec.labels, ['2026-11-23', '2026-11-24', '2026-11-25']);
  assert.deepEqual(parsed.spec.datasets[0].data, [170.9, 173.1, 150.49]);
  // The same dates + values as a table, so the numbers stay readable.
  assert.match(md, /\| 2026-11-23 \| 170\.90 \|/);
  assert.match(md, /\| 2026-11-25 \| 150\.49 \|/);
  assert.match(md, /Source: Yahoo Finance/);
});

test('price-history: deterministic chart caps at 64 points spanning the full range', () => {
  const points = Array.from({ length: 70 }, (_, i) => ({
    date: `2026-09-${String((i % 28) + 1).padStart(2, '0')}`,
    close: 100 + i,
  }));
  // Dates must be unique and ascending for a sane chart.
  points.forEach((p, i) => {
    p.date = new Date(Date.UTC(2026, 8, 1) + i * 86400_000).toISOString().slice(0, 10);
  });
  const md = buildPriceChartMarkdown('NVIDIA', {
    ticker: 'NVDA',
    points,
    source: 'Nasdaq',
    fetchedAt: 0,
  });
  const fence = /```chart\n([\s\S]*?)\n```/.exec(md);
  const parsed = parseChartSpec(fence[1]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.spec.labels.length, 64);
  assert.equal(parsed.spec.labels[0], points[0].date);
  assert.equal(parsed.spec.labels[63], points[69].date);
  assert.match(md, /70 trading days, chart shows 64 sampled points spanning the full range/);
});

test('price-history: stripChartBlocks removes a model-emitted chart, keeps commentary', () => {
  const withChart =
    'The price rose overall.\n\n```chart\n{"type":"line","labels":["2026-11-23"],"datasets":[{"label":"x","data":[1]}]}\n```\n\nThat is the trend.';
  const stripped = stripChartBlocks(withChart);
  assert.equal(stripped.includes('```chart'), false);
  assert.match(stripped, /The price rose overall/);
  assert.match(stripped, /That is the trend/);
  assert.equal(stripChartBlocks('No chart here, just text.'), 'No chart here, just text.');
});

test('orchestrator: stock chart plan tells the app to draw the chart itself', () => {
  const plan = routeChatTurn({ text: 'show me the Nvidia stock price trend for the last 30 days?' });
  assert.equal(plan.kind, 'chart');
  assert.match(plan.reason, /app draws the chart itself/);
  assert.match(plan.steps.join(' '), /short commentary only/);
  assert.match(plan.steps.join(' '), /no web_search for prices/);
});
