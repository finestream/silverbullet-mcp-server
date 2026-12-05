import test from "node:test";
import assert from "node:assert/strict";
import { State } from "./state.ts";

test("state: a write through the server records what the page transcludes now, so that textOnly follows pages written since the scan", () => {
  const state = new State("MCP Server", "scan");
  const s = state.space("s");
  s.findings = [{ page: "B", line: 3, rule: "denied-name", detail: "space.writePage", scope: "page" }];
  assert.deepEqual([...state.textOnly("s")], ["B"]);
  // C transcludes B, D transcludes C: both written through the server after the scan.
  state.dropFindings("s", "C", undefined, ["B.md"]);
  state.dropFindings("s", "D", undefined, ["C.md"]);
  assert.deepEqual([...state.textOnly("s")].sort(), ["B", "C", "D"]);
  // C rewritten without the transclusion: neither C nor D leads to B any more.
  state.dropFindings("s", "C");
  assert.deepEqual([...state.textOnly("s")], ["B"]);
  // B fixed by a write that passes the filter: nothing is left out.
  state.dropFindings("s", "D", undefined, ["C.md"]);
  state.dropFindings("s", "C", undefined, ["B.md"]);
  state.dropFindings("s", "B");
  assert.deepEqual([...state.textOnly("s")], []);
});

test("state: a page with a refused page variable, and the pages that transclude it, are known to the follow", () => {
  const state = new State("MCP Server", "scan");
  const s = state.space("s");
  s.findings = [{ page: "B", line: 1, rule: "page-variable", detail: "string: the name is a global of the release", scope: "page", variable: true }];
  state.dropFindings("s", "C", undefined, ["B.md"]);
  state.dropFindings("s", "D", undefined, ["C.md"]);
  assert.deepEqual([...state.variablePages("s")].sort(), ["B", "C", "D"]);
  state.dropFindings("s", "B");
  assert.deepEqual([...state.variablePages("s")], []);
});
