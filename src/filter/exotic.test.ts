import test from "node:test";
import assert from "node:assert/strict";
import { added, findExotic, type ExoticId } from "./exotic.ts";
import { sbFrontmatter, withoutFrontmatter } from "./markdown.ts";
import { librarySyntax } from "./syntax.ts";
import { analyseShown } from "./shown.ts";
import { shippedAllowlist } from "./allowlist.ts";

/** A space whose libraries define no code widget and no custom syntax. */
const KNOWN = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };
const ids = (source: string, ctx: object = KNOWN): ExoticId[] => [...new Set(findExotic(source, ctx).found.map((f) => f.id))];
const allow = shippedAllowlist();
const REFUSED = '${space.writePage("Other", "text")}';
const shown = (source: string, ctx: object = KNOWN, baseline?: string) => analyseShown(source, "Notes/Page", allow, 2000, ctx as never, baseline);

test("exotic: an ordinary page holds none of the constructs", () => {
  const page = "---\nstatus: draft\n---\n# Title\n\nText with [[Link]], #tag, a `code span` and a list:\n\n* item\n* [ ] task\n\n| a | b |\n|---|---|\n| `x` | y |\n\n```js\nconst a = 1;\n```\n";
  assert.deepEqual(ids(page), []);
});

test("exotic: names each construct it finds", () => {
  const cases: Array<[string, ExoticId]> = [
    ["a\r\nb\n", "line-break"],
    ["﻿Text\n", "byte-order-mark"],
    ["--- \nx: 1\n---\nText\n", "frontmatter"],
    ["Text[^a]\n\n[^a]: note\n\n    more\n", "footnote"],
    ["<<<<<<< SB sha256:abc\na\n=======\nb\n>>>>>>> SB sha256:def\n", "conflict-marker"],
    ["> <div>\n> text\n", "html-block"],
    ["See [[Page`x`]] here.\n", "inline-backtick"],
    ["| a | b |\n|---|---|\n| `x | y` |\n", "table-backtick"],
    ["![[Page@12]]\n", "partial-transclusion"],
    ["```#data\n$ref: x\n```\n", "data-ref"],
    ["[a](%24%7Bx%7D)\n", "encoded-target"],
    ["---\ntags: meta/template\n---\nText\n", "template"],
    ["<!--#lua 1 -->\nx\n<!--/lua-->\n", "baked-section"],
    ["```#thing\na: \"$\"\n```\n", "tagged-data-dollar"],
    ["```#meta/library/remote\nname: X\nuri: https://example.com/X.md\n```\n", "library-tag"],
    ["---\ntags: meta/library\n---\nText\n", "library-tag"],
    ["A paragraph #meta/repository\n", "library-tag"],
    ["* item [tags: meta/library/remote]\n", "library-tag"],
  ];
  for (const [source, id] of cases) assert.ok(ids(source).includes(id), `${id}: ${JSON.stringify(source)} gave ${JSON.stringify(ids(source))}`);
});

test("exotic: refuses fences in a code widget's language and text that custom syntax reads", () => {
  const ctx = { ...KNOWN, codeWidgets: ["chart"], customSyntax: [{ name: "Note", startMarker: "%%", mode: "inline" }] };
  assert.ok(ids("```chart\nx\n```\n", ctx).includes("code-widget"));
  assert.ok(ids("Text %% here.\n", ctx).includes("custom-syntax"));
  assert.deepEqual(ids("```js\nx\n```\n", ctx), []);
});

test("exotic: a data block with its own tag may hold no `$`; a plain data block and text may", () => {
  assert.deepEqual(ids("```#thing\na: \"text\"\nb: 2\n```\n"), []);
  assert.deepEqual(ids("```data\na: \"$\"\n```\n"), []);
  assert.deepEqual(ids("Costs $5, see `#meta/library` in code.\n\n```\n#meta/library\n```\n"), []);
  // What an edit adds: a block the page held before is not refused again.
  const before = "```#thing\na: \"$\"\n```\n";
  assert.deepEqual(added(findExotic(before + "\nMore.\n", KNOWN).found, findExotic(before, KNOWN).found), []);
});

test("exotic: unknown libraries leave the result unknown", () => {
  assert.notEqual(findExotic("Text\n", {}).unknown, null);
  assert.equal(findExotic("Text\n", KNOWN).unknown, null);
});

test("exotic: what an edit adds is compared with the page before it", () => {
  const before = findExotic("![[Page@12]]\n", KNOWN).found;
  const after = findExotic("![[Page@12]]\n\nMore.\n", KNOWN).found;
  assert.deepEqual(added(after, before), []);
  assert.equal(added(findExotic("![[Page@12]]\n![[Other@3]]\n", KNOWN).found, before).length, 1);
});

test("frontmatter: read as SilverBullet reads it", () => {
  assert.deepEqual(sbFrontmatter("---\na: 1\n---\nText"), { from: 0, to: 12 });
  assert.equal(sbFrontmatter("---\na: 1\nText"), null);
  assert.equal(sbFrontmatter("Text\n---\na\n---\n"), null);
  assert.equal(withoutFrontmatter("---\na\n---\nb").length, "---\na\n---\nb".length);
});

test("code is code: on a page with none of the constructs, an expression in code passes", () => {
  for (const page of [`Intro.\n\nText and \`${REFUSED}\` after.\n`, `Intro.\n\n\`\`\`lua\n${REFUSED}\n\`\`\`\n`, `Intro.\n\n    ${REFUSED}\n`]) {
    const r = shown(page);
    assert.equal(r.codeIsCode, true, page);
    assert.deepEqual(r.findings, [], page);
  }
});

test("code is code: outside code, and in data blocks, an expression is still judged", () => {
  for (const page of [`Text ${REFUSED}\n`, `\`\`\`#data\nx: "${REFUSED}"\n\`\`\`\n`, `---\nx: "${REFUSED}"\n---\nText\n`]) {
    assert.ok(shown(page).findings.length > 0, page);
  }
});

test("code is code: with a construct on the page, or libraries not known, code is judged", () => {
  const code = `Text and \`${REFUSED}\` after.\n`;
  assert.ok(shown(`${code}\n![[Page@12]]\n`).findings.length > 0);
  assert.equal(shown(code, { major: 3, libraryRoots: [] }).codeIsCode, false);
  assert.ok(shown(code, { major: 3, libraryRoots: [] }).findings.length > 0);
});

test("code is code: an edit reports only the constructs it adds", () => {
  const before = "![[Page@12]]\n";
  assert.deepEqual(shown(`${before}More.\n`, KNOWN, before).exotic, []);
  assert.equal(shown(`${before}![[Other@1]]\n`, KNOWN, before).exotic.length, 1);
});

test("anchors: a dollar sign before a digit is no anchor", () => {
  assert.deepEqual(shown("It costs $5 and $10.\n").findings, []);
});

test("library syntax: reads code widgets and custom syntax defined with literals", () => {
  const page = (lua: string) => `# Lib\n\n\`\`\`space-lua\n${lua}\n\`\`\`\n`;
  assert.deepEqual(librarySyntax(page('codeWidget.define { language = "chart", render = function() end }')), { codeWidgets: ["chart"], customSyntax: [] });
  assert.deepEqual(librarySyntax(page('syntax.define { name = "N", startMarker = "%%", endMarker = "%%", mode = "inline" }')), {
    codeWidgets: [],
    customSyntax: [{ name: "N", startMarker: "%%", mode: "inline" }],
  });
  assert.ok("error" in librarySyntax(page("local l = 'chart'\ncodeWidget.define { language = l }")));
  assert.ok("error" in librarySyntax(page("local k = 'codeWidgets'\nconfig.set(k, {})")));
  assert.ok("error" in librarySyntax(page("local c = codeWidget\nc.define { language = 'x' }")));
});

test("library syntax: a function defined on another table, and a local of the same name, are no use of the APIs", () => {
  const page = (lua: string) => `# Lib\n\n\`\`\`space-lua\n${lua}\n\`\`\`\n`;
  const none = { codeWidgets: [], customSyntax: [] };
  assert.deepEqual(librarySyntax(page("X = X or {}\nfunction X.config() return config.get('x') end\nfunction X.views.config() end\nfunction X:syntax() end")), none);
  assert.deepEqual(librarySyntax(page("local function build()\n  local config = { type = 'bar' }\n  config.data = 1\n  return config\nend\nconfig.define('x', {})")), none);
  assert.deepEqual(librarySyntax(page("local function f(config) return config end")), none);
  assert.deepEqual(librarySyntax(page("for _, codeWidget in ipairs({}) do print(codeWidget) end")), none);
  // Outside the local's scope the name is the API again.
  assert.ok("error" in librarySyntax(page("do local config = {} end\nreturn config")));
  assert.ok("error" in librarySyntax(page("local config = config\nconfig.set('codeWidgets', {})")), "a local initialised from the API is read as a use of it");
  // Defining a function on the API's own tables is still read as a change of them.
  assert.ok("error" in librarySyntax(page("function config.set() end")));
  assert.ok("error" in librarySyntax(page("function codeWidget.render2() end")));
});

test("code is code: code that the index or another page reaches is still judged", () => {
  for (const page of [`* item \`${REFUSED}\`\n`, `# Heading \`${REFUSED}\`\n`, `Text with #tag and \`${REFUSED}\`\n`, `| a | \`${REFUSED}\` |\n`]) {
    assert.ok(shown(`Intro.\n\n${page}`).findings.length > 0, page);
  }
});

test("code is code: a page another page transcludes by position or line has its code judged", () => {
  const page = `Intro.\n\n\`\`\`\n${REFUSED}\n\`\`\`\n`;
  assert.deepEqual(shown(page).findings, []);
  const cut = analyseShown(page, "Notes/Page", allow, 2000, { ...KNOWN, cutPages: ["Notes/Page.md"] });
  assert.equal(cut.codeIsCode, false);
  assert.ok(cut.findings.length > 0);
});

test("exotic: refuses a backtick inside superscript or subscript", () => {
  assert.ok(ids("x ^a`b^ y\n").includes("inline-backtick"));
  assert.ok(ids("x ~a`b~ y\n").includes("inline-backtick"));
  assert.deepEqual(ids("x^2^ and H~2~O and `code` here\n"), []);
});
