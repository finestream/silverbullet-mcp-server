import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ESCAPE_PAGE, ESCAPED_DOLLAR, SHIPPED_ESCAPE, unescapeIndexed } from "./escape.ts";
import { hasTransform } from "./scan.ts";
import { librarySyntax } from "./filter/syntax.ts";
import { libraryRoots } from "./filter/variables.ts";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("escape: the shipped page, docs/security.md and the server hold the same block", () => {
  assert.ok(hasTransform(read("library/IndexEscape.md"), SHIPPED_ESCAPE), "library/IndexEscape.md holds the block in a space-lua fence");
  assert.ok(read("docs/security.md").includes(SHIPPED_ESCAPE), "docs/security.md, section 10, holds the block");
  assert.ok(read("docs/security.md").includes(ESCAPE_PAGE));
  assert.ok(ESCAPE_PAGE.startsWith("Library/"), "SilverBullet 3 runs space-lua from Library/ only");
});

test("escape: a boot block of the lowest priority, documented API only", () => {
  // SilverBullet 3 runs a Library block in the boot pass when it has this line (lib/library_pages.ts, hasBootMarker).
  assert.match(SHIPPED_ESCAPE, /^\s*--\s*boot:\s*true\s*$/m);
  assert.match(SHIPPED_ESCAPE, /^-- priority: -1000$/m);
  assert.match(SHIPPED_ESCAPE, /tag\.define \{\n {4}name = name,\n {4}transform = function\(o\)/);
  for (const tag of ["page", "data", "item", "task", "header", "paragraph", "table", "relation", "anchor", "identity", "tag"]) {
    assert.ok(SHIPPED_ESCAPE.includes(`"${tag}"`), tag);
  }
  assert.doesNotMatch(SHIPPED_ESCAPE, /\$\{/, "the block holds no directive");
});

test("escape: the block leaves the filter's reading of the libraries known: no root, no code widget, no custom syntax", () => {
  const page = read("library/IndexEscape.md");
  assert.deepEqual(libraryRoots(page), { roots: [] });
  assert.deepEqual(librarySyntax(page), { codeWidgets: [], customSyntax: [] });
});

test("escape: agents get `$` back from a render; nothing else changes", () => {
  assert.equal(ESCAPED_DOLLAR, "&#36;");
  assert.equal(unescapeIndexed("<td>front &#36;{1+41} end</td> &#36;&#36;"), "<td>front ${1+41} end</td> $$");
  assert.equal(unescapeIndexed("&amp;#36; &#x24; &dollar; $5"), "&amp;#36; &#x24; &dollar; $5");
});
