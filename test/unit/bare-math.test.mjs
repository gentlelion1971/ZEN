// Unit tests for the main-side bare-math helper (src/main/bare-math.ts):
// the supervisor's twin of the renderer wrapBareMath — same expressions,
// same guards, kept in sync with src/renderer/src/components/
// math-delimiters.ts. A lone "x", a date, a score and "a/b test" stay
// prose; bare math (x^81, x = 1) gets wrapped in $...$.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasBareMath,
  isBareMath,
  splitFenceSegments,
  wrapBareMath,
  wrapBareMathOutsideFences,
} from '../../dist/main/bare-math.js';

test('bare-math: the MATHCOUNTS problem wraps (bare exponents, bare polynomial)', () => {
  assert.equal(
    wrapBareMath('Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 − x.'),
    'Find the remainder when $x^81 + x^49 + x^25 + x^9 + x$ is divided by $x^3 − x$.',
  );
  assert.equal(hasBareMath('Find the remainder when x^81 + x^49 is divided by x^3 − x.'), true);
});

test('bare-math: an equation wraps; a lone variable, date, score and "a/b test" do not', () => {
  assert.equal(wrapBareMath('The answer is x = 1.'), 'The answer is $x = 1$.');
  // A bare coefficient-variable on its own is prose, not math — the
  // renderer twin agrees ("5x" has no exponent, operator or "=").
  assert.equal(wrapBareMath('The remainder is 5x.'), 'The remainder is 5x.');
  assert.equal(wrapBareMath('Let x be the unknown.'), 'Let x be the unknown.');
  assert.equal(wrapBareMath('The meeting is on 2026-11-29.'), 'The meeting is on 2026-11-29.');
  assert.equal(wrapBareMath('The score is 10/10.'), 'The score is 10/10.');
  assert.equal(wrapBareMath('This is an a/b test.'), 'This is an a/b test.');
  assert.equal(wrapBareMath('The version is 2.0.'), 'The version is 2.0.');
  assert.equal(wrapBareMath('A well-known 2-step process.'), 'A well-known 2-step process.');
  assert.equal(hasBareMath('The meeting is on 2026-11-29.'), false);
  assert.equal(hasBareMath('Let x be the unknown.'), false);
});

test('bare-math: already-delimited math and inline code are left alone', () => {
  assert.equal(wrapBareMath('The answer is $x^2$.'), 'The answer is $x^2$.');
  assert.equal(wrapBareMath('The answer is $$x^2 + 1$$.'), 'The answer is $$x^2 + 1$$.');
  assert.equal(wrapBareMath('Run `x = 1` in the shell.'), 'Run `x = 1` in the shell.');
  assert.equal(hasBareMath('The answer is $x^2$.'), false);
  assert.equal(wrapBareMath(''), '');
});

test('bare-math: isBareMath validates like the renderer twin', () => {
  assert.equal(isBareMath('x^81'), true);
  assert.equal(isBareMath('x = 1'), true);
  assert.equal(isBareMath('2x - 3'), true);
  assert.equal(isBareMath('x + y'), true);
  assert.equal(isBareMath('x'), false);
  assert.equal(isBareMath('2.0'), false);
  assert.equal(isBareMath('well-known'), false);
  assert.equal(isBareMath('a/b test'), false);
});

test('bare-math: fenced code blocks stay byte-identical (whole-answer form)', () => {
  const fenced = 'Here is the code:\n```python\nx = 1\ny = x^2\n```\nThe answer is x = 1.';
  assert.equal(
    wrapBareMathOutsideFences(fenced),
    'Here is the code:\n```python\nx = 1\ny = x^2\n```\nThe answer is $x = 1$.',
  );
  assert.equal(hasBareMath('```python\nx = 1\n```'), false);
  const segments = splitFenceSegments('prose x = 1\n```\ncode x = 1\n```\ntail');
  assert.equal(segments.length, 3);
  assert.equal(segments[0].fenced, false);
  assert.equal(segments[1].fenced, true);
  assert.equal(segments[1].closed, true);
  assert.equal(segments[2].fenced, false);
  // An unclosed fence runs to the end and stays fenced.
  const open = splitFenceSegments('prose\n```\ncode x = 1');
  assert.equal(open.length, 2);
  assert.equal(open[1].fenced, true);
  assert.equal(open[1].closed, false);
});
