/**
 * Escapes every character that could end or reorder a terminal line (Unicode categories Cc, Cf,
 * Zl, Zp: C0, C1, bidi and zero-width controls, the line and paragraph separators), so text a
 * dispute party or an RPC controls cannot end or reorder a line.
 */
export function printable(line: string): string {
  return line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (c) => {
    const hex = (c.codePointAt(0) ?? 0).toString(16);
    return hex.length > 4 ? `\\u{${hex}}` : `\\u${hex.padStart(4, "0")}`;
  });
}
