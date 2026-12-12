import test from "node:test";
import assert from "node:assert/strict";
import { analyseShown, showAsText, shownFrom, WITHHELD, type ShownFinding } from "./shown.ts";
import { Checker, CheckTimeout } from "./check.ts";
import { cases, matrixReader } from "./cases.ts";
import { checkPage } from "./filter.ts";
import { compileAllowlist, SHIPPED_ALLOWLIST, shippedAllowlist } from "./allowlist.ts";

const allow = shippedAllowlist();
/** An expression the write filter refuses: a call off the allowlist. */
const REFUSED = '${space.writePage("Other", "text")}';
const LIMIT = 2000;

/** The context of a space whose libraries define nothing, on a release not named. */
const SPACE = { major: null, libraryRoots: [] };
const findings = (source: string, page = "Notes/Page"): ShownFinding[] => analyseShown(source, page, allow, LIMIT, SPACE).findings;
const scopes = (source: string) => findings(source).map((f) => [f.rule, f.scope]);

test("shown: a refused expression in a paragraph only the page shows is of scope page", () => {
  for (const page of [
    `# Title\n\nIntro.\n\n${REFUSED}\n`,
    `# Title\n\nIntro.\n\nText before ${REFUSED} and after.\n`,
    `Intro.\n\nSome *emphasis* and ${REFUSED}\nover two lines.\n`,
    `> In a quote: ${REFUSED}\n`,
    `---\nstatus: draft\n---\n# Title\n\nIntro.\n\n${REFUSED}\n`,
    `Intro.\n\nA paragraph, and a code span: \`${REFUSED}\`\n`,
  ]) {
    const f = findings(page);
    assert.ok(f.length > 0, page);
    assert.deepEqual(
      f.map((x) => x.scope),
      f.map(() => "page"),
      `${page}: ${JSON.stringify(f)}`,
    );
  }
});

test("shown: text other pages reach only through the index is of scope index; data, names and other blocks of scope space", () => {
  for (const page of [
    `* An item ${REFUSED}\n`,
    `- [ ] A task ${REFUSED}\n`,
    `# A heading ${REFUSED}\n`,
    `| a | b |\n|---|---|\n| ${REFUSED} | x |\n`,
    `A paragraph with a #hashtag and ${REFUSED}\n`,
    `A paragraph with a [[Link]] and ${REFUSED}\n`,
    `A paragraph with a [link](https://example.com) and ${REFUSED}\n`,
    `A paragraph that mentions @someone and ${REFUSED}\n`,
    `[[Link]]\n${REFUSED}\n`,
    `* An item with code \`${REFUSED}\`\n`,
  ]) {
    const f = findings(page);
    assert.ok(f.length > 0, page);
    assert.ok(
      f.every((x) => x.scope === "index"),
      `${page}: ${JSON.stringify(f)}`,
    );
  }
  for (const page of [
    `---\nstatus: ${REFUSED}\n---\n`,
    `<div>\n${REFUSED}\n</div>\n`,
    "```space-lua\nx = 1\n```\n",
    `\`\`\`#tag\nname: ${REFUSED}\n\`\`\`\n`,
    `\`\`\`data\nname: ${REFUSED}\n\`\`\`\n`,
  ]) {
    const f = findings(page);
    assert.ok(f.length > 0, page);
    assert.ok(
      f.every((x) => x.scope === "space"),
      `${page}: ${JSON.stringify(f)}`,
    );
  }
  // An attribute's value in an item is held by the index: of scope index, never page.
  for (const page of [`* An item [attr: ${REFUSED}]\n`]) {
    const f = findings(page);
    assert.ok(f.length > 0 && f.every((x) => x.scope === "index"), `${page}: ${JSON.stringify(f)}`);
  }
});

test("shown: indented lines below a link line are of scope index, up to a blank line", () => {
  // The link's line is not indented; the next line is, so the snippet of the link holds it.
  assert.deepEqual(scopes(`  Before [[Link]]\n   ${REFUSED}\n`).map(([, s]) => s), ["index"]);
  // A blank line ends the snippet.
  assert.deepEqual(scopes(`Before [[Link]]\n\n${REFUSED}\n`).map(([, s]) => s), ["page"]);
});

test("shown: an assignment in the text is a variable; the rule's findings are worded once, in neutral words", () => {
  const f = findings("${x = 1}\n");
  assert.ok(f.length > 0 && f.every((x) => x.variable), JSON.stringify(f));
  assert.ok(findings("${local y = 1}\n").every((x) => x.variable));
  assert.ok(findings(`${REFUSED}\n`).every((x) => !x.variable));
  // The filter and the rule both refuse the same expression: one finding, in the filter's words.
  const once = findings(`${REFUSED}\n`);
  assert.deepEqual(
    once.map((x) => x.rule),
    ["denied-name"],
  );
});

test("shown: a page the filter accepts and the rule accepts has no findings; ordinary expressions stay", () => {
  for (const page of [
    "# Title\n\nSum: ${1 + 1}\n",
    "${query[[from p = index.tag \"page\" select p.name]]}\n",
    "Current page: ${_CTX.currentPage.name}\n",
    "* [[Link]] and ${1 + 1}\n",
    "A shell variable in code: `${HOME}`\n",
  ]) {
    assert.deepEqual(findings(page), [], page);
  }
});

test("shown: the filter's matrix keeps its verdicts; every case the filter refuses is refused here too", () => {
  const wrong: string[] = [];
  for (const c of cases) {
    const filter = checkPage(c.page, allow, matrixReader).violations.filter((v) => v.rule !== "transclusion-denied");
    const shown = findings(c.page);
    if (filter.length > 0 && shown.length === 0) wrong.push(`${c.id} ${c.name}`);
  }
  assert.deepEqual(wrong, []);
});

test("shown: mermaid.diagram with options is refused; with the diagram alone it passes where the allowlist has it", () => {
  const withMermaid = compileAllowlist([...SHIPPED_ALLOWLIST, "mermaid.diagram"]);
  const one = analyseShown('${mermaid.diagram("graph TD; A-->B")}\n', "Notes/Page", withMermaid, LIMIT);
  assert.deepEqual(one.findings, []);
  const two = analyseShown('${mermaid.diagram("graph TD; A-->B", {width = 100})}\n', "Notes/Page", withMermaid, LIMIT);
  assert.deepEqual(
    two.findings.map((f) => f.rule),
    ["call-options"],
  );
  // Without an entry it is a call off the allowlist, as before.
  assert.deepEqual(
    findings('${mermaid.diagram("graph TD; A-->B")}\n').map((f) => f.rule),
    ["call-not-allowed"],
  );
});

test("left out: each range becomes a fixed text; the result has no findings and nothing of the range", () => {
  const source = `# Title\n\nIntro.\n\nBefore ${REFUSED} after, and ![[Other]].\n`;
  const at = source.indexOf("${");
  const t = source.indexOf("![[");
  const out = showAsText(source, [
    { from: at, to: at + REFUSED.length },
    { from: t, to: t + "![[Other]]".length },
  ]);
  assert.equal(out, `# Title\n\nIntro.\n\nBefore ${WITHHELD} after, and ${WITHHELD}.\n`);
  assert.deepEqual(findings(out), []);
  // Ranges in one another, or touching, are taken as one.
  assert.equal(showAsText("ab cd", [{ from: 0, to: 5 }, { from: 3, to: 4 }]), WITHHELD);
  assert.equal(showAsText("ab cd", [{ from: 0, to: 2 }, { from: 2, to: 4 }]), `${WITHHELD}d`);
});

test("left out: a range is widened to every directive it touches, in code too", () => {
  const show = (source: string) => showAsText(source, findings(source).map((f) => ({ from: f.from, to: f.to })));
  const span = `Intro.\n\nA code span: \`${REFUSED}\` here.\n`;
  assert.equal(show(span), `Intro.\n\nA code span: \`${WITHHELD}\` here.\n`);
  const fence = `# Title\n\nIntro.\n\n\`\`\`lua\nlocal a = 1\n${REFUSED.replace(", ", ",\n  ")}\nreturn a\n\`\`\`\n`;
  assert.ok(findings(fence).every((f) => f.scope === "page"));
  assert.equal(show(fence), `# Title\n\nIntro.\n\n\`\`\`lua\nlocal a = 1\n${WITHHELD}\nreturn a\n\`\`\`\n`);
  // A range inside a directive takes the whole directive, by the longest end either release takes.
  assert.equal(showAsText('x ${"a" .. "b"} y', [{ from: 5, to: 8 }]), `x ${WITHHELD} y`);
  for (const page of [span, fence]) assert.deepEqual(findings(show(page)), [], show(page));
});

test("left out: a refused expression beside an allowed one is removed and the allowed one is kept, with nothing runnable left between them", () => {
  // Built to leave something runnable after the redaction: a refused directive next to an allowed one,
  // nested inside an allowed call, at the edge of a code span, and across table cells. The redaction
  // (what render-note hands the expansion) must hold nothing the filter would refuse; tools.ts checks
  // it again and refuses the render if anything survives, so this is the guarantee that keeps renders working.
  const ALLOWED = String.raw`${"ok"}`;
  const leftOutRanges = (source: string, escaped: boolean) =>
    analyseShown(source, "Notes/Page", allow, LIMIT, SPACE).findings
      .filter((f) => f.scope === "page" || (escaped && f.scope === "index"))
      .map((f) => ({ from: f.from, to: f.to }));
  const cases: Array<{ page: string; escaped?: boolean }> = [
    { page: `Intro.\n\nx ${REFUSED}${ALLOWED} y\n` }, // adjacent: both refused (a join across the expansion), both left out
    { page: `Intro.\n\nx ${ALLOWED}${REFUSED} y\n` },
    { page: `Intro.\n\nx ${ALLOWED} and ${REFUSED} and ${ALLOWED} y\n` }, // separated: the allowed ones stand
    { page: `Intro.\n\nnested: \${string.format("%s", space.writePage("O", "t"))} and ${ALLOWED}\n` },
    { page: `Intro.\n\nedge of a code span: \`${REFUSED}\`${ALLOWED} y\n` },
    { page: `Intro.\n\n| a | b |\n|---|---|\n| ${REFUSED} | ${ALLOWED} |\n`, escaped: true },
  ];
  for (const { page, escaped = false } of cases) {
    const ranges = leftOutRanges(page, escaped);
    assert.ok(ranges.length > 0, `a refused expression is left out: ${page}`);
    const out = showAsText(page, ranges);
    // The one invariant that matters: the filter and the rule accept what the expansion is handed.
    assert.deepEqual(findings(out), [], `${page} -> ${out}`);
    assert.ok(out.includes(WITHHELD), out);
  }
  // Where an allowed directive is separated from the refused one, it is kept (the redaction is not a blanket wipe).
  const separated = `Intro.\n\nx ${ALLOWED} and ${REFUSED} and ${ALLOWED} y\n`;
  const keptOut = showAsText(separated, leftOutRanges(separated, false));
  assert.equal(keptOut.split(ALLOWED).length - 1, 2, `both allowed directives are kept: ${keptOut}`);
});

test("left out: whatever the scope of the findings, it leaves nothing the filter refuses and no transclusion the page did not have outside the ranges", () => {
  const pages = [
    `Intro.\n\nIntro ${REFUSED} end ![[Q]]\n`,
    `Intro.\n\na \`b ${REFUSED} c\` d ![[P]]\n`,
    `Intro.\n\n* item ${REFUSED}\n`,
    `Intro.\n\n${REFUSED} and ${REFUSED}\n`,
  ];
  const targets = (text: string) => analyseShown(text, "Notes/Page", allow, LIMIT, SPACE).analysis.transclusions.map((t) => t.raw);
  for (const page of pages) {
    const f = findings(page);
    assert.ok(f.length > 0, page);
    const out = showAsText(page, f.map((x) => ({ from: x.from, to: x.to })));
    assert.deepEqual(findings(out), [], `${page} -> ${out}`);
    for (const t of targets(out)) assert.ok(targets(page).includes(t), `${page} -> ${out}: ${t}`);
    assert.ok(out.includes(WITHHELD), out);
  }
  // The fixed text is nothing but text, whatever stands before or after it.
  for (const before of ["$", "!", "#", "]", "[", "`", "{", "\\"]) {
    for (const after of ["{", "[", "]", "(", "`", "}"]) {
      const text = `Intro.\n\nA ${before}${WITHHELD}${after} B\n`;
      assert.deepEqual(targets(text), [], text);
      assert.ok(!text.includes("${") && !text.includes("![["), text);
    }
  }
  assert.ok(!/[$!#[\]{}()`<>\n]/.test(WITHHELD));
});

test("shown: through the worker, with one time limit for the filter and the rule", async () => {
  const checker = new Checker();
  const v = await checker.shown(`# Title\n\nIntro.\n\n${REFUSED}\n`, "Notes/Page", allow);
  assert.equal(v.ok, false);
  assert.deepEqual(
    v.findings.map((f) => [f.rule, f.scope]),
    [["denied-name", "page"]],
  );
  assert.equal((await checker.shown("Sum: ${1 + 1}\n", "Notes/Page", allow)).ok, true);
  // A page the Markdown parser is slow on does not end within a short limit.
  await assert.rejects(checker.shown("![a](".repeat(20_000), "Notes/Slow", allow, undefined, 50), CheckTimeout);
  // The worker is replaced and answers again.
  assert.equal((await checker.shown("Sum: ${1 + 1}\n", "Notes/Page", allow)).ok, true);
});

test("shown: a transclusion whose reader may not read the target is a finding of scope space", async () => {
  const checker = new Checker();
  const v = await checker.shown("![[Private/Plan]]\n", "Notes/Page", allow, { page: "Notes/Page", denied: (path) => (path.startsWith("Private/") ? "no r" : null) });
  assert.deepEqual(
    v.findings.map((f) => [f.rule, f.scope]),
    [["transclusion-denied", "space"]],
  );
  assert.equal(v.transclusions.length, 1);
});

test("shown: the first top-level paragraph is never of scope page, with or without frontmatter: the index keeps it", () => {
  for (const page of [
    `${REFUSED}\n`,
    `# Title\n\nText ${REFUSED}.\n`,
    `---\nrecipients: [a]\n---\nText ${REFUSED}.\n\nMore.\n`,
    `---\nauthors: [b]\n---\n# Title\n\nText ${REFUSED}.\n`,
    `---\nstatus: draft\n---\nText ${REFUSED}.\n`,
  ]) {
    const f = findings(page);
    assert.ok(f.length > 0 && f.every((x) => x.scope === "index"), `${page}: ${JSON.stringify(f)}`);
  }
  // The paragraphs after it, and one in a quote before it, stay of scope page.
  assert.deepEqual(scopes(`---\nrecipients: [a]\n---\nFirst.\n\nSecond ${REFUSED}.\n`), [["denied-name", "page"]]);
  assert.deepEqual(scopes(`> Quoted ${REFUSED}.\n\nFirst.\n`), [["denied-name", "page"]]);
});

test("shown: a finding is reported once per rule and range", () => {
  const f = findings(`Intro.\n\n${REFUSED} and ${REFUSED.replace("Other", "Another")}\n`);
  const keys = f.map((x) => `${x.rule}@${x.from}-${x.to}`);
  assert.equal(new Set(keys).size, keys.length, keys.join(", "));
});

test("shown: one finding per rule and range, with the first one's detail; other rules or ranges stay apart", () => {
  const source = "Intro.\n\nx ${a()} y ${b()}\n";
  const at = source.indexOf("${a");
  const bt = source.indexOf("${b");
  const v = (rule: string, detail: string, from: number) => ({ rule, detail, line: 3, from, to: from + 6 });
  const analysis = {
    violations: [v("call-not-allowed", "first", at), v("call-not-allowed", "second", at), v("assignment", "third", at), v("call-not-allowed", "fourth", bt)],
    directives: 2,
    transclusions: [],
  };
  const judgement = { page: "Notes/Page", reasons: [], refused: false, directives: 2, ms: 0 } as unknown as Parameters<typeof shownFrom>[2];
  const got = shownFrom(source, analysis, judgement).findings.map((f) => [f.rule, f.detail, f.from]);
  assert.deepEqual(got, [
    ["call-not-allowed", "first", at],
    ["assignment", "third", at],
    ["call-not-allowed", "fourth", bt],
  ]);
});
