// Writes through the server: the write filter (docs/security.md, section 5),
// the file-type rule, Library/ unfiltered only with w, conditional edits with
// dryRun (docs/architecture.md, "Tool surface").

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, connect, BEARERS, DEFAULT_ACCESS_LIST, unique, type RunningServer, type McpClient } from "./harness.ts";
import { sb, T, V3, ONLY_3 } from "../lib/env.ts";
import { SHIPPED_ALLOWLIST } from "../../src/filter/allowlist.ts";

let server: RunningServer;
let alice: McpClient;
let bob: McpClient;
/** Files the tests create in alpha; removed as admin at the end (alice has no d under Projects/). */
const created: string[] = [];
const track = (name: string) => {
  created.push(name.includes(".") ? name : `${name}.md`);
  return name;
};

before(async () => {
  server = await startServer({ accessList: DEFAULT_ACCESS_LIST + "bob beta / rw\nbob beta Library/ rw\n", env: { MCP_FILE_TYPES: ".md,.csv" } });
  alice = await connect(server.url, BEARERS.alice);
  bob = await connect(server.url, BEARERS.bob);
});

after(async () => {
  await Promise.all([alice?.close(), bob?.close()]);
  await server?.stop();
  for (const f of created) await sb.remove(T.admin, "alpha", f);
});

const REFUSED: Array<[string, string, RegExp]> = [
  ["a space-lua fence", "Text\n\n```space-lua\nfunction f() end\n```\n", /line 3, fence: ```space-lua block/],
  ["a space-style fence with tildes", "~~~space-style\nbody {}\n~~~\n", /line 1, fence: ```space-style/],
  ["a fence inside an HTML comment", "<!--\n```space-lua\nx = 1\n```\n-->\n", /line 2, fence-hidden/],
  ["a function definition in a directive", "List: ${template.each(query[[from p = index.tag \"page\"]], function(p) return p.name end)}\n", /line 1, function-definition/],
  ["an assignment in a where clause", '${query[[from p = index.tag "page" where (function() _G.x = 1 return true end)()]]}\n', /function-definition/],
  ["a call not on the allowlist", 'A\n\nB ${space.readPage("CONFIG")}\n', /line 3, denied-name: space.readPage/],
  ["a reference not on the allowlist", "${foo.bar}\n", /line 1, reference-not-allowed: foo.bar/],
  ["a library's function, which the shipped allowlist does not hold", "${views.page(_CTX.currentPage.name)}\n", /line 1, call-not-allowed: views.page/],
  ["a dynamic call", '${_G["sp".."ace"].readPage("CONFIG")}\n', /dynamic-call/],
  ["a tag that is not a literal", "${query[[from index.tag(x) select name]]}\n", /tag-not-literal/],
  ["the space-lua tag", '${query[[from s = index.tag "space-lua" select s.ref]]}\n', /script-tag: index.tag "space-lua"/],
  ["a directive that does not parse", "${1 +}\n", /parse-error/],
  ["a baked section with code (re-evaluated by a person's command)", '<!--#lua space.readPage("CONFIG") -->\n| a |\n<!--/lua-->\n', /line 1, denied-name: space.readPage/],
  ["a query without a named row", '${query[[from index.tag "page" where status == "x" select name]]}\n', /unnamed-query/],
];

test("write filter: each rule refuses the write, naming the rule and the line; nothing is written", async () => {
  for (const [what, content, expected] of REFUSED) {
    const name = unique("Projects/Filtered");
    const r = await alice.call("create-note", { filename: name, content });
    assert.equal(r.isError, true, `${what}: accepted?\n${r.text}`);
    assert.match(r.text, /^Refused by the write filter: the page would hold code \(/, what);
    assert.match(r.text, expected, what);
    assert.equal((await sb.read(T.alice, "alpha", `${name}.md`)).status, 404, `${what}: nothing was written`);
  }
});

test("write filter: page variables: on SilverBullet 3 one with a new name and a value that is data is accepted; on 2 none; a name a library of the space defines is refused", async () => {
  const name = track(unique("Projects/Variables"));
  const r = await alice.call("create-note", { filename: name, content: "# Variables\n\n${local total = 40 + 2}\n\nTotal: ${total}\n" });
  if (V3) assert.equal(r.isError, false, r.text);
  else {
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /^Refused by the write filter: the page would hold code \(line 3, page-variable: total: SilverBullet 2 has no page variables/);
  }
  for (const [content, why] of [
    ["${local string = 1}\n", /page-variable: string: the name is a global of the release/],
    // Library/Mine of the seed defines mylib_fn; the scan read it.
    ["${mylib_fn = 1}\n", /page-variable: mylib_fn: the name is defined by a library of the space/],
    ["${local v = 1}\n\n${v()}\n", /page-variable: the page variable v is called/],
  ] as const) {
    const bad = unique("Projects/Variables");
    const refused = await alice.call("create-note", { filename: bad, content });
    assert.equal(refused.isError, true, refused.text);
    assert.match(refused.text, V3 ? why : /SilverBullet 2 has no page variables/, content);
    assert.equal((await sb.read(T.alice, "alpha", `${bad}.md`)).status, 404);
  }
});

test("write filter: a clean page with queries, templates and a footer is accepted", async () => {
  const name = track(unique("Projects/Clean"));
  const content = [
    "---",
    "tags: project",
    "status: active",
    "---",
    "# Clean",
    "",
    "Sum: ${1 + 2}",
    "${template.each(query[[from p = index.tag \"page\" where string.startsWith(p.name, \"Projects/\") order by p.name limit 3]], templates.pageItem)}",
    "${query[[from q = index.tag \"page\" where q.status == \"active\" select q.name]]}",
    "",
    "${templates.pageItem(_CTX.currentPage)}",
    "",
  ].join("\n");
  const r = await alice.call("create-note", { filename: name, content });
  assert.equal(r.isError, false, r.text);
  assert.match(r.data!.revision, /^sha256:[0-9a-f]+$/, "a revision comes without the quotation marks of the ETag");
  const back = await alice.call("read-note", { filename: name });
  assert.equal(back.data!.content, content);
});

test("write filter: an expression in code with a call off the allowlist is refused", async () => {
  const span = await alice.call("create-note", { filename: track(unique("Projects/Span")), content: "A code span: `${tostring(1)}`\n" });
  assert.equal(span.isError, true, span.text);
  assert.match(span.text, /^Refused by the write filter: the page would hold code \(line 1, code: an expression in code may run something\)\. Nothing was written\. .*only text the filter can check completely/);
});

test("write filter: on a page with none of the exotic constructs, code that only the page shows is code", { skip: ONLY_3 }, async () => {
  const content = "# Snippets\n\nIntro.\n\nA code span: `${tostring(1)}`\n\n```lua\nprint(${tostring(2)})\n```\n";
  const r = await alice.call("create-note", { filename: track(unique("Projects/Snippets")), content });
  assert.equal(r.isError, false, r.text);
  // In a list item the index holds the text: still judged.
  const item = await alice.call("create-note", { filename: track(unique("Projects/Item")), content: "Intro.\n\n* `${tostring(1)}`\n" });
  assert.equal(item.isError, true, item.text);
});

test("write filter: refuses an exotic construct in agent writes, naming it", { skip: ONLY_3 }, async () => {
  const r = await alice.call("create-note", { filename: track(unique("Projects/Exotic")), content: "Intro.\n\n![[Projects/Other@12]]\n" });
  assert.equal(r.isError, true, r.text);
  assert.match(r.text, /^Refused by the write filter: the page would hold what agents may not write.*partial-transclusion.*Nothing was written\./);
});

test("write filter: agents may not write a `$` in a data block with its own tag, in a page name or a link target, nor a library or repository tag; a plain data block may hold one", { skip: ONLY_3 }, async () => {
  const refused: Array<[string, RegExp]> = [
    ["Intro.\n\n```#thing\na: \"$\"\n```\n", /tagged-data-dollar/],
    ["Intro.\n\n```#meta/library/remote\nname: X\nuri: https://example.com/X.md\n```\n", /library-tag/],
    ["---\ntags: meta/library\n---\nIntro.\n", /library-tag/],
    ["Intro.\n\nSee [[Projects/Costs in $]].\n", /link target with `\$`/],
  ];
  for (const [content, why] of refused) {
    const r = await alice.call("create-note", { filename: track(unique("Projects/Dollar")), content });
    assert.equal(r.isError, true, content);
    assert.match(r.text, why);
    assert.match(r.text, /Nothing was written\./);
  }
  const named = await alice.call("create-note", { filename: unique("Projects/Costs $"), content: "Text.\n" });
  assert.equal(named.isError, true, named.text);
  assert.match(named.text, /holds `\$`/);
  const ok = await alice.call("create-note", { filename: track(unique("Projects/Data")), content: "Intro.\n\nCosts $5.\n\n```data\nprice: \"$5\"\n```\n" });
  assert.equal(ok.isError, false, ok.text);
});

test("write filter: edit-note filters the resulting page, not the edit", async () => {
  const name = track(unique("Projects/Edited"));
  const created = await alice.call("create-note", { filename: name, content: "Value: ${1 + 1}\n" });
  assert.equal(created.isError, false, created.text);
  const bad = await alice.call("edit-note", { filename: name, expectedRevision: created.data!.revision, edits: [{ oldText: "1 + 1", newText: 'space.readPage("CONFIG")' }] });
  assert.equal(bad.isError, true);
  assert.match(bad.text, /Refused by the write filter.*denied-name: space.readPage/);
  const same = await alice.call("read-note", { filename: name });
  assert.equal(same.data!.content, "Value: ${1 + 1}\n", "nothing was written");
});

test("write filter: Library/ is not filtered, and is writable only with w (bob on beta, not alice on alpha)", async () => {
  const code = "```space-lua\nfunction test_lib_fn() return 1 end\n```\n";
  const denied = await alice.call("create-note", { filename: "Library/Agent", content: code });
  assert.equal(denied.isError, true);
  assert.match(denied.text, /Denied by the access list: user "alice" has no "w" on alpha\/Library\/Agent/);
  const name = unique("Library/Bot");
  const ok = await bob.call("create-note", { filename: name, content: code });
  assert.equal(ok.isError, false, ok.text);
  await bob.call("delete-note", { filename: name }); // bob has no d: cleaned up below as admin
  await sb.remove(T.admin, "beta", `${name}.md`);
  const relaxed = server.logs.filter((l) => l.includes("config.relaxed") && l.includes("Library/"));
  assert.ok(relaxed.length > 0, "w on Library/ is reported at start as a relaxed setting");
});

test("the report page cannot be written or deleted through the tools", async () => {
  const r = await alice.call("create-note", { filename: "MCP Server", content: "fake report", overwrite: true });
  assert.equal(r.isError, true);
  assert.match(r.text, /is the server's report page/);
  const d = await alice.call("delete-note", { filename: "MCP Server" });
  assert.match(d.text, /is the server's report page/);
});

test("file types: .md and the configured .csv are written; .png is refused; .html and .plug.js are never written", async () => {
  const csv = await alice.call("create-note", { filename: track(unique("Projects/data") + ".csv"), content: "a,b\n1,2\n" });
  assert.equal(csv.isError, false, csv.text);
  const png = await alice.call("create-note", { filename: "Projects/pic.png", content: "iVBORw0KGgo=", encoding: "base64" });
  assert.equal(png.isError, true);
  assert.match(png.text, /^Refused by the file-type rule: "Projects\/pic.png" is not of an allowed type \(allowed: .md, .csv\)/);
  for (const f of ["Projects/page.html", "Projects/x.plug.js", "Projects/x.lua"]) {
    const r = await alice.call("create-note", { filename: f, content: "x" });
    assert.equal(r.isError, true);
    assert.match(r.text, /^Refused by the file-type rule: ".*" files are executed or served as code/, f);
  }
  assert.ok(server.logs.some((l) => l.includes("config.relaxed") && l.includes(".csv")), "an extra file type is reported as a relaxed setting");
});

test("a check time limit above the shipped one is reported as a relaxed setting", async () => {
  assert.ok(!server.logs.some((l) => l.includes("config.relaxed") && l.includes("MCP_CHECK_TIMEOUT")), "the shipped limit is not reported");
  const s = await startServer({ env: { MCP_CHECK_TIMEOUT: "3s" } });
  try {
    assert.ok(s.logs.some((l) => l.includes("config.relaxed") && l.includes("MCP_CHECK_TIMEOUT") && l.includes("3 s")), s.logs.join("\n"));
  } finally {
    await s.stop();
  }
});

test("edit-note: the revision as create-note and read-note return it is accepted, with or without quotation marks", async () => {
  const name = track(unique("Projects/Revisions"));
  const created = await alice.call("create-note", { filename: name, content: "one two three\n" });
  assert.equal(created.isError, false, created.text);
  const fromCreate = created.data!.revision as string;
  assert.match(fromCreate, /^sha256:/);

  const first = await alice.call("edit-note", { filename: name, expectedRevision: fromCreate, edits: [{ oldText: "one", newText: "1" }] });
  assert.equal(first.isError, false, first.text);
  assert.equal(first.data!.previousRevision, fromCreate);

  const read = await alice.call("read-note", { filename: name });
  const fromRead = read.data!.revision as string;
  assert.equal(fromRead, first.data!.revision);
  assert.match(fromRead, /^sha256:/);
  const second = await alice.call("edit-note", { filename: name, expectedRevision: fromRead, edits: [{ oldText: "two", newText: "2" }] });
  assert.equal(second.isError, false, second.text);

  const quoted = await alice.call("edit-note", { filename: name, expectedRevision: `"${second.data!.revision}"`, edits: [{ oldText: "three", newText: "3" }] });
  assert.equal(quoted.isError, false, quoted.text);
  assert.equal((await sb.read(T.alice, "alpha", `${name}.md`)).text, "1 2 3\n");

  const stale = await alice.call("edit-note", { filename: name, expectedRevision: fromCreate, edits: [{ oldText: "3", newText: "x" }] });
  assert.equal(stale.isError, true);
  assert.match(stale.text, /Revision conflict/);
});

test("edit-note: a stale revision is rejected; dryRun returns the diff and writes nothing; a fresh revision writes", async () => {
  const name = track(unique("Projects/Conditional"));
  const created = await alice.call("create-note", { filename: name, content: "alpha beta gamma\n" });
  assert.equal(created.isError, false, created.text);
  const rev = created.data!.revision as string;

  const stale = await alice.call("edit-note", { filename: name, expectedRevision: '"sha256:0000"', edits: [{ oldText: "beta", newText: "BETA" }] });
  assert.equal(stale.isError, true);
  assert.match(stale.text, /^Revision conflict: .* Read it again before editing. Nothing was written./);

  const dry = await alice.call("edit-note", { filename: name, expectedRevision: rev, dryRun: true, edits: [{ oldText: "beta", newText: "BETA" }] });
  assert.equal(dry.isError, false, dry.text);
  assert.equal(dry.data!.applied, false);
  assert.equal(dry.data!.changed, true);
  assert.match(dry.data!.diff, /-alpha beta gamma\n\+alpha BETA gamma/);
  assert.equal((await sb.read(T.alice, "alpha", `${name}.md`)).text, "alpha beta gamma\n", "dryRun wrote nothing");

  const applied = await alice.call("edit-note", { filename: name, expectedRevision: rev, edits: [{ oldText: "beta", newText: "BETA" }, { oldText: "m", newText: "M", expectedMatches: 2 }] });
  assert.equal(applied.isError, false, applied.text);
  assert.equal(applied.data!.applied, true);
  assert.deepEqual(applied.data!.replacements, [1, 2]);
  assert.notEqual(applied.data!.revision, rev);
  assert.equal((await sb.read(T.alice, "alpha", `${name}.md`)).text, "alpha BETA gaMMa\n");

  // The old revision is stale now; SilverBullet's 412 becomes a conflict too.
  const again = await alice.call("edit-note", { filename: name, expectedRevision: rev, edits: [{ oldText: "BETA", newText: "x" }] });
  assert.equal(again.isError, true);
  assert.match(again.text, /Revision conflict/);

  const missing = await alice.call("edit-note", { filename: name, edits: [{ oldText: "BETA", newText: "x" }] } as Record<string, unknown>);
  assert.equal(missing.isError, true, "expectedRevision is required");
});

test("search: a pattern that backtracks catastrophically is refused after the time limit instead of blocking the server", async () => {
  const name = track(unique("Projects/Backtrack"));
  const created = await alice.call("create-note", { filename: name, content: "a".repeat(40) + "b\n" });
  assert.equal(created.isError, false, created.text);
  const t0 = performance.now();
  const r = await alice.call("search-notes", { query: "(a+)+$", maxResults: 5 });
  assert.equal(r.isError, true);
  assert.match(r.text, /took more than \d+ ms to match/);
  assert.ok(performance.now() - t0 < 6000, "the time limit holds");
  const names = await alice.call("list-notes", { namePattern: "^(P+|Pr)+x$" });
  assert.equal(names.isError, false, "a pattern that is harmless on short names still works");
  const literal = await alice.call("search-notes", { query: "(a+)+$", useRegex: false });
  assert.equal(literal.isError, false, literal.text);
});

test("create-note: an existing page is not overwritten without overwrite; read-multiple-notes reads by name and pattern", async () => {
  const name = track(unique("Projects/Once"));
  assert.equal((await alice.call("create-note", { filename: name, content: "first" })).isError, false);
  const twice = await alice.call("create-note", { filename: name, content: "second" });
  assert.equal(twice.isError, true);
  assert.match(twice.text, /already exists/);
  const multi = await alice.call("read-multiple-notes", { filenames: [name, "Projects/One", "CONFIG"], namePattern: "^Projects/Two" });
  assert.equal(multi.isError, false, multi.text);
  const notes = multi.data!.notes as Array<{ filename: string; content?: string; error?: string }>;
  assert.equal(notes.find((n) => n.filename === `${name}.md`)?.content, "first");
  assert.match(notes.find((n) => n.filename === "CONFIG.md")?.error ?? "", /Denied by the access list/);
  assert.ok(notes.some((n) => n.filename === "Projects/Two.md"));
});

test("write filter and scan: a reviewed member of a never-allowed namespace (os.date) is refused with the shipped list and accepted with its exact entry; the scan applies the same list", async () => {
  const name = track(unique("Projects/Today"));
  const content = 'Today: ${os.date("%Y-%m-%d")}\n';
  const refused = await alice.call("create-note", { filename: name, content });
  assert.equal(refused.isError, true, refused.text);
  assert.match(refused.text, /line 1, denied-name: os\.date \(allowable by an exact allowlist entry; not on this allowlist\)/);
  assert.equal((await sb.read(T.alice, "alpha", `${name}.md`)).status, 404, "nothing was written");

  const lenient = await startServer({ allowlist: [...SHIPPED_ALLOWLIST, "os.date"] });
  const alice2 = await connect(lenient.url, BEARERS.alice);
  try {
    assert.ok(lenient.logs.some((l) => l.includes("reviewed members of never-allowed namespaces: os.date")), `the relaxed setting is reported once at start:\n${lenient.logs.join("\n")}`);
    const ok = await alice2.call("create-note", { filename: name, content });
    assert.equal(ok.isError, false, ok.text);
    // Only that member: os.time stays refused on this server.
    const other = await alice2.call("edit-note", { filename: name, expectedRevision: ok.data!.revision, edits: [{ oldText: "Today:", newText: "Now: ${os.time()}" }] });
    assert.equal(other.isError, true, other.text);
    assert.match(other.text, /denied-name: os\.time/);
    // The scan with the lenient list has no finding for the page; with the shipped list it has the same finding as the filter.
    await lenient.rescan();
    const clean = (await sb.read(T.admin, "alpha", "MCP Server.md")).text;
    assert.ok(!clean.includes(name), `no finding for ${name} with os.date allowlisted:\n${clean}`);
    await server.rescan();
    const strict = (await sb.read(T.admin, "alpha", "MCP Server.md")).text;
    const row = strict.split("\n").find((l) => l.includes(name));
    assert.ok(row && row.includes("`denied-name`") && row.includes("os.date (allowable by an exact allowlist entry; not on this allowlist)"), `a finding for ${name} with the shipped list:\n${strict}`);
  } finally {
    await alice2.close();
    await lenient.stop();
  }
});

test("write filter: a page whose check does not end within the time limit is refused and nothing is written; another request is answered meanwhile", async () => {
  // The Markdown parser is quadratic on image openers that never close: 100 KB of them takes seconds,
  // 1 MB minutes (docs/security.md, section 5). The 1 MB page is refused on any machine; the 100 KB
  // one is refused where the parse takes more than the limit, and is data where it does not.
  const slow = (n: number) => "![a](".repeat(n);
  const big = track(unique("Projects/Slow"));
  const t0 = performance.now();
  const pending = alice.call("create-note", { filename: big, content: slow(199_999) }); // 999 995 characters: under the page limit
  const other = await bob.call("list-spaces");
  const otherMs = performance.now() - t0;
  assert.equal(other.isError, false, other.text);
  assert.ok(otherMs < 1500, `list-spaces took ${Math.round(otherMs)} ms while the check ran`);
  const refused = await pending;
  const ms = performance.now() - t0;
  assert.equal(refused.isError, true, "accepted?");
  assert.match(refused.text, /^Refused by the write filter: the check took more than 2000 ms: whether the page holds code is undecidable\. Nothing was written\./);
  assert.ok(ms >= 2000 && ms < 6000, `${Math.round(ms)} ms`);
  assert.equal((await sb.read(T.alice, "alpha", `${big}.md`)).status, 404, "nothing was written");

  const medium = track(unique("Projects/Slow"));
  const t1 = performance.now();
  const r = await alice.call("create-note", { filename: medium, content: slow(20_000) });
  assert.ok(performance.now() - t1 < 6000, `${Math.round(performance.now() - t1)} ms`);
  if (r.isError) {
    assert.match(r.text, /^Refused by the write filter: the check took more than 2000 ms/);
    assert.equal((await sb.read(T.alice, "alpha", `${medium}.md`)).status, 404, "nothing was written");
  } else {
    assert.equal((await sb.read(T.alice, "alpha", `${medium}.md`)).status, 200, "decided in time: the page is data, and written");
  }
});
