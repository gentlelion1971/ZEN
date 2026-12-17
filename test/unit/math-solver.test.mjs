// Deterministic math solver: evaluation, polynomial roots with
// multiplicity + residual verification, plot sampling. English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateExpression, solveEquation, plotData } from '../../dist/main/math-solver.js';
import { mathTools } from '../../dist/main/tools/math.js';

test('evaluate: arithmetic, functions, implicit multiplication, vars', () => {
  assert.equal(evaluateExpression('2+3*4'), 14);
  assert.equal(evaluateExpression('2(3+4)'), 14);
  assert.ok(Math.abs(evaluateExpression('sqrt(2)^2') - 2) < 1e-12);
  assert.equal(evaluateExpression('x^2+1', { x: 3 }), 10);
  assert.throws(() => evaluateExpression('x+1'), /Unknown variable/);
  assert.throws(() => evaluateExpression('2+;process.exit()'), /Unexpected/);
});

test('solve: owner cubic x^3+x^2-x-1=0 roots 1 and -1 double, verified', () => {
  const s = solveEquation('x^3+x^2-x-1=0');
  assert.deepEqual(s.roots.map((r) => [r.value, r.multiplicity]), [['-1', 2], ['1', 1]]);
  assert.equal(s.verified, true);
  assert.ok(s.roots.every((r) => Math.abs(r.residual) < 1e-9));
  assert.equal(s.chart.type, 'line');
  assert.equal(s.chart.labels.length, s.chart.datasets[0].data.length);
});

test('solve: quadratic, factored form, non-polynomial rejected honestly', () => {
  assert.deepEqual(solveEquation('x^2-5x+6=0').roots.map((r) => r.value), ['2', '3']);
  assert.deepEqual(solveEquation('(x-1)(x+1)^2=0').roots.map((r) => [r.value, r.multiplicity]),
    [['-1', 2], ['1', 1]]);
  assert.throws(() => solveEquation('sin(x)=0'), /Not a polynomial/);
});

test('plot data and math tools are background, no confirmation', async () => {
  const p = plotData('x^2', -2, 2, 5);
  assert.deepEqual(p.table.map((t) => t.y), [4, 1, 0, 1, 4]);
  assert.deepEqual(mathTools.map((t) => t.name), ['math_solve', 'math_evaluate', 'math_plot_data']);
  assert.ok(mathTools.every((t) => t.requiresConfirmation === false));
  const r = await mathTools[0].handler({ equation: 'x^3+x^2-x-1=0' }, {});
  assert.equal(r.ok, true);
  assert.equal(r.data.verified, true);
});
