// Draws one chart from a validated chart spec (see chart-spec.ts)
// with Chart.js, bundled locally — no CDN, fully offline. The chart
// follows the app theme: label/grid colours are read from the CSS
// variables and the chart is rebuilt when the theme flips (see
// chart-config.ts for the configuration).
//
// Robustness: Chart.js construction is wrapped in try/catch — if a
// chart ever fails to draw at runtime, the block falls back to the raw
// spec as a plain code block instead of a blank hole or a crash.
// All code, comments, log messages and docs in this project are English only.

import { useEffect, useRef, useState } from 'react';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  Legend,
  LineController,
  LineElement,
  LinearScale,
  PieController,
  PointElement,
  ScatterController,
  Title,
  Tooltip,
} from 'chart.js';
import type { ChartSpec } from './chart-spec';
import { buildChartConfig } from './chart-config';
import { readThemeColors, useTheme } from './useTheme';

Chart.register(
  BarController,
  LineController,
  PieController,
  ScatterController,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  CategoryScale,
  LinearScale,
  Tooltip,
  Legend,
  Title,
);

export default function ChartBlock({ spec, raw }: { spec: ChartSpec; raw: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const theme = useTheme();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || failed) return;
    let chart: Chart | null = null;
    try {
      chart = new Chart(canvas, buildChartConfig(spec, readThemeColors()));
    } catch {
      setFailed(true);
    }
    return () => {
      chart?.destroy();
      chart = null;
    };
  }, [spec, theme, failed]);

  if (failed) {
    return (
      <pre>
        <code>{raw}</code>
      </pre>
    );
  }
  return (
    <div className="chart-block" role="img" aria-label={spec.title ?? 'Chart'}>
      <canvas ref={canvasRef} />
    </div>
  );
}
