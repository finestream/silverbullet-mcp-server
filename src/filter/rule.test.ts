import test from "node:test";
import assert from "node:assert/strict";
import { judgePage, REASONS, runsSomething, type ReasonId } from "./rule.ts";
import { compileAllowlist, SHIPPED_ALLOWLIST, shippedAllowlist } from "./allowlist.ts";
import { checkPage } from "./filter.ts";
import { definedNames, pageVariables } from "./variables.ts";

/** The time limit, in a space whose libraries define nothing. */
const LIMIT = { timeLimitMs: 2000, libraryRoots: [] as string[] };
const ids = (source: string, page = "Notes/Page", allow = shippedAllowlist()) => judgePage(source, page, allow, LIMIT).reasons.map((r) => r.id);

test("rule: ordinary pages are not refused", () => {
  const pages = [
    "# Title\n\nText with a sum: ${1 + 2}.\n",
    '${query[[from p = index.pages() where string.startsWith(p.name, "Notes/") order by p.name select p.name]]}\n',
    '${template.each(query[[from p = index.tag "page" limit 3]], templates.pageItem)}\n',
    '${query[[from p = index.tag "item" where p.page == _CTX.currentPage.name select {name = p.name, page = p.page}]]}\n',
    'Sub-pages:\n\n${query[[from p = index.pages() where string.startsWith(p.name, _CTX.currentPage.name .. "/") select p.name]]}\n',
    '${query[[from t = index.tag "task" where t.done == false select t.name .. " (" .. t.page .. ")"]]}\n',
    "| Page | Status |\n|---|---|\n| ${1} | ok |\n| a | b |\n",
    "---\ntitle: A page\ntags: [a, b]\ndate: 2026-11-25\nowner: \"Fabio\"\nnote: 'it''s fine'\n---\n\n* item one [due: 2026-12-01]\n* [ ] a task #todo\n\nSee [[Other page]] and [a link](https://example.org/a%20b).\n",
    "```#meeting\ndate: 2026-11-25\nattendees: [a, b]\nnotes: \"plain text, no code\"\n```\n",
    "Documentation: write `${query[[from p = index.pages() select p.name]]}` to list pages, or\n\n```\n${template.each(query[[from p = index.tag \"page\"]], templates.pageItem)}\n```\n\n    ${1 + 1}\n",
    '${query[[from p = index.pages() where string.format("%s", p.name) == "x" select p.name]]}\n',
    "A dollar $ and braces {} on their own are text.\n",
    "![[Other page]] and ![[Other page#Heading]]\n",
    '${string.match(_CTX.currentPage.name, "[^/]+$")}\n',
    "${_CTX.sourcePage.name}\n",
    '${query[[from p = index.pages() select p.name .. " – " .. p.status]]}\n',
    '${query[[from p = index.pages() select "Page: " .. p.name]]}\n',
    "```mermaid\nflowchart LR\n  A --> B\n```\n",
    'Windows line endings\r\n\r\n${1 + 1}\r\n',
  ];
  for (const page of pages) {
    const j = judgePage(page, "Notes/Page", shippedAllowlist(), LIMIT);
    assert.deepEqual(j.reasons, [], JSON.stringify(page));
    assert.equal(j.refused, false);
  }
});

test("rule: what the filter refuses in the text is refused as `expression`, with the filter's rule in the detail", () => {
  const page = '# Title\n\nText ${1 + 1}\n\nBad: ${space.readPage("x")} tail\n';
  const j = judgePage(page, "Notes/Page", shippedAllowlist(), LIMIT);
  assert.equal(j.refused, true);
  assert.equal(j.directives, 2);
  const [r] = j.reasons;
  assert.equal(r.id, "expression");
  assert.equal(r.detail, "denied-name: space.readPage");
  assert.equal(r.line, 5);
  assert.equal(r.page, "Notes/Page");
  assert.equal(page.slice(r.from, r.to), '${space.readPage("x")}');
  assert.equal(checkPage(page, shippedAllowlist()).ok, false, "the filter's own verdict is unchanged");
});

test("rule: the reasons table names a line of text for every id", () => {
  for (const [id, r] of Object.entries(REASONS)) assert.ok(r.text.length > 10, id);
});

test("rule: a mermaid diagram with options is refused by the write filter's own rule, and so by the rule too", () => {
  const allow = compileAllowlist([...SHIPPED_ALLOWLIST, "mermaid.*"]);
  const options = judgePage('${mermaid.diagram("flowchart LR", {width = "10"})}\n', "Notes/Page", allow, LIMIT);
  assert.equal(options.refused, true);
  assert.ok(options.reasons.some((r) => r.id === "expression" && r.detail.startsWith("call-options:")), JSON.stringify(options.reasons));
  assert.equal(judgePage('${mermaid.diagram("flowchart LR")}\n', "Notes/Page", allow, LIMIT).refused, false);
  assert.equal(judgePage("```mermaid\nflowchart LR\n```\n", "Notes/Page", allow, LIMIT).refused, false);
});

test("rule: the time limit is the only limit, and a check over it says so", () => {
  const page = "${1 + 1}\n".repeat(50_000);
  const j = judgePage(page, "Notes/Page", shippedAllowlist(), { timeLimitMs: 1 });
  assert.ok(j.reasons.some((r) => r.id === "time" && r.line === 0), JSON.stringify(j.reasons.slice(0, 3)));
  assert.equal(j.refused, true);
  assert.equal(judgePage(page, "Notes/Page", shippedAllowlist(), { timeLimitMs: 60_000 }).refused, false);
});

test("rule: a page the Markdown parser is slow on ends with the time reason within the limit, plus the one parse", () => {
  const t0 = performance.now();
  const j = judgePage("![a](".repeat(8_000), "Notes/Page", shippedAllowlist(), { timeLimitMs: 100 });
  const ms = performance.now() - t0;
  // The parse itself cannot be interrupted here; a caller that must hold the limit uses the worker.
  assert.ok(j.reasons.every((r) => r.id === "time" || r.id === "unclosed"), JSON.stringify(j.reasons.slice(0, 3)));
  assert.ok(ms < 30_000, `${Math.round(ms)} ms`);
});

test("rule: a complete directive in code passes when evaluating it can run nothing (text of a shell, a placeholder, a bare name)", () => {
  const pass = [
    "- write `${…}` for a directive, or `${…}` twice\n",
    "1. the `${…}` form\n",
    "```\n- API_TOKEN=${API_TOKEN}\n```\n",
    '```bash\nU="${SUDO_USER:-$(logname 2>/dev/null || echo root)}"\n```\n',
    '```bash\nOUT="${OUT_DIR:-$(pwd)}/out.txt"\n```\n',
    "```zsh\nPROMPT='%{${esc}[${COLOR}m%}%n ${vcs_info_msg_0_} '\n```\n",
    "    cd ${HOME}/bin\n",
    "`${1 + x * 2}` and `${-n}`\n",
    "# A header with `${NAME}`\n",
    "| a | b |\n|---|---|\n| `${NAME}` | `${a b}` |\n",
    "`${A:-${B}}`\n",
  ];
  for (const page of pass) assert.deepEqual(ids(page), [], JSON.stringify(page));
  const allow = compileAllowlist([...SHIPPED_ALLOWLIST, "ITAM.views.*"]);
  assert.deepEqual(ids("${ITAM.views.page(_CTX.currentPage.name)}\n\n```\nT=${API_TOKEN}\n```\n", "Notes/Page", allow), []);
});

test("rule: in code, a call off the allowlist, a never-allowed name and an assignment stay refused", () => {
  const refused: Array<[string, ReasonId[]]> = [
    ["`${tostring(1)}`\n", ["code-span"]],
    ["```\n${tostring(1)}\n```\n", ["code-fence"]],
    ["    ${tostring(1)}\n", ["code-indent"]],
    ["`${space.readPage}`\n", ["code-span"]],
    ["`${os}`\n", ["code-span"]],
    ["`${x = 1}`\n", ["code-span"]],
    ["```\n${local x = 1}\n```\n", ["code-fence"]],
  ];
  for (const [page, want] of refused) assert.deepEqual([...new Set(ids(page))].sort(), [...want].sort(), JSON.stringify(page));
  // Outside code nothing changes: a bare name is refused as before.
  assert.deepEqual(ids("Text ${HOME} here\n"), ["expression"]);
});

test("rule: F is a function like any other: off the allowlist it is refused", () => {
  // The shipped allowlist does not have F; the server has no rule of its own for it.
  for (const page of ['${F("SUM(A1:A2)")}\n', '${F("SUM(B1:C100)","2","Other/Page")}\n', "${F}\n"]) {
    const j = judgePage(page, "Notes/Page", shippedAllowlist(), LIMIT);
    assert.equal(j.refused, true, page);
    assert.deepEqual([...new Set(j.reasons.map((r) => r.id))], ["expression"], page);
    const rules = checkPage(page, shippedAllowlist()).violations.map((v) => `${v.rule}: ${v.detail}`);
    assert.ok(rules.includes(page.startsWith("${F(") ? "call-not-allowed: F" : "reference-not-allowed: F"), JSON.stringify(rules));
  }
});

test("rule: in code, member and index access, tables and arithmetic of names nobody defines run nothing", () => {
  const bodies = ["user.name", "{ secrets.TOKEN }", "arr[0]", "var.region", 'a["x"].b', "{x = 1, [2] = a.b}", "-a.b + #c"];
  const pages = (body: string) => [
    `\`\`\`js\nconst s = \`\${${body}}\`;\n\`\`\`\n`,
    `* run \`\${${body}}\` here\n`,
  ];
  for (const body of bodies) for (const page of pages(body)) assert.deepEqual(ids(page), [], page);
  assert.deepEqual(ids("```yaml\ntoken: ${{ secrets.TOKEN }}\n```\n"), []);
  assert.deepEqual(ids("```bash\necho ${arr[0]}\n```\n"), []);
  assert.deepEqual(ids('```hcl\nregion = "${var.region}"\n```\n'), []);
  assert.deepEqual(ids("* run `${{ matrix.os }}`\n"), []);
  // `github` is a namespace of SilverBullet, never allowed: refused wherever it stands.
  assert.deepEqual(ids("* run `${{ github.sha }}`\n"), ["code-span"]);
  // A name something defines, or a call, may run code: refused.
  const allow = shippedAllowlist();
  const lib = { timeLimitMs: 2000, libraryRoots: ["Kit"] };
  for (const body of ["Kit.list", "Kit", "Kit + 1", "{ Kit.x }", "math.x", "table.x", "_CTX.x", "_G.x", "a.b()", "a.b:c()", "{ f() }", 'a .. "b"', "a[b()]", "space.x"]) {
    for (const page of pages(body)) assert.ok(judgePage(page, "Notes/Page", allow, lib).refused, page);
  }
  // `string.x` and `query.x` are on the allowlist: the write filter allows them everywhere, in text too.
  assert.deepEqual(ids("`${string.x}`\n"), []);
  assert.deepEqual(ids("Text ${string.x}\n"), []);
  // A page variable is judged by its value, which replaces it; a name the page defines is never read as nobody's.
  const withUser = "${local user = 1}\n\n`${user.name}`\n";
  const variables = pageVariables(withUser, allow, { major: 3, libraryRoots: ["Kit"] });
  assert.deepEqual(judgePage(withUser, "Notes/Page", allow, { ...lib, variables }).reasons, []);
  assert.match(runsSomething("user.name", allow, undefined, definedNames(allow, [], ["user"])) ?? "null", /reads user/);
  assert.match(runsSomething("user", allow, undefined, definedNames(allow, [], ["user"])) ?? "null", /reads user/);
  assert.match(runsSomething("Kit", allow, undefined, definedNames(allow, ["Kit"])) ?? "null", /reads Kit/);
  // Bare too: a global of the release, a name that starts with `_`.
  for (const body of ["math", "_CTX", "_ENV", "_G", "_x", "-math", "Kit"]) assert.match(runsSomething(body, allow, undefined, definedNames(allow, ["Kit"])) ?? "null", /which is defined|never-allowed/, body);
  for (const page of ["`${_CTX}`\n", "`${_ENV}`\n", "```\n${math}\n```\n", "* `${_x}`\n"]) assert.ok(judgePage(page, "Notes/Page", allow, LIMIT).refused, page);
  // The roots not known: a name in code is refused.
  for (const page of ["`${user.name}`\n", "`${HOME}`\n"]) assert.ok(judgePage(page, "Notes/Page", allow, { timeLimitMs: 2000 }).refused, page);
  assert.deepEqual(judgePage("`${1 + 2}`\n", "Notes/Page", allow, { timeLimitMs: 2000 }).reasons, []);
});
