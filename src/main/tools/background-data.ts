// Background data tools: weather, finance history and current time.
// Math lives in tools/math.ts (math_solve/math_evaluate/math_plot_data).
// Read-only HTTPS fetches in the background - no browser window opens,
// no confirmation is asked (low-risk, reversible, no side effect).
// All code, comments and docs in this project are English only.
import { currentTimeInfo, fetchFinanceHistory, fetchWeather } from '../background-data.js';
import type { ToolDefinition } from './types.js';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export const backgroundDataTools: ToolDefinition[] = [
  {
    name: 'weather_current',
    description:
      'Get current weather and today forecast for a place (city name or US ZIP code, e.g. "19066" or "Merion Station, PA") ' +
      'from Open-Meteo in the background. No browser opens. Use this for any weather question instead of web search.',
    parameters: {
      type: 'object',
      properties: {
        place: { type: 'string', description: 'City name or ZIP code, e.g. "19066".' },
      },
      required: ['place'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      if (!ctx.permissions.canBrowseWeb) return { ok: false, error: 'Web access is disabled in this project.' };
      try {
        return { ok: true, data: await fetchWeather(str(args.place)) };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'finance_history',
    description:
      'Get daily stock/ETF close price history for a ticker symbol (e.g. "NVDA") over the last N months from Stooq ' +
      'in the background, with a chart-ready series. No browser opens. Use this for stock price, trend and graph ' +
      'requests: plot the returned chart object as a ```chart block and show the same numbers as a table.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Ticker symbol, e.g. "NVDA".' },
        months: { type: 'number', description: 'Months of history, 1-60. Default 6.' },
      },
      required: ['symbol'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      if (!ctx.permissions.canBrowseWeb) return { ok: false, error: 'Web access is disabled in this project.' };
      try {
        const months = typeof args.months === 'number' ? args.months : 6;
        return { ok: true, data: await fetchFinanceHistory(str(args.symbol), months) };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'info_current_time',
    description: 'Get the current date and time, optionally in a named timezone (e.g. "America/New_York"). Background, instant.',
    parameters: {
      type: 'object',
      properties: {
        timezone: { type: 'string', description: 'Optional IANA timezone name.' },
      },
    },
    requiresConfirmation: false,
    handler: async (args) => {
      try {
        return { ok: true, data: currentTimeInfo(str(args.timezone) || undefined) };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
];
