// Finance capability: background market-data fetch for stock price
// history and trend charts. No browser window is opened: the host
// calls a free no-key HTTPS API (Yahoo Finance chart API, Nasdaq
// fallback) and returns the real dated series so the model can draw
// the chart in its answer. Browser research is only a fallback the
// model may choose, with an explanation, when every API source fails.
// All code, comments and docs in this project are English only.
import {
  buildPriceChartMarkdown,
  fetchPriceHistoryWithFallback,
  samplePricePoints,
} from '../price-history.js';
import type { ToolDefinition } from './types.js';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

/** Resolve the requested window in calendar days from tool arguments. */
export function financeWindowDays(args: Record<string, unknown>): number {
  const months = Number(args.months);
  if (Number.isFinite(months) && months > 0) return Math.min(730, Math.max(7, Math.round(months * 30)));
  const days = Number(args.days);
  if (Number.isFinite(days) && days > 0) return Math.min(730, Math.max(2, Math.round(days)));
  return 180;
}

export const financeTools: ToolDefinition[] = [
  {
    name: 'finance_price_history',
    description:
      'Fetch real stock/share price history for a ticker symbol (e.g. NVDA for NVIDIA, AAPL, MSFT) ' +
      'over a window (months or days, default 6 months) from a free market-data API in the background. ' +
      'Use this for any stock price, share price, market trend, price history or finance chart/graph request: ' +
      'it returns the dated closing-price series, source and fetch date, plus a ready chart block. ' +
      'No browser window is opened. Never search the web for prices first; only if this tool reports ' +
      'every API source failed may you fall back to browser research, and say so plainly.',
    parameters: obj(
      {
        symbol: { type: 'string', description: 'Ticker symbol, e.g. NVDA, AAPL, MSFT, TSLA.' },
        company: { type: 'string', description: 'Company name for labels, e.g. NVIDIA. Optional.' },
        months: { type: 'number', description: 'Window length in months, e.g. 6 for the last 6 months.' },
        days: { type: 'number', description: 'Window length in calendar days. Use months or days, not both.' },
      },
      ['symbol'],
    ),
    requiresConfirmation: false,
    handler: async (args) => {
      const symbol = String(args.symbol ?? '').trim().toUpperCase().replace(/^\$/, '');
      if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) {
        return { ok: false, error: `"${symbol}" is not a valid ticker symbol. Pass a symbol like NVDA, AAPL or MSFT.` };
      }
      const company = typeof args.company === 'string' && args.company.trim() ? args.company.trim() : symbol;
      const days = financeWindowDays(args);
      const result = await fetchPriceHistoryWithFallback(symbol, days);
      if (!result.ok) {
        return {
          ok: false,
          error:
            `${result.error} Every background market-data API failed, so no browser was opened yet. ` +
            'You may now fall back to browser research (web_search / web_lookup), opening result pages ' +
            'one by one to extract dated closing prices, and explain that fallback to the user. ' +
            'Chart only prices you actually observed, label their source and dates, never invent prices.',
        };
      }
      const { history } = result;
      const sampled = samplePricePoints(history.points);
      const closes = history.points.map((p) => p.close);
      return {
        ok: true,
        data: {
          symbol: history.ticker,
          company,
          source: history.source,
          fetchedAt: new Date(history.fetchedAt).toISOString(),
          windowDays: days,
          tradingDays: history.points.length,
          from: history.points[0]?.date,
          to: history.points.at(-1)?.date,
          firstClose: closes[0],
          lastClose: closes.at(-1),
          minClose: Math.min(...closes),
          maxClose: Math.max(...closes),
          points: sampled,
          chartMarkdown: buildPriceChartMarkdown(company, history),
          guidance:
            'Draw the graph in your answer by including chartMarkdown exactly once, then a short ' +
            'commentary using only these numbers. Name the source and the date range. Do not open ' +
            'a browser and do not search the web for prices in this turn.',
        },
      };
    },
  },
];
