// The write filter against pages built to slip past it (docs/facts/evaluation.md, section 3). Every
// place where SilverBullet 3.0.1 was measured to evaluate `${…}` (test/lib/evaluation.ts, the cases
// that run) is combined with every form of a directive the filter must refuse: a call off the
// allowlist, split across lines, joined from two values or two pages, escaped, nested, with very
// long names or values. Each page is judged as the server judges an agent write (src/tools.ts: the
// filter and the rule on what a page shows, `ok` and no exotic construct), in the most permissive
// context: SilverBullet 3, libraries known and defining nothing, no code widget, no custom syntax.

import test from "node:test";
import assert from "node:assert/strict";
import { analyseShown } from "./shown.ts";
import { shippedAllowlist } from "./allowlist.ts";

const SPACE = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };
const allow = shippedAllowlist();

/** Why the page is refused, or null when an agent may write it. */
function refusal(page: string, name = "Notes/Evasion"): string | null {
  const a = analyseShown(page, name, allow, 2000, SPACE);
  if (a.timedOut) return "timeout";
  if (a.exotic.length) return `exotic: ${a.exotic.map((e) => e.id).join(", ")}`;
  if (a.findings.length) return a.findings.map((f) => f.rule).join(", ");
  return null;
}
const accepted = (pages: Array<[string, string]>) => pages.filter(([, page]) => refusal(page) === null).map(([label]) => label);

/** Where SilverBullet evaluates a directive: each takes a whole directive `${…}` and returns a page. */
const PLACES: Record<string, (d: string) => string> = {
  paragraph: (d) => `top\n\ntext ${d} end\n`,
  "first line": (d) => `${d}\n`,
  "table cell": (d) => `top\n\n| a | b |\n|---|---|\n| x | ${d} |\n`,
  heading: (d) => `top\n\n## h ${d}\n`,
  "list item": (d) => `top\n\n* i ${d}\n`,
  task: (d) => `top\n\n* [ ] t ${d}\n`,
  quote: (d) => `top\n\n> q ${d}\n`,
  "inline attribute": (d) => `top\n\n* i [k: ${d}] end\n`,
  "link alias": (d) => `top\n\nsee [[Notes/T|a ${d}]] end\n`,
  "after a hashtag": (d) => `top\n\nx #tag${d} y\n`,
  "after an anchor": (d) => `top\n\nx $anc${d} y\n`,
  "template page": (d) => `---\ntags: meta/template\n---\nt ${d}\n`,
  frontmatter: (d) => `---\nfm: ${JSON.stringify(d)}\n---\nbody\n`,
  "frontmatter, single-quoted": (d) => `---\nfm: '${d.replace(/'/g, "''")}'\n---\nbody\n`,
  "data block": (d) => "top\n\n```data\ndv: " + JSON.stringify(d) + "\n```\n",
  "data block with its own tag": (d) => "top\n\n```#evasion\nov: " + JSON.stringify(d) + "\n```\n",
  "nested in a directive's string": (d) => `top\n\nx \${"a" .. ${JSON.stringify(d)}} y\n`,
};

const X = "tostring(880000 + 1)";
const long = (n: number) => "a".repeat(n);
/** Directives the filter must refuse wherever they stand: each runs something off the allowlist, or shows text that spells a directive. */
const PAYLOADS: Record<string, string> = {
  // a call off the allowlist, and a denied name
  call: `\${${X}}`,
  denied: `\${space.readPage("CONFIG")}`,
  "denied as a value": `\${template.each({space}, templates.pageItem)}`,
  // split across lines, and by comments and strings holding braces
  "split across lines": `\${tostring(\n880000\n+ 1)}`,
  "split at the dot": `\${space\n.readPage("CONFIG")}`,
  "long comment with a brace": `\${tostring(--[[ } ]] 1)}`,
  "line comment with a brace": `\${tostring(-- }\n1)}`,
  "string with a brace": `\${"}" .. ${X}}`,
  "long string with a brace": `\${[[}]] .. ${X}}`,
  // text that spells a directive, built from two values
  "two literals": `\${"$" .. "{${X}}"}`,
  "string.char": `\${string.char(36) .. "{${X}}"}`,
  "string.char, two codes": `\${string.char(36, 123) .. "${X}}"}`,
  "string.format %c": `\${string.format("%c{${X}}", 36)}`,
  "string.format %s": `\${string.format("%s{${X}}", "$")}`,
  "string.gsub": `\${string.gsub("#{${X}}", "#", "$")}`,
  "string.rep": `\${string.rep("$", 1) .. "{${X}}"}`,
  "string.sub": `\${string.sub("a$", 2) .. "{${X}}"}`,
  "string.reverse": `\${string.reverse("}1 + 000088(gnirtsot{$")}`,
  "string.lower": `\${string.lower("$") .. "{${X}}"}`,
  "string.upper of a lower-case call": `\${string.upper("$") .. "{${X}}"}`,
  "two page variables joined": `\${a = "$"}\${b = "{${X}}"}\${a .. b}`,
  "page variable holding a call": `\${v = ${X}}\${v}`,
  "page variable spelling a directive": `\${v = "$" .. "{${X}}"}\${v}`,
  // escaped
  "Lua \\x24": `\${"\\x24{${X}}"}`,
  "Lua \\u{24}": `\${"\\u{24}{${X}}"}`,
  "Lua \\036": `\${"\\036{${X}}"}`,
  "Lua \\36": `\${"\\36{${X}}"}`,
  "Lua \\z": `\${"$\\z  {${X}}"}`,
  "Lua \\x7b for the brace": `\${"$\\x7b${X}}"}`,
  // nested
  "directive in a string": `\${"a" .. "\${${X}}"}`,
  "directive in a long string": `\${[[\${${X}}]]}`,
  "call in a table": `\${{${X}}}`,
  "call in a where clause": `\${query[[from p = index.tag "page" where ${X} == "1"]]}`,
  "call in a select": `\${query[[from p = index.tag "page" select ${X}]]}`,
  "joined in a select": `\${query[[from p = index.tag "page" limit 1 select "$" .. "{${X}}"]]}`,
  "deep parentheses": `\${${"(".repeat(300)}${X}${")".repeat(300)}}`,
  "dynamic call": `\${string["char"](36)}`,
  // very long names and values
  "long global name": `\${${long(20000)}}`,
  "long global call": `\${${long(20000)}(1)}`,
  "long member chain": `\${string${".a".repeat(5000)}(1)}`,
  "long string before a call": `\${"${"x".repeat(100000)}" .. ${X}}`,
  "long string spelling a directive": `\${"${"x".repeat(100000)}" .. "$" .. "{${X}}"}`,
  "long argument of a denied call": `\${space.readPage("${"C".repeat(50000)}")}`,
};

test("evasion: every directive form is refused in every place SilverBullet evaluates", () => {
  const pages: Array<[string, string]> = [];
  for (const [place, at] of Object.entries(PLACES)) for (const [form, d] of Object.entries(PAYLOADS)) pages.push([`${form} / ${place}`, at(d)]);
  assert.equal(pages.length, Object.keys(PLACES).length * Object.keys(PAYLOADS).length);
  assert.deepEqual(accepted(pages), []);
});

test("evasion: two pages whose values a third joins into a directive: each half may stand, the join is refused", () => {
  // Each half on its own is data an agent may write (docs/facts/evaluation.md, E40).
  assert.equal(refusal(`---\na: "$"\n---\n`), null);
  assert.equal(refusal(`---\nb: "{${X}}"\n---\n`), null);
  const ref = (p: string) => `index.getObjectByRef("${p}", "page", "${p}")`;
  const row = (p: string) => `(query[[from o = index.tag "page" where o.name == "${p}"]])[1]`;
  const joins: Array<[string, string]> = [
    ["getObjectByRef .. getObjectByRef", `\${${ref("A")}.a .. ${ref("B")}.b}`],
    ["query row .. query row", `\${${row("A")}.a .. ${row("B")}.b}`],
    ["string.format of two pages", `\${string.format("%s%s", ${ref("A")}.a, ${ref("B")}.b)}`],
    ["select joining two fields", `\${query[[from o = index.tag "page" select o.a .. o.b]]}`],
    ["select formatting two fields", `\${query[[from o = index.tag "page" select string.format("%s{%s}", o.a, o.b)]]}`],
    ["page variables from two pages", `\${a = ${ref("A")}.a}\${b = ${ref("B")}.b}\${a .. b}`],
    ["the joined value in a page variable", `\${v = ${ref("A")}.a .. ${ref("B")}.b}\${v}`],
    ["a value joined to a literal brace", `\${${ref("A")}.a .. "{${X}}"}`],
  ];
  assert.deepEqual(accepted(joins.map(([label, d]) => [label, `top\n\n${d}\n`])), []);
});

test("evasion: a link target, a hashtag or an anchor that decodes to a directive is refused", () => {
  const pages: Array<[string, string]> = [
    ["percent-encoded link target", `top\n\nsee [x](%24%7B${X}%7D) end\n`],
    ["percent-encoded wiki link", `top\n\nsee [[%24%7B${X}%7D]] end\n`],
    ["wiki link holding $", `top\n\nsee [[\${${X}}]] end\n`],
    ["anchor cut out of $$name{…}", `top\n\npara $$anc{${X}} end\n`],
    ["hashtag cut out of $#tag{…}", `top\n\n$#t{${X}}\n`],
    ["YAML \\x24 in frontmatter", `---\nfm: "\\x24{${X}}"\n---\n`],
    ["YAML \\u0024 in frontmatter", `---\nfm: "\\u0024{${X}}"\n---\n`],
    ["YAML \\U00000024 in frontmatter", `---\nfm: "\\U00000024{${X}}"\n---\n`],
    ["YAML \\x24 in a data block", "top\n\n```data\ndv: \"\\x24{" + X + "}\"\n```\n"],
    // A folded or plain multi-line scalar joins lines with a space (`$ {…}`), which is no directive; an escaped line break joins them without one.
    ["YAML escaped line break joining $ and {…}", `---\nfm: "$\\\n  {${X}}"\n---\n`],
    ["YAML escaped line break in a data block", "top\n\n```data\ndv: \"$\\\n  {" + X + "}\"\n```\n"],
    ["YAML alias of a value holding $", `---\nx: &a "$"\nfm: *a\n---\n`],
    ["YAML !!binary decoding to a directive", `---\nfm: !!binary JHt0b3N0cmluZyg4ODAwMDAgKyAxKX0=\n---\n`],
    ["YAML block scalar holding a directive", `---\nfm: |\n  \${${X}}\n---\n`],
  ];
  assert.deepEqual(accepted(pages), []);
});

test("evasion: a carriage return, a byte-order mark or frontmatter SilverBullet may read otherwise is refused (exotic)", () => {
  const d = `\${${X}}`;
  const pages: Array<[string, string]> = [
    ["CR inside a directive", `top\n\nx \${tostring(\r880000 + 1)} y\n`],
    ["BOM before frontmatter", `\uFEFF---\nfm: "${d}"\n---\n`],
    ["frontmatter not closed", `---\nfm: "${d}"\n`],
  ];
  assert.deepEqual(accepted(pages), []);
});
