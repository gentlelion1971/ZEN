// Deterministic math for the math specialist: safe expression
// evaluation (no eval), polynomial equation solving with residual
// verification, and chart-ready function sampling. The LLM owns
// understanding and explanation; this host code owns arithmetic truth
// so answers are verified, not guessed. English only.

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'fn'; name: string; a: Node };

const FUNCS: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan,
  asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  exp: Math.exp, ln: Math.log, log: Math.log10, log2: Math.log2,
  sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, ceil: Math.ceil,
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };

export function parseExpression(src: string): Node {
  const s = src.replace(/\s+/g, '').replace(/−/g, '-').replace(/×/g, '*').replace(/÷/g, '/');
  if (!s || s.length > 500) throw new Error('Expression empty or too long');
  let i = 0;
  const peek = () => s[i];
  function parseAdd(): Node {
    let a = parseMul();
    while (peek() === '+' || peek() === '-') { const op = s[i++]; a = { k: 'bin', op, a, b: parseMul() }; }
    return a;
  }
  function parseMul(): Node {
    let a = parsePow();
    for (;;) {
      if (peek() === '*' || peek() === '/') { const op = s[i++]; a = { k: 'bin', op, a, b: parsePow() }; }
      else if (peek() === '(' || /[A-Za-z]/.test(peek() ?? '')) a = { k: 'bin', op: '*', a, b: parsePow() }; // implicit multiplication: 2x, 2(x+1)
      else return a;
    }
  }
  function parsePow(): Node {
    const a = parseUnary();
    if (peek() === '^') { i++; return { k: 'bin', op: '^', a, b: parsePow() }; }
    return a;
  }
  function parseUnary(): Node {
    if (peek() === '-') { i++; return { k: 'neg', a: parseUnary() }; }
    if (peek() === '+') { i++; return parseUnary(); }
    return parseAtom();
  }
  function parseAtom(): Node {
    const c = peek();
    if (c === '(') { i++; const a = parseAdd(); if (s[i++] !== ')') throw new Error('Missing closing parenthesis'); return a; }
    if (/[0-9.]/.test(c ?? '')) {
      const m = /^[0-9]*\.?[0-9]+(?:[eE][+-]?[0-9]+)?/.exec(s.slice(i));
      if (!m) throw new Error(`Bad number at ${i}`);
      i += m[0].length; return { k: 'num', v: Number(m[0]) };
    }
    if (/[A-Za-z]/.test(c ?? '')) {
      const m = /^[A-Za-z][A-Za-z0-9]*/.exec(s.slice(i))!;
      i += m[0].length;
      if (peek() === '(' && FUNCS[m[0]]) { i++; const a = parseAdd(); if (s[i++] !== ')') throw new Error('Missing closing parenthesis'); return { k: 'fn', name: m[0], a }; }
      if (m[0] in CONSTS) return { k: 'num', v: CONSTS[m[0]] };
      return { k: 'var', name: m[0] };
    }
    throw new Error(`Unexpected character "${c ?? 'end'}" at ${i}`);
  }
  const node = parseAdd();
  if (i !== s.length) throw new Error(`Unexpected trailing input at ${i}`);
  return node;
}

export function evaluateNode(node: Node, vars: Record<string, number> = {}): number {
  switch (node.k) {
    case 'num': return node.v;
    case 'var': {
      const v = vars[node.name];
      if (v === undefined) throw new Error(`Unknown variable "${node.name}"`);
      return v;
    }
    case 'neg': return -evaluateNode(node.a, vars);
    case 'fn': return FUNCS[node.name](evaluateNode(node.a, vars));
    case 'bin': {
      const a = evaluateNode(node.a, vars), b = evaluateNode(node.b, vars);
      return node.op === '+' ? a + b : node.op === '-' ? a - b
        : node.op === '*' ? a * b : node.op === '/' ? a / b : Math.pow(a, b);
    }
  }
}

export function evaluateExpression(src: string, vars: Record<string, number> = {}): number {
  const v = evaluateNode(parseExpression(src), vars);
  if (!Number.isFinite(v)) throw new Error('Result is not finite');
  return v;
}

/** Polynomial coefficients (highest degree first) in variable x, or null. */
function toPolynomial(node: Node): number[] | null {
  switch (node.k) {
    case 'num': return [node.v];
    case 'var': return node.name === 'x' ? [1, 0] : null;
    case 'neg': { const p = toPolynomial(node.a); return p && p.map((c) => -c); }
    case 'fn': return null;
    case 'bin': {
      const a = toPolynomial(node.a), b = toPolynomial(node.b);
      if (!a || !b) return null;
      if (node.op === '+' || node.op === '-') {
        const n = Math.max(a.length, b.length), out = new Array(n).fill(0);
        a.forEach((c, j) => (out[n - a.length + j] += c));
        b.forEach((c, j) => (out[n - b.length + j] += node.op === '+' ? c : -c));
        return trim(out);
      }
      if (node.op === '*') {
        const out = new Array(a.length + b.length - 1).fill(0);
        a.forEach((ca, ja) => b.forEach((cb, jb) => (out[ja + jb] += ca * cb)));
        return trim(out);
      }
      if (node.op === '/' && b.length === 1) return a.map((c) => c / b[0]);
      if (node.op === '^' && b.length === 1 && Number.isInteger(b[0]) && b[0] >= 0 && b[0] <= 12) {
        let out = [1];
        for (let j = 0; j < b[0]; j++) out = mulPoly(out, a);
        return out;
      }
      return null;
    }
  }
}
const mulPoly = (a: number[], b: number[]) => {
  const out = new Array(a.length + b.length - 1).fill(0);
  a.forEach((ca, ja) => b.forEach((cb, jb) => (out[ja + jb] += ca * cb)));
  return trim(out);
};
const trim = (p: number[]) => { let j = 0; while (j < p.length - 1 && Math.abs(p[j]) < 1e-12) j++; return p.slice(j); };
const polyAt = (p: number[], x: number) => p.reduce((acc, c) => acc * x + c, 0);
const fmt = (v: number) => Math.abs(v - Math.round(v)) < 1e-9 ? String(Math.round(v)) : String(Number(v.toPrecision(10)));

export interface SolvedEquation {
  equation: string;
  method: string;
  roots: { value: string; numeric: number; multiplicity: number; residual: number }[];
  chart: { type: 'line'; title: string; labels: string[]; datasets: { label: string; data: (number | null)[] }[] };
  verified: boolean;
}

/** Solve a polynomial equation in x (or expression = 0) deterministically. */
export function solveEquation(src: string): SolvedEquation {
  const [lhs, rhs = '0'] = src.split('=');
  if (src.split('=').length > 2) throw new Error('Only one = sign is supported');
  const poly = toPolynomial(parseExpression(`(${lhs})-(${rhs})`));
  if (!poly || poly.length < 2) throw new Error('Not a polynomial equation in x I can solve deterministically; try math_evaluate or numeric sampling');
  const degree = poly.length - 1;
  if (degree > 8) throw new Error('Degree above 8 is not supported deterministically');
  let work = [...poly];
  const found = new Map<string, { numeric: number; multiplicity: number }>();
  const addRoot = (r: number) => {
    const key = fmt(r);
    const cur = found.get(key);
    if (cur) cur.multiplicity++; else found.set(key, { numeric: r, multiplicity: 1 });
  };
  // Rational-root deflation (exact for textbook polynomials).
  const divisors = (n: number) => {
    const out: number[] = [];
    for (let d = 1; d <= Math.abs(n); d++) if (n % d === 0) out.push(d);
    return out;
  };
  while (work.length > 3) {
    const lead = work[0], constant = work[work.length - 1];
    if (!Number.isInteger(lead) || !Number.isInteger(constant) || constant === 0) break;
    let root: number | undefined;
    outer: for (const p of divisors(constant)) for (const q of divisors(lead)) {
      for (const cand of [p / q, -p / q]) if (Math.abs(polyAt(work, cand)) < 1e-9) { root = cand; break outer; }
    }
    if (root === undefined) break;
    addRoot(root);
    const next: number[] = [];
    let carry = 0;
    for (let j = 0; j < work.length - 1; j++) { carry = work[j] + carry * root; next.push(carry); }
    work = trim(next);
  }
  if (work.length === 3) {
    const [a, b, c] = work, disc = b * b - 4 * a * c;
    if (disc >= 0) {
      addRoot((-b + Math.sqrt(disc)) / (2 * a));
      if (disc > 1e-12) addRoot((-b - Math.sqrt(disc)) / (2 * a));
      else found.get(fmt((-b) / (2 * a)))!.multiplicity = 2;
    }
  } else if (work.length === 2) {
    addRoot(-work[1] / work[0]);
  } else if (work.length > 3) {
    // Numeric real-root scan + bisection for the remaining factor.
    let prevX = -50, prevY = polyAt(work, prevX);
    for (let x = -49.9; x <= 50; x += 0.1) {
      const y = polyAt(work, x);
      if (prevY === 0) addRoot(prevX);
      else if (prevY * y < 0) {
        let lo = prevX, hi = x;
        for (let j = 0; j < 80; j++) { const mid = (lo + hi) / 2; (polyAt(work, lo) * polyAt(work, mid) <= 0) ? (hi = mid) : (lo = mid); }
        addRoot((lo + hi) / 2);
      }
      prevX = x; prevY = y;
    }
  }
  const roots = [...found.values()].sort((a, b) => a.numeric - b.numeric).map((r) => ({
    value: fmt(r.numeric), numeric: r.numeric, multiplicity: r.multiplicity,
    residual: polyAt(poly, r.numeric),
  }));
  const span = Math.max(3, ...roots.map((r) => Math.abs(r.numeric) + 2));
  const labels: string[] = [], data: (number | null)[] = [];
  for (let j = 0; j <= 40; j++) {
    const x = -span + (2 * span * j) / 40;
    labels.push(fmt(Number(x.toFixed(2))));
    const y = polyAt(poly, x);
    data.push(Math.abs(y) > 1e6 ? null : Number(y.toPrecision(8)));
  }
  return {
    equation: src,
    method: degree <= 2 ? 'quadratic/linear formula' : 'rational-root factorization, then quadratic formula / numeric bisection',
    roots,
    chart: { type: 'line', title: `y = ${lhs.trim()} - (${rhs.trim()})`, labels, datasets: [{ label: 'y', data }] },
    verified: roots.every((r) => Math.abs(r.residual) < 1e-6),
  };
}

/** Sample y=f(x) into a chart-ready series. */
export function plotData(src: string, from = -10, to = 10, points = 41) {
  const node = parseExpression(src);
  const n = Math.min(201, Math.max(5, Math.floor(points)));
  const labels: string[] = [], data: (number | null)[] = [], table: { x: number; y: number | null }[] = [];
  for (let j = 0; j < n; j++) {
    const x = from + ((to - from) * j) / (n - 1);
    let y: number | null = null;
    try { const v = evaluateNode(node, { x }); y = Number.isFinite(v) ? Number(v.toPrecision(10)) : null; } catch { y = null; }
    labels.push(fmt(Number(x.toFixed(4)))); data.push(y); table.push({ x: Number(x.toFixed(6)), y });
  }
  return { expression: src, table,
    chart: { type: 'line' as const, title: `y = ${src}`, labels, datasets: [{ label: 'y', data }] } };
}
