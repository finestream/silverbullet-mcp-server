// The joining rule: shown text built by joining (`..`) must be checkable as a whole. This module
// only reads the operands it is given; the caller (rule.ts) judges the constant texts it hands back
// like any other shown text.

/** One operand of a join: a constant with its text, or a value. */
export type JoinPart = { kind: "constant"; text: string } | { kind: "value"; cut?: boolean };

export type JoinProblem = "join-values" | "join-literal" | "join-cut";

/**
 * A join judged: the texts its constants make (neighbouring constants are one text; an empty
 * constant is nothing, so the values on both sides of it stand side by side), and what the rule
 * refuses in it.
 */
export function judgeParts(operands: readonly JoinPart[]): { constants: string[]; problems: JoinProblem[] } {
  const parts: JoinPart[] = [];
  for (const p of operands) {
    if (p.kind === "constant") {
      if (p.text === "") continue;
      const last = parts[parts.length - 1];
      if (last?.kind === "constant") last.text += p.text;
      else parts.push({ kind: "constant", text: p.text });
    } else parts.push(p);
  }
  const constants: string[] = [];
  const problems = new Set<JoinProblem>();
  for (const [i, p] of parts.entries()) {
    if (p.kind === "constant") {
      constants.push(p.text);
      continue;
    }
    const before = parts[i - 1];
    const after = parts[i + 1];
    if (p.cut && parts.length > 1) problems.add("join-cut");
    if (after?.kind === "value") problems.add("join-values");
    if (before?.kind === "constant" && before.text.endsWith("$")) problems.add("join-literal");
    if (after?.kind === "constant" && after.text.includes("}")) problems.add("join-literal");
  }
  return { constants, problems: [...problems] };
}
