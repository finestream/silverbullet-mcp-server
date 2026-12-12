// Page variables of SilverBullet 3 (src/filter/variables.ts; docs/security.md, section 5, *Page
// variables*): each clause of what the filter allows, through the verdict the server uses
// (shown.ts, the filter and the rule together).

import test from "node:test";
import assert from "node:assert/strict";
import { compileAllowlist, HARMLESS_GLOBALS, NEVER_ALLOWED, SHIPPED_ALLOWLIST, shippedAllowlist } from "./allowlist.ts";
import { analyseShown } from "./shown.ts";
import { checkPage } from "./filter.ts";
import { definitionOf, libraryRoots, pageVariables, releaseGlobals, type VariableContext } from "./variables.ts";

const V3: VariableContext = { major: 3, libraryRoots: ["Kit", "kit"] };
const withDate = compileAllowlist([...SHIPPED_ALLOWLIST, "os.date"]);

/** The findings on a page, as `rule: detail`. */
const findings = (page: string, ctx: VariableContext | undefined = V3, allow = withDate) =>
  analyseShown(page, "Notes/Page", allow, 2000, ctx).findings.map((f) => `${f.rule}: ${f.detail}`);
const accepted = (page: string, ctx?: VariableContext, allow?: ReturnType<typeof compileAllowlist>) => assert.deepEqual(findings(page, ctx, allow), [], page);
const refused = (page: string, why: RegExp, ctx?: VariableContext) => {
  const f = findings(page, ctx);
  assert.ok(f.some((x) => why.test(x)), `${page}: ${JSON.stringify(f)}`);
};

test("variables: the two forms SilverBullet 3 reads as a definition, and nothing else", () => {
  assert.deepEqual(definitionOf("x = 1"), { name: "x", local: false, expr: " 1" });
  assert.deepEqual(definitionOf(" local  total=2"), { name: "total", local: true, expr: "2" });
  for (const body of ["x == 1", "1 + 1", "t.x = 1", "x, y = 1, 2", "-- c\nx = 1"]) assert.equal(definitionOf(body), null, body);
});

test("variables: allowed on SilverBullet 3 where the release is known; refused on 2 and where it is not known", () => {
  const page = "${local total = 40 + 2}\n\nTotal: ${total}\n";
  accepted(page);
  refused(page, /^page-variable: total: SilverBullet 2 has no page variables$/, { major: 2, libraryRoots: [] });
  refused(page, /^page-variable: total: the release of SilverBullet is not known/, { major: null, libraryRoots: [] });
  const none = analyseShown(page, "Notes/Page", withDate, 2000).findings.map((f) => `${f.rule}: ${f.detail}`);
  assert.ok(none.some((x) => /^page-variable: total: the release of SilverBullet is not known/.test(x)), JSON.stringify(none));
  refused(page, /SilverBullet 4 has no page variables/, { major: 4, libraryRoots: [] });
  // The libraries' roots not known (no scan yet, a library that does not parse): every variable is refused.
  refused(page, /^page-variable: total: the names the libraries of the space define are not known \(a page in Library\/ changed\)$/, { major: 3, libraryRoots: null, rootsUnknown: "a page in Library/ changed" });
  // The filter alone, without the space's context, refuses every definition as before.
  assert.equal(checkPage(page, shippedAllowlist()).ok, false);
});

test("variables: a name that already means something is refused", () => {
  const name = (n: string) => `\${${n} = 1}\n`;
  for (const n of ["string", "index", "templates", "template", "os", "space", "pageVars", "tostring", "each", "widgets"]) refused(name(n), new RegExp(`^page-variable: ${n}: the name is a global of the release$`));
  // A root of an allowlist entry the operator added.
  const withViews = compileAllowlist([...SHIPPED_ALLOWLIST, "Kanboard.views.*"]);
  assert.ok(findings(name("Kanboard"), V3, withViews).some((x) => /the name is a global of the release/.test(x)));
  assert.deepEqual(findings(name("Kanboard"), V3, shippedAllowlist()), []);
  for (const n of ["Kit", "kit"]) refused(name(n), /the name is defined by a library of the space/);
  for (const n of ["end", "nil", "local", "function"]) refused(name(n), /Lua keyword or a query word/);
  for (const n of ["query", "from", "where", "select", "order", "limit", "group", "key", "using", "desc"]) refused(name(n), /Lua keyword or a query word/);
  for (const n of ["_x", "_", "_CTX", "_G", "_ENV"]) refused(name(n), /the name starts with _/);
  refused("${x = 1}\n\n${x = 1}\n", /^page-variable: x: the name is defined more than once on the page$/);
  refused("${x = 1}\n\n${local x = 2}\n", /defined more than once/);
});

test("variables: the globals a name is checked against are every global the release check classifies, and the allowlist's roots", () => {
  const globals = releaseGlobals(compileAllowlist([...SHIPPED_ALLOWLIST, "Kanboard.views.*", "*.upper"]));
  for (const n of [...HARMLESS_GLOBALS, ...NEVER_ALLOWED.map((x) => x.split(".")[0]), "Kanboard", "query", "templates"]) assert.ok(globals.has(n), n);
  assert.ok(!globals.has("upper") && !globals.has("*"));
});

test("variables: a value is data: literals, tables, arithmetic, text, queries, the index, string functions, os.date, the page's name", () => {
  for (const value of [
    "42",
    '"plain words"',
    "true",
    "nil",
    "{1, 2, 3}",
    '{name = "a", count = 2}',
    "(6 * 7) - 1",
    '"Total: " .. 42',
    "query[[from p = index.pages() select p.name]]",
    'query[[from p = index.tag "page" where p.name ~= "x" order by p.name limit 3 select p.name]]',
    'query[[from p = index.tag "task" group by p.page select {page = key, n = count(group)}]]',
    'index.tag "page"',
    'string.len("abc")',
    'os.date("%Y-%m-%d")',
    "_CTX.currentPage.name",
    "_CTX.sourcePage.name",
  ]) {
    accepted(`\${v = ${value}}\n`);
    accepted(`\${local v = ${value}}\n`);
  }
});

test("variables: a value that is or may return a function, a widget or more than the page's name is refused", () => {
  const cases: Array<[string, RegExp]> = [
    ["function() return 1 end", /function-definition/],
    ["string", /a reference to a global/],
    ["string.len", /a reference to a global/],
    ["templates.pageItem", /a reference to a global/],
    ["{f = string.len}", /a reference to a global/],
    ["index", /a reference to a global|reference-not-allowed: index/],
    ["_CTX", /_CTX beyond the names of the current and the source page/],
    ["_CTX.currentPage", /_CTX beyond/],
    ["_CTX.currentPage.tags", /_CTX beyond/],
    ['templates.pageItem({name = "a"})', /a call that may return a widget or a function/],
    ['template.each(query[[from p = index.pages() select p]], templates.pageItem)', /a call that may return a widget or a function/],
    ['query[[from p = index.pages() select templates.pageItem(p)]]', /a call that may return a widget or a function/],
    ['("abc"):len()', /a call that may return a widget or a function|dynamic-call/],
    ["tostring(1)", /call-not-allowed: tostring/],
    ["os.time()", /denied-name|a call that may return/],
    ["query[[from p = index.pages() order by p.name using cmp]]", /comparator|call-not-allowed/],
  ];
  for (const [value, why] of cases) refused(`\${local v = ${value}}\n`, why);
});

test("variables: a reference is judged as the value it stands for", () => {
  accepted("${a = 6}\n${b = a * 7}\n\nAnswer: ${b}, page ${_CTX.currentPage.name}\n");
  accepted("${local names = query[[from p = index.pages() select p.name]]}\n\n${#names} pages\n");
  accepted('${local t = "Status"}\n\n${query[[from p = index.tag "page" where p.status == t select p.name]]}\n');
  // Plain text from a variable passes as a value joined to text does.
  accepted('${local who = "the team"}\n\nWritten by ${who}.\n');
  // A reference to a name the page does not define (or defines and the filter refuses) stays refused.
  refused("${y}\n", /reference-not-allowed: y/);
  refused("${string = 1}\n\n${string}\n", /page-variable: string/);
  // A circle is refused, not followed.
  refused("${a = b}\n${b = a}\n", /^page-variable: a: the variable refers to itself \(a → b → a\)$/);
  refused("${a = a + 1}\n", /refers to itself/);
  // A variable that refers to a refused one is refused too.
  refused("${a = string}\n${b = a}\n", /page-variable: b: reference-not-allowed: a/);
});

test("variables: a variable is never called, nor passed where a function or a written argument is required", () => {
  for (const use of ["${v()}", "${v.x()}", "${v[1]()}", "${v:upper()}"]) refused(`\${local v = 1}\n\n${use}\n`, /page-variable: the page variable v is called/);
  refused('${local v = "%Y"}\n\n${os.date(v)}\n', /the page variable v is passed to os.date, which takes what is written/);
  refused("${local v = 1}\n\n${template.each(query[[from p = index.pages() select p]], v)}\n", /passed where a function is required/);
  refused("${local v = 1}\n\n${query[[from p = index.pages() order by p.name using v]]}\n", /passed where a function is required/);
  // A query that names its row like a variable: the filter would not tell them apart.
  refused("${local p = 1}\n\n${query[[from p = index.pages() select p.name]]}\n", /a query binds a row by the name of the page variable p/);
  // A bare field reference that could fall back to a page variable of the same name: the filter cannot
  // tell which SilverBullet shows, so it judges the page variable's value (substituted) wherever the name
  // stands, in a query's select or where too. Substituting is at least as strict as either reading, so a
  // variable whose value spells a directive is refused there, and a denied call in the value is refused.
  refused('${name = "$" .. "{tostring(880000 + 1)}"}\n\n${query[[from p = index.tag "page" limit 1 select name]]}\n', /shown-text/);
  refused('${name = space.readPage("CONFIG")}\n\n${query[[from p = index.tag "page" where p.x == name select p.name]]}\n', /page-variable: name/);
  // The same name as a safe value stands, bare, inside the query.
  accepted('${name = "ok"}\n\n${query[[from p = index.tag "page" limit 1 select name]]}\n');
});

test("variables: a definition stands in the page's text; in data, a name, a string or on a template page it is refused", () => {
  refused("---\ntitle: ${x = 1}\n---\nText\n", /page-variable: x: a page variable is defined only in the page's text/);
  refused("```data\nk: ${x = 1}\n```\n", /page-variable: x: a page variable is defined only in the page's text|nest-data/);
  refused('${"${x = 1}"}\n', /page-variable: x/);
  refused("Text [k: ${x = 1}]\n", /page-variable: x: a page variable is defined only in the page's text/);
  refused("---\ntags: meta/template\n---\n${x = 1}\n", /page-variable: x: a template page defines no variables/);
  refused("#meta/template\n\n${x = 1}\n", /a template page defines no variables/);
  const name = analyseShown("Text\n", "Notes/${x = 1}", withDate, 2000, V3).findings.map((x) => x.rule);
  assert.notDeepEqual(name, []);
  // Code counts as text: a definition the filter allows passes there too.
  accepted("`${local v = 1}`\n");
});

test("variables: a page whose variables are all allowed has no finding; a refused one is a variable, which refuses the page's render", () => {
  const ok = analyseShown("# Sums\n\n${local a = 2}\n\nTwice: ${a * 2}\n", "Notes/Sums", withDate, 2000, V3);
  assert.deepEqual(ok.findings, []);
  const bad = analyseShown("# Sums\n\n${local string = 2}\n", "Notes/Sums", withDate, 2000, V3);
  assert.ok(bad.findings.length > 0 && bad.findings.every((f) => f.variable), JSON.stringify(bad.findings));
  // Said once, in the filter's words.
  assert.equal(bad.findings.length, 1, JSON.stringify(bad.findings));
});

test("variables: the definitions on a page, read without evaluating anything", () => {
  const vars = pageVariables("${a = 1}\n${local b = a + 1}\n", withDate, V3);
  assert.deepEqual([...vars.allowed.keys()], ["a", "b"]);
  assert.equal(vars.allowed.get("b")!.substituted.replace(/\s+/g, ""), "(1)+1");
  assert.equal(pageVariables("No variables: ${1 + 1}, ${x == 1}\n", withDate, V3).allowed.size, 0);
});

test("library roots: what space-lua in Library/ assigns; unknown when a block does not parse", () => {
  const page = [
    "# Kit",
    "```space-lua",
    "Kit = Kit or {}",
    "Kit.views = {}",
    "function Kit.views.list() return 1 end",
    "function helper() return 2 end",
    "local hidden = 3",
    "local function private() end",
    "_G.other = 4",
    "```",
    "```lua",
    "notRead = 1",
    "```",
  ].join("\n");
  assert.deepEqual(libraryRoots(page), { roots: ["Kit", "helper", "other"] });
  assert.deepEqual(libraryRoots("```space-lua\nx = = 1\n```\n"), { error: "a space-lua block does not parse" });
  assert.deepEqual(libraryRoots('```space-lua\nlocal n = "y"\n_G[n] = 1\n```\n'), { error: "a space-lua block assigns a global by a computed name" });
  assert.deepEqual(libraryRoots("No code here.\n"), { roots: [] });
});

test("library roots: a name assigned anywhere in a block counts, inside do, if, loops and functions too, unless a local of that name is in scope there", () => {
  const page = [
    "```space-lua",
    "do inDo = 1 end",
    "if true then inIf = 2 else inElse = 3 end",
    "for i = 1, 2 do inFor = i end",
    "while false do inWhile = 1 end",
    "local function setup(param)",
    "  inFunction = {}",
    "  inFunction.x = 1",
    "  function nested() end",
    "  local mine = 1",
    "  mine = 2",
    "  param = 3",
    "  do local inner = 1; inner = 2 end",
    "  inner = 4",
    "  for k, v in pairs({}) do k = 1; v = 2 end",
    "  for i = 1, 2 do i = 3 end",
    "  local function helper() end",
    "  helper = nil",
    "end",
    "local t = function(a) a = 1; inExpression = 1 end",
    "local early = early",
    "setup = nil",
    "local x; x, outside = 1, 2",
    "```",
  ].join("\n");
  assert.deepEqual(libraryRoots(page), { roots: ["inDo", "inElse", "inExpression", "inFor", "inFunction", "inIf", "inWhile", "inner", "nested", "outside"] });
});

test("library roots: a global assigned through _G or _ENV by its name counts; anything else the reader cannot read for certain leaves them unknown", () => {
  const block = (lines: string) => `\`\`\`space-lua\n${lines}\n\`\`\`\n`;
  assert.deepEqual(libraryRoots(block("_G.X = 1\n_ENV.Y.z = 2\nt = {}\nt._G = 1\nlocal u = { _G = 1 }")), { roots: ["X", "Y", "t"] });
  for (const code of ["register(_G)", "debug.traceback()"]) assert.ok("error" in libraryRoots(block(code)), code);
  assert.deepEqual(libraryRoots(block("Kit = setmetatable({}, { __index = function() end })")), { roots: ["Kit"] });
  // A function defined on a table under an opaque name is no use of it; looking at _G is not either.
  assert.deepEqual(libraryRoots(block("m = m or {}\nfunction m.debug(x) end\nfunction m.load() end\nm.debug(1)")), { roots: ["m"] });
  assert.deepEqual(libraryRoots(block("function f()\n  if _G ~= nil then return table.keys(_G) end\nend")), { roots: ["f"] });
  for (const code of ["local g = _G", "f(_G)", "table.insert(_G, 1)", "if _G == x then end", "return _G"]) assert.ok("error" in libraryRoots(block(code)), code);
});
