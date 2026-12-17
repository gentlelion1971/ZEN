// Mermaid robustness: partial/invalid model diagrams must never show
// Mermaid's syntax-error bomb graphic (owner defect 2026-12-17).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repairMermaidSource, isMermaidErrorSvg } from '../../src/renderer/src/components/mermaid-source.ts';

describe('repairMermaidSource', () => {
  it('closes unclosed node brackets', () => {
    assert.equal(repairMermaidSource('flowchart TD\n  A[Start --> B[End]'), 'flowchart TD\n  A[Start --> B[End]]');
  });
  it('drops a dangling arrow from partial streaming text', () => {
    assert.equal(repairMermaidSource('flowchart TD\n  A[Start] -->'), 'flowchart TD\n  A[Start]');
  });
  it('leaves valid source unchanged', () => {
    const valid = 'flowchart TD\n  A[Start] --> B{Done?}\n  B -->|Yes| C[End]';
    assert.equal(repairMermaidSource(valid), valid);
  });
});

describe('isMermaidErrorSvg', () => {
  it('detects the bomb graphic', () => {
    assert.equal(isMermaidErrorSvg('<svg><text>Syntax error in text</text></svg>'), true);
    assert.equal(isMermaidErrorSvg('<svg aria-roledescription="error"></svg>'), true);
    assert.equal(isMermaidErrorSvg('<svg><text>Start</text></svg>'), false);
  });
});

describe('MermaidBlock guards', () => {
  const src = readFileSync(new URL('../../src/renderer/src/components/MermaidBlock.tsx', import.meta.url), 'utf8');
  it('suppresses error rendering and parses before rendering', () => {
    assert.match(src, /suppressErrorRendering: true/);
    assert.match(src, /mermaid\.parse/);
  });
  it('does not render while streaming and uses unique ids', () => {
    assert.match(src, /if \(streaming\) return/);
    assert.match(src, /useId/);
  });
});
