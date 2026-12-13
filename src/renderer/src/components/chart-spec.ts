// Chart + diagram spec parsing for assistant messages (v0.2.22).
//
// The model draws a chart by emitting a fenced block with language
// `chart` whose body is one JSON object:
//
//   ```chart
//   {"type":"bar","title":"Sales by month","labels":["Jan","Feb"],
//    "datasets":[{"label":"2026","data":[12,19]}]}
//   ```
//
// Types: bar (comparisons), line (change over time), pie (shares of a
// whole, exactly one dataset), scatter (x/y points as [x, y] pairs).
// `horizontalBar` is accepted as an alias for a bar chart with
// `"horizontal": true`. Diagrams use a fenced block with language
// `mermaid` and plain Mermaid syntax — that text is passed through to
// the Mermaid renderer, not parsed here.
//
// This module is pure (no DOM, no imports) so the unit tests can drive
// it directly. It NEVER throws: anything unparseable is `{ ok: false }`
// and the renderer falls back to a plain code block.
// All code, comments, log messages and docs in this project are English only.

export type ChartType = 'bar' | 'line' | 'pie' | 'scatter';

export interface ChartDataset {
  label?: string;
  data: number[];
}

export interface ScatterDataset {
  label?: string;
  data: Array<{ x: number; y: number }>;
}

export type ChartSpec =
  | {
      type: 'bar' | 'line' | 'pie';
      title?: string;
      labels: string[];
      horizontal?: boolean;
      datasets: ChartDataset[];
    }
  | { type: 'scatter'; title?: string; datasets: ScatterDataset[] };

export type ParseChartResult = { ok: true; spec: ChartSpec } | { ok: false; error: string };

/** What a fenced code block should render as. */
export type FencedBlockKind = 'chart' | 'mermaid' | 'code';

const MAX_LABELS = 64;
const MAX_DATASETS = 8;
const MAX_POINTS = 512;
const MAX_TITLE_CHARS = 200;
const MAX_LABEL_CHARS = 80;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function cleanTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, MAX_TITLE_CHARS);
}

function cleanLabel(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, MAX_LABEL_CHARS);
}

/** Parse and validate one chart-spec JSON object. Never throws. */
export function parseChartSpec(text: string): ParseChartResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  if (!isPlainObject(raw)) return { ok: false, error: 'spec must be a JSON object' };

  let type = raw.type;
  let horizontal = raw.horizontal === true;
  if (type === 'horizontalBar') {
    type = 'bar';
    horizontal = true;
  }
  if (type !== 'bar' && type !== 'line' && type !== 'pie' && type !== 'scatter') {
    return { ok: false, error: 'unknown chart type' };
  }

  const title = cleanTitle(raw.title);

  if (!Array.isArray(raw.datasets) || raw.datasets.length === 0) {
    return { ok: false, error: 'datasets must be a non-empty array' };
  }
  if (raw.datasets.length > MAX_DATASETS) {
    return { ok: false, error: 'too many datasets' };
  }

  if (type === 'scatter') {
    const datasets: ScatterDataset[] = [];
    let totalPoints = 0;
    for (const entry of raw.datasets) {
      if (!isPlainObject(entry)) return { ok: false, error: 'dataset must be an object' };
      if (!Array.isArray(entry.data) || entry.data.length === 0) {
        return { ok: false, error: 'dataset data must be a non-empty array' };
      }
      const points: Array<{ x: number; y: number }> = [];
      for (const point of entry.data) {
        if (Array.isArray(point) && point.length === 2 && isFiniteNumber(point[0]) && isFiniteNumber(point[1])) {
          points.push({ x: point[0], y: point[1] });
        } else if (
          isPlainObject(point) &&
          isFiniteNumber(point.x) &&
          isFiniteNumber(point.y)
        ) {
          points.push({ x: point.x, y: point.y });
        } else {
          return { ok: false, error: 'scatter points must be [x, y] pairs' };
        }
      }
      totalPoints += points.length;
      if (totalPoints > MAX_POINTS) return { ok: false, error: 'too many data points' };
      datasets.push({ label: cleanLabel(entry.label), data: points });
    }
    const spec: ChartSpec = { type: 'scatter', datasets };
    if (title !== undefined) spec.title = title;
    return { ok: true, spec };
  }

  // Bar / line / pie: labels are required and every dataset must match.
  if (!Array.isArray(raw.labels) || raw.labels.length === 0) {
    return { ok: false, error: 'labels must be a non-empty array' };
  }
  if (raw.labels.length > MAX_LABELS) return { ok: false, error: 'too many labels' };
  const labels: string[] = [];
  for (const label of raw.labels) {
    const cleaned = cleanLabel(label);
    if (cleaned === undefined) return { ok: false, error: 'labels must be non-empty strings' };
    labels.push(cleaned);
  }

  if (type === 'pie' && raw.datasets.length !== 1) {
    return { ok: false, error: 'a pie chart takes exactly one dataset' };
  }

  const datasets: ChartDataset[] = [];
  let totalPoints = 0;
  for (const entry of raw.datasets) {
    if (!isPlainObject(entry)) return { ok: false, error: 'dataset must be an object' };
    if (!Array.isArray(entry.data)) return { ok: false, error: 'dataset data must be an array' };
    if (entry.data.length !== labels.length) {
      return { ok: false, error: 'dataset length must match labels' };
    }
    for (const value of entry.data) {
      if (!isFiniteNumber(value)) return { ok: false, error: 'data must be finite numbers' };
    }
    totalPoints += entry.data.length;
    if (totalPoints > MAX_POINTS) return { ok: false, error: 'too many data points' };
    datasets.push({ label: cleanLabel(entry.label), data: entry.data as number[] });
  }

  const spec: ChartSpec = { type, labels, datasets };
  if (title !== undefined) spec.title = title;
  if (horizontal) spec.horizontal = true;
  return { ok: true, spec };
}

/**
 * Decide what a fenced code block renders as. A `chart` block only
 * becomes a chart when its spec parses — anything else (bad JSON, wrong
 * shape, unclosed fence mid-stream) stays a plain code block, so a bad
 * spec can never break the chat. A `mermaid` block renders as a diagram
 * when it has any text; the Mermaid renderer itself falls back to a code
 * block if the diagram fails to draw.
 */
export function classifyFencedBlock(language: string, text: string): FencedBlockKind {
  if (language === 'chart') {
    return parseChartSpec(text).ok ? 'chart' : 'code';
  }
  if (language === 'mermaid') {
    return text.trim().length > 0 ? 'mermaid' : 'code';
  }
  return 'code';
}
