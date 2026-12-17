// Persistence + background data (owner weather task, 2026-12-17):
// capability search and delegation repeated with no action, then a
// canned deterministic-gate failure - "too easy to quit". Weather and
// finance now fetch in the background (no browser, no confirmation),
// search auto-loads matches, and repeated preparation forces a real
// tool call instead of ending the turn. Fixture evidence only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchWeather, fetchFinanceHistory, currentTimeInfo } from '../../dist/main/background-data.js';
import { ActionEvidence } from '../../dist/main/action-evidence.js';
import { runAgentTurn } from '../../dist/main/agent.js';

test('weather: ZIP geocodes and current conditions summarize', async () => {
  const fetchJson = async (url) => {
    // Real API shapes (verified 2026-12-17): Open-Meteo geocoding
    // returns no results for US ZIPs; Zippopotam resolves them.
    if (url.includes('zippopotam')) return { places: [{
      'place name': 'Merion Station', 'state abbreviation': 'PA',
      latitude: '40.003', longitude: '-75.2503' }] };
    if (url.includes('geocoding')) return { generationtime_ms: 0.05 };
    return {
      timezone: 'America/New_York',
      current: { time: '2026-12-17T13:00', temperature_2m: 41, apparent_temperature: 36,
        relative_humidity_2m: 52, precipitation: 0, weather_code: 2, wind_speed_10m: 9 },
      hourly: { time: ['2026-12-17T13:00', '2026-12-17T14:00'],
        temperature_2m: [41, 42], precipitation_probability: [10, 20] },
      daily: { weather_code: [2], temperature_2m_max: [45], temperature_2m_min: [31],
        precipitation_probability_max: [20] },
    };
  };
  const result = await fetchWeather('19066', fetchJson);
  assert.match(result.place, /Merion Station/);
  assert.equal(result.current.temperatureF, 41);
  assert.match(result.summary, /partly cloudy, 41°F/);
  assert.match(result.source, /Open-Meteo/);
});

test('finance: Stooq CSV windows, chart series and change percent', async () => {
  const csv = 'Date,Open,High,Low,Close,Volume\n'
    + '2026-06-17,100,101,99,100,10\n2026-09-17,110,111,109,110,10\n'
    + '2026-12-16,121,122,120,121,10\n';
  const result = await fetchFinanceHistory('NVDA', 6, async () => csv, new Date('2026-12-17T00:00:00Z'));
  assert.equal(result.points.length, 3);
  assert.equal(result.changePercent, 21);
  assert.equal(result.chart.type, 'line');
  assert.deepEqual(result.chart.datasets[0].data, [100, 110, 121]);
  await assert.rejects(fetchFinanceHistory('ZZZZ', 6, async () => 'Date,Close\n'), /No price history/);
});

test('current time and gate: info answer without tools stands', () => {
  assert.match(currentTimeInfo('America/New_York', new Date('2026-12-17T18:00:00Z')).summary, /Current time/);
  assert.equal(new ActionEvidence([]).issue(false), undefined);
  assert.match(new ActionEvidence(['search']).issue(false), /No tool succeeded/);
});

const PERMS = { allowedFolders: [], canSendEmail: false, allowedEmailAccounts: [],
  canBrowseWeb: true, canRunBrowser: true, canWriteFiles: true, canRunCommands: false };
const call = (name, args = {}) => ({ toolCalls: [{ function: { name, arguments: args } }] });

test('persistence: repeated search/delegate forces real weather action', async () => {
  const ran = [];
  const weather = { name: 'weather_current',
    description: 'Get current weather forecast for a place or ZIP code in the background.',
    parameters: { type: 'object', properties: { place: { type: 'string' } }, required: ['place'] },
    requiresConfirmation: false,
    handler: async (args) => { ran.push(args.place);
      return { ok: true, data: { summary: 'Weather in Merion Station: partly cloudy, 41°F.' } }; } };
  // Filler tools force the lazy catalog (search/select/delegate offered).
  const fillers = Array.from({ length: 30 }, (_, i) => ({
    name: `filler_tool_${i}`,
    description: `Filler capability number ${i} with a reasonably long description to consume schema budget.`,
    parameters: { type: 'object', properties: {} }, requiresConfirmation: false,
    handler: async () => ({ ok: true, data: {} }) }));
  const script = [
    call('zen_search_capabilities', { query: 'weather today forecast' }),
    call('zen_delegate_specialist', { specialist: 'system', goal: 'weather in PA 19066' }),
    // After two preparation steps preparation tools are withdrawn; the
    // model must call the real loaded tool.
    call('weather_current', { place: '19066' }),
    { content: 'Weather in Merion Station: partly cloudy, 41°F.' },
  ];
  const calls = [], original = globalThis.fetch;
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body); calls.push(body);
    const next = script.shift(); assert.ok(next, 'unexpected extra model call');
    return new Response(JSON.stringify({ done: true, message: {
      content: next.content ?? '', tool_calls: next.toolCalls ?? [] } }) + '\n',
      { headers: { 'Content-Type': 'application/x-ndjson' } });
  };
  try {
    const result = await runAgentTurn({
      model: 'fixture', chatId: 'persistence', projectId: null, permissions: PERMS,
      messages: [{ role: 'user', content: 'what is the weather today in PA 19066 region' }],
      tools: [weather, ...fillers], currentRequest: 'what is the weather today in PA 19066 region',
      onToken: () => {}, requestConfirmation: async () => false });
    assert.deepEqual(ran, ['19066']);
    assert.match(result, /41°F/);
    // Third model step must not offer preparation tools.
    const thirdTools = (calls[2].tools ?? []).map((t) => t.function.name);
    assert.ok(!thirdTools.includes('zen_search_capabilities'));
    assert.ok(!thirdTools.includes('zen_delegate_specialist'));
    assert.ok(thirdTools.includes('weather_current'));
  } finally { globalThis.fetch = original; }
});
