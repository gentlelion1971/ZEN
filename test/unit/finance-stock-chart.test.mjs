// Stock chart defect (owner Windows 2026-12-17): "show me the nvidia
// stock price in the last 6 months and draw the graph" Failed with the
// deterministic gate while DuckDuckGo results sat open unused. Market
// data must be fetched in the background (no browser) and plotted in
// the answer; browser research is only an explained API-failure fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { detectPriceHistoryRequest } from '../../dist/main/orchestrator.js';
import { samplePricePoints } from '../../dist/main/price-history.js';
import { financeTools, financeWindowDays } from '../../dist/main/tools/finance.js';
import { localToolCatalog } from '../../dist/main/agent-context.js';
import { specialistById, specialistTools } from '../../dist/main/specialist-agents.js';

test('exact owner phrase detects NVDA over 6 months', () => {
  assert.deepEqual(
    detectPriceHistoryRequest('show me the nvidia stock price in the last 6 months and draw the graph for me to show the trend'),
    { ticker: 'NVDA', company: 'NVIDIA', days: 180 },
  );
  assert.equal(detectPriceHistoryRequest('draw a graph of the $XYZ stock price last 3 months')?.ticker, 'XYZ');
});

test('sampling spans the full range, first and last kept', () => {
  const points = Array.from({ length: 126 }, (_, i) => ({ date: `d${i}`, close: i }));
  const sampled = samplePricePoints(points, 64);
  assert.equal(sampled.length, 64);
  assert.equal(sampled[0].date, 'd0');
  assert.equal(sampled.at(-1).date, 'd125');
});

test('finance window: months win, default 6 months', () => {
  assert.equal(financeWindowDays({ months: 6 }), 180);
  assert.equal(financeWindowDays({ days: 30 }), 30);
  assert.equal(financeWindowDays({}), 180);
});

test('finance capability is discoverable in the registry and drawing pool', () => {
  const tool = financeTools[0];
  assert.equal(tool.name, 'finance_price_history');
  assert.match(tool.description, /No browser window is opened/);
  const filler = Array.from({ length: 30 }, (_, i) => ({
    type: 'function',
    function: { name: `filler_${i}`, description: 'x'.repeat(400), parameters: { type: 'object', properties: {} } },
  }));
  const catalog = localToolCatalog([
    { type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.parameters } },
    ...filler,
  ]);
  const found = catalog.searchCapabilities('nvidia stock price history trend graph chart');
  assert.equal(found.matches[0].name, 'finance_price_history');
  assert.ok(specialistTools(specialistById('drawing'), ['finance_price_history', 'web_search'])
    .includes('finance_price_history'));
});

test('finance tool fetches in background and returns chart markdown (mock API)', async () => {
  const original = globalThis.fetch;
  const timestamps = Array.from({ length: 126 }, (_, i) => Math.floor(Date.UTC(2026, 5, 17) / 1000) + i * 86400);
  globalThis.fetch = async (url) => {
    assert.match(String(url), /query1\.finance\.yahoo\.com/);
    assert.match(String(url), /range=6mo/);
    return {
      ok: true,
      json: async () => ({
        chart: { result: [{ timestamp: timestamps, indicators: { quote: [{ close: timestamps.map((_, i) => 100 + i) }] } }] },
      }),
    };
  };
  try {
    const result = await financeTools[0].handler(
      { symbol: 'NVDA', company: 'NVIDIA', months: 6 },
      { projectId: null, permissions: {}, createdFiles: [] },
    );
    assert.equal(result.ok, true);
    assert.equal(result.data.source, 'Yahoo Finance');
    assert.equal(result.data.tradingDays, 126);
    assert.equal(result.data.points.length, 64);
    assert.match(result.data.chartMarkdown, /```chart/);
    assert.match(result.data.chartMarkdown, /Source: Yahoo Finance/);
    assert.match(result.data.guidance, /Do not open a browser/);
  } finally {
    globalThis.fetch = original;
  }
});

test('finance tool failure explains the browser fallback, never invents', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  try {
    const result = await financeTools[0].handler(
      { symbol: 'NVDA', months: 6 },
      { projectId: null, permissions: {}, createdFiles: [] },
    );
    assert.equal(result.ok, false);
    assert.match(result.error, /no browser was opened yet/);
    assert.match(result.error, /fall back to browser research/);
    assert.match(result.error, /never invent prices/);
  } finally {
    globalThis.fetch = original;
  }
});
