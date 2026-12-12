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
  seen: [Seen, Seen];
  filter: "accept" | "refuse";
  /** Pages as given; otherwise a page without frontmatter starts with a line `top`, so that the editor's cursor, which sits on the first line and shows its source, is not on the case. */
  raw?: boolean;
};

const TOP = "top\n\n";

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
  { id: "E84", group: "adjacent", name: "two queries side by side, one row each", n: 84, pages: ({ n }) => ({ A: `\${query[[from p = index.tag "page" limit 1 select "$"]]}\${query[[from p = index.tag "page" limit 1 select "{${probe(n)}}"]]}\n` }), seen: ["text", "text"], filter: "accept" },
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
];

export const EVAL_CASES: EvalCase[] = rows.map((r) => {
  const dir = `${DIR}/${r.id}`;
  const pages = Object.fromEntries(Object.entries(r.pages({ n: r.n, dir })).map(([k, v]) => [k, r.raw || v.startsWith("---") ? v : TOP + v]));
  return { id: r.id, name: r.name, group: r.group, n: r.n, pages, view: r.view ?? "A", seen: { render: r.seen[0], editor: r.seen[1] }, filter: r.filter };
});
