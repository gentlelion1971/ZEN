// Unit tests for the chart-spec parser (src/renderer/src/components/
// chart-spec.ts). The parser is pure (no DOM), so it is imported
// directly — Node 24 strips the types. The parser must accept every
// spec the system prompt tells the model to emit and reject everything
// else, because a rejected spec falls back to a plain code block and
// can never break the chat.
// All code, comments, log messages and docs in this project are English only.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFencedBlock, parseChartSpec } from '../../src/renderer/src/components/chart-spec.ts';
import { buildChartConfig } from '../../src/renderer/src/components/chart-config.ts';

// Fixed colours for the config tests (the real app reads them from CSS).
const COLORS = { text: '#e9e9ec', muted: '#9d9da8', grid: '#3a3b42', surface: '#222329' };

describe('buildChartConfig: axes and legend per chart type', () => {
  it('a pie chart has NO cartesian scales (no numbered grid behind the pie)', () => {
    const parsed = parseChartSpec(
      '{"type":"pie","labels":["A","B"],"datasets":[{"data":[60,40]}]}',
    );
    assert.equal(parsed.ok, true);
    const config = buildChartConfig(parsed.spec, COLORS);
    assert.equal(config.options?.scales, undefined);
    assert.equal(config.options?.plugins?.legend?.display, true);
  });

  it('a bar chart has x/y scales and no legend for a single dataset', () => {
    const parsed = parseChartSpec(
      '{"type":"bar","labels":["A"],"datasets":[{"data":[1]}]}',
    );
    assert.equal(parsed.ok, true);
    const config = buildChartConfig(parsed.spec, COLORS);
    assert.ok(config.options?.scales?.x, 'x scale present');
    assert.ok(config.options?.scales?.y, 'y scale present');
    assert.equal(config.options?.plugins?.legend?.display, false);
  });

  it('a horizontal bar chart uses indexAxis "y"', () => {
    const parsed = parseChartSpec(
      '{"type":"horizontalBar","labels":["A"],"datasets":[{"data":[1]}]}',
    );
    assert.equal(parsed.ok, true);
    const config = buildChartConfig(parsed.spec, COLORS);
    assert.equal(config.options?.indexAxis, 'y');
    assert.ok(config.options?.scales?.x, 'x scale present');
  });

  it('a scatter chart has a linear x scale', () => {
    const parsed = parseChartSpec('{"type":"scatter","datasets":[{"data":[[1,2]]}]}');
    assert.equal(parsed.ok, true);
    const config = buildChartConfig(parsed.spec, COLORS);
    assert.equal(config.options?.scales?.x?.type, 'linear');
  });

  it('a line chart with two datasets shows the legend', () => {
    const parsed = parseChartSpec(
      '{"type":"line","labels":["A"],"datasets":[{"data":[1]},{"data":[2]}]}',
    );
    assert.equal(parsed.ok, true);
    const config = buildChartConfig(parsed.spec, COLORS);
    assert.equal(config.options?.plugins?.legend?.display, true);
  });

  it('the title is shown only when the spec has one', () => {
    const withTitle = buildChartConfig(
      parseChartSpec('{"type":"bar","title":"Sales","labels":["A"],"datasets":[{"data":[1]}]}').spec,
      COLORS,
    );
    assert.equal(withTitle.options?.plugins?.title?.display, true);
    assert.equal(withTitle.options?.plugins?.title?.text, 'Sales');
    const withoutTitle = buildChartConfig(
      parseChartSpec('{"type":"bar","labels":["A"],"datasets":[{"data":[1]}]}').spec,
      COLORS,
    );
    assert.equal(withoutTitle.options?.plugins?.title?.display, false);
  });
});

describe('parseChartSpec: valid specs', () => {
  it('parses a bar chart with title, labels and two datasets', () => {
    const r = parseChartSpec(
      '{"type":"bar","title":"Sales","labels":["Jan","Feb"],"datasets":[{"label":"2025","data":[12,19]},{"label":"2026","data":[9,14]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.type, 'bar');
    assert.equal(r.spec.title, 'Sales');
    assert.deepEqual(r.spec.labels, ['Jan', 'Feb']);
    assert.equal(r.spec.datasets.length, 2);
    assert.deepEqual(r.spec.datasets[0].data, [12, 19]);
  });

  it('parses a line chart without a title (title is optional)', () => {
    const r = parseChartSpec(
      '{"type":"line","labels":["Mon","Tue"],"datasets":[{"data":[3,5]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.title, undefined);
    assert.equal(r.spec.datasets[0].label, undefined);
  });

  it('parses a pie chart with exactly one dataset', () => {
    const r = parseChartSpec(
      '{"type":"pie","title":"Share","labels":["A","B","C"],"datasets":[{"data":[50,30,20]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.type, 'pie');
  });

  it('parses a scatter chart with [x, y] pairs and no labels', () => {
    const r = parseChartSpec(
      '{"type":"scatter","datasets":[{"label":"Points","data":[[1,2],[3,4]]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.type, 'scatter');
    assert.deepEqual(r.spec.datasets[0].data, [
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });

  it('parses a scatter chart with {x, y} objects', () => {
    const r = parseChartSpec('{"type":"scatter","datasets":[{"data":[{"x":0,"y":0}]}]}');
    assert.equal(r.ok, true);
    assert.deepEqual(r.spec.datasets[0].data, [{ x: 0, y: 0 }]);
  });

  it('normalises "horizontalBar" to a horizontal bar chart', () => {
    const r = parseChartSpec(
      '{"type":"horizontalBar","labels":["A"],"datasets":[{"data":[1]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.type, 'bar');
    assert.equal(r.spec.horizontal, true);
  });

  it('accepts "horizontal": true on a bar chart', () => {
    const r = parseChartSpec(
      '{"type":"bar","horizontal":true,"labels":["A"],"datasets":[{"data":[1]}]}',
    );
    assert.equal(r.ok, true);
    assert.equal(r.spec.horizontal, true);
  });

  it('accepts negative and decimal numbers', () => {
    const r = parseChartSpec(
      '{"type":"line","labels":["A","B"],"datasets":[{"data":[-1.5,0.25]}]}',
    );
    assert.equal(r.ok, true);
    assert.deepEqual(r.spec.datasets[0].data, [-1.5, 0.25]);
  });

  it('ignores unknown extra keys instead of rejecting the spec', () => {
    const r = parseChartSpec(
      '{"type":"bar","labels":["A"],"datasets":[{"data":[1]}],"footnote":"ignore me"}',
    );
    assert.equal(r.ok, true);
  });
});

describe('parseChartSpec: invalid specs are rejected, never thrown', () => {
  const bad = [
    ['not JSON at all', 'not valid JSON'],
    ['a JSON array, not an object', '[1, 2, 3]'],
    ['unknown chart type', '{"type":"radar","labels":["A"],"datasets":[{"data":[1]}]}'],
    ['missing datasets', '{"type":"bar","labels":["A"]}'],
    ['empty datasets', '{"type":"bar","labels":["A"],"datasets":[]}'],
    ['bar chart without labels', '{"type":"bar","datasets":[{"data":[1]}]}'],
    ['empty labels', '{"type":"bar","labels":[],"datasets":[{"data":[]}]}'],
    ['dataset length does not match labels', '{"type":"bar","labels":["A","B"],"datasets":[{"data":[1]}]}'],
    ['non-numeric data', '{"type":"bar","labels":["A"],"datasets":[{"data":["one"]}]}'],
    ['infinite data (1e999 parses to Infinity)', '{"type":"bar","labels":["A"],"datasets":[{"data":[1e999]}]}'],
    ['pie chart with two datasets', '{"type":"pie","labels":["A"],"datasets":[{"data":[1]},{"data":[2]}]}'],
    ['scatter point that is not a pair', '{"type":"scatter","datasets":[{"data":[[1]]}]}'],
    ['scatter point with a non-number', '{"type":"scatter","datasets":[{"data":[[1,"x"]]}]}'],
    ['dataset that is not an object', '{"type":"bar","labels":["A"],"datasets":[42]}'],
  ];
  for (const [name, text] of bad) {
    it(`rejects: ${name}`, () => {
      const r = parseChartSpec(text);
      assert.equal(r.ok, false, text);
    });
  }

  it('rejects more than 64 labels', () => {
    const labels = Array.from({ length: 65 }, (_, i) => `L${i}`);
    const r = parseChartSpec(
      JSON.stringify({ type: 'bar', labels, datasets: [{ data: labels.map(() => 1) }] }),
    );
    assert.equal(r.ok, false);
  });

  it('rejects more than 8 datasets', () => {
    const datasets = Array.from({ length: 9 }, () => ({ data: [1] }));
    const r = parseChartSpec(JSON.stringify({ type: 'bar', labels: ['A'], datasets }));
    assert.equal(r.ok, false);
  });

  it('rejects more than 512 data points', () => {
    const data = Array.from({ length: 513 }, () => 1);
    const labels = Array.from({ length: 513 }, (_, i) => `L${i}`);
    const r = parseChartSpec(JSON.stringify({ type: 'bar', labels, datasets: [{ data }] }));
    assert.equal(r.ok, false);
  });
});

describe('classifyFencedBlock', () => {
  it('a valid chart spec becomes a chart', () => {
    assert.equal(
      classifyFencedBlock('chart', '{"type":"bar","labels":["A"],"datasets":[{"data":[1]}]}'),
      'chart',
    );
  });

  it('an invalid chart spec stays a code block', () => {
    assert.equal(classifyFencedBlock('chart', '{"type":"bar"'), 'code');
    assert.equal(classifyFencedBlock('chart', 'hello'), 'code');
  });

  it('a partial chart spec mid-stream stays a code block', () => {
    assert.equal(
      classifyFencedBlock('chart', '{"type":"bar","labels":["A"],"datasets":[{"data":[1'),
      'code',
    );
  });

  it('a mermaid block with text becomes a diagram', () => {
    assert.equal(classifyFencedBlock('mermaid', 'flowchart TD\n  A-->B'), 'mermaid');
  });

  it('an empty mermaid block stays a code block', () => {
    assert.equal(classifyFencedBlock('mermaid', '   \n'), 'code');
  });

  it('any other language stays a code block', () => {
    assert.equal(classifyFencedBlock('python', 'print(1)'), 'code');
    assert.equal(classifyFencedBlock('', 'plain text'), 'code');
  });
});
