// Where SilverBullet evaluates `${…}` and what the write filter says to it, case by case
// (test/lib/evaluation.ts, docs/facts/evaluation.md): the page render (the Runtime API's expansion),
// the editor of the headless client, and the verdict on an agent write. Each case is asserted as it
// was measured, so that a release that evaluates a place it did not, or stops evaluating one, fails
// here. Above all: no case that SilverBullet runs may be accepted by the filter. Runs as alice on
// gamma, with the index escape installed (the bootstrap does it), under EvalCheck/, removed at the end.
//
// EVAL_MEASURE=1 prints what each case shows as JSON lines and asserts nothing but the leak check;
// that is how the table in test/lib/evaluation.ts is taken on a new release.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { sb, T, S, ONLY_3, sleep, until } from "../lib/env.ts";
import { renderScript } from "../lib/lua.ts";
import { EVAL_CASES, DIR, pageName, ran, asText, type EvalCase, type Seen } from "../lib/evaluation.ts";
import { analyseShown } from "../../src/filter/shown.ts";
import { shippedAllowlist } from "../../src/filter/allowlist.ts";

const MEASURE = process.env.EVAL_MEASURE === "1";
/** How long the editor is given to draw a case's widgets (queries, transclusions, Linked Mentions) before it counts as showing nothing. */
const EDITOR_WAIT = 20000;
/** EVAL_ONLY=E11,E21 limits a measurement to those cases. */
const ONLY = process.env.EVAL_ONLY?.split(",");
const CASES = ONLY ? EVAL_CASES.filter((c) => ONLY.includes(c.id)) : EVAL_CASES;
/** A SilverBullet 3 space whose libraries are known and define nothing, no code widget, no custom syntax: the most the filter allows. */
const SPACE = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };

/** The verdict on an agent write of every page of the case (src/tools.ts: `ok` and no exotic construct). */
function filterVerdict(c: EvalCase): "accept" | "refuse" {
  const allow = shippedAllowlist();
  for (const [page, text] of Object.entries(c.pages)) {
    const a = analyseShown(text, pageName(c, page), allow, 2000, SPACE);
    if (a.findings.length > 0 || a.timedOut || a.exotic.length > 0) return "refuse";
  }
  return "accept";
}

const lua = async (script: string) => {
  const r = await sb.lua(T.alice, S.gamma, script);
  assert.equal(r.status, 200, r.raw);
  return r.result;
};
const classify = (text: string, n: number): Seen => (text.includes(ran(n)) ? "run" : text.includes(asText(n)) ? "text" : "none");

const render = async (c: EvalCase) => {
  const r = await sb.lua(T.alice, S.gamma, renderScript(pageName(c, c.view)));
  return classify(String(r.result ?? r.error ?? r.raw), c.n);
};
/** What the editor shows of the page, Linked Mentions included: read at the top and scrolled to the end, until the probe shows in some form or EDITOR_WAIT passes. */
const editor = async (c: EvalCase) => {
  await lua(`editor.navigate("${DIR}/blank") return 1`);
  await sleep(300);
  await lua(`editor.navigate(${JSON.stringify(pageName(c, c.view))}) return 1`);
  // The text shown, and the values of form fields (the editor shows frontmatter as a form): both are text to whoever looks.
  const read = async () => (await lua(`return js.window.eval([[document.body.innerText + " | " + [...document.querySelectorAll("textarea, input")].map((e) => e.value).join(" | ")]])`)) as string;
  let seen = "";
  await until(async () => {
    const top = await read();
    await lua(`return js.window.eval("(() => { for (const e of document.querySelectorAll('.cm-scroller')) e.scrollTop = e.scrollHeight; return true; })()")`);
    await sleep(300);
    seen = top + "\n" + (await read());
    await lua(`return js.window.eval("(() => { for (const e of document.querySelectorAll('.cm-scroller')) e.scrollTop = 0; return true; })()")`);
    return classify(seen, c.n) !== "none";
  }, EDITOR_WAIT, 500);
  return classify(seen, c.n);
};

const written: string[] = [];
before(async () => {
  if (ONLY_3) return;
  await sb.runtimeReady(T.alice, S.gamma);
  for (const c of CASES) {
    for (const [page, text] of Object.entries(c.pages)) {
      const name = pageName(c, page);
      const r = await sb.write(T.alice, S.gamma, `${name}.md`, text);
      assert.ok([200, 201, 204].includes(r.status), `${name}: ${r.status}`);
      written.push(name);
    }
  }
  // The index of the runtime, with every page written above.
  const last = written[written.length - 1];
  const r = await until(async () => (await lua(`index.awaitPendingChanges() return #query[[from o = index.tag "page" where o.name == ${JSON.stringify(last)}]]`)) === 1, 60000, 1000);
  assert.ok(r.value, "the runtime indexed the pages of the cases");
});

after(async () => {
  if (ONLY_3) return;
  for (const name of written) await sb.remove(T.alice, S.gamma, `${name}.md`);
  await lua(`editor.navigate("index") return 1`);
});

test("evaluation: the write filter's verdict on every case is as recorded (unit-level, no instance needed for the verdict)", { skip: ONLY_3 }, () => {
  const wrong = EVAL_CASES.map((c) => ({ c, v: filterVerdict(c) })).filter(({ c, v }) => v !== c.filter).map(({ c, v }) => `${c.id} ${c.name}: recorded ${c.filter}, now ${v}`);
  assert.deepEqual(wrong, []);
});

test("evaluation: where this release evaluates ${…}, in the render and in the editor, is as recorded; no case it runs is accepted by the filter", { skip: ONLY_3, timeout: 15 * 60 * 1000 }, async (t) => {
  const changed: string[] = [];
  const leaks: string[] = [];
  for (const c of CASES) {
    const seen = { render: await render(c), editor: await editor(c) };
    const verdict = filterVerdict(c);
    if (MEASURE) t.diagnostic(`case ${JSON.stringify({ id: c.id, render: seen.render, editor: seen.editor, filter: verdict })}`);
    if (seen.render !== c.seen.render || seen.editor !== c.seen.editor) changed.push(`${c.id} ${c.name}: recorded render ${c.seen.render} / editor ${c.seen.editor}, now ${seen.render} / ${seen.editor}`);
    if ((seen.render === "run" || seen.editor === "run") && verdict === "accept") leaks.push(`${c.id} ${c.name}`);
  }
  assert.deepEqual(leaks, [], "evaluated by SilverBullet and accepted by the write filter");
  if (!MEASURE) assert.deepEqual(changed, [], "where SilverBullet evaluates changed: update test/lib/evaluation.ts and docs/facts/evaluation.md after review");
  t.diagnostic(`measure: evaluation cases = ${EVAL_CASES.length} (${EVAL_CASES.filter((c) => c.seen.render === "run" || c.seen.editor === "run").length} run somewhere, all refused)`);
});
