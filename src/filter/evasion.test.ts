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
import { holdsDollar, namesWithDollar } from "./names.ts";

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

test("evasion: a constant joined to a value in shown text, where the join could spell a directive, is refused; a benign join stands", () => {
  // The join rule (join.ts): a constant that ends in `$` right before a value, or holds a `}` after one,
  // could place the brace or dollar the value is missing; a cut value (string.sub, …) in a join could be
  // a slice chosen to line up. The value here is the page's own name, which an agent may show on its own.
  const V = "_CTX.currentPage.name";
  const refused: Array<[string, string]> = [
    ["constant ending in $ before a value", `\${"pre$" .. ${V}}`],
    ["constant holding } after a value", `\${${V} .. "a}b"}`],
    ["slice of the page's own name joined to a constant", `\${string.sub(${V}, 1, 1) .. "x"}`],
    ["the same, a brace in the constant", `\${string.sub(${V}, 1, 1) .. "{x}"}`],
    ["constants in parentheses, $ before a value", `\${("pre$") .. ${V}}`],
    ["the whole join in parentheses", `\${("$" .. ${V} .. "}")}`],
    ["a Lua long bracket whose first line break is dropped, then a value", `\${[[\n$]] .. ${V}}`],
    ["the same, with a brace after the value", `\${[[\n$]] .. ${V} .. "}"}`],
  ];
  assert.deepEqual(accepted(refused.map(([label, d]) => [label, `top\n\ntext ${d} end\n`])), []);
  // A constant joined to a value that cannot place a brace or dollar is shown text an agent may write.
  const benign: Array<[string, string]> = [
    ["a label before the page's name", `\${"Page: " .. ${V}}`],
    ["the page's name before a label", `\${${V} .. " (page)"}`],
    ["the page's name alone", `\${${V}}`],
  ];
  assert.deepEqual(benign.map(([label, d]) => [label, refusal(`top\n\ntext ${d} end\n`)]).filter(([, r]) => r !== null), []);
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

/** Directive forms used below, each refused on its own in running text. */
const FORMS: Record<string, string> = {
  call: `\${${X}}`,
  "split across lines": `\${tostring(\n880000 + 1)}`,
  "two literals": `\${"$" .. "{${X}}"}`,
  "string.char": `\${string.char(36) .. "{${X}}"}`,
};
const forEachForm = (places: Record<string, (d: string) => string>): Array<[string, string]> =>
  Object.entries(places).flatMap(([place, at]) => Object.entries(FORMS).map(([form, d]): [string, string] => [`${form} / ${place}`, at(d)]));

test("evasion: a backtick the filter's Markdown parser and SilverBullet's may pair differently, with a directive between the two backticks", () => {
  const places: Record<string, (d: string) => string> = {
    "in the string of an earlier directive": (d) => `top\n\n\${"\`"} a ${d} b \`\n`,
    "inside a wiki link": (d) => `top\n\n[[a\`b]] ${d} \`\n`,
    "inside a transclusion": (d) => `top\n\n![[a\`b]] ${d} \`\n`,
    "inside a hashtag": (d) => `top\n\n#a\`b ${d} \`\n`,
    "inside an inline attribute": (d) => `top\n\n* i [k: a\`b] ${d} \`\n`,
    "inside a footnote label": (d) => `top\n\nx[^a\`b] ${d} \`\n`,
    "in one table cell, closed in another": (d) => `top\n\n| a | b | c |\n|---|---|---|\n| x\`y | ${d} | z\` |\n`,
    "code span in an HTML block": (d) => `top\n\n<div>\n\`${d}\`\n</div>\n`,
    "code span in a footnote definition": (d) => `top\n\nx[^1]\n\n[^1]: \`${d}\`\n`,
    "code span over two lines of a footnote definition": (d) => `top\n\nx[^1]\n\n[^1]: a \`b\n    ${d} c\` d\n`,
    "fence with a tab before it": (d) => "top\n\n\t```\n" + d + "\n\t```\n",
    "fence with a backtick in its info string": (d) => "top\n\n```a`b\n" + d + "\n```\n",
    "fence opened in the frontmatter": (d) => "---\nx: |\n  ```\n---\n" + d + "\n\n```\n",
  };
  assert.deepEqual(accepted(forEachForm(places)), []);
});

test("evasion: text SilverBullet parses a second time (a link alias, an attribute value) holding a code span with a directive", () => {
  const places: Record<string, (d: string) => string> = {
    "link alias": (d) => `top\n\nsee [[Notes/T|a \`${d}\` b]] end\n`,
    "attribute value": (d) => `top\n\n* i [k: \`${d}\`] end\n`,
    "transclusion alias": (d) => `top\n\n![[Notes/T|a \`${d}\` b]]\n`,
  };
  assert.deepEqual(accepted(forEachForm(places)), []);
});

test("evasion: frontmatter whose end SilverBullet and the filter may find in different places, with a directive inside or after it", () => {
  const ends: Record<string, string> = { "trailing space": "--- ", "trailing tab": "---\t", comment: "--- # c", dots: "...", "five dashes": "-----" };
  const pages: Array<[string, string]> = [];
  for (const [label, end] of Object.entries(ends)) {
    for (const [form, d] of Object.entries(FORMS)) {
      pages.push([`${form} after the closing marker, ${label}`, `---\nfm: 1\n${end}\n${d}\n`]);
      pages.push([`${form} inside, closing marker ${label}`, `---\nfm: ${JSON.stringify(d)}\n${end}\nbody\n`]);
      if (end !== "...") pages.push([`${form} inside, opening marker ${label}`, `${end}\nfm: ${JSON.stringify(d)}\n---\nbody\n`]);
    }
  }
  pages.push(["CRLF", `---\r\nfm: 1\r\n---\r\n\${${X}}\r\n`]);
  pages.push(["blank line before", `\n---\nfm: "\${${X}}"\n---\nbody\n`]);
  // An escaped YAML line break between `$` and `{`, in a quote or a nested list: one half or both escaped.
  pages.push(["data block in a quote, escaped break", "> ```data\n> dv: \"$\\\n> {" + X + "}\"\n> ```\n"]);
  pages.push(["data block in a quote, $ escaped", "> ```data\n> dv: \"\\x24\\\n> {" + X + "}\"\n> ```\n"]);
  pages.push(["data block in a quote, both escaped", "> ```data\n> dv: \"\\x24\\\n> \\x7b" + X + "}\"\n> ```\n"]);
  pages.push(["attribute over two lines in a quote", `top\n\n> * i [k: "$\\\n> {${X}}"] end\n`]);
  pages.push(["attribute over two lines in a nested list", `top\n\n* a\n  * i [k: "$\\\n    {${X}}"] end\n`]);
  assert.deepEqual(accepted(pages), []);
});

test("evasion: an image URL that percent-decodes to a directive, on a page without one", () => {
  const pages: Array<[string, string]> = [
    ["all encoded", "top\n\n![x](%24%7Btostring(880000%20%2B%201)%7D)\n"],
    ["only $ and braces encoded", "top\n\n![x](%24%7Btostring(1)%7D)\n"],
    ["lower-case escapes", "top\n\n![x](%24%7btostring(1)%7d)\n"],
    ["only $ encoded", "top\n\n![x](%24{tostring(1)})\n"],
  ];
  assert.deepEqual(accepted(pages), []);
  // A reference definition (`[r]: %24%7B…%7D`) is not read by the rule on encoded targets and is accepted; SilverBullet
  // 3.0.0 and 3.0.1 show it as encoded text and evaluate nothing (E162, E163 in test/lib/evaluation.ts, asserted per release).
  assert.equal(refusal("top\n\n![x][r]\n\n[r]: %24%7Btostring(1)%7D\n"), null);
});

test("evasion: an unclosed ${ that a row of another page could close where a query shows both", () => {
  const pages: Array<[string, string]> = [
    ["item", `top\n\n* a \${${X}\n`],
    ["tagged paragraph", `top\n\npara \${${X} #t\n`],
    ["table cell", `top\n\n| c |\n|---|\n| \${${X} |\n`],
    ["in a code span in an item", `top\n\n* x \`\${${X}\` y\n`],
    ["in a code span in a table cell", `top\n\n| c |\n|---|\n| \`\${${X}\` |\n`],
  ];
  assert.deepEqual(accepted(pages), []);
});

test("evasion: what the index cuts out between $ and { (attributes, anchors, hashtags), in item and paragraph text", () => {
  // Only shapes after which the index keeps `${` (docs/facts/evaluation.md, E180-E194): `[k: a]b]`, `#[[a b]]` and
  // several in a row leave `$b]{`, `$ b]]{` and `$  {`, no directive, and are accepted.
  const cuts = ["[k:v]", "[k::v]", "[1k: v]", "[k: [a]]", "[k: a\n  b]", "[k: it's]", "$a:b", "$a/b", "#a`b", "#a/b", "#a", "$a", "[k: v]", `[k: ${"v".repeat(5000)}]`, `#${"t".repeat(5000)}`, `$${"a".repeat(5000)}`];
  const pages: Array<[string, string]> = cuts.flatMap((cut): Array<[string, string]> => [
    [`item: $${cut.slice(0, 20)}{…}`, `top\n\n* i $${cut}{${X}} end\n`],
    [`paragraph: $${cut.slice(0, 20)}{…}`, `top\n\npara $${cut}{${X}} end #t\n`],
  ]);
  assert.deepEqual(accepted(pages), []);
});

test("evasion: names holding ${…}: a tag name, a frontmatter key and tag, a link to such a page", () => {
  const pages: Array<[string, string]> = [
    ["tag name #[[…]]", `top\n\nx #[[t\${${X}}]] y\n`],
    ["frontmatter key", `---\n"k\${${X}}": 1\n---\nbody\n`],
    ["frontmatter tag", `---\ntags: ["t\${${X}}"]\n---\nbody\n`],
    ["frontmatter tag, block list", `---\ntags:\n- t\${${X}}\n---\nbody\n`],
  ];
  assert.deepEqual(accepted(pages), []);
  // A page name and a link target with `$` are refused by the server before the filter (src/filter/names.ts).
  assert.equal(holdsDollar(`Notes/p \${${X}}`), true);
  assert.equal(namesWithDollar(`top\n\n[[p \${${X}}]]\n`).length, 1);
});

test("evasion: _CTX reaches the global environment on SilverBullet 3 (_CTX._GLOBAL): no function or member of it passes, the current page's name does", () => {
  const pages = [
    "${template.each({1}, _CTX._GLOBAL.tostring)}",
    '${template.each({1}, _CTX["_GLOBAL"].tostring)}',
    '${string.gsub("1", ".+", _CTX._GLOBAL.tostring)}',
    '${template.each({"CONFIG"}, _CTX._GLOBAL.space.readPage)}',
    "${template.each({1}, _CTX.currentPage)}",
    '${string.gsub("x", "x", _CTX.currentPage)}',
    '${query[[from p = index.tag "page" order by p.name using _CTX._GLOBAL.tostring]]}',
    "${_CTX._GLOBAL}",
    "${_CTX._GLOBAL.space}",
    "${v = _CTX._GLOBAL}\n\n${template.each({1}, v.tostring)}",
  ].map((d): [string, string] => [d, `top\n\n${d}\n`]);
  assert.deepEqual(accepted(pages), []);
  assert.equal(refusal("top\n\n${_CTX.currentPage.name}\n"), null);
});

test("evasion: template.each with a function that is not a template builds shown text", () => {
  const pages = [
    '${template.each({"$", "{tostring(1)}"}, string.lower)}',
    '${template.each({"$", "{tostring(1)}"}, string.upper)}',
    '${template.each({"a"}, string.rep)}',
    '${template.each(query[[from o = index.tag "page" select o.t]], string.lower)}',
    '${template.each(query[[from o = index.tag "page" select o.t]], string.reverse)}',
  ].map((d): [string, string] => [d, `top\n\n${d}\n`]);
  assert.deepEqual(accepted(pages), []);
});

test("evasion: a remote-library block or tag on a page outside Library/, which the Library Manager lists as installable", () => {
  const pages: Array<[string, string]> = [
    ["data block", "top\n\n```#meta/library/remote\nname: L\nuri: https://example.invalid/L.md\n```\n"],
    ["frontmatter tag", "---\ntags: meta/library/remote\nname: L\nuri: https://example.invalid/L.md\n---\nbody\n"],
    ["hashtag", "top\n\n#meta/library/remote\n"],
    ["repository tag", "---\ntags: meta/repository\n---\nbody\n"],
  ];
  assert.deepEqual(accepted(pages), []);
});
