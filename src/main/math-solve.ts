// Deterministic polynomial root solver (background, local, no browser).
// Parses expressions like "x^3+x^2-x-1=0" and finds all roots with the
// Durand-Kerner method, clustering repeated roots with multiplicity.
// All code, comments and docs in this project are English only.

export interface PolynomialRoot { real: number; imag: number; multiplicity: number }
export interface PolynomialSolution {
  expression: string;
  degree: number;
  coefficients: number[]; // highest degree first
  roots: PolynomialRoot[];
  summary: string;
}

const clean = (n: number) => (Math.abs(n) < 1e-7 ? 0 : Math.round(n * 1e10) / 1e10);

/** Parse a polynomial in x (terms like 2x^3, -x, +5, x²) into coefficients. */
export function parsePolynomial(input: string): number[] {
  let expr = input.trim().toLowerCase().replace(/\s+/g, '')
    .replace(/²/g, '^2').replace(/³/g, '^3').replace(/\*\*/g, '^');
  const eq = expr.split('=');
  if (eq.length > 2) throw new Error('Only one equation is supported.');
  if (eq.length === 2) {
    // Move RHS to LHS when it is a plain number or polynomial.
    expr = eq[1] === '0' ? eq[0] : `${eq[0]}-(${eq[1]})`;
    expr = expr.replace(/-\(([^()]*)\)/, (_m, inner: string) =>
      inner.replace(/([+-]?[^+-]+)/g, (t) => (t.startsWith('-') ? '+' + t.slice(1) : t.startsWith('+') ? '-' + t.slice(1) : '-' + t)));
  }
  if (!expr || /[^0-9x^+\-.]/.test(expr)) {
    throw new Error('Only polynomials in x with numeric coefficients are supported, e.g. x^3+x^2-x-1=0.');
  }
  const terms = expr.match(/[+-]?[^+-]+/g) ?? [];
  const byDegree = new Map<number, number>();
  for (const term of terms) {
    const m = term.match(/^([+-]?(?:\d+(?:\.\d+)?)?)(x(?:\^(\d+))?)?$/);
    if (!m || (!m[1] && !m[2])) throw new Error(`Cannot parse term "${term}".`);
    const coefRaw = m[1];
    const coef = coefRaw === '' || coefRaw === '+' ? 1 : coefRaw === '-' ? -1 : Number(coefRaw);
    const degree = m[2] ? Number(m[3] ?? 1) : 0;
    if (degree > 12) throw new Error('Polynomial degree above 12 is not supported.');
    byDegree.set(degree, (byDegree.get(degree) ?? 0) + coef);
  }
  const degree = Math.max(...byDegree.keys());
  if (degree < 1) throw new Error('Not a polynomial equation in x.');
  const coeffs = Array.from({ length: degree + 1 }, (_, i) => byDegree.get(degree - i) ?? 0);
  if (coeffs[0] === 0) throw new Error('Leading coefficient is zero.');
  return coeffs;
}

type Cx = { re: number; im: number };
const sub = (a: Cx, b: Cx): Cx => ({ re: a.re - b.re, im: a.im - b.im });
const mul = (a: Cx, b: Cx): Cx => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
const div = (a: Cx, b: Cx): Cx => {
  const d = b.re * b.re + b.im * b.im;
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
};

export function solvePolynomial(input: string): PolynomialSolution {
  const coefficients = parsePolynomial(input);
  const degree = coefficients.length - 1;
  const a = coefficients.map((c) => c / coefficients[0]);
  // Durand-Kerner simultaneous iteration.
  let roots: Cx[] = Array.from({ length: degree }, (_, i) => {
    const angle = (2 * Math.PI * i) / degree + 0.4;
    return { re: Math.cos(angle), im: Math.sin(angle) };
  });
  const evalAt = (z: Cx): Cx => a.reduce<Cx>((acc, c) => {
    const p = mul(acc, z); return { re: p.re + c, im: p.im };
  }, { re: 0, im: 0 });
  for (let iter = 0; iter < 500; iter++) {
    let maxDelta = 0;
    roots = roots.map((z, i) => {
      let denom: Cx = { re: 1, im: 0 };
      roots.forEach((other, j) => { if (j !== i) denom = mul(denom, sub(z, other)); });
      if (Math.abs(denom.re) + Math.abs(denom.im) < 1e-14) denom = { re: 1e-14, im: 0 };
      const delta = div(evalAt(z), denom);
      maxDelta = Math.max(maxDelta, Math.abs(delta.re), Math.abs(delta.im));
      return sub(z, delta);
    });
    if (maxDelta < 1e-12) break;
  }
  const clustered: PolynomialRoot[] = [];
  for (const z of roots) {
    const real = clean(z.re); const imag = clean(z.im);
    const hit = clustered.find((r) => Math.abs(r.real - real) < 1e-6 && Math.abs(r.imag - imag) < 1e-6);
    if (hit) hit.multiplicity++;
    else clustered.push({ real, imag, multiplicity: 1 });
  }
  clustered.sort((x, y) => x.real - y.real || x.imag - y.imag);
  const fmt = (r: PolynomialRoot) => {
    const base = r.imag === 0 ? String(r.real)
      : `${r.real === 0 ? '' : r.real}${r.imag > 0 && r.real !== 0 ? '+' : ''}${r.imag === 1 ? '' : r.imag === -1 ? '-' : r.imag}i`;
    return r.multiplicity > 1 ? `${base} (multiplicity ${r.multiplicity})` : base;
  };
  return {
    expression: input.trim(),
    degree,
    coefficients,
    roots: clustered,
    summary: `Roots of ${input.trim()}: x = ${clustered.map(fmt).join(', x = ')}.`,
  };
}
