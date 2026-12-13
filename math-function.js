// Deterministic math-function plots (v0.2.34): the main process
// computes the points for a function graph itself — never a web
// search for a math graph.
//
// Why: the user asked "draw the graph of y=x^x" and the app answered
// with raw "Tool error: Web search for ..." text twice and NO chart.
// The turn WAS classified as a chart request, but the system prompt
// told the model to call web_search FIRST when the data was not in
// the conversation — for a math function the data is computable
// locally, so the search was wrong from the start, DuckDuckGo blocked
// both searches, and the model gave up on the chart. The fix follows
// the price-history pattern (deterministic main-process guarantee
// underneath the model's decisions, never a replacement for its tool
// use): detect y=f(x), parse and evaluate it SAFELY (a small
// expression parser — never eval() on user text), sample ~24 points
// over a sensible domain, and emit the ```chart block PLUS the same
// points as a plain table. Zero network, zero web_search calls. When
// the function cannot be parsed, the model is told to compute the
// points itself — never to search for a math graph.
// All code, comments, log messages and docs in this project are English only.
const MATH_FUNCTIONS = {
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    sinh: Math.sinh,
    cosh: Math.cosh,
    tanh: Math.tanh,
    exp: Math.exp,
    log: Math.log,
    ln: Math.log,
    sqrt: Math.sqrt,
    abs: Math.abs,
};
const MAX_EXPRESSION_LENGTH = 200;
const MAX_AST_NODES = 200;
function tokenize(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
        const ch = expr[i];
        if (ch === ' ' || ch === '\t') {
            i += 1;
            continue;
        }
        if ((ch >= '0' && ch <= '9') || ch === '.') {
            let j = i;
            while (j < expr.length && ((expr[j] >= '0' && expr[j] <= '9') || expr[j] === '.'))
                j += 1;
            // Scientific notation: 1e-3.
            if (j < expr.length && (expr[j] === 'e' || expr[j] === 'E')) {
                let k = j + 1;
                if (expr[k] === '+' || expr[k] === '-')
                    k += 1;
                if (k < expr.length && expr[k] >= '0' && expr[k] <= '9') {
                    j = k;
                    while (j < expr.length && expr[j] >= '0' && expr[j] <= '9')
                        j += 1;
                }
            }
            const value = Number(expr.slice(i, j));
            if (!Number.isFinite(value))
                return null;
            tokens.push({ type: 'num', value });
            i = j;
            continue;
        }
        if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
            let j = i;
            while (j < expr.length && ((expr[j] >= 'a' && expr[j] <= 'z') || (expr[j] >= 'A' && expr[j] <= 'Z')))
                j += 1;
            tokens.push({ type: 'id', name: expr.slice(i, j).toLowerCase() });
            i = j;
            continue;
        }
        if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^') {
            tokens.push({ type: 'op', op: ch });
            i += 1;
            continue;
        }
        if (ch === '(') {
            tokens.push({ type: 'lparen' });
            i += 1;
            continue;
        }
        if (ch === ')') {
            tokens.push({ type: 'rparen' });
            i += 1;
            continue;
        }
        // Anything else (%, !, =, letters outside the whitelist, …) is not
        // part of a math expression the plotter understands.
        return null;
    }
    return tokens;
}
class Parser {
    tokens;
    pos = 0;
    nodes = 0;
    constructor(tokens) {
        this.tokens = tokens;
    }
    parse() {
        const node = this.parseAddSub();
        if (!node || this.pos !== this.tokens.length)
            return null;
        return node;
    }
    count() {
        this.nodes += 1;
        return this.nodes <= MAX_AST_NODES;
    }
    parseAddSub() {
        let left = this.parseMulDiv();
        if (!left)
            return null;
        while (this.pos < this.tokens.length) {
            const t = this.tokens[this.pos];
            if (t.type !== 'op' || (t.op !== '+' && t.op !== '-'))
                break;
            this.pos += 1;
            const right = this.parseMulDiv();
            if (!right || !this.count())
                return null;
            left = t.op === '+' ? { kind: 'add', left, right } : { kind: 'sub', left, right };
        }
        return left;
    }
    parseMulDiv() {
        let left = this.parseUnary();
        if (!left)
            return null;
        while (this.pos < this.tokens.length) {
            const t = this.tokens[this.pos];
            if (t.type === 'op' && (t.op === '*' || t.op === '/')) {
                this.pos += 1;
                const right = this.parseUnary();
                if (!right || !this.count())
                    return null;
                left = t.op === '*' ? { kind: 'mul', left, right } : { kind: 'div', left, right };
                continue;
            }
            // Implicit multiplication: 2x, 2sin(x), x(x+1), (x+1)(x-1).
            // A number, identifier or '(' right after a factor multiplies.
            if (t.type === 'num' || t.type === 'id' || t.type === 'lparen') {
                const right = this.parseUnary();
                if (!right || !this.count())
                    return null;
                left = { kind: 'mul', left, right };
                continue;
            }
            break;
        }
        return left;
    }
    // Power is right-associative: 2^3^2 = 2^(3^2). The exponent is a
    // unary, so 2^-3 works — and the base is a primary, NOT a unary, so
    // -x^2 means -(x^2), not (-x)^2.
    parsePower() {
        const base = this.parsePrimary();
        if (!base)
            return null;
        const t = this.tokens[this.pos];
        if (t && t.type === 'op' && t.op === '^') {
            this.pos += 1;
            const exp = this.parseUnary();
            if (!exp || !this.count())
                return null;
            return { kind: 'pow', base, exp };
        }
        return base;
    }
    parseUnary() {
        const t = this.tokens[this.pos];
        if (t && t.type === 'op' && (t.op === '-' || t.op === '+')) {
            this.pos += 1;
            const arg = this.parseUnary();
            if (!arg || !this.count())
                return null;
            return t.op === '-' ? { kind: 'neg', arg } : arg;
        }
        return this.parsePower();
    }
    parsePrimary() {
        const t = this.tokens[this.pos];
        if (!t)
            return null;
        if (t.type === 'num') {
            this.pos += 1;
            if (!this.count())
                return null;
            return { kind: 'number', value: t.value };
        }
        if (t.type === 'lparen') {
            this.pos += 1;
            const inner = this.parseAddSub();
            if (!inner)
                return null;
            const close = this.tokens[this.pos];
            if (!close || close.type !== 'rparen')
                return null;
            this.pos += 1;
            return inner;
        }
        if (t.type === 'id') {
            if (t.name === 'x') {
                this.pos += 1;
                if (!this.count())
                    return null;
                return { kind: 'x' };
            }
            if (t.name === 'e' || t.name === 'pi') {
                this.pos += 1;
                if (!this.count())
                    return null;
                return { kind: 'const', name: t.name };
            }
            const fn = MATH_FUNCTIONS[t.name];
            if (fn !== undefined) {
                this.pos += 1;
                const open = this.tokens[this.pos];
                if (!open || open.type !== 'lparen')
                    return null;
                this.pos += 1;
                const arg = this.parseAddSub();
                if (!arg)
                    return null;
                const close = this.tokens[this.pos];
                if (!close || close.type !== 'rparen')
                    return null;
                this.pos += 1;
                if (!this.count())
                    return null;
                return { kind: 'fn', name: t.name, arg };
            }
            return null;
        }
        return null;
    }
}
/** Parse an expression into an AST, or null when it is not a
 *  whitelisted math expression. Never throws. */
export function parseMathExpression(expr) {
    const trimmed = String(expr ?? '').trim();
    if (!trimmed || trimmed.length > MAX_EXPRESSION_LENGTH)
        return null;
    const tokens = tokenize(trimmed);
    if (!tokens || tokens.length === 0)
        return null;
    return new Parser(tokens).parse();
}
/** True when the AST mentions x anywhere. */
function mentionsX(node) {
    switch (node.kind) {
        case 'x':
            return true;
        case 'number':
        case 'const':
            return false;
        case 'neg':
        case 'fn':
            return mentionsX(node.arg);
        case 'add':
        case 'sub':
        case 'mul':
        case 'div':
            return mentionsX(node.left) || mentionsX(node.right);
        case 'pow':
            return mentionsX(node.base) || mentionsX(node.exp);
    }
}
/** True when the function is only defined for positive x in the
 *  continuous sense — log/ln of x, or a power whose base AND exponent
 *  both contain x (x^x). Such a function is plotted over (0, 5]
 *  instead of [-5, 5], where the negative-x points would be isolated
 *  integers or undefined. sqrt(x) needs x >= 0, which the sampler
 *  covers by skipping invalid points (x = 0 gives 0). */
export function requiresPositiveX(node) {
    switch (node.kind) {
        case 'fn':
            if ((node.name === 'log' || node.name === 'ln') && mentionsX(node.arg))
                return true;
            return requiresPositiveX(node.arg);
        case 'pow':
            if (mentionsX(node.base) && mentionsX(node.exp))
                return true;
            return requiresPositiveX(node.base) || requiresPositiveX(node.exp);
        case 'neg':
            return requiresPositiveX(node.arg);
        case 'add':
        case 'sub':
        case 'mul':
        case 'div':
            return requiresPositiveX(node.left) || requiresPositiveX(node.right);
        default:
            return false;
    }
}
/** Evaluate the AST at x. Null when the value is undefined there
 *  (log of a non-positive number, sqrt of a negative, division by
 *  zero, 0^0, overflow) — the sampler skips those points instead of
 *  plotting them. */
export function evaluateMathExpression(node, x) {
    switch (node.kind) {
        case 'number':
            return node.value;
        case 'x':
            return x;
        case 'const':
            return node.name === 'e' ? Math.E : Math.PI;
        case 'neg': {
            const v = evaluateMathExpression(node.arg, x);
            return v === null ? null : -v;
        }
        case 'add': {
            const a = evaluateMathExpression(node.left, x);
            const b = evaluateMathExpression(node.right, x);
            if (a === null || b === null)
                return null;
            const v = a + b;
            return Number.isFinite(v) ? v : null;
        }
        case 'sub': {
            const a = evaluateMathExpression(node.left, x);
            const b = evaluateMathExpression(node.right, x);
            if (a === null || b === null)
                return null;
            const v = a - b;
            return Number.isFinite(v) ? v : null;
        }
        case 'mul': {
            const a = evaluateMathExpression(node.left, x);
            const b = evaluateMathExpression(node.right, x);
            if (a === null || b === null)
                return null;
            const v = a * b;
            return Number.isFinite(v) ? v : null;
        }
        case 'div': {
            const a = evaluateMathExpression(node.left, x);
            const b = evaluateMathExpression(node.right, x);
            if (a === null || b === null || b === 0)
                return null;
            const v = a / b;
            return Number.isFinite(v) ? v : null;
        }
        case 'pow': {
            const base = evaluateMathExpression(node.base, x);
            const exp = evaluateMathExpression(node.exp, x);
            if (base === null || exp === null)
                return null;
            if (base === 0 && exp === 0)
                return null;
            const v = Math.pow(base, exp);
            return Number.isFinite(v) ? v : null;
        }
        case 'fn': {
            const arg = evaluateMathExpression(node.arg, x);
            if (arg === null)
                return null;
            const fn = MATH_FUNCTIONS[node.name];
            if (!fn)
                return null;
            const v = fn(arg);
            return Number.isFinite(v) ? v : null;
        }
    }
}
/** Round for display: 3 decimals for x, 4 for y — no
 *  0.30000000000000004 in the table or the chart spec. */
function roundForDisplay(value, decimals) {
    const factor = 10 ** decimals;
    return Math.round(value * factor) / factor;
}
/** Sample the function over the domain: ~24 evenly spaced points,
 *  skipping points where it is undefined. At most 24 points — the
 *  chart-spec cap for a series. */
export const MATH_SAMPLE_POINTS = 24;
export function sampleMathFunction(node, domain, count = MATH_SAMPLE_POINTS) {
    const points = [];
    if (!(domain.max > domain.min) || count < 2)
        return points;
    const step = (domain.max - domain.min) / (count - 1);
    for (let i = 0; i < count; i += 1) {
        const x = roundForDisplay(domain.min + step * i, 3);
        const y = evaluateMathExpression(node, x);
        if (y === null)
            continue;
        points.push({ x, y: roundForDisplay(y, 4) });
    }
    return points;
}
/** The lowest sampled point (the function's minimum in this range,
 *  when it has an interior one) — for the commentary. For y=x^x the
 *  sampled minimum sits near x=1/e (≈0.368), y≈0.692. Null when the
 *  lowest point is at a domain edge (a monotone function has no
 *  interior minimum to note). */
export function sampledMinimum(points) {
    if (points.length < 3)
        return null;
    let lowest = points[0];
    for (const p of points) {
        if (p.y < lowest.y)
            lowest = p;
    }
    if (lowest === points[0] || lowest === points[points.length - 1])
        return null;
    return lowest;
}
// ---------------------------------------------------------------------------
// Request detection (the orchestrator calls this inside the chart branch).
// ---------------------------------------------------------------------------
/** A user-given range ("from -5 to 5", "x from 0 to 10", "between -3
 *  and 3"), clamped to a sane span. Null when the text names no range. */
export function parseMathRange(text) {
    const lower = String(text ?? '').toLowerCase();
    const match = lower.match(/from\s+(-?\d+(?:\.\d+)?)\s+to\s+(-?\d+(?:\.\d+)?)/) ??
        lower.match(/between\s+(-?\d+(?:\.\d+)?)\s+and\s+(-?\d+(?:\.\d+)?)/);
    if (!match)
        return null;
    let min = Number(match[1]);
    let max = Number(match[2]);
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min)
        return null;
    min = Math.max(-1000, min);
    max = Math.min(1000, max);
    if (max - min > 40)
        max = min + 40;
    if (max <= min)
        return null;
    return { min, max };
}
const DEFAULT_DOMAIN = { min: -5, max: 5 };
const POSITIVE_DOMAIN = { min: 0, max: 5 };
/** Detect a function-graph request ("draw the graph of y=x^x",
 *  "plot y = sin(x)", "f(x) = x^2"): a y= / f(x)= pattern in a chart
 *  turn. Returns null when there is no function to plot. The
 *  expression is returned even when it does not parse (parsed:
 *  false) — the caller then tells the model to compute the points
 *  itself, never to search. */
export function detectMathFunctionRequest(text) {
    const raw = String(text ?? '');
    if (!raw)
        return null;
    const range = parseMathRange(raw);
    // Remove the range phrase before extracting the expression, so
    // "y=x^2 from -5 to 5" does not swallow "from -5 to 5" into it.
    const withoutRange = range
        ? raw.replace(/from\s+-?\d+(?:\.\d+)?\s+to\s+-?\d+(?:\.\d+)?/i, '').replace(/between\s+-?\d+(?:\.\d+)?\s+and\s+-?\d+(?:\.\d+)?/i, '')
        : raw;
    const match = withoutRange.match(/\by\s*=\s*([^\n,;]+)/i) ?? withoutRange.match(/f\s*\(\s*x\s*\)\s*=\s*([^\n,;]+)/i);
    if (!match)
        return null;
    let expression = match[1].trim().replace(/[?!.]+$/, '').trim();
    // A trailing "for x ..." / "where x ..." clause is not part of the
    // function.
    expression = expression.replace(/\s+(for|where)\s+x\b.*$/i, '').trim();
    if (!expression)
        return null;
    const ast = parseMathExpression(expression);
    const domain = range ?? (ast && requiresPositiveX(ast) ? POSITIVE_DOMAIN : DEFAULT_DOMAIN);
    return {
        expression,
        label: `y = ${expression}`,
        domain,
        parsed: ast !== null,
    };
}
// ---------------------------------------------------------------------------
// Chart + table + model context (mirrors price-history.ts).
// ---------------------------------------------------------------------------
/** Build the chart + table for sampled points — the DETERMINISTIC
 *  chart. The app builds this itself and attaches it to the turn;
 *  the model only writes a short commentary and must NOT emit its
 *  own ```chart block. Scatter: x/y points as [x, y] pairs. The
 *  table lists the same points so the numbers stay readable and
 *  copyable. */
export function buildMathChartMarkdown(label, points) {
    const data = points.map((p) => [p.x, p.y]);
    const spec = JSON.stringify({
        type: 'scatter',
        title: `Graph of ${label}`,
        datasets: [{ label, data }],
    });
    const tableRows = points.map((p) => `| ${p.x} | ${p.y} |`).join('\n');
    return (`\n\n\`\`\`chart\n${spec}\n\`\`\`\n\n` +
        `| x | y |\n| --- | --- |\n${tableRows}\n\n` +
        `_Computed locally from ${label} — no web search was used._`);
}
/** Render sampled points as the context block handed to the model:
 *  the numbers it may quote in its commentary. The chart itself is
 *  built by buildMathChartMarkdown, not by the model. */
export function mathFunctionContext(label, points) {
    const rows = points.map((p) => `${p.x},${p.y}`).join('\n');
    const min = sampledMinimum(points);
    const minNote = min ? ` The lowest point in this range is at x=${min.x}, y=${min.y}.` : '';
    return (`Values of ${label} computed just now on this computer — use ONLY these numbers in your commentary, never invent values:\nx,y\n${rows}${minNote}`);
}
