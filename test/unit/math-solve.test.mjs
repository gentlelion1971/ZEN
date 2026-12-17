// Math questions must never route to computer or die in the gate
// (owner 2026-12-17: "what is root of x^3+x^2-x-1=0?" Failed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePolynomial, parsePolynomial } from '../../dist/main/math-solve.js';

test('cubic with double root: x^3+x^2-x-1 = (x-1)(x+1)^2', () => {
  const r = solvePolynomial('x^3+x^2-x-1=0');
  assert.equal(r.degree, 3);
  assert.deepEqual(r.roots, [
    { real: -1, imag: 0, multiplicity: 2 },
    { real: 1, imag: 0, multiplicity: 1 },
  ]);
  assert.match(r.summary, /multiplicity 2/);
});

test('quadratic, complex roots and coefficient parsing', () => {
  assert.deepEqual(solvePolynomial('x^2-5x+6=0').roots.map((r) => r.real), [2, 3]);
  const c = solvePolynomial('x^2+1=0');
  assert.deepEqual(c.roots.map((r) => r.imag).sort(), [-1, 1]);
  assert.deepEqual(parsePolynomial('2x^2 - 4 = 0'), [2, 0, -4]);
  assert.throws(() => solvePolynomial('sin(x)=0'), /Only polynomials/);
});
