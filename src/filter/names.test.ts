import test from "node:test";
import assert from "node:assert/strict";
import { addedNames, holdsDollar, holdsExpression, namesWithDollar, namesWithExpression } from "./names.ts";
import { nameRule, Refusal } from "../tools.ts";

test("names: link targets with `${` outside code, in wiki links, transclusions, Markdown links and the frontmatter", () => {
  const page = '---\nsee: "[[Front ${1}]]"\n---\n# T\n\n[[Plain]] [[A ${1}|alias]] ![[B ${2}]]\n[x](C${3}) `[[Code ${4}]]`\n\n```\n[[Fence ${5}]]\n```\n';
  assert.deepEqual(
    namesWithExpression(page).map((n) => [n.line, n.name]),
    [
      [2, "Front ${1}"],
      [6, "A ${1}"],
      [6, "B ${2}"],
      [7, "C${3}"],
    ],
  );
  assert.deepEqual(namesWithExpression("[[Plain]] and ${1+1}\n"), [], "an expression that is not in a name is not a name");
  assert.equal(holdsExpression("Notes/A ${x}"), true);
  assert.equal(holdsExpression("Notes/A $ {x}"), false);
});

test("names: an edit is refused only for the names it adds", () => {
  const before = namesWithExpression("[[A ${1}]]\n");
  assert.deepEqual(addedNames(namesWithExpression("[[A ${1}]] more\n"), before), []);
  assert.deepEqual(addedNames(namesWithExpression("[[A ${1}]] [[A ${1}]]\n"), before).map((n) => n.name), ["A ${1}"]);
});

test("names: an agent may not create or move a page to a name with `$`", () => {
  assert.throws(() => nameRule("Notes/A ${1+1}.md", "the name", "Nothing was written."), (e: unknown) => e instanceof Refusal && e.control === "write-filter" && /the name "Notes\/A \$\{1\+1\}\.md" holds `\$`/.test(e.message));
  // Half of an expression in each of two names: a query that joins them would show it whole.
  assert.throws(() => nameRule("Notes/A $.md", "the name", ""), /holds `\$`/);
  assert.throws(() => nameRule("Notes/A $1.md", "the name", ""), /holds `\$`/);
  assert.doesNotThrow(() => nameRule("Notes/A {1+1}.md", "the name", ""));
  assert.equal(holdsDollar("Notes/Costs in USD"), false);
});

test("names: link targets with `$` an agent may not write, outside code", () => {
  const page = "[[Plain]] [[A $|alias]] [x](B$) `[[Code $]]` costs $5 [[C|$ alias]]\n";
  assert.deepEqual(
    namesWithDollar(page).map((n) => n.name),
    ["A $", "B$"],
  );
  assert.deepEqual(namesWithDollar("Text with $5 and [[Plain]].\n"), []);
});
