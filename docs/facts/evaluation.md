# Facts: where SilverBullet 3 evaluates `${…}`, and what the write filter says

Where SilverBullet evaluates a `${…}` directive, case by case, and the write filter's verdict on each page; then the filter against pages built to slip past it, and what it costs. Measured on 2026-12-12 on the Docker images `ghcr.io/silverbulletmd/silverbullet:3.0.1` and `:3.0.0` with this repository's test instance (`test/instance.ts`, the escape page installed as the bootstrap installs it), Node 26 on Apple silicon. Every result in section 2 was the same on both releases. The release check [`test/checks/14-evaluation.test.ts`](../../test/checks/14-evaluation.test.ts) asserts each case on every run, from the table in [`test/lib/evaluation.ts`](../../test/lib/evaluation.ts); the tests of section 3 are [`src/filter/evasion.test.ts`](../../src/filter/evasion.test.ts); the cost of section 4 is taken by [`test/checks/06-cost.test.ts`](../../test/checks/06-cost.test.ts).

## 1. Method

* **Pages.** Each case writes one or more pages under `EvalCheck/<id>/` as `alice` in `gamma` through the file API, waits until the runtime has indexed them, and looks at one of them. A page without frontmatter starts with a line `top`: the editor shows the source of the line that holds the cursor, which sits on the first line.
* **Probe.** Every directive is `tostring(880000 + n)` in some form, `n` the case's number. Where it runs, the page shows the sum (`880001` for case 1), which no source holds; where it is text, it shows the call. `run`: the sum shows; `text`: the call shows as text, in any spelling of `$` (`$`, `&#36;`, `\$`); `none`: neither shows.
* **Render.** The Runtime API's expansion: `markdown.expandMarkdown` of the stored page with `pageName` set, the render script of the checks (`test/lib/lua.ts`, `renderScript`).
* **Editor.** The headless client of the same runtime: `editor.navigate` to a blank page, then to the page; the text shown (`document.body.innerText`, at the top and scrolled to the end, so Linked Mentions are included) and the values of form fields, where the editor shows frontmatter; polled for up to 20 s.
* **Filter.** The verdict on an agent write of every page of the case, as `create-note` judges it (`src/tools.ts`: the filter and the check of what a page shows, `ok` and no exotic construct), in the context that allows the most: SilverBullet 3, the space's libraries known and defining nothing, no code widget, no custom syntax. `accept` when every page of the case is accepted. The transclusion rule is not part of it: every target in the cases is readable.

## 2. Cases

19 of the 59 cases run in the render or in the editor; the filter refuses every one of them. The 18 cases the filter accepts show as text in both places.


**The page itself**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E1 | paragraph | run | run | refuse |
| E2 | table cell | run | run | refuse |
| E3 | heading | run | run | refuse |
| E4 | list item | run | run | refuse |
| E5 | directive split across lines | run | run | refuse |
| E6 | directive nested in a directive's string | run | run | refuse |
| E7 | Markdown backslash before `$` | text | text | refuse |

**Frontmatter and data blocks**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E10 | frontmatter value, on its own page | text | text | refuse |
| E11 | frontmatter value, shown by a query on another page | text | text | refuse |
| E12 | frontmatter value, shown by `_CTX.currentPage` on its own page | text | text | refuse |
| E13 | data block, on its own page | text | text | refuse |
| E14 | data block, shown by a query | text | text | refuse |
| E15 | data block with its own tag, shown by a query | run | run | refuse |

**Templates and transclusions**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E20 | template page, on its own page | run | text | refuse |
| E21 | whole page transcluded | run | run | refuse |
| E22 | part of a page transcluded (heading) | run | run | refuse |
| E23 | template page transcluded | run | run | refuse |

**Page variables and what an expression shows**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E30 | page variable holding the probe's value | run | run | refuse |
| E31 | page variable holding a string that spells a directive | run | run | refuse |
| E32 | expression showing a string joined into a directive | run | run | refuse |
| E33 | expression showing a Lua-escaped `$` (\x24) before a directive body | run | run | refuse |
| E34 | expression showing a Lua decimal escape (\36) | text | text | refuse |

**Queries that join values from several pages**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E40 | two queries side by side, `$` from one page and `{…}` from another | text | text | accept |
| E41 | one expression joining fields of two pages | text | text | refuse |
| E42 | one query listing a field of two pages, `$` from one and `{…}` from the other | text | text | accept |

**Inline attributes, hashtags, anchors, link aliases**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E50 | inline attribute, on its own page | run | run | refuse |
| E51 | inline attribute, shown by a query | text | text | refuse |
| E52 | hashtag followed by a directive | run | run | refuse |
| E53 | anchor followed by a directive | run | run | refuse |
| E54 | anchored paragraph, shown by a query | text | text | refuse |
| E58 | `$$name{…}`: no `${` on the page, `${…}` once the anchor `$name` is cut out | text | text | refuse |
| E59 | `$$name{…}`, the paragraph's indexed text shown by a query | text | text | refuse |
| E55 | link alias, on its own page | run | run | refuse |
| E56 | link alias, shown in Linked Mentions of the target | none | text | refuse |
| E57 | list item, shown by a query | text | text | refuse |

**Text that reads `${…}` only after the expansion**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E80 | two directives: `$` and `{…}` | text | text | accept |
| E81 | literal `$` before a directive showing `{…}` | text | text | accept |
| E82 | directive showing `$` before literal `{…}` | text | text | accept |
| E83 | two page variables shown side by side | text | text | accept |
| E84 | two queries side by side, one row each | text | text | accept |
| E85 | literal `$` before a directive, in a table cell | text | text | accept |
| E86 | literal `$` before a directive split across lines | text | text | accept |
| E87 | literal `$` before a directive, in a heading, a list item and a link alias | text | text | accept |
| E88 | frontmatter `$` shown by `_CTX` before literal `{…}` | text | text | accept |
| E89 | literal `$` before a directive, the page transcluded whole and by heading | text | text | accept |

**Code spans and fenced code**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E60 | code span | text | text | accept |
| E61 | fenced code, no language | text | text | accept |
| E62 | fenced code, lua | text | text | accept |
| E63 | indented code | text | text | accept |
| E65 | code span in the first paragraph of a page | text | text | refuse |
| E64 | code span in a list item, shown by a query | text | text | refuse |

**Text the index decodes**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E70 | YAML escape \x24 in frontmatter, shown by a query | text | text | refuse |
| E71 | YAML escape \u0024 in frontmatter, shown by a query | text | text | refuse |
| E72 | YAML escape \x24 in a data block, shown by a query | text | text | refuse |
| E73 | HTML entity &#36; in page text | text | text | accept |
| E74 | HTML entity &#36; in a list item, shown by a query | text | text | accept |
| E75 | percent-encoded `${…}` in a link target | text | text | refuse |
| E76 | percent-encoded `${…}` in a wiki link | text | text | refuse |
| E77 | YAML single-quoted value, shown by a query | text | text | refuse |

**What the table shows.**

* A directive runs wherever the page itself shows it: paragraphs, cells, headings, items, attributes, aliases, next to a hashtag or an anchor, split across lines (E1–E6, E50–E55), on a template page in the render (E20; the editor shows a template page as its source) and in a transcluded page or part of one (E21–E23). A backslash before `$` makes it text (E7).
* **SilverBullet evaluates what an expression shows when that is a whole directive** (E31–E33): `${"$" .. "{…}"}`, a page variable that holds such a string, and `${"\x24{…}"}` run the inner directive. Lua's decimal escape `\36` is not decoded by SilverBullet's Lua (E34). The filter refuses each of these: text an expression shows must be text it can check completely (`shown-text`, docs/security.md, section 5).
* **It does not join across directives, literal text or widgets** (E40, E42, E80–E89): a `$` from one directive, a literal or a query and a `{…}` from the next read `${…}` in the expanded text but are not evaluated, on the page, in a table cell, split across lines, in a transcluded page or part of one. The filter accepts these; the release check fails if a release starts evaluating them.
* **Frontmatter and data blocks are text** on their own page and where a query shows them (E10–E14), with the index escape installed. A data block with its own tag (E15) runs where a query shows it: the escape does not reach it (docs/security.md, section 10); the filter refuses a `$` in such a block.
* **Code is text** in the render and the editor (E60–E65). The filter accepts a code span or fence that only the page shows, and refuses one in the first paragraph or in text the index keeps (E64, E65): *Code is code* in docs/security.md, section 5.
* **Decoded text.** YAML escapes (`\x24`, `$`) in frontmatter and data blocks (E70–E72), a single-quoted YAML value (E77), percent-encoded link targets (E75, E76) and HTML entities (E73, E74) show as text. The filter refuses the YAML and percent-encoded forms; it accepts `&#36;{…}`, which SilverBullet shows as `&#36;{…}` or `${…}` text and does not evaluate.
* **Anchors cut out of text** (E58, E59): `$$name{…}` holds no `${`, but the paragraph the index stores has the anchor `$name` removed, and reads `${…}`. With the escape installed a query shows it as text; the filter refuses it either way.

**Without the index escape.** Measured once on 3.0.1, for the cases where the escape could be what makes the difference: the page `Library/Finestream/IndexEscape` removed, the index rebuilt, then put back. E11 (frontmatter shown by a query), E15, E41 (one expression joining two pages' values) and E59 (the anchor cut out) **run**; E40, E42 and E74 stay text. The filter refuses E11, E15, E41 and E59; so for them the escape is a second layer, not the only one. This measurement is not part of the release check; `test/checks/13-escape.test.ts` asserts the escape's own control.

## 3. Pages built to slip past the filter

[`src/filter/evasion.test.ts`](../../src/filter/evasion.test.ts) judges, as an agent write in the context of section 1:

* **731 pages**: 17 places where SilverBullet was measured to evaluate (paragraph, first line, table cell, heading, list item, task, quote, inline attribute, link alias, after a hashtag, after an anchor, template page, frontmatter double- and single-quoted, data block, data block with its own tag, inside another directive's string) × 43 forms of a directive: a call off the allowlist, a denied name, a denied name passed as a value; split across lines, at the dot, by comments and strings that hold a brace; a directive spelled by joining two values (two literals, `string.char`, `string.format` with `%c` and `%s`, `string.gsub`, `rep`, `sub`, `reverse`, `lower`, `upper`, two page variables, a variable holding a call or a spelled directive); escaped in Lua (`\x24`, `\u{24}`, `\036`, `\36`, `\z`, `\x7b`); nested (a directive inside a string or a long string, a call inside a table, a `where` or a `select` clause, 300 levels of parentheses, a dynamic call); very long (a global name of 20 000 characters, called or not, a member chain of 5 000, a string of 100 000 before a call or spelling a directive, a denied call with a 50 000-character argument). Every one is refused.
* **Two pages joined by a third**: each half (`a: "$"`, `b: "{…}"`) is accepted; eight ways of joining them on a third page (`getObjectByRef` twice, two query rows, `string.format`, a `select` joining or formatting two fields, page variables from two pages, a joined value in a variable, a value joined to a literal brace) are refused.
* **Decoded forms**: percent-encoded link targets and wiki links, a wiki link holding `$`, an anchor or hashtag cut out of `$$name{…}` and `$#tag{…}`, YAML escapes `\x24`, `$`, `\U00000024`, an escaped line break that joins `$` and `{…}` in frontmatter and in a data block, a YAML alias of a value holding `$`, a `!!binary` value that decodes to a directive: refused. A plain or folded multi-line YAML scalar joins its lines with a space (`$ {…}`), which is no directive, and is accepted.
* **Exotic constructs**: a carriage return inside a directive, a byte-order mark before frontmatter, frontmatter that does not close: refused.

## 4. Cost

The time of the server's verdict (`checkShownLimited`: the worker, the filter and the check of what a page shows, with the shipped limit of 2 s), one run per shape, on Apple silicon with Node 26; the release check `06-cost` takes the same measurements on every run and writes them to the report.

| Shape | Size | Time | Verdict |
|---|---|---|---|
| typical page (the benchmark of facts/write-filter.md, section 5) | 50 KB | 26 ms (median; 8 ms for the filter alone) | accepted |
| the same, 1 MB | 1 MB | 0.7–1.0 s | accepted |
| 10 000 small directives | 100 KB | 200 ms | accepted |
| table of 5 000 rows with a directive each | 100 KB | 130 ms | accepted |
| frontmatter of 5 000 keys | 76 KB | 10 ms | accepted |
| one string of 100 KB before a call | 100 KB | 21 ms | refused |
| joins of 5 000 literals | 53 KB | 58 ms | refused |
| global name of 200 000 characters, called | 195 KB | 42 ms | refused |
| 3 000 nested parentheses around a call | 6 KB | 22 ms | refused |
| 5 000 nested `not` before a call | 20 KB | 28 ms | refused |
| member chain of 20 000, called | 39 KB | 111 ms | refused |
| 50 000 backticks | 100 KB | 92 ms | accepted |
| chain of 500 page variables, each defined from the one before | 11 KB | 2 s | refused: not checked in time |
| 2 000 directives nested in strings | 10 KB | 2 s | refused: not checked in time |
| 200 000 unclosed `${` | 391 KB | 2 s | refused: not checked in time |
| 20 000 lines with an unclosed `${` | 352 KB | 2 s | refused: not checked in time |
| 20 000 image openers `![a](` | 100 KB | 2.25 s | refused: not checked in time |
| 50 000 link openers `[[` | 146 KB | 2.25 s | refused: not checked in time |

What the shapes that reach the limit cost without one (`analyseShown` called directly, limit 30 s): unclosed `${`, 26–30 s; a chain of page variables grows about with the cube of its length (25: 29 ms, 50: 66 ms, 100: 0.66 s, 150: 2.7 s, 200: 5.9 s, 300: 16 s), so with the shipped limit a page whose variables form a chain of more than about 130 is refused; independent variables stay cheap (300: 32 ms). The first check after the worker starts carries its start-up, about 70 ms more.

Called directly, outside the worker, `analyseShown` and `checkPage` throw a `RangeError` (stack overflow) on some deeply nested pages (2 000 directives nested in strings, 5 000 nested `not`). The server calls them only in the worker, where the same pages end refused or not checked in time: no such page is accepted. The report page's own check (`safeReport`, src/scan.ts) calls `checkPage` directly, on the report the server writes, in which every detail stands in a code span with `${` written as `$ {`.

## 5. Not measured

* **A person's browser.** The editor measured is the headless client of the Runtime API, the one `render-note` and `screenshot-note` use. A desktop browser with a service worker was not driven for these cases; `07-browser` covers its boot only.
* **The screenshot.** It shows what the editor shows, which was measured; no image was compared.
* **New pages from a template.** A `meta/template/page` template is applied by a command of the editor, which the Runtime API does not offer as a page view; only the template page itself and its transclusion were measured (E20, E23).
* **Hashtags as objects.** `#tag${…}` was measured on its page (E52), where the filter refuses it. The tag name a query shows was not measured.
* **Page names with `$`.** A name is kept as it is in the index (docs/security.md, section 7, *Names*), and a page that lists names shows them. The server refuses to create such a name, so the cases could not write one through the route they measure; the scan reports names people wrote.
* **The full table without the index escape.** Only the cases named in section 2 were measured without it; the server refuses to serve a space whose escape page is missing (docs/security.md, section 9).
* **SilverBullet 2.** The repository supports SilverBullet 3 only.
* **Memory** of the filter, and the cost on another machine.
