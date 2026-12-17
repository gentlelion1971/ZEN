// Deterministic math tools for the math specialist. Background
// computation only: no browser, no confirmation (low-risk read-only).
// English only.
import { evaluateExpression, plotData, solveEquation } from '../math-solver.js';
import type { ToolDefinition } from './types.js';

const wrap = (fn: () => unknown) => {
  try { return { ok: true, data: fn() }; }
  catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
};

export const mathTools: ToolDefinition[] = [
  {
    name: 'math_solve',
    description:
      'Solve a polynomial equation in x deterministically (e.g. "x^3+x^2-x-1=0"): exact/numeric roots with multiplicity, residual verification, and a chart block of the function. Use for roots/zeros/factoring questions; never guess roots.',
    parameters: { type: 'object', required: ['equation'],
      properties: { equation: { type: 'string', description: 'Equation in x, e.g. x^2-5x+6=0' } } },
    requiresConfirmation: false,
    handler: async (args) => wrap(() => solveEquation(String(args.equation ?? args.expression ?? ''))),
  },
  {
    name: 'math_evaluate',
    description:
      'Evaluate an arithmetic/algebraic expression deterministically (+ - * / ^, parentheses, sin/cos/tan/exp/ln/log/sqrt/abs, pi/e, variables via vars). Use instead of mental arithmetic for any non-trivial calculation.',
    parameters: { type: 'object', required: ['expression'],
      properties: {
        expression: { type: 'string', description: 'e.g. sqrt(2)*3^4 + ln(e)' },
        vars: { type: 'object', description: 'Variable values, e.g. {"x": 2}' },
      } },
    requiresConfirmation: false,
    handler: async (args) => wrap(() => {
      const vars = (args.vars && typeof args.vars === 'object')
        ? Object.fromEntries(Object.entries(args.vars as Record<string, unknown>).map(([k, v]) => [k, Number(v)]))
        : {};
      return { expression: String(args.expression ?? ''), result: evaluateExpression(String(args.expression ?? ''), vars) };
    }),
  },
  {
    name: 'math_plot_data',
    description:
      'Sample y=f(x) over a range and return a table plus a chart block for the answer. Use to draw function graphs from computed data, never invented points.',
    parameters: { type: 'object', required: ['expression'],
      properties: {
        expression: { type: 'string', description: 'Function of x, e.g. x^3+x^2-x-1' },
        from: { type: 'number' }, to: { type: 'number' }, points: { type: 'number' },
      } },
    requiresConfirmation: false,
    handler: async (args) => wrap(() => plotData(
      String(args.expression ?? ''),
      Number(args.from ?? -10), Number(args.to ?? 10), Number(args.points ?? 41))),
  },
];
