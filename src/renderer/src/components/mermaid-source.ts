// Pure helpers for Mermaid source handling. Model output is often
// streamed or slightly malformed; these helpers keep the renderer from
// ever showing Mermaid's giant syntax-error graphic.
// All code, comments, log messages and docs in this project are English only.

/**
 * Best-effort repair of common model slips: unclosed node brackets on a
 * line (A[Start --> B) and a dangling arrow at end of input. Only
 * bracket balance is touched; anything else is left for the parser,
 * whose failure falls back to a compact code block.
 */
export function repairMermaidSource(code: string): string {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const pairs: Array<[string, string]> = [['[', ']'], ['{', '}'], ['(', ')']];
  const repaired = lines.map((line) => {
    let out = line.replace(/\s*(?:-->|---|-\.->|==>)\s*$/, '');
    for (const [open, close] of pairs) {
      const opens = out.split(open).length - 1;
      const closes = out.split(close).length - 1;
      if (opens > closes) out += close.repeat(opens - closes);
    }
    return out;
  });
  return repaired.join('\n').trim();
}

/** True when the SVG is Mermaid's syntax-error graphic, never to show. */
export function isMermaidErrorSvg(svg: string): boolean {
  return /Syntax error in text/i.test(svg) || /aria-roledescription="error"/i.test(svg);
}
