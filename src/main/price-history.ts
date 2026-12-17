// Price history for chart requests (v0.2.24, chain + deterministic chart
// in v0.2.26): the main process fetches a real time series itself and
// hands it to the model as context, so a chart never depends on the model
// searching the web.
//
// Why: v0.2.23 failed in practice — "show me the Nvidia stock price
// trend for the last 30 days" got "I couldn't find any information".
// The cause is in the search path, not the chart prompt: web_search
// uses DuckDuckGo Lite, which serves its bot-challenge page (HTTP 202,
// zero result links) to automated fetches, and the Chromium fallback
// hits the same challenge. searchWeb then returns [] with ok:true, so
// the model sees a successful search with no results and reports that
// it could not find anything. Verified 2026-11-29 from this machine:
// lite.duckduckgo.com/lite/?q=nvidia+stock+price returned HTTP 202,
// 15 KB, 0 result links, "anomaly"/"challenge" all over the page.
//
// v0.2.24 added a dedicated data source (Yahoo Finance chart API, no
// key). v0.2.26 found the next failure (user screenshot, 2026-11-29):
// the fetch SUCCEEDED in 149 ms, yet the answer had no chart — the
// model ignored the injected series, called web_search anyway, hit the
// DuckDuckGo block and pasted the raw "Tool error:" into its answer.
// So the chart is now DETERMINISTIC: the app itself builds the chart
// spec + table from the fetched series and attaches it to the turn;
// the model only writes a short commentary. A failed web_search is
// never echoed raw into the answer.
//
// Sources (no API key, no account, no paid service — plain HTTPS GET,
// only the ticker symbol leaves the machine):
//   1. Yahoo Finance chart API (query1.finance.yahoo.com) — verified
//      2026-11-29: NVDA returned 22 trading days, last close 150.49.
//      (Note: it answers HTTP 429 to a bare curl with no browser
//      User-Agent; the app always sends one.)
//   2. Nasdaq historical API (api.nasdaq.com/api/quote/<SYM>/historical)
//      — verified 2026-11-29: 21 daily rows for NVDA (2026-10-28 to
//      2026-11-25), date "MM/DD/YYYY", close "$149.30" (dollar sign and
//      commas stripped by the parser). Rows come newest-first.
//   Stooq was re-tested 2026-11-29 (35 s timeout) and is NOT in the
//   chain: it answers HTTP 200 with a JavaScript proof-of-work challenge
//   page ("This site requires JavaScript to verify your browser"), so a
//   plain fetch can never get CSV from it — retrying it would only waste
//   time. If Yahoo and Nasdaq both fail, the turn says so and names
//   every source tried.
// All code, comments, log messages and docs in this project are English only.

export interface PricePoint {
  /** Trading day, YYYY-MM-DD. */
  date: string;
  close: number;
}

export interface PriceHistory {
  ticker: string;
  points: PricePoint[];
  source: string;
  fetchedAt: number;
}

export type PriceHistoryResult =
  | { ok: true; history: PriceHistory }
  | { ok: false; error: string };

/** One source tried by the fallback chain, for the trace panel. */
export interface PriceSourceAttempt {
  source: string;
  ok: boolean;
  /** Plain-language reason when the source failed. */
  error?: string;
  /** Trading days returned by this source (0 when it failed). */
  points: number;
}

export type PriceHistoryChainResult =
  | { ok: true; history: PriceHistory; attempts: PriceSourceAttempt[] }
  | { ok: false; error: string; attempts: PriceSourceAttempt[] };

/** Yahoo Finance chart range that covers at least `days` trading days. */
export function yahooRangeForDays(days: number): string {
  if (days <= 5) return '5d';
  if (days <= 31) return '1mo';
  if (days <= 92) return '3mo';
  if (days <= 182) return '6mo';
  return '1y';
}

export const PRICE_HISTORY_FETCH_TIMEOUT_MS = 15_000;
/** Longer timeout for the fallback source (its responses are bigger). */
export const PRICE_HISTORY_FALLBACK_TIMEOUT_MS = 30_000;
export const PRICE_HISTORY_SOURCE_YAHOO = 'Yahoo Finance';
export const PRICE_HISTORY_SOURCE_NASDAQ = 'Nasdaq';
/** Chart spec caps (see chart-spec.ts): at most 64 labels per chart. */
export const MAX_CHART_POINTS = 64;

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

/** Fetch the last `days` trading days of daily closes for a ticker from
 *  Yahoo Finance. `fetchImpl` is a seam for unit tests (defaults to the
 *  global fetch). Never throws: every failure comes back as
 *  { ok: false, error } with a plain-language reason the answer can
 *  quote. */
export async function fetchPriceHistory(
  ticker: string,
  days = 30,
  fetchImpl: typeof fetch = fetch,
): Promise<PriceHistoryResult> {
  const symbol = ticker.trim().toUpperCase();
  if (!symbol) return { ok: false, error: 'No ticker symbol was given for the price history.' };
  // Test seam: GUI validation points this at a local mock market-data
  // server so the packaged flow runs without live network. Unset in
  // production, where the real Yahoo endpoint is used.
  const base = process.env.ZEN_PRICE_HISTORY_YAHOO_BASE || 'https://query1.finance.yahoo.com';
  const url =
    `${base}/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?range=${yahooRangeForDays(days)}&interval=1d`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRICE_HISTORY_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    });
    if (!response.ok) {
      return {
        ok: false,
        error: `Yahoo Finance returned HTTP ${response.status} for ${symbol} — the price history is unavailable right now.`,
      };
    }
    const json = (await response.json()) as {
      chart?: { result?: Array<{ timestamp?: number[]; indicators?: { quote?: Array<{ close?: (number | null)[] }> } }> };
    };
    const result = json?.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const closes = result?.indicators?.quote?.[0]?.close ?? [];
    const points: PricePoint[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const close = closes[i];
      if (typeof close !== 'number' || !Number.isFinite(close)) continue;
      points.push({
        date: new Date(timestamps[i] * 1000).toISOString().slice(0, 10),
        close: Math.round(close * 100) / 100,
      });
    }
    if (points.length < 2) {
      return {
        ok: false,
        error: `Yahoo Finance returned no usable price history for ${symbol} — it may not be a listed ticker symbol.`,
      };
    }
    return {
      ok: true,
      history: {
        ticker: symbol,
        points: points.slice(-days),
        source: PRICE_HISTORY_SOURCE_YAHOO,
        fetchedAt: Date.now(),
      },
    };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      return {
        ok: false,
        error: `Fetching the price history for ${symbol} from Yahoo Finance timed out after ${PRICE_HISTORY_FETCH_TIMEOUT_MS / 1000} seconds — check the internet connection and try again.`,
      };
    }
    return {
      ok: false,
      error: `Could not reach Yahoo Finance for ${symbol}: ${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** "MM/DD/YYYY" (Nasdaq) → "YYYY-MM-DD". Null when it does not parse. */
export function parseNasdaqDate(raw: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
  if (!match) return null;
  const [, month, day, year] = match;
  const m = Number.parseInt(month, 10);
  const d = Number.parseInt(day, 10);
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "$1,234.56" (Nasdaq) → 1234.56. Null when it does not parse. */
export function parseNasdaqClose(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, '');
  if (!cleaned) return null;
  const value = Number.parseFloat(cleaned);
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
}

/** Parse the Nasdaq historical rows into ascending dated closes. The
 *  API returns rows newest-first; bad rows are skipped, never fatal.
 *  Pure, unit-tested. */
export function parseNasdaqRows(
  rows: Array<{ date?: string; close?: string }>,
): PricePoint[] {
  const points: PricePoint[] = [];
  for (const row of rows) {
    if (typeof row.date !== 'string' || typeof row.close !== 'string') continue;
    const date = parseNasdaqDate(row.date);
    const close = parseNasdaqClose(row.close);
    if (date === null || close === null) continue;
    points.push({ date, close });
  }
  // Newest-first in, oldest-first out (the chart needs ascending time).
  points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return points;
}

/** Fetch the last `days` trading days of daily closes for a ticker from
 *  the Nasdaq historical API. Same never-throws contract as the Yahoo
 *  fetch. The fromdate reaches back ~1.5x the requested days in calendar
 *  time so weekends and holidays still leave enough trading days. */
export async function fetchPriceHistoryFromNasdaq(
  ticker: string,
  days = 30,
  fetchImpl: typeof fetch = fetch,
): Promise<PriceHistoryResult> {
  const symbol = ticker.trim().toUpperCase();
  if (!symbol) return { ok: false, error: 'No ticker symbol was given for the price history.' };
  const from = new Date(Date.now() - Math.ceil(days * 1.5 + 3) * 86400_000).toISOString().slice(0, 10);
  const [year, month, day] = from.split('-');
  const fromParam = `${month}/${day}/${year}`;
  const url =
    `https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical` +
    `?assetclass=stocks&fromdate=${fromParam}&limit=9999`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PRICE_HISTORY_FALLBACK_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    });
    if (!response.ok) {
      return {
        ok: false,
        error: `Nasdaq returned HTTP ${response.status} for ${symbol} — the price history is unavailable right now.`,
      };
    }
    const json = (await response.json()) as {
      data?: { tradesTable?: { rows?: Array<{ date?: string; close?: string }> } };
    };
    const rows = json?.data?.tradesTable?.rows ?? [];
    const points = parseNasdaqRows(rows).slice(-days);
    if (points.length < 2) {
      return {
        ok: false,
        error: `Nasdaq returned no usable price history for ${symbol} — it may not be a listed ticker symbol.`,
      };
    }
    return {
      ok: true,
      history: { ticker: symbol, points, source: PRICE_HISTORY_SOURCE_NASDAQ, fetchedAt: Date.now() },
    };
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') {
      return {
        ok: false,
        error: `Fetching the price history for ${symbol} from Nasdaq timed out after ${PRICE_HISTORY_FALLBACK_TIMEOUT_MS / 1000} seconds — check the internet connection and try again.`,
      };
    }
    return {
      ok: false,
      error: `Could not reach Nasdaq for ${symbol}: ${e instanceof Error ? e.message : String(e)}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** The source chain: Yahoo first, Nasdaq when Yahoo fails. Returns the
 *  first valid series plus every attempt (for the trace panel). Never
 *  throws. */
export async function fetchPriceHistoryWithFallback(
  ticker: string,
  days = 30,
  fetchImpl: typeof fetch = fetch,
): Promise<PriceHistoryChainResult> {
  const attempts: PriceSourceAttempt[] = [];
  const yahoo = await fetchPriceHistory(ticker, days, fetchImpl);
  attempts.push({
    source: PRICE_HISTORY_SOURCE_YAHOO,
    ok: yahoo.ok,
    error: yahoo.ok ? undefined : yahoo.error,
    points: yahoo.ok ? yahoo.history.points.length : 0,
  });
  if (yahoo.ok) return { ok: true, history: yahoo.history, attempts };
  const nasdaq = await fetchPriceHistoryFromNasdaq(ticker, days, fetchImpl);
  attempts.push({
    source: PRICE_HISTORY_SOURCE_NASDAQ,
    ok: nasdaq.ok,
    error: nasdaq.ok ? undefined : nasdaq.error,
    points: nasdaq.ok ? nasdaq.history.points.length : 0,
  });
  if (nasdaq.ok) return { ok: true, history: nasdaq.history, attempts };
  const tried = attempts.map((a) => a.source).join(' and ');
  return {
    ok: false,
    error:
      `Could not fetch the price history for ${ticker.trim().toUpperCase()} from ${tried}. ` +
      attempts.map((a) => `${a.source}: ${a.error ?? 'failed'}`).join(' '),
    attempts,
  };
}

/** Render a fetched series as the context block handed to the model:
 *  a CSV the model can quote in its commentary. The chart itself is
 *  built by buildPriceChartMarkdown, not by the model. */
export function priceHistoryContext(company: string, history: PriceHistory): string {
  const rows = history.points.map((p) => `${p.date},${p.close}`).join('\n');
  return (
    `Real market data fetched just now for ${company} (${history.ticker}) from ${history.source} ` +
    `— use ONLY these numbers in your commentary, never invent prices:\nDate,Close\n${rows}`
  );
}

/** Build the chart + table for a fetched series — the DETERMINISTIC
 *  chart (v0.2.26). The app builds this itself and attaches it to the
 *  turn; the model only writes a short commentary and must NOT emit
 *  its own ```chart block. The chart is a line chart (change over
 *  time); the table lists the same dated closes so the numbers stay
 *  readable and copyable. At most MAX_CHART_POINTS (the chart-spec cap),
 *  sampled across the full range so the window is never shortened. */
/** Downsample a series to at most `max` points spanning the FULL range
 *  (first and last always kept), so a 6-month chart shows 6 months -
 *  slicing the most recent points would silently shorten the window. */
export function samplePricePoints(points: PricePoint[], max = MAX_CHART_POINTS): PricePoint[] {
  if (points.length <= max) return points;
  const sampled: PricePoint[] = [];
  for (let i = 0; i < max; i++) {
    sampled.push(points[Math.round((i * (points.length - 1)) / (max - 1))]);
  }
  return sampled;
}

export function buildPriceChartMarkdown(company: string, history: PriceHistory): string {
  const points = samplePricePoints(history.points);
  const labels = points.map((p) => p.date);
  const data = points.map((p) => p.close);
  const title = `${history.ticker} close price — ${points[0]?.date} to ${points.at(-1)?.date}`;
  const spec = JSON.stringify({
    type: 'line',
    title,
    labels,
    datasets: [{ label: `${history.ticker} close (USD)`, data }],
  });
  const tableRows = points.map((p) => `| ${p.date} | ${p.close.toFixed(2)} |`).join('\n');
  return (
    `\n\n\`\`\`chart\n${spec}\n\`\`\`\n\n` +
    `| Date | Close (USD) |\n| --- | --- |\n${tableRows}\n\n` +
    `_Source: ${history.source} for ${company}, fetched ${new Date(history.fetchedAt).toISOString().slice(0, 10)}; ${history.points.length} trading days${points.length < history.points.length ? `, chart shows ${points.length} sampled points spanning the full range` : ''}._`
  );
}

/** Remove ```chart ... ``` fences the model emitted, so a turn with a
 *  deterministic chart never shows the same chart twice. Only the
 *  chart fences are removed; mermaid fences and code fences stay.
 *  Never throws; returns the input unchanged when nothing matches. */
export function stripChartBlocks(text: string): string {
  return text.replace(/```chart\r?\n[\s\S]*?```/g, '').replace(/\n{3,}/g, '\n\n').trim();
}
