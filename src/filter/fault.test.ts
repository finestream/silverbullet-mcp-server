// Every entry point of the write filter ends in a verdict, never a throw (docs/facts/evaluation.md,
// section 4): a page nested so deeply that a walk overflows the stack, or any other fault, is refused
// as `too-complex`, so that no caller can take a throw for an acceptance. Called here directly, outside
// the worker, where the stack overflow happens.

import test from "node:test";
import assert from "node:assert/strict";
import { analysePage, checkExpression, checkPage } from "./filter.ts";
import { judgeName, judgePage } from "./rule.ts";
import { analyseShown } from "./shown.ts";
import { findExotic } from "./exotic.ts";
import { pageVariables } from "./variables.ts";
import { shippedAllowlist, type Allowlist } from "./allowlist.ts";

const allow = shippedAllowlist();
const SPACE = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };

/** Pages that overflowed the stack of the synchronous checks before they caught it (measured on Node 26). */
const DEEP: Record<string, string> = {
  "2 000 directives nested in strings": '${"' + '${"'.repeat(2000) + '"}'.repeat(2000) + '"}\n',
  "5 000 nested `not` before a call": "${" + "not ".repeat(5000) + "tostring(1)}\n",
  "20 000 nested `not`": "${" + "not ".repeat(20000) + "1}\n",
  "20 000 nested parentheses": "${" + "(".repeat(20000) + "1" + ")".repeat(20000) + "}\n",
  "20 000 nested tables": "${" + "{".repeat(20000) + "1" + "}".repeat(20000) + "}\n",
  "20 000 unary minus": "${" + "- ".repeat(20000) + "1}\n",
  "20 000 nested quotes": "> ".repeat(20000) + "${tostring(1)}\n",
  "300 nested list items": Array.from({ length: 300 }, (_, i) => "  ".repeat(i) + "* x").join("\n") + " ${tostring(1)}\n",
  "page variable of 20 000 nested `not`": "${v = " + "not ".repeat(20000) + "true}\n\n${v}\n",
};

const noThrow = <T>(label: string, f: () => T): T => {
  try {
    return f();
  } catch (e) {
    assert.fail(`${label} threw ${(e as Error).name}: ${(e as Error).message.slice(0, 80)}`);
  }
};

test("fault: on deeply nested pages every entry point returns a refusal, none throws", () => {
  const accepted: string[] = [];
  for (const [name, page] of Object.entries(DEEP)) {
    const shown = noThrow(`analyseShown ${name}`, () => analyseShown(page, "Notes/Deep", allow, 2000, SPACE));
    if (shown.findings.length === 0 && !shown.timedOut && shown.exotic.length === 0 && /tostring|\$\{v/.test(page)) accepted.push(`analyseShown: ${name}`);
    if (noThrow(`checkPage ${name}`, () => checkPage(page, allow)).ok && /tostring|\$\{v/.test(page)) accepted.push(`checkPage: ${name}`);
    noThrow(`analysePage ${name}`, () => analysePage(page, allow));
    noThrow(`judgePage ${name}`, () => judgePage(page, "Notes/Deep", allow, { timeLimitMs: 2000 }));
    noThrow(`findExotic ${name}`, () => findExotic(page, SPACE));
    noThrow(`pageVariables ${name}`, () => pageVariables(page, allow, SPACE));
    noThrow(`checkExpression ${name}`, () => checkExpression(page.slice(2, -2), allow));
    noThrow(`judgeName ${name}`, () => judgeName(page.slice(0, 2000), allow, { timeLimitMs: 2000 }));
  }
  assert.deepEqual(accepted, []);
});

test("fault: a stack overflow in a check is a refusal as too-complex, with the reason", () => {
  // Where the stack overflows depends on the stack the caller leaves (5 000 nested `not` overflowed outside
  // the test runner); the overflow is raised here where the walk asks the allowlist, deterministically.
  const overflow = { ...allow, allows: () => { throw new RangeError("Maximum call stack size exceeded"); } } as unknown as Allowlist;
  const v = checkPage("top\n\nx ${tostring(1)} y\n", overflow);
  assert.equal(v.ok, false);
  assert.deepEqual(v.violations.map((x) => [x.rule, x.detail]), [["too-complex", "the filter could not check it to the end (nested too deeply): undecidable, so refused"]]);
  const shown = analyseShown("top\n\nx ${tostring(1)} y\n", "Notes/Deep", overflow, 2000, SPACE);
  assert.ok(shown.findings.some((f) => f.rule === "too-complex"), JSON.stringify(shown.findings));
});

test("fault: a deeply nested directive is refused with the directive's line, so the scan's report names where to fix it", () => {
  // A fault blocks rendering for the whole space (scope `space`); the report must name the page and
  // the line a person must fix, not only the page. The deep directive sits on line 5.
  const deep = "${" + "not ".repeat(5000) + "tostring(1)}";
  const page = "top\n\npara\n\nx " + deep + " y\n";
  assert.equal(page.slice(0, page.indexOf("${")).split("\n").length, 5, "the directive is on line 5");
  const r = analyseShown(page, "Notes/Deep", allow, 2000, SPACE);
  assert.ok(r.findings.length > 0, "the page is refused");
  assert.ok(
    r.findings.some((f) => f.line === 5),
    `a refusing finding names the directive's line: ${JSON.stringify(r.findings.map((f) => [f.rule, f.line]))}`,
  );
  // The fault is attributed through judgePage's recordFault even when it is raised past checkExpression.
  const overflow = { ...allow, allows: () => { throw new RangeError("Maximum call stack size exceeded"); }, allowsReference: () => { throw new RangeError("Maximum call stack size exceeded"); } } as unknown as Allowlist;
  const reasons = judgePage(page, "Notes/Deep", overflow, { timeLimitMs: 2000 });
  assert.ok(
    reasons.reasons.some((x) => x.line === 5 && (x.id === "complex" || x.detail.startsWith("too-complex:"))),
    `judgePage attributes the fault to line 5: ${JSON.stringify(reasons.reasons.map((x) => [x.id, x.line]))}`,
  );
});

test("fault: any other fault in a check is a refusal too (an allowlist that throws stands for a bug)", () => {
  const broken = { ...allow, allows: () => { throw new TypeError("boom"); }, allowsReference: () => { throw new TypeError("boom"); } } as unknown as Allowlist;
  const page = "top\n\nx ${tostring(1)} y\n";
  const v = noThrow("checkPage", () => checkPage(page, broken));
  assert.equal(v.ok, false);
  const shown = noThrow("analyseShown", () => analyseShown(page, "Notes/Fault", broken, 2000, SPACE));
  assert.ok(shown.findings.length > 0);
  assert.ok(noThrow("checkExpression", () => checkExpression("tostring(1)", broken)).length > 0);
});
