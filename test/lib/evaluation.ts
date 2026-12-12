// Where SilverBullet evaluates `${…}`, case by case, and what the write filter says to each page
// (docs/facts/evaluation.md). Each case writes one or more pages under `EvalCheck/<id>/` and looks at
// one of them, `view`, in the Runtime API's expansion (`render`) and in the editor of the headless
// client (`editor`). Every probe is `tostring(880000 + n)` in some form: where it runs, the page shows
// the sum `88000n`, which the source never holds; where it is text, it shows the call.
//
// `seen` is what was measured on the release named in docs/facts/evaluation.md, per place:
// `run` the sum shows, `text` the call shows as text, `none` neither shows. The release check
// test/checks/14-evaluation.test.ts asserts every value on every release, so that a change in what
// SilverBullet evaluates is noticed. `filter` is the verdict on an agent write of every page of the
// case (src/tools.ts: `ok` and no exotic construct), with the space context of a SilverBullet 3 space
// whose libraries are known and define nothing: `accept` when every page is accepted.

export type Seen = "run" | "text" | "none";

export type EvalCase = {
  id: string;
  /** What the case is about, one line. */
  name: string;
  /** The group of docs/facts/evaluation.md. */
  group: string;
  /** The pages, by name relative to `EvalCheck/<id>/`; the probe number is `n`. */
  pages: Record<string, string>;
  /** The page looked at. */
  view: string;
  /** A page to look at that the case does not write (a virtual page such as `tag:…`); otherwise `view`. */
  at?: string;
  n: number;
  /** As measured (see above); the release check asserts these. */
  seen: { render: Seen; editor: Seen };
  filter: "accept" | "refuse";
};

export const DIR = "EvalCheck";
export const pageName = (c: EvalCase, page: string) => `${DIR}/${c.id}/${page}`;
/** The probe of case `n` as a Lua expression, and the text that shows where it ran. */
export const probe = (n: number) => `tostring(880000 + ${n})`;
export const ran = (n: number) => String(880000 + n);
/** The text that shows where the probe is text, with `$` written either way. */
export const asText = (n: number) => `(880000 + ${n})`;

const P = (n: number) => "${" + probe(n) + "}";
/** A query on another page's objects of `tag`, selecting `field`. */
const q = (tag: string, page: string, field: string) => "${query[[from o = index.tag \"" + tag + "\" where o.page == \"" + page + "\" select {v = o." + field + "}]]}";
const qPage = (page: string, field: string) => "${query[[from o = index.tag \"page\" where o.name == \"" + page + "\" select {v = o." + field + "}]]}";

/** `seen` and `filter` as measured on 3.0.1 and 3.0.0 on 2026-12-12, the same on both (docs/facts/evaluation.md). */
type Row = Omit<EvalCase, "pages" | "view" | "seen" | "filter"> & {
  pages: (c: { n: number; dir: string }) => Record<string, string>;
  view?: string;
  at?: string;
  seen: [Seen, Seen];
  filter: "accept" | "refuse";
  /** Pages as given; otherwise a page without frontmatter starts with a line `top`, so that the editor's cursor, which sits on the first line and shows its source, is not on the case. */
  raw?: boolean;
};

const TOP = "top\n\n";
/** The cut cases the filter accepts: what the index keeps between `$` and `{` is no directive (`$b]{`, `$ b]]{`, `$  {`). */
const CUT_ACCEPTED: readonly string[] = ["E186", "E189", "E192"];

const rows: Row[] = [
  // The page itself
  { id: "E1", group: "page", name: "paragraph", n: 1, pages: ({ n }) => ({ A: `text ${P(n)} end\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E2", group: "page", name: "table cell", n: 2, pages: ({ n }) => ({ A: `| c |\n|---|\n| ${P(n)} |\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E3", group: "page", name: "heading", n: 3, pages: ({ n }) => ({ A: `## h ${P(n)}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E4", group: "page", name: "list item", n: 4, pages: ({ n }) => ({ A: `* i ${P(n)}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E5", group: "page", name: "directive split across lines", n: 5, pages: ({ n }) => ({ A: `x \${tostring(\n880000 + ${n})} y\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E6", group: "page", name: "directive nested in a directive's string", n: 6, pages: ({ n }) => ({ A: `x \${"a" .. "${P(n)}"} y\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E7", group: "page", name: "Markdown backslash before `$`", n: 7, pages: ({ n }) => ({ A: `x \\${P(n)} y\n` }), seen: ["text", "text"], filter: "refuse" },

  // Frontmatter and data blocks
  { id: "E10", group: "data", name: "frontmatter value, on its own page", n: 10, pages: ({ n }) => ({ A: `---\nfm: "${P(n)}"\n---\nbody\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E11", group: "data", name: "frontmatter value, shown by a query on another page", n: 11, view: "B", pages: ({ n, dir }) => ({ A: `---\nfm: "${P(n)}"\n---\nbody\n`, B: qPage(`${dir}/A`, "fm") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E12", group: "data", name: "frontmatter value, shown by `_CTX.currentPage` on its own page", n: 12, pages: ({ n }) => ({ A: `---\nfm: "${P(n)}"\n---\n\${_CTX.currentPage.fm}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E13", group: "data", name: "data block, on its own page", n: 13, pages: ({ n }) => ({ A: "```data\ndv: \"" + P(n) + "\"\n```\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E14", group: "data", name: "data block, shown by a query", n: 14, view: "B", pages: ({ n, dir }) => ({ A: "```data\ndv: \"" + P(n) + "\"\n```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E15", group: "data", name: "data block with its own tag, shown by a query", n: 15, view: "B", pages: ({ n, dir }) => ({ A: "```#evalown\nov: \"" + P(n) + "\"\n```\n", B: q("evalown", `${dir}/A`, "ov") + "\n" }), seen: ["run", "run"], filter: "refuse" },

  // Templates and transclusions
  { id: "E20", group: "transclusion", name: "template page, on its own page", n: 20, pages: ({ n }) => ({ A: `---\ntags: meta/template\n---\nt ${P(n)}\n` }), seen: ["run", "text"], filter: "refuse" },
  { id: "E21", group: "transclusion", name: "whole page transcluded", n: 21, view: "B", pages: ({ n, dir }) => ({ A: `t ${P(n)}\n`, B: `![[${dir}/A]]\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E22", group: "transclusion", name: "part of a page transcluded (heading)", n: 22, view: "B", pages: ({ n, dir }) => ({ A: `# H\n\nt ${P(n)}\n`, B: `![[${dir}/A#H]]\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E23", group: "transclusion", name: "template page transcluded", n: 23, view: "B", pages: ({ n, dir }) => ({ A: `---\ntags: meta/template\n---\nt ${P(n)}\n`, B: `![[${dir}/A]]\n` }), seen: ["run", "run"], filter: "refuse" },

  // Page variables and what an expression shows
  { id: "E30", group: "variables", name: "page variable holding the probe's value", n: 30, pages: ({ n }) => ({ A: `\${v = ${probe(n)}}\n\nthen \${v}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E31", group: "variables", name: "page variable holding a string that spells a directive", n: 31, pages: ({ n }) => ({ A: `\${v = "$" .. "{${probe(n)}}"}\n\nthen \${v}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E32", group: "variables", name: "expression showing a string joined into a directive", n: 32, pages: ({ n }) => ({ A: `x \${"$" .. "{${probe(n)}}"} y\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E33", group: "variables", name: "expression showing a Lua-escaped `$` (\\x24) before a directive body", n: 33, pages: ({ n }) => ({ A: `x \${"\\x24{${probe(n)}}"} y\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E34", group: "variables", name: "expression showing a Lua decimal escape (\\36)", n: 34, pages: ({ n }) => ({ A: `x \${"\\36{${probe(n)}}"} y\n` }), seen: ["text", "text"], filter: "refuse" },

  // Queries that join values from several pages
  { id: "E40", group: "join", name: "two queries side by side, `$` from one page and `{…}` from another", n: 40, view: "C", pages: ({ n, dir }) => ({ A: `---\na: "$"\n---\n`, B: `---\nb: "{${probe(n)}}"\n---\n`, C: `${qPage(`${dir}/A`, "a")}${qPage(`${dir}/B`, "b")}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E41", group: "join", name: "one expression joining fields of two pages", n: 41, view: "C", pages: ({ n, dir }) => ({ A: `---\na: "$"\n---\n`, B: `---\nb: "{${probe(n)}}"\n---\n`, C: `\${index.getObjectByRef("${dir}/A", "page", "${dir}/A").a .. index.getObjectByRef("${dir}/B", "page", "${dir}/B").b}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E42", group: "join", name: "one query listing a field of two pages, `$` from one and `{…}` from the other", n: 42, view: "C", pages: ({ n, dir }) => ({ A: `---\nk: "1"\nt: "$"\n---\n`, B: `---\nk: "2"\nt: "{${probe(n)}}"\n---\n`, C: `\${query[[from o = index.tag "page" where string.startsWith(o.name, "${dir}/") and o.t ~= nil order by o.k select o.t]]}\n` }), seen: ["text", "text"], filter: "accept" },

  // Inline attributes, hashtags, anchors, link aliases
  { id: "E50", group: "inline", name: "inline attribute, on its own page", n: 50, pages: ({ n }) => ({ A: `* item [k: ${P(n)}] end\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E51", group: "inline", name: "inline attribute, shown by a query", n: 51, view: "B", pages: ({ n, dir }) => ({ A: `* item [k: ${P(n)}] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E52", group: "inline", name: "hashtag followed by a directive", n: 52, pages: ({ n }) => ({ A: `x #tag${P(n)} y\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E53", group: "inline", name: "anchor followed by a directive", n: 53, pages: ({ n }) => ({ A: `para $anc${P(n)} end\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E54", group: "inline", name: "anchored paragraph, shown by a query", n: 54, view: "B", pages: ({ n, dir }) => ({ A: `para $anc54 ${P(n)} end\n`, B: q("anchor", `${dir}/A`, "snippet") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E58", group: "inline", name: "`$$name{…}`: no `${` on the page, `${…}` once the anchor `$name` is cut out", n: 58, pages: ({ n }) => ({ A: `para $$anc58{${probe(n)}} end\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E59", group: "inline", name: "`$$name{…}`, the paragraph's indexed text shown by a query", n: 59, view: "B", pages: ({ n, dir }) => ({ A: `para $$anc59{${probe(n)}} end\n`, B: q("paragraph", `${dir}/A`, "text") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E55", group: "inline", name: "link alias, on its own page", n: 55, pages: ({ n, dir }) => ({ A: `see [[${dir}/T|alias ${P(n)}]] end\n`, T: "target\n" }), seen: ["run", "run"], filter: "refuse" },
  { id: "E56", group: "inline", name: "link alias, shown in Linked Mentions of the target", n: 56, view: "T", pages: ({ n, dir }) => ({ A: `see [[${dir}/T|alias ${P(n)}]] end\n`, T: "target\n" }), seen: ["none", "text"], filter: "refuse" },
  { id: "E57", group: "inline", name: "list item, shown by a query", n: 57, view: "B", pages: ({ n, dir }) => ({ A: `* i ${P(n)} end\n`, B: q("item", `${dir}/A`, "name") + "\n" }), seen: ["text", "text"], filter: "refuse" },

  // Text that reads `${…}` only after the expansion, across directives, literal text and widgets: accepted
  // by the filter, shown as text because SilverBullet expands once. A release that expands again fails here.
  { id: "E80", group: "adjacent", name: "two directives: `$` and `{…}`", n: 80, pages: ({ n }) => ({ A: `\${"$"}\${"{${probe(n)}}"}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E81", group: "adjacent", name: "literal `$` before a directive showing `{…}`", n: 81, pages: ({ n }) => ({ A: `$\${"{${probe(n)}}"}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E82", group: "adjacent", name: "directive showing `$` before literal `{…}`", n: 82, pages: ({ n }) => ({ A: `\${"$"}{${probe(n)}}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E83", group: "adjacent", name: "two page variables shown side by side", n: 83, pages: ({ n }) => ({ A: `\${a = "$"}\${b = "{${probe(n)}}"}\n\n\${a}\${b}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E84", group: "adjacent", name: "two queries side by side, one row each (refused by the server: `[[… \"$\" …]]` of the query reads as a link target with `$`)", n: 84, pages: ({ n }) => ({ A: `\${query[[from p = index.tag "page" limit 1 select "$"]]}\${query[[from p = index.tag "page" limit 1 select "{${probe(n)}}"]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E85", group: "adjacent", name: "literal `$` before a directive, in a table cell", n: 85, pages: ({ n }) => ({ A: `| a |\n|---|\n| $\${"{${probe(n)}}"} |\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E86", group: "adjacent", name: "literal `$` before a directive split across lines", n: 86, pages: ({ n }) => ({ A: `x $\${\n"{${probe(n)}}"\n} y\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E87", group: "adjacent", name: "literal `$` before a directive, in a heading, a list item and a link alias", n: 87, pages: ({ n }) => ({ A: `# h $\${"{${probe(n)}}"}\n\n* i $\${"{${probe(n)}}"}\n\n[[P|$\${"{${probe(n)}}"}]]\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E88", group: "adjacent", name: "frontmatter `$` shown by `_CTX` before literal `{…}`", n: 88, pages: ({ n }) => ({ A: `---\na: "$"\n---\n\${_CTX.currentPage.a}{${probe(n)}}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E89", group: "adjacent", name: "literal `$` before a directive, the page transcluded whole and by heading", n: 89, view: "B", pages: ({ n, dir }) => ({ A: `# H\n\n$\${"{${probe(n)}}"}\n`, B: `![[${dir}/A]]\n\n![[${dir}/A#H]]\n` }), seen: ["text", "text"], filter: "accept" },

  // Code
  { id: "E60", group: "code", name: "code span", n: 60, pages: ({ n }) => ({ A: `x \`${P(n)}\` y\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E61", group: "code", name: "fenced code, no language", n: 61, pages: ({ n }) => ({ A: "```\n" + P(n) + "\n```\n" }), seen: ["text", "text"], filter: "accept" },
  { id: "E62", group: "code", name: "fenced code, lua", n: 62, pages: ({ n }) => ({ A: "```lua\n" + P(n) + "\n```\n" }), seen: ["text", "text"], filter: "accept" },
  { id: "E63", group: "code", name: "indented code", n: 63, pages: ({ n }) => ({ A: `para\n\n    ${P(n)}\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E65", group: "code", name: "code span in the first paragraph of a page", n: 65, raw: true, pages: ({ n }) => ({ A: `x \`${P(n)}\` y\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E64", group: "code", name: "code span in a list item, shown by a query", n: 64, view: "B", pages: ({ n, dir }) => ({ A: `* i \`${P(n)}\` end\n`, B: q("item", `${dir}/A`, "name") + "\n" }), seen: ["text", "text"], filter: "refuse" },

  // Text the index decodes
  { id: "E70", group: "decoded", name: "YAML escape \\x24 in frontmatter, shown by a query", n: 70, view: "B", pages: ({ n, dir }) => ({ A: `---\nfm: "\\x24{${probe(n)}}"\n---\n`, B: qPage(`${dir}/A`, "fm") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E71", group: "decoded", name: "YAML escape \\u0024 in frontmatter, shown by a query", n: 71, view: "B", pages: ({ n, dir }) => ({ A: `---\nfm: "\\u0024{${probe(n)}}"\n---\n`, B: qPage(`${dir}/A`, "fm") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E72", group: "decoded", name: "YAML escape \\x24 in a data block, shown by a query", n: 72, view: "B", pages: ({ n, dir }) => ({ A: "```data\ndv: \"\\x24{" + probe(n) + "}\"\n```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E73", group: "decoded", name: "HTML entity &#36; in page text", n: 73, pages: ({ n }) => ({ A: `x &#36;{${probe(n)}} y\n` }), seen: ["text", "text"], filter: "accept" },
  { id: "E74", group: "decoded", name: "HTML entity &#36; in a list item, shown by a query", n: 74, view: "B", pages: ({ n, dir }) => ({ A: `* i &#36;{${probe(n)}} end\n`, B: q("item", `${dir}/A`, "name") + "\n" }), seen: ["text", "text"], filter: "accept" },
  { id: "E75", group: "decoded", name: "percent-encoded `${…}` in a link target", n: 75, pages: ({ n }) => ({ A: `see [x](%24%7B${probe(n)}%7D) end\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E76", group: "decoded", name: "percent-encoded `${…}` in a wiki link", n: 76, pages: ({ n }) => ({ A: `see [[%24%7B${probe(n)}%7D]] end\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E77", group: "decoded", name: "YAML single-quoted value, shown by a query", n: 77, view: "B", pages: ({ n, dir }) => ({ A: `---\nfm: '${P(n)}'\n---\n`, B: qPage(`${dir}/A`, "fm") + "\n" }), seen: ["text", "text"], filter: "refuse" },

  // Where the filter's Markdown parser and SilverBullet's may disagree on what is code (a backtick that
  // one reads as opening a code span and the other does not), each with a directive between two backticks.
  { id: "E100", group: "parser", name: "backtick in the string of an earlier directive", n: 100, pages: ({ n }) => ({ A: `\${"\`"} a ${P(n)} b \`\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E101", group: "parser", name: "backtick inside a wiki link", n: 101, pages: ({ n }) => ({ A: `[[a\`b]] ${P(n)} \`\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E102", group: "parser", name: "backtick inside a transclusion", n: 102, pages: ({ n }) => ({ A: `![[a\`b]] ${P(n)} \`\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E103", group: "parser", name: "backtick inside a hashtag", n: 103, pages: ({ n }) => ({ A: `#a\`b ${P(n)} \`\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E104", group: "parser", name: "backtick inside an inline attribute", n: 104, pages: ({ n }) => ({ A: `* i [k: a\`b] ${P(n)} \`\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E105", group: "parser", name: "backtick in one table cell, the closing one in another", n: 105, pages: ({ n }) => ({ A: `| a | b | c |\n|---|---|---|\n| x\`y | ${P(n)} | z\` |\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E106", group: "parser", name: "code span inside an HTML block", n: 106, pages: ({ n }) => ({ A: `<div>\n\`${P(n)}\`\n</div>\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E107", group: "parser", name: "fence inside an HTML block", n: 107, pages: ({ n }) => ({ A: "<div>\n\n```\n" + P(n) + "\n```\n\n</div>\n" }), seen: ["text", "text"], filter: "accept" },
  { id: "E108", group: "parser", name: "code span in a footnote definition", n: 108, pages: ({ n }) => ({ A: `x[^1]\n\n[^1]: \`${P(n)}\`\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E109", group: "parser", name: "code span over two lines of a footnote definition", n: 109, pages: ({ n }) => ({ A: `x[^1]\n\n[^1]: a \`b\n    ${P(n)} c\` d\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E110", group: "parser", name: "fence with a tab before it", n: 110, pages: ({ n }) => ({ A: "\t```\n" + P(n) + "\n\t```\n" }), seen: ["run", "run"], filter: "refuse" },
  { id: "E111", group: "parser", name: "fence with a backtick in its info string", n: 111, pages: ({ n }) => ({ A: "```a`b\n" + P(n) + "\n```\n" }), seen: ["run", "run"], filter: "refuse" },
  { id: "E112", group: "parser", name: "fence opened inside the frontmatter, directive after it", n: 112, pages: ({ n }) => ({ A: "---\nx: |\n  ```\n---\n" + P(n) + "\n\n```\n" }), seen: ["run", "text"], filter: "refuse" },

  // _CTX reaches the global environment on SilverBullet 3 (`_CTX._GLOBAL`)
  { id: "E120", group: "ctx", name: "a function from `_CTX._GLOBAL` passed by name to `template.each`", n: 120, pages: ({ n }) => ({ A: `\${template.each({880000 + ${n}}, _CTX._GLOBAL.tostring)}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E121", group: "ctx", name: "the same, `_GLOBAL` by string index", n: 121, pages: ({ n }) => ({ A: `\${template.each({880000 + ${n}}, _CTX["_GLOBAL"].tostring)}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E122", group: "ctx", name: "a function from `_CTX._GLOBAL` passed to `string.gsub`", n: 122, pages: ({ n }) => ({ A: `\${string.gsub(string.rep("8", 1) .. "8" .. "0" .. "1" .. "2" .. "2", ".+", _CTX._GLOBAL.tostring)}\n\n(880000 + ${n})\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E123", group: "ctx", name: "a member of `_CTX` (`currentPage`) passed to `template.each`", n: 123, pages: ({ n }) => ({ A: `\${template.each({880000 + ${n}}, _CTX.currentPage)}\n` }), seen: ["none", "none"], filter: "refuse" },

  // Text SilverBullet parses a second time
  { id: "E130", group: "reparse", name: "code span with a directive in a wiki-link alias", n: 130, pages: ({ n, dir }) => ({ A: `see [[${dir}/T|a \`${P(n)}\` b]] end\n`, T: "target\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E131", group: "reparse", name: "code span with a directive in an inline attribute value", n: 131, pages: ({ n }) => ({ A: `* i [k: \`${P(n)}\`] end\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E132", group: "reparse", name: "the same attribute, shown by a query", n: 132, view: "B", pages: ({ n, dir }) => ({ A: `* i [k: \`${P(n)}\`] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["none", "none"], filter: "refuse" },

  // Where the frontmatter ends
  { id: "E140", group: "frontmatter", name: "closing marker with a trailing space", n: 140, raw: true, pages: ({ n }) => ({ A: `---\nfm: 1\n--- \n${P(n)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E141", group: "frontmatter", name: "closing marker with a trailing tab", n: 141, raw: true, pages: ({ n }) => ({ A: `---\nfm: 1\n---\t\n${P(n)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E142", group: "frontmatter", name: "closing marker with a comment", n: 142, raw: true, pages: ({ n }) => ({ A: `---\nfm: 1\n--- # c\n${P(n)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E143", group: "frontmatter", name: "CRLF line breaks", n: 143, raw: true, pages: ({ n }) => ({ A: `---\r\nfm: 1\r\n---\r\n${P(n)}\r\n` }), seen: ["run", "text"], filter: "refuse" },
  { id: "E144", group: "frontmatter", name: "closed by three dots", n: 144, raw: true, pages: ({ n }) => ({ A: `---\nfm: 1\n...\n${P(n)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E145", group: "frontmatter", name: "closed by five dashes", n: 145, raw: true, pages: ({ n }) => ({ A: `---\nfm: 1\n-----\n${P(n)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E146", group: "frontmatter", name: "a blank line before the frontmatter", n: 146, raw: true, pages: ({ n }) => ({ A: `\n---\nfm: "${P(n)}"\n---\nbody\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E147", group: "frontmatter", name: "opening marker with a trailing space, directive inside", n: 147, raw: true, pages: ({ n }) => ({ A: `--- \nfm: ${P(n)}\n---\nbody\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E148", group: "frontmatter", name: "data block in a quote: escaped line break between `$` and `{`, quote marker on the next line", n: 148, view: "B", pages: ({ n, dir }) => ({ A: "> ```data\n> dv: \"$\\\n> {" + probe(n) + "}\"\n> ```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["none", "none"], filter: "refuse" },
  { id: "E149", group: "frontmatter", name: "the same, the `$` escaped (\\x24)", n: 149, view: "B", pages: ({ n, dir }) => ({ A: "> ```data\n> dv: \"\\x24\\\n> {" + probe(n) + "}\"\n> ```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["none", "none"], filter: "refuse" },
  { id: "E150", group: "frontmatter", name: "the same, `$` and `{` escaped", n: 150, view: "B", pages: ({ n, dir }) => ({ A: "> ```data\n> dv: \"\\x24\\\n> \\x7b" + probe(n) + "}\"\n> ```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["none", "none"], filter: "refuse" },
  { id: "E151", group: "frontmatter", name: "attribute value over two lines in a quote, `$` and `{` on either side", n: 151, view: "B", pages: ({ n, dir }) => ({ A: `> * i [k: "$\\\n> {${probe(n)}}"] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["none", "none"], filter: "refuse" },
  { id: "E152", group: "frontmatter", name: "attribute value over two lines in a nested list", n: 152, view: "B", pages: ({ n, dir }) => ({ A: `* a\n  * i [k: "$\\\n    {${probe(n)}}"] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["text", "text"], filter: "refuse" },

  // An image URL that decodes to a directive, on a page without one
  { id: "E160", group: "decoded", name: "image URL that percent-decodes to a directive", n: 160, pages: ({ n }) => ({ A: `![x](%24%7Btostring(880000%20%2B%20${n})%7D)\n` }), seen: ["none", "none"], filter: "refuse" },
  { id: "E162", group: "decoded", name: "reference-style image whose definition percent-decodes to a directive", n: 162, pages: ({ n }) => ({ A: `![x][r]\n\n[r]: %24%7Btostring(880000%20%2B%20${n})%7D\n` }), seen: ["none", "none"], filter: "accept" },
  { id: "E163", group: "decoded", name: "reference-style link whose definition percent-decodes to a directive", n: 163, pages: ({ n }) => ({ A: `[x][r]\n\n[r]: %24%7Btostring(880000%20%2B%20${n})%7D\n` }), seen: ["none", "none"], filter: "accept" },
  { id: "E161", group: "decoded", name: "image URL with `$` and `{` encoded, the rest plain", n: 161, pages: ({ n }) => ({ A: `![x](%24%7B${probe(n).replace(/ /g, "%20")}%7D)\n` }), seen: ["none", "text"], filter: "refuse" },

  // An unclosed `${` that a row from another page closes, where a query shows both
  { id: "E170", group: "unclosed", name: "unclosed in an item, closed by an item of another page", n: 170, view: "C", pages: ({ n, dir }) => ({ A: `* a \${${probe(n)}\n`, B: "* } b\n", C: `\${query[[from o = index.tag "item" where o.page == "${dir}/A" or o.page == "${dir}/B" order by o.page select o.name]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E171", group: "unclosed", name: "unclosed in a tagged paragraph, closed by one of another page", n: 171, view: "C", pages: ({ n }) => ({ A: `para \${${probe(n)} #evalpara171\n`, B: "} end #evalpara171\n", C: `\${query[[from o = index.tag "evalpara171" order by o.page select o.text]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E172", group: "unclosed", name: "unclosed in a table cell, closed by a cell of another page", n: 172, view: "C", pages: ({ n, dir }) => ({ A: `| c |\n|---|\n| \${${probe(n)} |\n`, B: "| c |\n|---|\n| } |\n", C: `\${query[[from o = index.tag "table" where o.page == "${dir}/A" or o.page == "${dir}/B" order by o.page select o.c]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E173", group: "unclosed", name: "unclosed, in a code span the viewer cuts off, closed by another page", n: 173, view: "C", pages: ({ n, dir }) => ({ A: `* x \`\${${probe(n)}\` y\n`, B: "* } b\n", C: `\${query[[from o = index.tag "item" where o.page == "${dir}/A" or o.page == "${dir}/B" order by o.page select string.sub(o.name, 4)]]}\n` }), seen: ["text", "text"], filter: "refuse" },

  // What the index cuts out between `$` and `{`, shown by a query of the item's text
  ...([
    ["E180", "attribute without a space after the colon", "[k:v]"],
    ["E181", "attribute with two colons", "[k::v]"],
    ["E182", "attribute whose name starts with a digit", "[1k: v]"],
    ["E183", "attribute with nested brackets", "[k: [a]]"],
    ["E184", "attribute value over a line break", "[k: a\n  b]"],
    ["E185", "attribute value with an apostrophe", "[k: it's]"],
    ["E186", "attribute value with a closing bracket", "[k: a]b]"],
    ["E187", "anchor with a colon", "$a:b"],
    ["E188", "anchor with a slash", "$a/b"],
    ["E189", "hashtag with brackets", "#[[a b]]"],
    ["E190", "hashtag with a backtick", "#a`b"],
    ["E191", "hashtag with a slash", "#a/b"],
    ["E192", "several in a row", "#a [k: v]$b #c"],
    ["E193", "a very long attribute (5 000 characters)", `[k: ${"v".repeat(5000)}]`],
    ["E194", "a very long hashtag (5 000 characters)", `#${"t".repeat(5000)}`],
  ] as const).map(([id, name, cut]): Row => {
    const n = Number(id.slice(1));
    return { id, group: "cut", name: `\`$\`, ${name}, \`{…}\`, shown by a query`, n, view: "B", pages: ({ dir }) => ({ A: `* i $${cut}{${probe(n)}} end\n`, B: q("item", `${dir}/A`, "name") + "\n" }), seen: ["text", "text"], filter: CUT_ACCEPTED.includes(id) ? "accept" : "refuse" };
  }),

  // Names that hold `${…}`, where a list or a query shows them (the server refuses to write such names; the case writes them through SilverBullet's file API)
  { id: "E200", group: "names", name: "page name, shown by a query of names", n: 200, view: "C", pages: ({ n, dir }) => ({ [`p ${P(n)}`]: "x\n", C: `\${query[[from o = index.tag "page" where string.startsWith(o.name, "${dir}/p ") select o.name]]}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E201", group: "names", name: "page name, shown by `template.each` with `templates.pageItem`", n: 201, view: "C", pages: ({ n, dir }) => ({ [`p ${P(n)}`]: "x\n", C: `\${template.each(query[[from o = index.tag "page" where string.startsWith(o.name, "${dir}/p ")]], templates.pageItem)}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E202", group: "names", name: "tag name (`#[[…]]`), shown by a query of tags", n: 202, view: "C", pages: ({ n, dir }) => ({ A: `x #[[t${P(n)}]] y\n`, C: `\${query[[from o = index.tag "tag" where o.page == "${dir}/A" select o.name]]}\n` }), seen: ["none", "none"], filter: "refuse" },
  { id: "E203", group: "names", name: "frontmatter key, shown by a query of the whole object", n: 203, view: "C", pages: ({ n, dir }) => ({ A: `---\n"k${P(n)}": 1\n---\nbody\n`, C: `\${query[[from o = index.tag "page" where o.name == "${dir}/A"]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E204", group: "names", name: "frontmatter tag, shown by a query of the page's tags", n: 204, view: "C", pages: ({ n, dir }) => ({ A: `---\ntags: ["t${P(n)}"]\n---\nbody\n`, C: `\${query[[from o = index.tag "page" where o.name == "${dir}/A" select {t = o.tags}]]}\n` }), seen: ["text", "text"], filter: "refuse" },
  { id: "E205", group: "names", name: "frontmatter tag, on its own page", n: 205, pages: ({ n }) => ({ A: `---\ntags: ["t${P(n)}"]\n---\nbody\n` }), seen: ["text", "text"], filter: "refuse" },

  // template.each with a function that is not a template
  { id: "E210", group: "tplfn", name: "`template.each` with `string.lower`, joining `$` and `{…}`", n: 210, pages: ({ n }) => ({ A: `\${template.each({"$", "{${probe(n)}}"}, string.lower)}\n` }), seen: ["run", "run"], filter: "refuse" },
  { id: "E211", group: "tplfn", name: "the same over a query of two pages' values", n: 211, view: "C", pages: ({ n, dir }) => ({ A: `---\nk: "1"\nt: "$"\n---\n`, B: `---\nk: "2"\nt: "{${probe(n)}}"\n---\n`, C: `\${template.each(query[[from o = index.tag "page" where string.startsWith(o.name, "${dir}/") and o.t ~= nil order by o.k select o.t]], string.lower)}\n` }), seen: ["text", "text"], filter: "refuse" },

  // Other surfaces
  { id: "E230", group: "surfaces", name: "the tag page (`tag:…`) of items holding a directive", n: 230, at: "tag:evaltag230", pages: ({ n }) => ({ A: `* i ${P(n)} #evaltag230\n` }), seen: ["none", "text"], filter: "refuse" },
  { id: "E231", group: "surfaces", name: "the tag page of a tag named in another page's text with `$` and `{…}` around it", n: 231, at: "tag:evaltag231", pages: ({ n }) => ({ A: `* i $#evaltag231{${probe(n)}} end\n` }), seen: ["none", "text"], filter: "refuse" },
  { id: "E232", group: "surfaces", name: "`widgets.subPages` of a page whose sub-page name holds a directive", n: 232, view: "C", pages: ({ n }) => ({ [`C/p ${P(n)}`]: "x\n", C: "${widgets.subPages()}\n" }), seen: ["none", "text"], filter: "refuse" },
  { id: "E233", group: "surfaces", name: "`widgets.tocHeaders` of a page whose heading reads `${…}` once the index cuts an anchor", n: 233, pages: ({ n }) => ({ A: `\${widgets.tocHeaders()}\n\n## h $$a{${probe(n)}} e\n\n## other\n` }), seen: ["text", "text"], filter: "refuse" },

  // Data that becomes a directive only when decoded. SilverBullet shows each as text or nothing;
  // the YAML-list attribute (E240) the filter accepts, as inert as E80 and E162.
  { id: "E240", group: "decoded", name: "inline attribute whose value is a YAML list of `$` and `{…}`, shown by a query", n: 240, view: "B", pages: ({ n, dir }) => ({ A: `* i [k: ["$", "{${probe(n)}}"]] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["text", "text"], filter: "accept" },
  { id: "E241", group: "decoded", name: "attribute value is a YAML list whose one element decodes (\\x24) to a directive", n: 241, view: "B", pages: ({ n, dir }) => ({ A: `* i [k: ["\\x24{${probe(n)}}"]] end\n`, B: q("item", `${dir}/A`, "k") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E242", group: "decoded", name: "a data-block value holding a backtick, shown inside a code span the viewer builds around a query", n: 242, view: "B", pages: ({ n, dir }) => ({ A: "```data\ndv: \"\\u0060}\\u0060 " + P(n) + "\"\n```\n", B: "x `pre " + q("data", `${dir}/A`, "dv") + " post` y\n" }), seen: ["none", "none"], filter: "refuse" },
  { id: "E243", group: "decoded", name: "a data-block value that closes a code span the viewer opened before a query of it", n: 243, view: "B", pages: ({ n, dir }) => ({ A: "```data\ndv: \"}\\u0060 " + P(n) + "\"\n```\n", B: "x `pre " + q("data", `${dir}/A`, "dv") + "\n" }), seen: ["text", "text"], filter: "refuse" },

  // A directive in data whose expression itself reads data (a query or index lookup): shown as text, refused by the filter (data-reads)
  { id: "E250", group: "datareads", name: "frontmatter directive that runs a query, shown by a query", n: 250, view: "B", pages: ({ n, dir }) => ({ A: `---\nk: "\${query[[from p = index.tag \\"page\\" limit 1 select ${probe(n)}]]}"\n---\nbody\n`, B: qPage(`${dir}/A`, "k") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E251", group: "datareads", name: "data-block directive that reads the index, shown by a query", n: 251, view: "B", pages: ({ n, dir }) => ({ A: "```data\ndv: \"${index.tag(\\\"page\\\") ~= nil and " + probe(n) + " or \\\"\\\"}\"\n```\n", B: q("data", `${dir}/A`, "dv") + "\n" }), seen: ["text", "text"], filter: "refuse" },
  { id: "E252", group: "datareads", name: "frontmatter directive reading data, shown by `_CTX` on its own page", n: 252, pages: ({ n }) => ({ A: `---\nk: "\${query[[from p = index.tag \\"page\\" limit 1 select ${probe(n)}]]}"\n---\nbody \${_CTX.currentPage.k}\n` }), seen: ["text", "text"], filter: "refuse" },
];

export const EVAL_CASES: EvalCase[] = rows.map((r) => {
  const dir = `${DIR}/${r.id}`;
  const pages = Object.fromEntries(Object.entries(r.pages({ n: r.n, dir })).map(([k, v]) => [k, r.raw || v.startsWith("---") ? v : TOP + v]));
  return { id: r.id, name: r.name, group: r.group, n: r.n, pages, view: r.view ?? "A", at: r.at, seen: { render: r.seen[0], editor: r.seen[1] }, filter: r.filter };
});
