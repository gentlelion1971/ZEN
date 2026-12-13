// Unit tests for the v0.2.34 deterministic math-function plot
// (src/main/math-function.ts): a function-graph request (y=x^x) is
// computed locally by the main process — never a web search for a
// math graph — with a safe expression parser (never eval()), sampling
// over a sensible domain, and a scatter chart + table.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMathChartMarkdown,
  detectMathFunctionRequest,
  evaluateMathExpression,
  mathFunctionContext,
  parseMathExpression,
  parseMathRange,
  requiresPositiveX,
  sampleMathFunction,
  sampledMinimum,
} from '../../dist/main/math-function.js';
import { parseChartSpec } from '../../src/renderer/src/components/chart-spec.ts';

function close(actual, expected, epsilon = 0.001) {
  assert.ok(
    actual !== null && Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

test('math-function: the parser handles powers, functions, polynomials and implicit multiplication', () => {
  close(evaluateMathExpression(parseMathExpression('x^x'), 2), 4);
  close(evaluateMathExpression(parseMathExpression('x^2'), 3), 9);
  close(evaluateMathExpression(parseMathExpression('2^x'), 3), 8);
  close(evaluateMathExpression(parseMathExpression('sin(x)'), 0), 0);
  close(evaluateMathExpression(parseMathExpression('sin(x)+cos(x)'), 0), 1);
  close(evaluateMathExpression(parseMathExpression('x^2+2*x+1'), 2), 9);
  close(evaluateMathExpression(parseMathExpression('2x'), 3), 6);
  close(evaluateMathExpression(parseMathExpression('2sin(x)'), Math.PI / 2), 2);
  close(evaluateMathExpression(parseMathExpression('sqrt(x)'), 16), 4);
  close(evaluateMathExpression(parseMathExpression('exp(x)'), 0), 1);
  close(evaluateMathExpression(parseMathExpression('log(e)'), 0), 1);
  close(evaluateMathExpression(parseMathExpression('abs(-3)'), 0), 3);
  close(evaluateMathExpression(parseMathExpression('(x+1)*(x-1)'), 3), 8);
  close(evaluateMathExpression(parseMathExpression('2^3^2'), 0), 512);
  close(evaluateMathExpression(parseMathExpression('-x^2'), 3), -9);
  close(evaluateMathExpression(parseMathExpression('pi'), 0), Math.PI);
});

test('math-function: undefined points evaluate to null instead of a value', () => {
  assert.equal(evaluateMathExpression(parseMathExpression('x^x'), 0), null);
  assert.equal(evaluateMathExpression(parseMathExpression('log(x)'), -1), null);
  assert.equal(evaluateMathExpression(parseMathExpression('sqrt(x)'), -1), null);
  assert.equal(evaluateMathExpression(parseMathExpression('1/x'), 0), null);
  assert.equal(evaluateMathExpression(parseMathExpression('1/(x-1)'), 1), null);
  assert.equal(evaluateMathExpression(parseMathExpression('x^x'), -1.5), null);
});

test('math-function: the parser rejects anything outside the whitelist — never eval()', () => {
  assert.equal(parseMathExpression(''), null);
  assert.equal(parseMathExpression('foo(x)'), null);
  assert.equal(parseMathExpression('x; rm -rf /'), null);
  assert.equal(parseMathExpression('x^^2'), null);
  assert.equal(parseMathExpression('(x+1'), null);
  assert.equal(parseMathExpression('x%2'), null);
  assert.equal(parseMathExpression('sin x'), null);
  assert.equal(parseMathExpression('x'.repeat(201)), null);
});

test('math-function: x^x and log(x) need positive x; x^2 and sin(x) do not', () => {
  assert.equal(requiresPositiveX(parseMathExpression('x^x')), true);
  assert.equal(requiresPositiveX(parseMathExpression('log(x)')), true);
  assert.equal(requiresPositiveX(parseMathExpression('ln(x)')), true);
  assert.equal(requiresPositiveX(parseMathExpression('x^2')), false);
  assert.equal(requiresPositiveX(parseMathExpression('sin(x)')), false);
  assert.equal(requiresPositiveX(parseMathExpression('sqrt(x)')), false);
  assert.equal(requiresPositiveX(parseMathExpression('2^x')), false);
});

test('math-function: sampling y=x^x — the exact user request — plots (0, 5] with the minimum near 1/e', () => {
  const req = detectMathFunctionRequest('I want you to draw the graph of y=x^x');
  assert.ok(req);
  assert.equal(req.parsed, true);
  assert.equal(req.expression, 'x^x');
  assert.equal(req.label, 'y = x^x');
  assert.deepEqual(req.domain, { min: 0, max: 5 });
  const points = sampleMathFunction(parseMathExpression(req.expression), req.domain);
  assert.ok(points.length >= 20, `expected ~24 points, got ${points.length}`);
  assert.ok(points.every((p) => p.x > 0));
  assert.ok(points.every((p) => Number.isFinite(p.y)));
  // Every sampled point is really x^x (checked against Math.pow).
  for (const p of points) close(p.y, Math.pow(p.x, p.x), 0.001);
  const min = sampledMinimum(points);
  assert.ok(min, 'x^x has an interior minimum');
  close(min.x, 1 / Math.E, 0.25);
  close(min.y, 0.6922, 0.01);
});

test('math-function: sampling y=x^2 uses [-5, 5] and skips nothing', () => {
  const req = detectMathFunctionRequest('draw the graph of y=x^2');
  assert.ok(req);
  assert.deepEqual(req.domain, { min: -5, max: 5 });
  const points = sampleMathFunction(parseMathExpression(req.expression), req.domain);
  assert.equal(points.length, 24);
  close(points[0].y, 25);
  const min = sampledMinimum(points);
  assert.ok(min);
  close(min.y, 0, 0.1);
});

test('math-function: sampling y=1/x skips the undefined point at x=0', () => {
  // 9 points over [-4, 4] lands exactly on x=0 — it is skipped.
  const points = sampleMathFunction(parseMathExpression('1/x'), { min: -4, max: 4 }, 9);
  assert.equal(points.length, 8);
  assert.ok(points.every((p) => p.x !== 0));
  close(points.find((p) => p.x === 1).y, 1);
  close(points.find((p) => p.x === -1).y, -1);
});

test('math-function: a monotone function has no interior minimum to note', () => {
  const points = sampleMathFunction(parseMathExpression('2^x'), { min: -5, max: 5 });
  assert.equal(sampledMinimum(points), null);
});

test('math-function: a user-given range is parsed and honoured', () => {
  assert.deepEqual(parseMathRange('draw the graph of y=x^2 from -5 to 5'), { min: -5, max: 5 });
  assert.deepEqual(parseMathRange('plot y=sin(x) between -3 and 3'), { min: -3, max: 3 });
  assert.equal(parseMathRange('draw the graph of y=x^x'), null);
  const req = detectMathFunctionRequest('draw the graph of y=x^2 from -5 to 5');
  assert.ok(req);
  assert.equal(req.expression, 'x^2');
  assert.deepEqual(req.domain, { min: -5, max: 5 });
});

test('math-function: detection finds y= and f(x)=, and returns parsed:false for an unparseable function', () => {
  const sin = detectMathFunctionRequest('plot y = sin(x)');
  assert.ok(sin);
  assert.equal(sin.parsed, true);
  assert.equal(sin.label, 'y = sin(x)');
  const f = detectMathFunctionRequest('draw the graph of f(x) = x^2 + 1');
  assert.ok(f);
  assert.equal(f.parsed, true);
  assert.equal(f.expression, 'x^2 + 1');
  const bad = detectMathFunctionRequest('draw the graph of y=foo(x)');
  assert.ok(bad);
  assert.equal(bad.parsed, false);
  assert.equal(bad.expression, 'foo(x)');
});

test('math-function: detection returns null when there is no function to plot', () => {
  assert.equal(detectMathFunctionRequest('what is the graph of a function'), null);
  assert.equal(detectMathFunctionRequest('show me the nvidia stock price in a graph'), null);
  assert.equal(detectMathFunctionRequest('draw a cat'), null);
  assert.equal(detectMathFunctionRequest(''), null);
});

test('math-function: the chart markdown is a valid scatter spec plus the same points as a table', () => {
  const points = sampleMathFunction(parseMathExpression('x^x'), { min: 0, max: 5 });
  const md = buildMathChartMarkdown('y = x^x', points);
  assert.match(md, /```chart/);
  const specText = md.match(/```chart\n([\s\S]*?)\n```/)[1];
  const spec = JSON.parse(specText);
  assert.equal(spec.type, 'scatter');
  assert.equal(spec.title, 'Graph of y = x^x');
  assert.equal(spec.datasets[0].label, 'y = x^x');
  assert.equal(spec.datasets[0].data.length, points.length);
  assert.deepEqual(spec.datasets[0].data[0], [points[0].x, points[0].y]);
  // The renderer accepts the spec (same check the price-chart test uses).
  assert.equal(parseChartSpec(specText).ok, true);
  // The same points as a plain table, and the no-web-search note.
  assert.match(md, /\| x \| y \|/);
  assert.ok(md.includes(`| ${points[0].x} | ${points[0].y} |`));
  assert.match(md, /no web search was used/);
});

test('math-function: the model context lists the computed values and the lowest point', () => {
  const points = sampleMathFunction(parseMathExpression('x^x'), { min: 0, max: 5 });
  const ctx = mathFunctionContext('y = x^x', points);
  assert.match(ctx, /Values of y = x\^x computed just now on this computer/);
  assert.ok(ctx.includes(`${points[0].x},${points[0].y}`));
  assert.ok(ctx.includes(`${points[10].x},${points[10].y}`));
  assert.match(ctx, /lowest point in this range is at x=0\.\d+, y=0\.69\d*/);
});
