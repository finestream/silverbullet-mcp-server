// Where a `${…}` directive ends, and that the write filter judges every directive the running release
// evaluates (docs/facts/write-filter.md, section 6): the end within the block, 3.0's braces inside Lua
// strings and comments, page variables. Runs as alice on gamma.

import test, { before } from "node:test";
import assert from "node:assert/strict";
import { sb, T, S, V3, RELEASE, ONLY_3, sleep } from "../lib/env.ts";
import { majorOf } from "../../src/sb.ts";
import { analyseShown } from "../../src/filter/shown.ts";
import { checkPage } from "../../src/filter/filter.ts";
import { shippedAllowlist } from "../../src/filter/allowlist.ts";

before(async () => {
  await sb.runtimeReady(T.alice, S.gamma);
});

const expand = async (markdown: string) => {
  const r = await sb.lua(T.alice, S.gamma, `return markdown.expandMarkdown(${JSON.stringify(markdown)}, {pageName = "index"})`);
  return String(r.result ?? r.error ?? r.raw);
};
const refused = (markdown: string) => !checkPage(markdown, shippedAllowlist()).ok;

/** Pages with a call that is not allowed (tostring(6000 + 6)); `on`: which releases evaluate it. */
const PAGES: Array<{ page: string; on: "both" | "3" }> = [
  { page: "x ${tostring(6000 + 6)} y", on: "both" },
  { page: "| a |\n|---|\n| ${tostring(6000 + 6)} |\n", on: "both" },
  { page: "a ${[[ {\n\n${tostring(6000 + 6)} } ]] }\n", on: "both" },
  { page: "a ${[[ {\n\n- ${tostring(6000 + 6)} } ]] }\n", on: "both" },
  { page: "${[[ {\n# ${tostring(6000 + 6)} } ]] }\n", on: "both" },
  { page: 'x ${"{" .. tostring(6000 + 6)} y', on: "3" },
  { page: "x ${'{' .. tostring(6000 + 6)} y", on: "3" },
  { page: "x ${[[{]] .. tostring(6000 + 6)} y", on: "3" },
  { page: "x ${tostring(6000 --[[ { ]] + 6)} y", on: "3" },
  { page: '| a |\n|---|\n| ${"{" .. tostring(6000 + 6)} |\n', on: "3" },
  { page: '| a |\n|---|\n| ${"p\\|q" .. tostring(6000 + 6)} |\n', on: "3" },
];

test("directives: every form the release evaluates is judged by the write filter", async () => {
  const leaks: string[] = [];
  for (const { page, on } of PAGES) {
    const evaluated = (await expand(page)).includes("6006");
    assert.equal(evaluated, on === "both" || V3, `${JSON.stringify(page)}: evaluated`);
    if (evaluated && !refused(page)) leaks.push(page);
  }
  assert.deepEqual(leaks, [], "evaluated by SilverBullet and accepted by the filter");
});

test("directives: page variables exist since 3.0; without the space's context the write filter refuses every assignment, with it it allows them on 3 only", async () => {
  const page = "${six = 6000 + 6}\n\nthen ${six}\n";
  // A page's variables are those of its stored text.
  await sb.write(T.alice, S.gamma, "Variables.md", page);
  try {
    await sb.lua(T.alice, S.gamma, `editor.navigate("index") return 1`);
    const r = await sb.lua(T.alice, S.gamma, `return markdown.expandMarkdown(space.readPage("Variables"), {pageName = "Variables"})`);
    assert.equal(String(r.result ?? r.error).includes("then 6006"), V3, `evaluated: ${r.raw}`);
  } finally {
    await sb.remove(T.alice, S.gamma, "Variables.md");
  }
  assert.equal(refused(page), true);
  assert.equal(refused("${local six = 6000 + 6}\n"), true);
  // With what the scan knows of the space (src/filter/variables.ts): allowed where the release is 3.
  const allowed = analyseShown(page, "Variables", shippedAllowlist(), 2000, { major: majorOf(RELEASE), libraryRoots: [] }).findings;
  assert.equal(allowed.length === 0, V3, JSON.stringify(allowed));
});

test("[watch] directives: right after a write by another route the runtime evaluates a page's variables as it held them before, for a short time (SilverBullet 3; the server does not wait for it: docs/security.md, section 12)", { skip: ONLY_3 }, async (t) => {
  const name = "VariablesLag";
  const body = (n: number) => `\${lag = 6000 + ${n}}\n\nthen \${lag}\n`;
  const expand = async (n: number) => {
    const r = await sb.lua(T.alice, S.gamma, `return markdown.expandMarkdown(${JSON.stringify(body(n))}, {pageName = ${JSON.stringify(name)}})`);
    return String(r.result ?? r.error);
  };
  let n = 0;
  let stale = 0;
  const lags: number[] = [];
  try {
    await sb.write(T.alice, S.gamma, `${name}.md`, body(++n));
    await sleep(1500);
    for (let i = 0; i < 3; i++) {
      // The variables held: evaluated once, then kept.
      await expand(n);
      await sleep(800);
      await expand(n);
      await sb.write(T.alice, S.gamma, `${name}.md`, body(++n));
      const t0 = Date.now();
      if (!(await expand(n)).includes(`then ${6000 + n}`)) stale++;
      // How long the earlier value is used after the write.
      while (!(await expand(n)).includes(`then ${6000 + n}`) && Date.now() - t0 < 5000) await sleep(20);
      lags.push(Date.now() - t0);
      await sleep(800);
    }
  } finally {
    await sb.remove(T.alice, S.gamma, `${name}.md`);
  }
  t.diagnostic(`measure: page variables held after a write: ${stale} of 3 expansions right after it used the earlier value; the stored value was used after ${lags.join(", ")} ms`);
  assert.ok(lags.every((ms) => ms < 5000), `the runtime uses the stored page's variables within 5 s of a write (${lags.join(", ")} ms)`);
  assert.ok(stale > 0, "the runtime no longer holds a page's variables after a write: the limit in docs/security.md, section 12, can go");
});
