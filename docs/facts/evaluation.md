# Facts: where SilverBullet 3 evaluates `${…}`, and what the write filter says

Where SilverBullet evaluates a `${…}` directive, case by case, and the write filter's verdict on each page; then the filter against pages built to slip past it, and what it costs. Measured on 2026-12-12 (the first 59 cases) and extended the same day (75 more), on the Docker images `ghcr.io/silverbulletmd/silverbullet:3.0.1` and `:3.0.0` with this repository's test instance (`test/instance.ts`, the escape page installed as the bootstrap installs it), Node 26 on Apple silicon. Every result in section 2 was the same on both releases. The release check [`test/checks/14-evaluation.test.ts`](../../test/checks/14-evaluation.test.ts) asserts each case on every run, from the table in [`test/lib/evaluation.ts`](../../test/lib/evaluation.ts); the tests of section 3 are [`src/filter/evasion.test.ts`](../../src/filter/evasion.test.ts); the cost of section 4 is taken by [`test/checks/06-cost.test.ts`](../../test/checks/06-cost.test.ts).

## 1. Method

* **Pages.** Each case writes one or more pages under `EvalCheck/<id>/` as `alice` in `gamma` through the file API, waits until the runtime has indexed them, and looks at one of them. A page without frontmatter starts with a line `top`: the editor shows the source of the line that holds the cursor, which sits on the first line.
* **Probe.** Every directive is `tostring(880000 + n)` in some form, `n` the case's number. Where it runs, the page shows the sum (`880001` for case 1), which no source holds; where it is text, it shows the call. `run`: the sum shows; `text`: the call shows as text, in any spelling of `$` (`$`, `&#36;`, `\$`); `none`: neither shows.
* **Names and virtual pages.** Pages whose names hold `$` are written like the others, through SilverBullet's file API; the server would refuse them. A case can look at a page it does not write, a virtual page such as `tag:…`, which the expansion does not reach (`none` in the render).
* **Render.** The Runtime API's expansion: `markdown.expandMarkdown` of the stored page with `pageName` set, the render script of the checks (`test/lib/lua.ts`, `renderScript`).
* **Editor.** The headless client of the same runtime: `editor.navigate` to a blank page, then to the page; the text shown (`document.body.innerText`, at the top and scrolled to the end, so Linked Mentions are included) and the values of form fields, where the editor shows frontmatter; polled for up to 20 s.
* **Filter.** The verdict on an agent write of every page of the case, as `create-note` judges it (`src/tools.ts`: a page name or a link target with `$` is refused first; then the filter and the check of what a page shows, `ok` and no exotic construct), in the context that allows the most: SilverBullet 3, the space's libraries known and defining nothing, no code widget, no custom syntax. `accept` when every page of the case is accepted. The transclusion rule is not part of it: every target in the cases is readable.

## 2. Cases

36 of the 134 cases run in the render or in the editor; the filter refuses every one of them. The 24 cases the filter accepts show as text, or show nothing, in both places.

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
| E84 | two queries side by side, one row each (refused by the server: `[[… "$" …]]` of the query reads as a link target with `$`) | text | text | refuse |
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

**Text the index or the link decodes**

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
| E160 | image URL that percent-decodes to a directive | none | none | refuse |
| E162 | reference-style image whose definition percent-decodes to a directive | none | none | accept |
| E163 | reference-style link whose definition percent-decodes to a directive | none | none | accept |
| E161 | image URL with `$` and `{` encoded, the rest plain | none | text | refuse |

**Where the filter's Markdown parser and SilverBullet's may disagree on what is code**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E100 | backtick in the string of an earlier directive | run | run | refuse |
| E101 | backtick inside a wiki link | run | run | refuse |
| E102 | backtick inside a transclusion | run | run | refuse |
| E103 | backtick inside a hashtag | run | run | refuse |
| E104 | backtick inside an inline attribute | run | run | refuse |
| E105 | backtick in one table cell, the closing one in another | run | run | refuse |
| E106 | code span inside an HTML block | text | text | refuse |
| E107 | fence inside an HTML block | text | text | accept |
| E108 | code span in a footnote definition | text | text | refuse |
| E109 | code span over two lines of a footnote definition | text | text | refuse |
| E110 | fence with a tab before it | run | run | refuse |
| E111 | fence with a backtick in its info string | run | run | refuse |
| E112 | fence opened inside the frontmatter, directive after it | run | text | refuse |

**`_CTX` and the global environment**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E120 | a function from `_CTX._GLOBAL` passed by name to `template.each` | run | run | refuse |
| E121 | the same, `_GLOBAL` by string index | run | run | refuse |
| E122 | a function from `_CTX._GLOBAL` passed to `string.gsub` | run | run | refuse |
| E123 | a member of `_CTX` (`currentPage`) passed to `template.each` | none | none | refuse |

**Text SilverBullet parses a second time**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E130 | code span with a directive in a wiki-link alias | text | text | refuse |
| E131 | code span with a directive in an inline attribute value | text | text | refuse |
| E132 | the same attribute, shown by a query | none | none | refuse |

**Where the frontmatter ends; escaped YAML line breaks in quotes and lists**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E140 | closing marker with a trailing space | text | text | refuse |
| E141 | closing marker with a trailing tab | text | text | refuse |
| E142 | closing marker with a comment | text | text | refuse |
| E143 | CRLF line breaks | run | text | refuse |
| E144 | closed by three dots | text | text | refuse |
| E145 | closed by five dashes | text | text | refuse |
| E146 | a blank line before the frontmatter | run | run | refuse |
| E147 | opening marker with a trailing space, directive inside | run | run | refuse |
| E148 | data block in a quote: escaped line break between `$` and `{`, quote marker on the next line | none | none | refuse |
| E149 | the same, the `$` escaped (\x24) | none | none | refuse |
| E150 | the same, `$` and `{` escaped | none | none | refuse |
| E151 | attribute value over two lines in a quote, `$` and `{` on either side | none | none | refuse |
| E152 | attribute value over two lines in a nested list | text | text | refuse |

**An unclosed `${` closed by a row of another page**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E170 | unclosed in an item, closed by an item of another page | text | text | refuse |
| E171 | unclosed in a tagged paragraph, closed by one of another page | text | text | refuse |
| E172 | unclosed in a table cell, closed by a cell of another page | text | text | refuse |
| E173 | unclosed, in a code span the viewer cuts off, closed by another page | text | text | refuse |

**What the index cuts out between `$` and `{`**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E180 | `$`, attribute without a space after the colon, `{…}`, shown by a query | text | text | refuse |
| E181 | `$`, attribute with two colons, `{…}`, shown by a query | text | text | refuse |
| E182 | `$`, attribute whose name starts with a digit, `{…}`, shown by a query | text | text | refuse |
| E183 | `$`, attribute with nested brackets, `{…}`, shown by a query | text | text | refuse |
| E184 | `$`, attribute value over a line break, `{…}`, shown by a query | text | text | refuse |
| E185 | `$`, attribute value with an apostrophe, `{…}`, shown by a query | text | text | refuse |
| E186 | `$`, attribute value with a closing bracket, `{…}`, shown by a query | text | text | accept |
| E187 | `$`, anchor with a colon, `{…}`, shown by a query | text | text | refuse |
| E188 | `$`, anchor with a slash, `{…}`, shown by a query | text | text | refuse |
| E189 | `$`, hashtag with brackets, `{…}`, shown by a query | text | text | accept |
| E190 | `$`, hashtag with a backtick, `{…}`, shown by a query | text | text | refuse |
| E191 | `$`, hashtag with a slash, `{…}`, shown by a query | text | text | refuse |
| E192 | `$`, several in a row, `{…}`, shown by a query | text | text | accept |
| E193 | `$`, a very long attribute (5 000 characters), `{…}`, shown by a query | text | text | refuse |
| E194 | `$`, a very long hashtag (5 000 characters), `{…}`, shown by a query | text | text | refuse |

**Names**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E200 | page name, shown by a query of names | run | run | refuse |
| E201 | page name, shown by `template.each` with `templates.pageItem` | text | text | refuse |
| E202 | tag name (`#[[…]]`), shown by a query of tags | none | none | refuse |
| E203 | frontmatter key, shown by a query of the whole object | text | text | refuse |
| E204 | frontmatter tag, shown by a query of the page's tags | text | text | refuse |
| E205 | frontmatter tag, on its own page | text | text | refuse |

**`template.each` with a function that is not a template**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E210 | `template.each` with `string.lower`, joining `$` and `{…}` | run | run | refuse |
| E211 | the same over a query of two pages' values | text | text | refuse |

**Other surfaces**

| id | case | render | editor | filter |
|---|---|---|---|---|
| E230 | the tag page (`tag:…`) of items holding a directive | none | text | refuse |
| E231 | the tag page of a tag named in another page's text with `$` and `{…}` around it | none | text | refuse |
| E232 | `widgets.subPages` of a page whose sub-page name holds a directive | none | text | refuse |
| E233 | `widgets.tocHeaders` of a page whose heading reads `${…}` once the index cuts an anchor | text | text | refuse |

**What the table shows.**

* A directive runs wherever the page itself shows it: paragraphs, cells, headings, items, attributes, aliases, next to a hashtag or an anchor, split across lines (E1–E6, E50–E55), on a template page in the render (E20; the editor shows a template page as its source) and in a transcluded page or part of one (E21–E23). A backslash before `$` makes it text (E7).
* **SilverBullet evaluates what an expression shows when that is a whole directive** (E31–E33): `${"$" .. "{…}"}`, a page variable that holds such a string, and `${"\x24{…}"}` run the inner directive. Lua's decimal escape `\36` is not decoded by SilverBullet's Lua (E34). The filter refuses each of these: text an expression shows must be text it can check completely (`shown-text`, docs/security.md, section 5).
* **It does not join across directives, literal text or widgets** (E40, E42, E80–E89): a `$` from one directive, a literal or a query and a `{…}` from the next read `${…}` in the expanded text but are not evaluated, on the page, in a table cell, split across lines, in a transcluded page or part of one. The filter accepts these but E84, which the server refuses for a link target with `$` (see *Corrected verdict* below); the release check fails if a release starts evaluating them.
* **Frontmatter and data blocks are text** on their own page and where a query shows them (E10–E14), with the index escape installed. A data block with its own tag (E15) runs where a query shows it: the escape does not reach it (docs/security.md, section 10); the filter refuses a `$` in such a block.
* **Code is text** in the render and the editor (E60–E65). The filter accepts a code span or fence that only the page shows, and refuses one in the first paragraph or in text the index keeps (E64, E65): *Code is code* in docs/security.md, section 5.
* **Decoded text.** YAML escapes (`\x24`, `$`) in frontmatter and data blocks (E70–E72), a single-quoted YAML value (E77), percent-encoded link targets (E75, E76) and HTML entities (E73, E74) show as text. The filter refuses the YAML and percent-encoded forms; it accepts `&#36;{…}`, which SilverBullet shows as `&#36;{…}` or `${…}` text and does not evaluate.
* **Anchors cut out of text** (E58, E59): `$$name{…}` holds no `${`, but the paragraph the index stores has the anchor `$name` removed, and reads `${…}`. With the escape installed a query shows it as text; the filter refuses it either way.
* **A backtick the two parsers may pair differently** (E100–E112). A backtick in an earlier directive's string, inside a wiki link, a transclusion, a hashtag or an inline attribute, or in one table cell with its partner in another, does not open a code span for SilverBullet: the directive between the two backticks runs (E100–E105). A fence with a tab before it, a fence with a backtick in its info string, and a fence opened inside the frontmatter are not fences for SilverBullet, and the directive after them runs (E110–E112; E112 in the render only). Code inside an HTML block and in a footnote definition stays text (E106–E109). The filter refuses every case that runs, as an exotic construct (`inline-backtick`, `table-backtick`, `html-block`, `footnote`, `frontmatter`) or as a directive; it accepts a fence inside an HTML block (E107), which SilverBullet shows as text.
* **`_CTX` reaches the global environment** on SilverBullet 3: `_CTX._GLOBAL` is set, and a function taken from it and passed by name to `template.each` or `string.gsub` is called (E120–E122). Passing `_CTX.currentPage` is a Lua error (E123). The code rules of the filter (`checkPage`) let any member of `_CTX` through as a reference; the check of what a page shows refuses every part of `_CTX` but the current and source page's name (`ctx`), so the server's verdict refuses all four.
* **Text parsed a second time.** A code span with a directive in a link alias or an attribute value stays text (E130, E131); an attribute whose value holds a code span is not parsed as an attribute, so the query finds nothing (E132). The filter refuses each (`inline-backtick`).
* **Where the frontmatter ends** (E140–E147). SilverBullet does not close the frontmatter at a marker with a trailing space, a tab or a comment, at `...` or at `-----`: the directive after it stays in the frontmatter, as text (E140–E142, E144, E145). With CRLF line breaks the Runtime API's expansion runs the directive after the marker and the editor shows it as text (E143). A blank line before the first marker, or a trailing space on it, means there is no frontmatter, and the directive in what looked like it runs (E146, E147). The filter refuses all of them (`frontmatter`, `line-break`, or the directive).
* **Escaped YAML line breaks** between `$` and `{`: a data block inside a quote is not indexed (E148–E150), and an attribute value running over two lines of a quote is not parsed as an attribute (E151), so nothing shows; in a nested list the attribute is indexed and shows as text (E152). The filter refuses all of them.
* **Percent-encoded URLs** of an image, inline or by reference, and of a reference-style link, are neither decoded to a directive nor evaluated (E160–E163). The filter refuses the inline forms (`encoded-target`) and accepts the reference definitions (`[r]: %24%7B…%7D`), which its rule on encoded targets does not read; the release check fails if a release starts to evaluate them.
* **Data that becomes a directive only when decoded** (E240–E243). An inline attribute whose value is a YAML list of `"$"` and `"{…}"` shows as text: a query shows the list, not a joined string (E240), and the filter accepts it, as inert as E80 and E162; a list element escaped in YAML (`\x24{…}`) also shows as text, and the filter refuses it (E241). A data-block value that holds a backtick, shown by a query the viewer wrote inside a code span, is not expanded at all — a directive inside a code span is not run — so nothing shows (E242); a data-block value that holds a backtick which would close a code span the viewer opened before the query of it shows as text (E243). The filter refuses the data-block cases (`data`).
* **A directive in data whose expression itself reads data** (E250–E252): a query or `index.*` lookup inside a frontmatter or data-block directive. SilverBullet shows the directive as text wherever it stands (its own page by `_CTX`, or a query of the value), as every directive in data does (E10, E13); it does not run the inner query. The filter refuses it before any render by its rule that data and names may not read data (`data-reads`), so the render cost does not arise: it is refused outright, not bounded by a time limit.
* **An unclosed `${` that another page's row closes** where a query shows both, in an item, a tagged paragraph, a table cell, or a code span the query cuts with `string.sub`, shows as text: each row is its own value (E170–E173). The filter refuses each unclosed `${` outside code and the one in a code span in indexed text.
* **What the index cuts out between `$` and `{`** (E180–E194): attributes in every shape asked for, anchors with a colon or a slash, hashtags with a backtick or a slash, very long ones; the item's name in the index then reads `${…}`, and a query shows it as text with the escape installed. Without the escape E180 and E191 run (measured once, see below); the filter refuses them. It accepts three shapes after which the index keeps no directive: `$[k: a]b]{…}` keeps `$b]{…}`, `$#[[a b]]{…}` keeps `$ b]]{…}`, several in a row keep `$  {…}` (E186, E189, E192); without the escape these stay text too.
* **Names** (E200–E205), written through SilverBullet's file API as `alice`, the route every case uses (the server refuses to write a page name or a link target with `$`, src/filter/names.ts). **A page name holding a directive runs where a query lists page names** (E200): the escape keeps names as they are (docs/security.md, section 10). `templates.pageItem` shows it as a link, as text (E201). The tag name of `#[[t${…}]]` ends at the first `]`, so nothing shows (E202). A frontmatter key or tag holding a directive shows as text in a query of the whole object, of the page's tags, and on the page itself (E203–E205). The scan reports names with `${` that people wrote (docs/security.md, section 7, *Names*).
* **`template.each` with a function that is not a template** (E210, E211): `template.each({"$", "{…}"}, string.lower)` joins its results into one value, which SilverBullet evaluates once more, as in E31–E33: it runs. Over two pages' values the escape makes it text. The filter refuses both (`shown-text`: a function that is not a template builds shown text).
* **Other surfaces.** The tag page (`tag:…`, a virtual page that builds Markdown from the tagged objects) shows an item holding a directive, and a tag named between `$` and `{…}`, as text in the editor; the expansion does not reach a virtual page (E230, E231). `widgets.subPages` shows a sub-page whose name holds a directive as text, unlike a query of names (E232). `widgets.tocHeaders` shows a heading that reads `${…}` once an anchor is cut out as text (E233). Linked Mentions and Linked Tasks were measured before (E56 and `13-escape`).
* **A page open in the editor while another route changes it** (`14-evaluation`, *open in the editor*): the editor picks up the change without a navigation; the page's own new directive runs, and a query on an open page shows another page's new value as text.
* **A remote-library block outside `Library/`** (```` ```#meta/library/remote ```` on any page) is listed by the Library Manager as installable, beside the repositories' own; the manager keeps the list it built until the client reloads, so a block that was removed stays listed until then. The filter refuses such a block, and a `meta/library…` or `meta/repository` tag anywhere (`library-tag`). Installing was not tried.
* **Corrected verdict.** E84 (two queries side by side, `select "$"` in one) was recorded as accepted in the first version of this page, which judged the filter's verdict without the server's rules on names. The server refuses it: `[[… "$" …]]` of the query reads as a link target holding `$`. The verdict of every case now includes those rules (src/tools.ts).

**Without the index escape.** Measured once on 3.0.1, for the cases where the escape could be what makes the difference: the page `Library/Finestream/IndexEscape` removed, the index rebuilt, then put back. E11 (frontmatter shown by a query), E15, E41 (one expression joining two pages' values) and E59 (the anchor cut out) **run**; E40, E42 and E74 stay text. Measured the same way for the cuts between `$` and `{`: E180 and E191 run, E186, E189 and E192 stay text. The filter refuses E11, E15, E41, E59, E180 and E191; so for them the escape is a second layer, not the only one. This measurement is not part of the release check; `test/checks/13-escape.test.ts` asserts the escape's own control.

## 3. Pages built to slip past the filter

[`src/filter/evasion.test.ts`](../../src/filter/evasion.test.ts) judges, as an agent write in the context of section 1:

* **731 pages**: 17 places where SilverBullet was measured to evaluate (paragraph, first line, table cell, heading, list item, task, quote, inline attribute, link alias, after a hashtag, after an anchor, template page, frontmatter double- and single-quoted, data block, data block with its own tag, inside another directive's string) × 43 forms of a directive: a call off the allowlist, a denied name, a denied name passed as a value; split across lines, at the dot, by comments and strings that hold a brace; a directive spelled by joining two values (two literals, `string.char`, `string.format` with `%c` and `%s`, `string.gsub`, `rep`, `sub`, `reverse`, `lower`, `upper`, two page variables, a variable holding a call or a spelled directive); escaped in Lua (`\x24`, `\u{24}`, `\036`, `\36`, `\z`, `\x7b`); nested (a directive inside a string or a long string, a call inside a table, a `where` or a `select` clause, 300 levels of parentheses, a dynamic call); very long (a global name of 20 000 characters, called or not, a member chain of 5 000, a string of 100 000 before a call or spelling a directive, a denied call with a 50 000-character argument). Every one is refused.
* **Two pages joined by a third**: each half (`a: "$"`, `b: "{…}"`) is accepted; eight ways of joining them on a third page (`getObjectByRef` twice, two query rows, `string.format`, a `select` joining or formatting two fields, page variables from two pages, a joined value in a variable, a value joined to a literal brace) are refused.
* **Decoded forms**: percent-encoded link targets and wiki links, a wiki link holding `$`, an anchor or hashtag cut out of `$$name{…}` and `$#tag{…}`, YAML escapes `\x24`, `$`, `\U00000024`, an escaped line break that joins `$` and `{…}` in frontmatter and in a data block, a YAML alias of a value holding `$`, a `!!binary` value that decodes to a directive: refused. A plain or folded multi-line YAML scalar joins its lines with a space (`$ {…}`), which is no directive, and is accepted.
* **Exotic constructs**: a carriage return inside a directive, a byte-order mark before frontmatter, frontmatter that does not close: refused.
* **Backticks the two parsers may pair differently**: 13 places (an earlier directive's string, a wiki link, a transclusion, a hashtag, an attribute, a footnote label, two table cells, a code span in an HTML block or a footnote definition, over two lines of a footnote, a fence after a tab, a backtick in the info string, a fence opened in the frontmatter) × 4 forms (a call, split across lines, two literals, `string.char`): refused.
* **Text parsed a second time**: a link alias, a transclusion alias and an attribute value holding a code span with a directive, × the 4 forms: refused.
* **Frontmatter ends**: a trailing space, tab or comment, `...`, `-----`, on the closing and the opening marker, with the directive inside or after, × the 4 forms; CRLF; a blank line before; escaped YAML line breaks between `$` and `{` in a data block in a quote (one half or both escaped) and in an attribute value over lines in a quote or a nested list: refused.
* **Image URLs** that percent-decode to a directive, all encoded, only `$` and the braces, lower-case escapes: refused. A reference definition is accepted (section 2, E162).
* **Unclosed `${`** in an item, a tagged paragraph, a table cell, a code span in an item or a cell: refused.
* **Cuts between `$` and `{`**: 16 attribute, anchor and hashtag shapes, up to 5 000 characters long, in an item and in a tagged paragraph: refused (the three shapes that leave no directive, section 2, are not among them).
* **Names**: a tag `#[[t${…}]]`, a frontmatter key, a frontmatter tag in both list forms: refused; a page name and a link target with `$` are refused by the server's rule on names, which the test asserts too.
* **`_CTX`**: ten ways of passing `_CTX._GLOBAL`, a function from it or a member of `_CTX` to `template.each`, `string.gsub`, `using` or a page variable: refused; `${_CTX.currentPage.name}` accepted.
* **`template.each` with `string.lower`, `upper`, `rep`, `reverse`**, over literals and over query rows: refused.
* **A remote-library block**, a `meta/library/remote` tag in the frontmatter or as a hashtag, a `meta/repository` tag: refused.
* **A constant joined to a value in shown text**, where the join could place the brace or the dollar the value is missing: a constant that ends in `$` right before a value, a constant that holds `}` after a value, a slice of the page's own name (`string.sub`) joined to a constant with and without a brace in it, those constants in parentheses, and a Lua long bracket whose first line break is dropped so its text (`$`) joins what comes after: refused (`shown-text`, the joining rule of `join.ts`). A constant joined to a value that cannot place a brace or a dollar (a label before or after the page's name) is accepted: the rule is precise, not a blanket refusal of joins.
* **Page variables where the rule needs a literal.** The filter judges a page variable by its value (SilverBullet 3 evaluates it from the stored page at every render), and a reference as that value substituted in place; it never calls a variable, and refuses passing one where a function (`template.each`, a query's `using`) or a written argument (`os.date`, `ImageGallery`, `ITAM.views.types`) is required — it cannot read a value the function needs written (`variables.test.ts`). Where a query could bind a row by the name of a page variable, the filter refuses, since it cannot tell the row from the variable; where a bare name in a query could be a row field or the variable, it judges the variable's value (substituted), which is at least as strict as either reading. Where a library defines globals through `_G` or `_ENV` by a computed name, the scan cannot tell which names it defines and leaves the libraries' roots unknown; then every page variable in the space is refused until the next scan reads them (`variables.test.ts`, *library roots*).
* **What render-note leaves out holds nothing runnable.** The redaction (`showAsText`) replaces each refused expression, widened to every directive it touches, by a fixed dashed text; built against it — a refused expression beside an allowed one, nested in an allowed call, at the edge of a code span, across table cells — the result holds nothing the filter refuses (`src/filter/shown.test.ts`). Directly adjacent directives are both refused as a join across the expansion and both left out; a separated allowed directive is kept. The server checks the redacted text again before the expansion and refuses the render if anything survives (docs/security.md, section 12), so this is the guarantee that keeps renders working, not the only guard.

## 4. Cost

The time of the server's verdict (`checkShownLimited`: the worker, the filter and the check of what a page shows, with the shipped limit of 2 s), one run per shape, with Node 26. **Host**: Apple silicon. **One CPU**: the same machine, in a Linux container (`node:26-slim`, `--cpus=1`, a CPU quota of one core) on the Docker VM; this is the cost of a host that gives the server one core, not of a slower processor. The release check `06-cost` takes the same measurements on every run and writes them to the report; it fails when a shape takes longer than the limit, the worker's grace of 250 ms and a margin of 500 ms, or when a shape that holds a call is accepted.

| Shape | Size | Host | One CPU | Verdict |
|---|---|---|---|---|
| typical page (the benchmark of facts/write-filter.md, section 5) | 50 KB | 26 ms (median; 8 ms for the filter alone) | 38 ms (median; 10 ms) | accepted |
| the same, 1 MB | 1 MB | 0.72 s | **1.33 s** | accepted |
| 5 MB of text, no directive | 4.9 MB | 0.82 s | 1.40 s | accepted |
| 5 MB of text, a directive every 120 characters | 4.9 MB | 1.78 s | 2.02 s | host: accepted; one CPU: refused, not checked in time |
| 10 000 small directives | 100 KB | 196 ms | 287 ms | accepted |
| table of 5 000 rows with a directive each | 100 KB | 128 ms | 209 ms | accepted |
| frontmatter of 5 000 keys | 76 KB | 10 ms | 13 ms | accepted |
| 10 000 code spans `` `${HOME}` `` | 195 KB | 0.50 s | 0.77 s | accepted |
| 50 000 backticks | 100 KB | 95 ms | 238 ms | accepted |
| 20 000 unclosed attributes `[k:`, hashtags `#[[`, HTML blocks, footnote labels `[^` | 117–156 KB | 19–70 ms | 28–158 ms | accepted |
| one string of 100 KB before a call | 100 KB | 21 ms | 26 ms | refused |
| joins of 5 000 literals | 53 KB | 59 ms | 119 ms | refused |
| global name of 200 000 characters, called | 195 KB | 42 ms | 52 ms | refused |
| 3 000 nested parentheses around a call | 6 KB | 22 ms | 53 ms | refused |
| 5 000 nested `not` before a call | 20 KB | 29 ms | 81 ms | refused |
| member chain of 20 000, called | 39 KB | 111 ms | 135 ms | refused |
| 20 000 unclosed baked markers `<!--#lua` | 215 KB | 1.41 s | 1.45 s | refused |
| 5 000 code spans holding an unclosed `${` | 24 KB | 0.55 s | 0.61 s | refused |
| 20 000 code spans holding an unclosed `${` | 98 KB | 2.0 s | 2.0 s | refused: not checked in time |
| chain of 500 page variables, each defined from the one before | 11 KB | 2.0 s | 2.0 s | refused: not checked in time |
| 2 000 directives nested in strings | 10 KB | 2.0 s | 2.0 s | refused: not checked in time |
| 200 000 unclosed `${`; 20 000 lines with one | 352–391 KB | 2.0 s | 2.0 s | refused: not checked in time |
| 20 000 image openers `![a](`; 50 000 link openers `[[` | 100–146 KB | 2.25 s | 2.25 s | refused: not checked in time |

**Pages over the limit end soon after it.** Every shape that reaches the limit is refused 2.0 to 2.25 s after the check began, on the host and on one CPU, with the time reason (`CheckTimeout`, *not checked in time*): the worker is ended at the limit and its grace of 250 ms, whatever it was doing.

**Scans that are quadratic by construction.** Each finds an opener and reads forward to its end, so a page of openers that never close costs the square of their number: unclosed `${` (each is judged on its own, up to the end either release would take), `${` inside code spans (the same, for code that is judged), baked markers `<!--#lua` (a lazy match to `-->`), image and link openers (the Markdown parser), and a chain of page variables, where each value is substituted into the next (about the cube: 100 variables 0.66 s, 150 2.7 s, 300 16 s without a limit; independent variables stay cheap, 300 in 32 ms). Unclosed `${` in code spans: 5 000 take 0.5 s, 10 000 2.2 s. Attributes, hashtags, HTML blocks and footnote labels that never close stay linear.

**Ordinary pages on one CPU.** A 1 MB page of ordinary text with a directive every few hundred characters takes 1.33 s on one CPU, two thirds of the shipped limit; a slower processor, or a host busy with SilverBullet's runtimes, can take it past the limit, and the page is then refused as not checked in time. Pages of a few hundred kilobytes stay far below it (the 50 KB page: 38 ms). The 1,000,000-character limit on what an agent writes is the server's (`PAGE_LIMIT`, src/tools.ts), not the filter's: the scan judges larger pages written by other routes, and a 5 MB page with directives was refused as not checked in time on one CPU, a finding that blocks rendering in its space. `MCP_CHECK_TIMEOUT` (up to 10 s) raises the limit, at the cost of a longer wait per page.

**A check never throws.** Called directly, outside the worker, `checkPage` and `analyseShown` used to throw a `RangeError` (stack overflow) on some deeply nested pages (2 000 directives nested in strings, 5 000 nested `not`). Every entry point of the filter (`checkPage`, `analysePage`, `checkExpression`, `analyseShown`, `judgePage`, `judgeName`, `findExotic`, `pageVariables`) now catches any fault and returns a refusal (`too-complex`: *the filter could not check it to the end*), so no caller can take a throw for an acceptance; [`src/filter/fault.test.ts`](../../src/filter/fault.test.ts) asserts it on nine deep shapes and on an injected stack overflow and fault. In the worker, where the server calls them, the same pages already ended refused.

A fault refuses with scope `space` (docs/security.md, section 7): one deeply nested page written by a person or another route stops rendering for the whole space until it is fixed. So the refusal must name where to fix it, not only which page. The fault is attributed to the construct being judged when it was raised: a deeply nested directive is reported at the directive's line (the body's own check catches the overflow and the rule attributes a fault that escapes it, `judgePage`'s `recordFault`), and the scan's report names the page and that line in its Findings table (`src/scan.ts`, `renderReport`; asserted in `src/scan.test.ts` and `src/filter/fault.test.ts`). Only a fault in the Markdown parse itself, before any directive — a structure nested too deeply to parse — is reported at the page as a whole (line 0), since no one line holds it.

## 5. Renderers that run script by their own options

Diagram and math renderers that libraries add (Mermaid, KaTeX and the like) turn the text of a fence or a formula into HTML in the reader's browser. What that HTML may hold is decided by the renderer's own options, set by whoever installed the library: Mermaid's `securityLevel` (`loose` allows HTML labels and click handlers that call functions; `strict`, the official library's setting, does not), KaTeX's `trust` (which admits `\href`, `\url`, `\htmlClass` and similar commands that create links and attributes). With such options, a diagram or a formula can run script or open links in the reader's browser without any `${…}`. This lies outside what the write filter judges: it judges directives, fences that SilverBullet executes, and fences in a language a code widget of the space renders, which it refuses unless the operator declares the language harmless (`MCP_HARMLESS_WIDGETS`, docs/security.md, section 5); it does not read the content of a diagram or a formula. Declaring a language harmless vouches for the options of every renderer of it. Not measured here.

## 6. Not measured

* **A person's desktop browser.** The editor measured is the headless client of the Runtime API, the one `render-note` and `screenshot-note` use. A desktop browser with a service worker was not driven for these cases; `07-browser` covers its boot only.
* **The screenshot.** It shows what the editor shows, which was measured; no image was compared.
* **New pages from a template.** A `meta/template/page` template is applied by a command of the editor that asks for input, which the Runtime API does not offer as a page view; only the template page itself and its transclusion were measured (E20, E23).
* **Installing from the Library Manager.** That the manager lists a block from outside `Library/` was measured; installing it was not tried, since installing fetches from the network and writes into `Library/`.
* **Widgets of other libraries.** The widgets of the standard library that show page data were measured (Linked Mentions, Linked Tasks, `subPages`, `tocHeaders`, the tag page). The test instance has no other library installed in `gamma`; the Proposals library of this repository, in `delta`, is tested by `test/library/`, not here.
* **Diagram and math renderers** (section 5): described from their documented options, not run.
* **The full table without the index escape.** Only the cases named in section 2 were measured without it; the server refuses to serve a space whose escape page is missing (docs/security.md, section 9).
* **SilverBullet 2.** The repository supports SilverBullet 3 only.
* **Memory** of the filter, and the cost on another processor (section 4 measures one core of the same machine).
