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
import { holdsDollar, namesWithDollar } from "../../src/filter/names.ts";

const MEASURE = process.env.EVAL_MEASURE === "1";
/** How long the editor is given to draw a case's widgets (queries, transclusions, Linked Mentions) before it counts as showing nothing. */
const EDITOR_WAIT = 20000;
/** EVAL_ONLY=E11,E21 limits a measurement to those cases. */
const ONLY = process.env.EVAL_ONLY?.split(",");
/** What the editor showed after a change by another route, measured on 3.0.1 and 3.0.0 (docs/facts/evaluation.md, section 2). */
const LIVE = { own: "run", view: "text" };
const CASES = ONLY ? EVAL_CASES.filter((c) => ONLY.includes(c.id)) : EVAL_CASES;
/** A SilverBullet 3 space whose libraries are known and define nothing, no code widget, no custom syntax: the most the filter allows. */
const SPACE = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };

/** The verdict on an agent write of every page of the case (src/tools.ts: `ok` and no exotic construct). */
function filterVerdict(c: EvalCase): "accept" | "refuse" {
  const allow = shippedAllowlist();
  for (const [page, text] of Object.entries(c.pages)) {
    const name = pageName(c, page);
    // The server refuses a page name with `$`, and a link target with `$`, before the filter (src/tools.ts).
    if (holdsDollar(name) || namesWithDollar(text).length > 0) return "refuse";
    const a = analyseShown(text, name, allow, 2000, SPACE);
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
  const r = await sb.lua(T.alice, S.gamma, renderScript(c.at ?? pageName(c, c.view)));
  return classify(String(r.result ?? r.error ?? r.raw), c.n);
};
/** What the editor shows of the page, Linked Mentions included: read at the top and scrolled to the end, until the probe shows in some form or EDITOR_WAIT passes. */
const editor = async (c: EvalCase) => {
  await lua(`editor.navigate("${DIR}/blank") return 1`);
  await sleep(300);
  await lua(`editor.navigate(${JSON.stringify(c.at ?? pageName(c, c.view))}) return 1`);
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
  if (written.length === 0) return;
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

/** The text the editor shows now, without navigating, polled until `want` holds or `ms` pass. */
const shownNow = async (want: (text: string) => boolean, ms: number) => {
  let seen = "";
  await until(async () => {
    seen = (await lua(`return js.window.eval([[document.body.innerText + " | " + [...document.querySelectorAll("textarea, input")].map((e) => e.value).join(" | ")]])`)) as string;
    return want(seen);
  }, ms, 500);
  return seen;
};

test("[watch] evaluation: a remote-library block on a page outside Library/ is listed as installable by the Library Manager; the write filter refuses it (docs/facts/evaluation.md, section 2)", { skip: ONLY_3 }, async () => {
  const name = `${DIR}/Library block`;
  const text = "top\n\n```#meta/library/remote\nname: EvalCheckLibrary\nauthor: x\ndescription: listed from outside Library/\nuri: https://example.invalid/EvalCheck.md\n```\n";
  const allow = shippedAllowlist();
  const a = analyseShown(text, name, allow, 2000, SPACE);
  assert.ok(a.exotic.some((x) => x.id === "library-tag") || a.findings.length > 0, "the filter refuses the block");
  await sb.write(T.alice, S.gamma, `${name}.md`, text);
  try {
    await lua(`index.awaitPendingChanges() return 1`);
    // The Library Manager keeps the list it built for as long as the client runs: a fresh client builds it from the index.
    await lua(`js.window.location.reload() return 1`);
    await sleep(3000);
    await sb.runtimeReady(T.alice, S.gamma);
    await lua(`index.awaitPendingChanges() editor.navigate("${DIR}/blank") return 1`);
    await lua(`system.invokeCommand("Library: Manager") return 1`);
    const shown = await shownNow((t) => t.includes("EvalCheckLibrary"), 15000);
    assert.ok(shown.includes("EvalCheckLibrary"), "the Library Manager no longer lists a block from outside Library/: the library-tag rule may be relaxed after review");
  } finally {
    await sb.remove(T.alice, S.gamma, `${name}.md`);
    await lua(`editor.navigate("index") return 1`);
  }
});

test("evaluation: a page open in the editor while another route changes it, or a page it queries: what the editor shows after the change, without navigating", { skip: ONLY_3 }, async (t) => {
  const own = `${DIR}/Live own`;
  const src = `${DIR}/Live source`;
  const view = `${DIR}/Live view`;
  const N1 = 240;
  const N2 = 241;
  try {
    // The page itself, open in the editor, then written with a directive.
    await sb.write(T.alice, S.gamma, `${own}.md`, "top\n\nplain\n");
    await lua(`index.awaitPendingChanges() editor.navigate(${JSON.stringify(own)}) return 1`);
    await sleep(1500);
    await sb.write(T.alice, S.gamma, `${own}.md`, `top\n\nnow \${tostring(880000 + ${N1})} end\n`);
    const ownSeen = classify(await shownNow((s) => classify(s, N1) !== "none", 20000), N1);
    // A page open in the editor whose query shows another page's frontmatter, which is then written with a directive.
    await sb.write(T.alice, S.gamma, `${src}.md`, `---\nfm: "plain"\n---\n`);
    await sb.write(T.alice, S.gamma, `${view}.md`, `top\n\n\${query[[from o = index.tag "page" where o.name == "${src}" select {v = o.fm}]]}\n`);
    await lua(`index.awaitPendingChanges() editor.navigate(${JSON.stringify(view)}) return 1`);
    await sleep(1500);
    await sb.write(T.alice, S.gamma, `${src}.md`, `---\nfm: "\${tostring(880000 + ${N2})}"\n---\n`);
    const viewSeen = classify(await shownNow((s) => classify(s, N2) !== "none", 20000), N2);
    if (MEASURE) t.diagnostic(`case ${JSON.stringify({ id: "live", own: ownSeen, view: viewSeen })}`);
    // The page itself runs its new directive (the filter refuses it on an agent write, and the scan reports it from another route);
    // the query on the open page shows the new value as text (the index escape).
    assert.deepEqual({ own: ownSeen, view: viewSeen }, LIVE);
  } finally {
    for (const p of [own, src, view]) await sb.remove(T.alice, S.gamma, `${p}.md`);
    await lua(`editor.navigate("index") return 1`);
  }
});
