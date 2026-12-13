// Builds the Chart.js configuration for one validated chart spec
// (see chart-spec.ts). Pure: the theme colours are passed in by the
// caller (readThemeColors in useTheme.ts), so the unit tests can call
// it directly and assert on the config: a pie chart must have NO
// cartesian scales, a horizontal bar chart must use indexAxis 'y',
// a scatter chart needs linear scales.
// All code, comments, log messages and docs in this project are English only.

import type { ChartConfiguration, ChartOptions } from 'chart.js';
import type { ChartSpec } from './chart-spec';
import type { ThemeColors } from './useTheme';

// One palette for both themes: saturated enough to read on dark, calm
// enough on light. Datasets cycle through it in order.
const PALETTE = ['#4f8ef7', '#f59e0b', '#22c55e', '#ef4444', '#a855f7', '#14b8a6', '#f97316', '#64748b'];

function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function buildChartConfig(spec: ChartSpec, colors: ThemeColors): ChartConfiguration {
  const { text, muted, grid, surface } = colors;
  const showLegend = spec.type === 'pie' || spec.datasets.length > 1;

  const options: ChartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    plugins: {
      legend: {
        display: showLegend,
        labels: { color: text, boxWidth: 12, padding: 12 },
      },
      title: {
        display: spec.title !== undefined,
        text: spec.title ?? '',
        color: text,
        font: { size: 14, weight: 'bold' },
        padding: { bottom: 8 },
      },
      tooltip: { enabled: true },
    },
  };

  const config: ChartConfiguration = {
    type: spec.type,
    data: { datasets: [] },
    options,
  };

  if (spec.type === 'scatter') {
    config.data.datasets = spec.datasets.map((dataset, i) => ({
      label: dataset.label ?? `Series ${i + 1}`,
      data: dataset.data,
      backgroundColor: PALETTE[i % PALETTE.length],
      borderColor: PALETTE[i % PALETTE.length],
      pointRadius: 4,
    }));
    options.scales = {
      x: { type: 'linear', ticks: { color: muted }, grid: { color: grid } },
      y: { ticks: { color: muted }, grid: { color: grid } },
    };
    return config;
  }

  config.data.labels = spec.labels;
  config.data.datasets = spec.datasets.map((dataset, i) => {
    const color = PALETTE[i % PALETTE.length];
    if (spec.type === 'pie') {
      return {
        label: dataset.label ?? 'Value',
        data: dataset.data,
        backgroundColor: spec.labels.map((_, j) => PALETTE[j % PALETTE.length]),
        borderColor: surface,
        borderWidth: 2,
      };
    }
    if (spec.type === 'line') {
      return {
        label: dataset.label ?? `Series ${i + 1}`,
        data: dataset.data,
        borderColor: color,
        backgroundColor: withAlpha(color, 0.15),
        fill: false,
        tension: 0.3,
        pointRadius: 3,
        pointBackgroundColor: color,
      };
    }
    return {
      label: dataset.label ?? `Series ${i + 1}`,
      data: dataset.data,
      backgroundColor: withAlpha(color, 0.85),
      borderColor: color,
      borderWidth: 1,
    };
  });
  if (spec.type === 'bar' && spec.horizontal) {
    options.indexAxis = 'y';
  }
  // A pie chart has no axes at all — giving it cartesian scales draws
  // a numbered x/y grid behind the pie (seen in the v0.2.22 preview).
  if (spec.type !== 'pie') {
    options.scales = {
      x: { ticks: { color: muted }, grid: { color: grid } },
      y: { ticks: { color: muted }, grid: { color: grid } },
    };
  }
  return config;
}
