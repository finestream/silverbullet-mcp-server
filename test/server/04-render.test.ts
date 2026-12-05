// The render tools (docs/architecture.md, section 5; docs/security.md,
// section 12) against the compose test instance. gamma is the clean space
// with the Runtime API (alice write + Runtime API, bob read); alpha holds code
// on purpose, so rendering is blocked there; beta is bob's, alice has nothing.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { startServer, connect, credentialsFile, BEARERS, DEFAULT_ACCESS_LIST, unique, type RunningServer, type McpClient } from "./harness.ts";
import { navigateScript } from "../../src/render.ts";
import { WITHHELD } from "../../src/filter/shown.ts";
import { execFileSync } from "node:child_process";
import { sb, T, SB_URL, V3, CONFIG_PAGE, ONLY_3 } from "../lib/env.ts";
import { current } from "../instance.ts";

const RENDER_ACCESS =
  DEFAULT_ACCESS_LIST +
  `
alice gamma /          rwx
alice gamma Projects/  rwdx
alice gamma index      r
alice alpha Rendered   rx
bob   gamma /          rx
carol beta  /          rx
`;

let server: RunningServer;
let alice: McpClient;
let bob: McpClient;
let carol: McpClient;
/** Pages the tests create in gamma, removed as admin at the end whatever happened. */
const created: string[] = [];
const track = (name: string) => {
  created.push(`${name}.md`);
  return name;
};

before(async () => {
  server = await startServer({ accessList: RENDER_ACCESS });
  alice = await connect(server.url, BEARERS.alice);
  bob = await connect(server.url, BEARERS.bob);
  carol = await connect(server.url, BEARERS.carol);
});

after(async () => {
  await Promise.all([alice?.close(), bob?.close(), carol?.close()]);
  await server?.stop();
  for (const f of created) await sb.remove(T.admin, "gamma", f);
});

const PNG = "89504e470d0a1a0a";
const pngOf = (data: string) => Buffer.from(data, "base64");

test("render-note: expressions, the page context, a query over tasks, a template include and a transclusion are evaluated; no revision", async () => {
  const r = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(r.isError, false, r.text);
  const md = r.data!.content as string;
  assert.match(md, /^---\nstatus: draft\n---\n/, "the frontmatter is kept");
  assert.match(md, /Sum: 2\n/, "${1 + 1} renders 2");
  assert.match(md, /Current page: Rendered\n/, "_CTX.currentPage is set for the render");
  assert.match(md, /\* \[ \] \[\[Projects\/One@\d+\]\] Task one of project one/, "the task query rendered through templates.taskItem");
  assert.match(md, /\* \[x\] \[\[Projects\/One@\d+\]\] Task two of project one/);
  assert.match(md, /\* \[ \] \[\[Projects\/Two@\d+(\]\]|\|Projects\/Two\]\]:) Task of project two/);
  assert.match(md, /## Projects\n(?:[^\n]*\n)*?Projects\/One\n(?:[^\n]*\n)*?Projects\/Two\n/, "a select of plain values renders as text, one per line");
  assert.match(md, /marker-gamma-one/, "the transclusion is expanded");
  assert.doesNotMatch(md, /\$\{/, "no directive is left");
  assert.equal("revision" in r.data!, false, "render-note returns no revision");
  assert.deepEqual(r.data!.warnings, []);
  assert.equal(r.text, md);
});

test("render-note: a query with rows renders as an HTML table (SilverBullet's own output, left as it is)", async () => {
  const name = track(unique("Projects/Table"));
  const c = await alice.call("create-note", { space: "gamma", filename: name, content: 'Rows: ${query[[from p = index.tag "project" order by p.name select {Name = p.name, Status = p.status}]]}\n' });
  assert.equal(c.isError, false, c.text);
  const r = await alice.call("render-note", { space: "gamma", filename: name });
  assert.equal(r.isError, false, r.text);
  assert.match(r.data!.content, /<table>.*<th>Name<\/th>.*Projects\/One.*<\/table>/s);
});

test("screenshot-note: a valid PNG as MCP image content; selector clips; an unknown selector is an error that says so", async () => {
  const full = await alice.call("screenshot-note", { space: "gamma", filename: "Rendered" });
  assert.equal(full.isError, false, full.text);
  assert.equal(full.data!.mimeType, "image/png");
  assert.ok(full.data!.width > 0 && full.data!.height > 0, "a size");
  assert.equal(full.image?.mimeType, "image/png", "an image content block");
  const png = pngOf(full.image!.data);
  assert.equal(png.subarray(0, 8).toString("hex"), PNG, "the PNG signature");
  assert.equal(png.readUInt32BE(16), full.data!.width);
  assert.equal(png.readUInt32BE(20), full.data!.height);
  assert.equal(png.length, full.data!.bytes);
  assert.equal("revision" in full.data!, false);

  const clipped = await alice.call("screenshot-note", { space: "gamma", filename: "Rendered", selector: "#sb-editor" });
  assert.equal(clipped.isError, false, clipped.text);
  assert.ok(clipped.data!.height <= full.data!.height, "clipped to the editor");
  assert.equal(clipped.data!.selector, "#sb-editor");

  const none = await alice.call("screenshot-note", { space: "gamma", filename: "Rendered", selector: "#no-such-element" });
  assert.equal(none.isError, true);
  assert.match(none.text, /^Rendering failed: no visible element matches the selector/);
});

test("refusals: no x is refused by the access list; another file type by the file-type rule; a missing page is SilverBullet's 404", async () => {
  const noX = await alice.call("render-note", { space: "gamma", filename: "index" });
  assert.equal(noX.isError, true);
  assert.match(noX.text, /^Denied by the access list: user "alice" has no "x" on gamma\/index \(effective rights: r\)/);
  const shot = await alice.call("screenshot-note", { space: "gamma", filename: "index" });
  assert.match(shot.text, /has no "x"/);
  const csv = await alice.call("render-note", { space: "gamma", filename: "Projects/data.csv" });
  assert.match(csv.text, /^Refused by the file-type rule: only pages \(\.md\) are rendered/);
  const missing = await alice.call("render-note", { space: "gamma", filename: "Projects/Nope" });
  assert.match(missing.text, /^SilverBullet refused: SilverBullet has no gamma\/Projects\/Nope\.md \(404\)/);
});

test("refusals: a read-only member with x gets SilverBullet's 403 with the hint about Write and the Runtime API", async () => {
  const r = await bob.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(r.isError, true);
  assert.match(r.text, /^SilverBullet refused: SilverBullet refused the Runtime API \(403\) for space gamma: .*needs Write access to the space and the Runtime API granted to the user in the space's access grid.*A read-only member cannot render\./);
  const shot = await bob.call("screenshot-note", { space: "gamma", filename: "Rendered" });
  assert.match(shot.text, /Runtime API \(403\)/);
});

test("refusals: a user cannot render a page of a space SilverBullet does not grant, whatever the access list says", async () => {
  // carol has x on beta in the list; SilverBullet grants her nothing there.
  const r = await carol.call("render-note", { space: "beta", filename: "Secret" });
  assert.equal(r.isError, true);
  assert.match(r.text, /^SilverBullet refused: SilverBullet refused access \(403/);
  assert.doesNotMatch(r.text, /marker-beta-secret/);
});

test("scan findings block rendering in that space only; read and write there still work", async () => {
  const blocked = await alice.call("render-note", { space: "alpha", filename: "Rendered" });
  assert.equal(blocked.isError, true);
  assert.match(blocked.text, /^Rendering is blocked in space "alpha": the scan or the check on change found \d+ finding\(s\) on \d+ page\(s\) with code outside (CONFIG and )?Library\/.*report page "MCP Server"/);
  assert.match((await alice.call("screenshot-note", { space: "alpha", filename: "Rendered" })).text, /^Rendering is blocked in space "alpha"/);
  const read = await alice.call("read-note", { space: "alpha", filename: "Rendered" });
  assert.equal(read.isError, false, "read still works");
  const page = unique("Agent/Render block");
  const write = await alice.call("create-note", { space: "alpha", filename: page, content: "still writable\n" });
  assert.equal(write.isError, false, write.text);
  await alice.call("delete-note", { space: "alpha", filename: page });
  const ok = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(ok.isError, false, "gamma, which is clean, renders");
  const lines = server.logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l?.event === "request" && l.tool === "render-note" && l.space === "alpha");
  assert.equal(lines[lines.length - 1].outcome, "refused:render-block");
});

test("transclusion: a page that transcludes what its writer may not read is refused at write time, in every form SilverBullet expands", async () => {
  // The case found with the render tools: w and x under a path, no r on CONFIG, a page holding only a transclusion of CONFIG.
  const name = track(unique("Projects/Leak"));
  const refused = await alice.call("create-note", { space: "gamma", filename: name, content: `![[${CONFIG_PAGE}]]\n` });
  assert.equal(refused.isError, true, refused.text);
  assert.match(refused.text, new RegExp(String.raw`^Refused by the write filter: the page would transclude what its reader may not read \(line 1, transclusion-denied: !\[\[${CONFIG_PAGE}\]\]: user "alice" has no "r" on gamma/${CONFIG_PAGE}\)\. Nothing was written\.`));
  assert.equal((await sb.read(T.admin, "gamma", `${name}.md`)).status, 404, "nothing was written");
  for (const form of [`![[${CONFIG_PAGE}#Settings|the settings]]`, `![[/${CONFIG_PAGE}.md]]`, `<!-- ![[${CONFIG_PAGE}]] -->`, `![config](/${CONFIG_PAGE})`, "![[Library/Std/Config]]"]) {
    const r = await alice.call("create-note", { space: "gamma", filename: name, content: `Intro\n\n${form}\n` });
    assert.equal(r.isError, true, `${form}: ${r.text}`);
    assert.match(r.text, /line 3, transclusion-denied: /, form);
  }
  // SilverBullet takes a target in any case, and by the end of its path: one that is not the path of a file is refused where it may stand for a hidden one.
  for (const form of [`![[${CONFIG_PAGE.toLowerCase()}]]`, "![[Std/Config]]", "![[std/config]]"]) {
    const r = await alice.call("create-note", { space: "gamma", filename: name, content: `${form}\n` });
    assert.equal(r.isError, true, `${form}: ${r.text}`);
    assert.match(r.text, /line 1, transclusion-denied: .*: no page or file of exactly this name, and SilverBullet may take the name for/, form);
  }
  // Code and a transclusion in one page: both are named.
  const both = await alice.call("create-note", { space: "gamma", filename: name, content: `\${space.readPage("CONFIG")}\n\n![[${CONFIG_PAGE}]]\n` });
  assert.match(both.text, /the page would hold code \(line 1, denied-name: space\.readPage\); and the page would transclude what its reader may not read \(line 3, transclusion-denied/);
  // A readable target and an inert mention are accepted, and the render expands the transclusion.
  const ok = await alice.call("create-note", { space: "gamma", filename: name, content: `![[Projects/One]]\n\nWrite \`![[${CONFIG_PAGE}]]\` to transclude a page.\n` });
  assert.equal(ok.isError, false, ok.text);
  const rendered = await alice.call("render-note", { space: "gamma", filename: name });
  assert.match(rendered.data!.content as string, /marker-gamma-one/);
  assert.doesNotMatch(rendered.data!.content as string, /agentTest|tag\.define/, `nothing of ${CONFIG_PAGE}`);
  // edit-note filters the resulting page.
  const edit = await alice.call("edit-note", { space: "gamma", filename: name, expectedRevision: ok.data!.revision, edits: [{ oldText: "![[Projects/One]]", newText: `![[${CONFIG_PAGE}]]` }] });
  assert.equal(edit.isError, true, edit.text);
  assert.match(edit.text, new RegExp(String.raw`transclusion-denied: !\[\[${CONFIG_PAGE}\]\]`));
});

test("transclusion: a target the writer may read and another user who may render the page may not is refused too", async () => {
  // bob renders everywhere in gamma and may not read Private/; alice may.
  const strict = await startServer({ accessList: RENDER_ACCESS + "bob gamma Private/ -\n" });
  const alice2 = await connect(strict.url, BEARERS.alice);
  const name = track(unique("Notes/Shared"));
  try {
    const r = await alice2.call("create-note", { space: "gamma", filename: name, content: "![[Private/Plan]]\n" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /transclusion-denied: !\[\[Private\/Plan\]\]: a user who may render this page \("x"\) has no "r" on gamma\/Private\/Plan/);
    assert.doesNotMatch(r.text, /bob/, "the other user is not named to the writer");
  } finally {
    await alice2.close();
    await strict.stop();
  }
});

test("transclusion: the answer for a target that is not the path of a readable file is the same whether a hidden file would be shown in its place or not", async () => {
  const hidden = "Zq hidden";
  const name = track(unique("Projects/Oracle"));
  const ask = async (form: string) => {
    const r = await alice.call("create-note", { space: "gamma", filename: name, content: `${form}\n`, overwrite: true });
    return [r.isError, r.text] as const;
  };
  const forms = [`![[${hidden}]]`, `![[${hidden.toUpperCase()}]]`, `![[${hidden}.MD]]`, `![[${hidden}#Part]]`, `![[Library/${hidden}]]`, `![x](${hidden.replace(" ", "%20")})`];
  const without = await Promise.all(forms.map(ask));
  await sb.write(T.admin, "gamma", `Library/${hidden}.md`, "nothing to see\n");
  try {
    assert.deepEqual(await Promise.all(forms.map(ask)), without);
  } finally {
    await sb.remove(T.admin, "gamma", `Library/${hidden}.md`);
  }
  assert.deepEqual(without.map(([refused]) => refused), [true, true, true, true, true, false], "the image form is not looked up");
});

test("transclusion: a target is compared with the files as they are now, not with a listing of before; a space with nothing hidden takes any name", async () => {
  const name = track(unique("Projects/Fresh"));
  const target = unique("Projects/Target");
  const ask = () => alice.call("create-note", { space: "gamma", filename: name, content: `![[${target}]]\n`, overwrite: true });
  await alice.call("list-notes", { space: "gamma" });
  assert.match((await ask()).text, /no page or file of exactly this name/);
  await alice.call("list-notes", { space: "gamma" });
  await sb.write(T.admin, "gamma", `${target}.md`, "there now\n");
  try {
    const r = await ask();
    assert.equal(r.isError, false, r.text);
    await alice.call("list-notes", { space: "gamma" });
  } finally {
    await sb.remove(T.admin, "gamma", `${target}.md`);
  }
  assert.match((await ask()).text, /no page or file of exactly this name/, "and gone again");

  const open = await startServer({ accessList: "alice gamma / rwdx\n" });
  const alice2 = await connect(open.url, BEARERS.alice);
  try {
    const r = await alice2.call("create-note", { space: "gamma", filename: name, content: `![[${target}]] ![[one]]\n`, overwrite: true });
    assert.equal(r.isError, false, r.text);
  } finally {
    await alice2.close();
    await open.stop();
  }
});

test("transclusion: the scan reports a page written by another route, naming who may render it; rendering is blocked in that space until it is gone", async () => {
  const name = unique("Projects/Direct");
  await sb.write(T.admin, "gamma", `${name}.md`, `Written in the editor.\n\n![[${CONFIG_PAGE}]]\n`);
  try {
    await server.rescan();
    const report = (await sb.read(T.admin, "gamma", "MCP Server.md")).text;
    const row = report.split("\n").find((l) => l.includes(name));
    assert.ok(row, `a finding for ${name}:\n${report}`);
    assert.match(row!, new RegExp(String.raw`\| 3 \| \`transclusion-denied\` \| \`!\[\[${CONFIG_PAGE}\]\]: alice may render this page \(x\) and may not read ${CONFIG_PAGE}\` \|`));
    const blocked = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(blocked.isError, true);
    assert.match(blocked.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 transclusion\(s\) of a page that a user who may render there may not read\./);
    const read = await alice.call("read-note", { space: "gamma", filename: name });
    assert.equal(read.isError, false, "read still works");
  } finally {
    await sb.remove(T.admin, "gamma", `${name}.md`);
    await server.rescan();
  }
  const again = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(again.isError, false, again.text);
});

test("warning: x beside a denial in the same space is reported once at start and on the report page", async () => {
  const lines = server.logs.filter((l) => l.includes("config.relaxed") && l.includes("rendering beside a denial"));
  assert.ok(lines.some((l) => l.includes("in space gamma: alice (x on the rest of the space, Projects/; no r on CONFIG, SETTINGS, Library/)")), lines.join("\n"));
  assert.ok(lines.some((l) => l.includes("bob (x on the rest of the space; no r on CONFIG, SETTINGS, Library/)")), lines.join("\n"));
  const report = (await sb.read(T.admin, "gamma", "MCP Server.md")).text;
  assert.match(report, /## Settings weaker than the shipped defaults[\s\S]*rendering beside a denial in space gamma/);
});

test("write then render: the index wait makes a page written through the server visible to the next render; a delete too", async () => {
  const name = track(unique("Projects/Written"));
  const c = await alice.call("create-note", { space: "gamma", filename: name, content: "---\ntags: project\nstatus: active\n---\nWritten.\n\n* [ ] task-of-written-page\n" });
  assert.equal(c.isError, false, c.text);
  const r = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(r.isError, false, r.text);
  assert.match(r.data!.content, /task-of-written-page/, "the task of the new page is in the query result");
  assert.match(r.data!.content, new RegExp(`## Projects\\n.*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "s"));
  assert.deepEqual(r.data!.warnings, []);
  assert.ok(typeof r.data!.indexWaitMs === "number");

  const d = await alice.call("delete-note", { space: "gamma", filename: name });
  assert.equal(d.isError, false, d.text);
  const again = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.doesNotMatch(again.data!.content, /task-of-written-page/, "the deleted page is gone from the index");
  assert.deepEqual(again.data!.warnings, []);
});

test("render-note on SilverBullet 3: values with `${…}` from frontmatter, a data block and indexed text are text where a query shows them, and the agent gets them with `$`", { skip: ONLY_3 }, async () => {
  const plant = track(unique("Projects/Planted"));
  const shows = track(unique("Projects/Shows"));
  const c = await alice.call("create-note", { space: "gamma", filename: plant, content: '---\nfm: "front ${1+41} end"\n---\nPlanted values.\n\n```data\ndv: "data ${1+42} end"\n```\n\n* item ${1+43} end\n* [ ] task ${1+44} end\n\n## head ${1+45} end\n\n| col |\n|-----|\n| cell ${1+46} end |\n' });
  assert.equal(c.isError, false, c.text);
  const q = (from: string, field: string, where = `o.page == "${plant}"`) => `\${query[[from o = index.objects("${from}") where ${where} select {${field} = o.${field}}]]}\n\n`;
  const content = "Shown:\n\n" + q("page", "fm", `o.name == "${plant}"`) + q("data", "dv") + q("item", "name") + q("task", "name") + q("header", "name", `o.page == "${plant}" and o.level == 2`) + q("table", "col");
  const w = await alice.call("create-note", { space: "gamma", filename: shows, content });
  assert.equal(w.isError, false, w.text);
  const r = await alice.call("render-note", { space: "gamma", filename: shows });
  assert.equal(r.isError, false, r.text);
  const md = r.data!.content as string;
  for (const value of ["front ${1+41} end", "data ${1+42} end", "item ${1+43} end", "task ${1+44} end", "head ${1+45} end", "cell ${1+46} end"]) assert.ok(md.includes(value), `${value} in:\n${md}`);
  for (const ran of ["front 42 end", "data 43 end", "item 44 end", "task 45 end", "head 46 end", "cell 47 end"]) assert.ok(!md.includes(ran), `${ran} ran:\n${md}`);
  assert.ok(!md.includes("&#36;"), "the agent gets `$`, not the escaped form");
  assert.equal(r.text, md);
  const own = await alice.call("render-note", { space: "gamma", filename: plant });
  assert.match(own.data!.content, /item 44 end/, "the page itself still evaluates its own expressions");
  const source = await alice.call("read-note", { space: "gamma", filename: plant });
  assert.match(source.data!.content, /\* item \$\{1\+43\} end/, "read-note returns the page as written");
});

test("write then render: with MCP_INDEX_WAIT=0 the fallback is system.reboot() on the user's runtime, and the render shows the new content", async () => {
  const s = await startServer({ accessList: RENDER_ACCESS, env: { MCP_INDEX_WAIT: "0" } });
  const a = await connect(s.url, BEARERS.alice);
  const name = track(unique("Projects/Rebooted"));
  try {
    const warm = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(warm.isError, false, warm.text);
    const c = await a.call("create-note", { space: "gamma", filename: name, content: "---\ntags: project\n---\n* [ ] task-after-reboot\n" });
    assert.equal(c.isError, false, c.text);
    const r = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(r.isError, false, r.text);
    assert.equal(r.data!.rebooted, true, "the runtime was rebooted");
    assert.match(r.data!.content, /task-after-reboot/, "the rebooted runtime indexed the new page");
    assert.ok(s.logs.some((l) => l.includes('"event":"render.reboot"') && l.includes(name)), "the reboot is logged with the page");
    const next = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(next.data!.rebooted, false, "one reboot per batch of writes");
  } finally {
    await a.close();
    await s.stop();
  }
});

test("queue: five parallel calls on one runtime each render their own page context; screenshots interleave", async () => {
  const names = [1, 2, 3, 4, 5].map((i) => track(unique(`Projects/Parallel ${i}`)));
  for (const n of names) {
    const c = await alice.call("create-note", { space: "gamma", filename: n, content: `Me: \${_CTX.currentPage.name}\n` });
    assert.equal(c.isError, false, c.text);
  }
  const results = await Promise.all([
    ...names.map((n) => alice.call("render-note", { space: "gamma", filename: n })),
    alice.call("screenshot-note", { space: "gamma", filename: "Rendered", selector: "#sb-editor" }),
    alice.call("screenshot-note", { space: "gamma", filename: names[0], selector: "#sb-editor" }),
  ]);
  results.forEach((r, i) => {
    assert.equal(r.isError, false, `call ${i}: ${r.text}`);
    if (i < names.length) assert.equal(r.data!.content, `Me: ${names[i]}\n`, `render ${i} shows its own page`);
    else assert.equal(r.data!.mimeType, "image/png");
  });
  const queued = results.map((r) => r.data!.queuedMs as number);
  assert.ok(queued.some((q) => q > 0), `calls waited for one another: ${queued.join(", ")}`);
});

test("report page: the (user, space) runtimes used since start are listed", async () => {
  await server.rescan();
  const report = await alice.call("read-note", { space: "gamma", filename: "MCP Server", limit: 100_000 });
  assert.equal(report.isError, false, report.text);
  assert.match(report.data!.content, /## Runtimes used in this space since start \(1\)\n[^|]*\| User \| First used \| Last used \| Calls \| Reboots \|\n\|---\|---\|---\|---\|---\|\n\| `alice` \| \S+ \| \S+ \| \d+ \| \d+ \|/);
});

test("timeout: a render that cannot finish within MCP_RENDER_TIMEOUT is refused, not left hanging", async () => {
  const s = await startServer({ accessList: RENDER_ACCESS, env: { MCP_RENDER_TIMEOUT: "0" } });
  const a = await connect(s.url, BEARERS.alice);
  try {
    const r = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(r.isError, true);
    assert.match(r.text, /^The render did not complete within \d+ s \(MCP_RENDER_TIMEOUT\)\./);
  } finally {
    await a.close();
    await s.stop();
  }
});

test("read-note and the other source tools never touch /.runtime/*; the render tools do", async () => {
  // A recording proxy between the server and SilverBullet.
  const hits: string[] = [];
  const proxy: Server = createServer(async (req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !["host", "connection", "content-length", "transfer-encoding"].includes(k)) headers[k] = v;
    const r = await fetch(`${SB_URL}${req.url}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const body = Buffer.from(await r.arrayBuffer());
    const out: Record<string, string> = {};
    r.headers.forEach((v, k) => { if (!["content-encoding", "transfer-encoding", "content-length"].includes(k)) out[k] = v; });
    res.writeHead(r.status, { ...out, "content-length": String(body.length) });
    res.end(body);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address() as { port: number };
  const s = await startServer({ accessList: RENDER_ACCESS, env: { SB_URL: `http://127.0.0.1:${address.port}` } });
  const a = await connect(s.url, BEARERS.alice);
  try {
    hits.length = 0;
    for (const [tool, args] of [
      ["read-note", { space: "gamma", filename: "Rendered" }],
      ["read-multiple-notes", { space: "gamma", filenames: ["Rendered", "Projects/One"] }],
      ["list-notes", { space: "gamma" }],
      ["search-notes", { space: "gamma", query: "marker" }],
      ["list-spaces", {}],
      ["edit-note", { space: "gamma", filename: "Rendered", expectedRevision: '"sha256:stale"', edits: [{ oldText: "Sum", newText: "Sum" }] }],
    ] as Array<[string, Record<string, unknown>]>) {
      const r = await a.call(tool, args);
      assert.ok(tool === "edit-note" || !r.isError, `${tool}: ${r.text}`);
    }
    assert.ok(hits.length > 0, "the proxy saw the calls");
    assert.deepEqual(hits.filter((h) => h.includes("/.runtime/")), [], `no Runtime API call for the source tools; saw:\n${hits.join("\n")}`);
    hits.length = 0;
    const r = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(r.isError, false, r.text);
    assert.ok(hits.some((h) => h === "POST /gamma/.runtime/lua_script"), `render-note goes through the Runtime API; saw:\n${hits.join("\n")}`);
  } finally {
    await a.close();
    await s.stop();
    proxy.close();
  }
});

test("render check: a transclusion an expression builds, on a page written by another route; the screenshot that would show it is refused, render-note leaves it as text (SilverBullet 2) or is refused (3); the next screenshot is clean", async () => {
  // The case the write filter cannot see: the target's name is built at run time (docs/security.md, section 12).
  const name = track(unique("Projects/Built"));
  const c = await sb.write(T.admin, "gamma", `${name}.md`, `Intro\n\n\${"![[" .. "${CONFIG_PAGE}]]"}\n\nOutro\n`);
  assert.ok(c.status < 300, String(c.status));
  const shot = await alice.call("screenshot-note", { space: "gamma", filename: name });
  assert.equal(shot.isError, true, `the screenshot would show ${CONFIG_PAGE}`);
  assert.match(shot.text, new RegExp(String.raw`^Refused by the render check: the render loaded what its reader may not read \(gamma/${CONFIG_PAGE}: user "alice" has no "r"\)\. Nothing was returned\.`));
  assert.equal(shot.image, undefined, "no image content");
  const md = await alice.call("render-note", { space: "gamma", filename: name });
  if (V3) {
    assert.equal(md.isError, true, "the Runtime API's expansion expands the built transclusion too");
    assert.match(md.text, new RegExp(String.raw`^Refused by the render check: the render loaded what its reader may not read \(gamma/${CONFIG_PAGE}: user "alice" has no "r"\)`));
    assert.doesNotMatch(md.text, /agentTest|tag\.define/, `nothing of ${CONFIG_PAGE}`);
  } else {
    assert.equal(md.isError, false, md.text);
    assert.match(md.data!.content, new RegExp(String.raw`\n!\[\[${CONFIG_PAGE}\]\]\n`), "the Runtime API's expansion leaves the built transclusion as text");
    assert.doesNotMatch(md.data!.content, /agentTest|tag\.define/, `nothing of ${CONFIG_PAGE}`);
    assert.equal(md.data!.loaded, 1, "only the page itself was loaded");
  }
  // The refused page is left; the runtime is parked between screenshots, so its loads do not taint the next one.
  const next = await alice.call("screenshot-note", { space: "gamma", filename: "Rendered", selector: "#sb-editor" });
  assert.equal(next.isError, false, next.text);
  assert.equal(next.data!.loaded, 2, "Rendered and its transclusion Projects/One");
  const again = await alice.call("screenshot-note", { space: "gamma", filename: "Rendered", selector: "#sb-editor" });
  assert.equal(again.isError, false, again.text);
  assert.equal(again.data!.loaded, 2, "the same page again: its transclusion is loaded again, not kept from the screenshot before");
  const lines = server.logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter((l) => l?.event === "request" && l.tool === "screenshot-note");
  assert.ok(lines.some((l) => l.outcome === "refused:render-check"), "the refusal is logged by its control");
});

test("render check: a page written by another route that transcludes CONFIG is found by the check on change before the render, and both render tools are refused at once", async () => {
  const name = unique("Projects/Direct");
  await sb.write(T.admin, "gamma", `${name}.md`, `Written in the editor.\n\n![[${CONFIG_PAGE}]]\n`);
  try {
    const md = await alice.call("render-note", { space: "gamma", filename: name });
    assert.equal(md.isError, true, md.text);
    assert.match(md.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 transclusion\(s\) of a page that a user who may render there may not read/);
    assert.doesNotMatch(md.text, /agentTest|tag\.define/, `nothing of ${CONFIG_PAGE}`);
    const shot = await alice.call("screenshot-note", { space: "gamma", filename: name });
    assert.equal(shot.isError, true, shot.text);
    assert.match(shot.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 transclusion\(s\)/);
  } finally {
    await sb.remove(T.admin, "gamma", `${name}.md`);
  }
  const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(clean.isError, false, clean.text);
  assert.equal(clean.data!.loaded, 2, "Rendered and Projects/One");
});

/**
 * The row filter (docs/security.md, section 12): alice may render gamma but not read `Hidden/`;
 * `Hidden/Render…` she may render and not read. The denied page is written as admin, so the
 * runtime learns about it when it syncs: the tests reboot alice's runtime, which re-indexes the
 * space, and wait for it to hold the page, so that a missing row means a filtered one.
 */
const ROW_ACCESS = (render: string) => `${RENDER_ACCESS}alice gamma Hidden/ -\nalice gamma ${render} x\n`;
const indexed = async (page: string) => {
  await sb.lua(T.alice, "gamma", "system.reboot() return true");
  await sb.runtimeReady(T.alice, "gamma");
  for (let i = 0; i < 120; i++) {
    const r = await sb.lua(T.alice, "gamma", `return index.getObjectByRef(${JSON.stringify(page)}, "page", ${JSON.stringify(page)}) ~= nil and #query[[from r = index.relations() where r.page == ${JSON.stringify(page)}]] > 0`);
    if (r.result === true) return quiet();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.fail(`alice's runtime never indexed ${page}`);
};
/**
 * Waits until alice's client in gamma has read nothing for three windows of 500 ms. After a reboot it keeps
 * reading pages for a while, and SilverBullet 3's client reads a page again about 0.35 s after any write to it,
 * by any route: the admin's writes here, the server's own, the report page of a scan. Such a read inside a
 * render's window is counted by the render check like any other (docs/security.md, section 12), so a test that
 * asserts what a render loaded, or that it passes, waits for these reads first.
 */
const quiet = async () => {
  const reads = `return js.window.eval("(() => { const n = performance.getEntriesByType('resource').filter((e) => e.name.includes('/.fs/')).length; performance.clearResourceTimings(); return n; })()")`;
  let still = 0;
  for (let i = 0; i < 60 && still < 3; i++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    still = (await sb.lua(T.alice, "gamma", reads)).result === 0 ? still + 1 : 0;
  }
};

test("row filter: render-note hides the denied page's tasks, items, headers, pages, tagged objects, object and anchor; the rendered page keeps its own rows; other pages are unchanged", async () => {
  const id = unique("x").split(" ")[1];
  const hidden = `Hidden/Secret ${id}`;
  const render = `Hidden/Render ${id}`;
  const shown = track(`Projects/Shown ${id}`);
  const anchor = `sbmcp_${id}`;
  const s = await startServer({ accessList: ROW_ACCESS(render) });
  const a = await connect(s.url, BEARERS.alice);
  try {
    await sb.write(T.admin, "gamma", `${hidden}.md`, `---\ntags: project\n$ref: ${anchor}\n---\n# Heading ${id} hidden\n\n* [ ] task ${id} hidden\n* item ${id} hidden\n\nSee [[${shown}]].\n`);
    const c = await a.call("create-note", { space: "gamma", filename: shown, content: `---\ntags: project\n---\n# Heading ${id} shown\n\n* [ ] task ${id} shown\n* item ${id} shown\n` });
    assert.equal(c.isError, false, c.text);
    const q = (fn: string) => `\${query[[from o = ${fn} where string.find(o.name, "${id}", 1, true) ~= nil select o.name]]}`;
    await sb.write(
      T.admin,
      "gamma",
      `${render}.md`,
      `* [ ] task ${id} own\n\nTasks: ${q("index.tasks()")}\n\nItems: ${q("index.items()")}\n\nHeaders: ${q("index.headers()")}\n\nTagged: ${q('index.tag "task"')}\n\nPages: \${query[[from p = index.pages() where string.find(p.name, "${id}", 1, true) ~= nil select p.name]]}\n\nProjects: \${query[[from p = index.tag "project" where string.find(p.name, "${id}", 1, true) ~= nil select p.name]]}\n\nByRef: \${index.getObjectByRef("${hidden}", "page", "${hidden}") == nil}\n\nAnchor: \${query[[from a = {index.resolveAnchor("${anchor}")} where a.ok select "anchor found"]]}\n`,
    );
    await indexed(hidden);
    await quiet();
    await s.rescan();
    const r = await a.call("render-note", { space: "gamma", filename: render });
    assert.equal(r.isError, false, r.text);
    const md = r.data!.content as string;
    assert.doesNotMatch(md, /hidden/, `no row of the denied page:\n${md}`);
    assert.doesNotMatch(md, new RegExp(`Hidden/Secret ${id}`), "neither its page row");
    for (const what of ["task", "item", "Heading"]) assert.match(md, new RegExp(`${what} ${id} shown`), `the ${what} of the allowed page stays`);
    assert.match(md, new RegExp(`Tasks:[^\\n]*\\n*[\\s\\S]*task ${id} own`), "the rendered page keeps its own rows (x suffices)");
    assert.match(md, new RegExp(`Projects:[\\s\\S]*Projects/Shown ${id}`));
    assert.match(md, /ByRef: true/, "getObjectByRef finds nothing on the denied page");
    assert.doesNotMatch(md, /anchor found/, "resolveAnchor misses the denied page's anchor");
    // The filter is gone after the call: the same runtime, called directly, sees the rows again.
    const direct = await sb.lua(T.alice, "gamma", `return #query[[from t = index.tasks() where t.page == ${JSON.stringify(hidden)}]]`);
    assert.equal(direct.result, 1, "the originals are restored");
    const resolved = await sb.lua(T.alice, "gamma", `return index.resolveAnchor(${JSON.stringify(anchor)}).ok`);
    assert.equal(resolved.result, true, "the anchor resolves without the filter (positive control)");
    assert.ok(s.logs.some((l) => l.includes('"event":"render"') && l.includes('"rowFilter":true')), "the log says the filter was on");
  } finally {
    await a.close();
    await s.stop();
    await sb.remove(T.admin, "gamma", `${hidden}.md`);
    await sb.remove(T.admin, "gamma", `${render}.md`);
  }
});

test("row filter: rows of the denied page that name an allowed page by attribute are dropped (page and ref forged together, an anchored object and its anchor, a page row); the allowed page's own rows stay", async () => {
  const id = unique("x").split(" ")[1];
  const hidden = `Hidden/Forged ${id}`;
  const render = `Hidden/Render ${id}`;
  const shown = track(`Projects/Forged ${id}`);
  const head = "# Shown\n\n";
  const s = await startServer({ accessList: ROW_ACCESS(render) });
  const a = await connect(s.url, BEARERS.alice);
  try {
    const c = await a.call("create-note", { space: "gamma", filename: shown, content: `${head}* [ ] task ${id} shown $real_${id}\n` });
    assert.equal(c.isError, false, c.text);
    // The forged task takes the ref of the allowed page's real task, so a lookup under that page finds another object.
    const ref = `${shown}@${head.length}`;
    await sb.write(
      T.admin,
      "gamma",
      `${hidden}.md`,
      `* [ ] task ${id} forged both [page: ${shown}] [ref: ${ref}]\n* item ${id} forged anchored $fake_${id} [page: ${shown}]\n* item ${id} forged pagerow [tag: page] [name: ${shown}] [ref: ${shown}]\n\nSee [[${shown}]].\n`,
    );
    const hit = (fn: string, field: string) => `\${query[[from o = ${fn} where string.find(o.${field} or "", "${id}", 1, true) ~= nil select o.${field}]]}`;
    await sb.write(
      T.admin,
      "gamma",
      `${render}.md`,
      `Tasks: ${hit("index.tasks()", "text")}\n\nItems: ${hit("index.items()", "text")}\n\nPages: ${hit("index.pages()", "text")}\n\nAnchors: ${hit('index.tag "anchor"', "ref")}\n\nByRef: \${index.getObjectByRef("${hidden}", "task", "${ref}") == nil}\n\nResolve: \${query[[from x = {index.resolveAnchor("fake_${id}")} where x.ok select "fake anchor resolved"]]}\n`,
    );
    await indexed(hidden);
    await quiet();
    // Without the filter the forged rows are in the index under the allowed page's name (the test is not vacuous).
    const forged = await sb.lua(T.alice, "gamma", `return #query[[from o = index.tasks() where o.page == ${JSON.stringify(shown)}]] + #query[[from o = index.items() where o.page == ${JSON.stringify(shown)}]] + #query[[from o = index.tag "anchor" where o.ref == "fake_${id}" and o.page == ${JSON.stringify(shown)}]] + #query[[from o = index.pages() where o.name == ${JSON.stringify(shown)} and o.text ~= nil]]`);
    assert.equal(forged.result, 5, "the real task, the forged task, the forged item, its anchor and the forged page row all name the allowed page");
    await s.rescan();
    const r = await a.call("render-note", { space: "gamma", filename: render });
    assert.equal(r.isError, false, r.text);
    const md = r.data!.content as string;
    assert.doesNotMatch(md, /forged/, `no forged row:\n${md}`);
    assert.doesNotMatch(md, new RegExp(`fake_${id}`), "neither the forged anchor");
    assert.match(md, new RegExp(`task ${id} shown`), "the allowed page's real task stays (same ref as the forged one)");
    assert.match(md, new RegExp(`real_${id}`), "and its real anchor");
    assert.match(md, /ByRef: true/, "getObjectByRef under the denied page finds nothing, whatever page the object names");
    assert.doesNotMatch(md, /fake anchor resolved/, "resolveAnchor misses the forged anchor");
  } finally {
    await a.close();
    await s.stop();
    await sb.remove(T.admin, "gamma", `${hidden}.md`);
    await sb.remove(T.admin, "gamma", `${render}.md`);
  }
});

test("row filter: screenshot-note hides the denied page's mention in Linked Mentions and its row in a query; the allowed page's mention shows", async () => {
  const id = unique("x").split(" ")[1];
  const hidden = `Hidden/Mention ${id}`;
  const target = track(`Projects/Target ${id}`);
  const shown = track(`Projects/Mention ${id}`);
  const s = await startServer({ accessList: ROW_ACCESS(`Hidden/Render ${id}`) });
  const a = await connect(s.url, BEARERS.alice);
  try {
    await sb.write(T.admin, "gamma", `${hidden}.md`, `* [ ] task ${id} hidden [[${target}]]\n\nMentions [[${target}]] hidden.\n`);
    for (const [name, content] of [
      [target, `Target.\n\n\${template.each(query[[from t = index.tasks() where string.find(t.name, "${id}", 1, true) ~= nil]], templates.taskItem)}\n`],
      [shown, `* [ ] task ${id} shown\n\nMentions [[${target}]] openly.\n`],
    ]) {
      const c = await a.call("create-note", { space: "gamma", filename: name, content });
      assert.equal(c.isError, false, c.text);
    }
    await indexed(hidden);
    await quiet();
    const control = await a.call("screenshot-note", { space: "gamma", filename: target, selector: `#sb-main a[data-ref^="${shown}@"]` });
    assert.equal(control.isError, false, `the allowed page's mention and task show (positive control): ${control.text}`);
    for (const selector of [`a[data-ref^="${hidden}@"]`, `a[data-ref^="${hidden}"]`]) {
      const shot = await a.call("screenshot-note", { space: "gamma", filename: target, selector });
      assert.equal(shot.isError, true, `${selector}: ${shot.text}`);
      assert.match(shot.text, /no visible element matches the selector/);
    }
  } finally {
    await a.close();
    await s.stop();
    await sb.remove(T.admin, "gamma", `${hidden}.md`);
  }
});

test("row filter: none without a denial; a filter left behind by an interrupted call is removed by the next one", async () => {
  const s = await startServer({ credentials: credentialsFile({ groups: { alice: "-" } }), accessList: "alice gamma / rwx\n" });
  const a = await connect(s.url, BEARERS.alice);
  try {
    // An interrupted call: the filter installed with rules that deny everything, never restored.
    const left = await sb.lua(T.alice, "gamma", `${navigateScript("gamma", "Rendered", { exact: new Map(), folders: new Map(), root: false }).replace(/editor\.navigate[\s\S]*$/, "")}return #query[[from t = index.tasks()]]`);
    assert.equal(left.result, 0, "the filter left behind hides every row");
    const r = await a.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(r.isError, false, r.text);
    assert.match(r.data!.content, /Task one of project one/, "the next call without a denial restores the originals first");
    const line = s.logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((l) => l?.event === "render");
    assert.equal(line?.rowFilter, false, "no filter installed");
  } finally {
    await a.close();
    await s.stop();
  }
});

/**
 * An expression the write filter refuses, on a page written by another route (docs/security.md,
 * sections 7 and 12): in text only that page shows, render-note leaves it out, with a warning,
 * and the rest of the space renders; anything the index holds still blocks rendering in the space.
 */
const REFUSED_CALL = (target: string) => `\${space.writePage("${target}", "written by a render")}`;

test("left out: render-note leaves out a refused expression in a paragraph, and a transclusion of its page, directly or through another page; the space still renders; screenshots of these pages are refused", async () => {
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const via = track(unique("Projects/Via"));
  const through = track(unique("Projects/Through"));
  await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\nBefore ${REFUSED_CALL(target)} after.\n\nSum: \${1 + 1}\n`);
  await sb.write(T.admin, "gamma", `${via}.md`, `# Via\n\n![[${shown}]]\n\nSum: \${2 + 2}\n`);
  await sb.write(T.admin, "gamma", `${through}.md`, `# Through\n\n![[${via}]]\n`);
  try {
    await server.rescan();
    await quiet();
    const report = (await sb.read(T.admin, "gamma", "MCP Server.md")).text;
    assert.match(report, /\* Rendering: available/, report);
    assert.match(report, /## Left out of renders \(1\)/);
    assert.match(report, new RegExp(String.raw`\| \[\[${shown}\]\] \| 5 \| \`denied-name\` \|`));

    const md = await alice.call("render-note", { space: "gamma", filename: shown });
    assert.equal(md.isError, false, md.text);
    assert.ok((md.data!.content as string).includes(`Before ${WITHHELD} after.`), md.data!.content as string);
    assert.ok(!(md.data!.content as string).includes("writePage"), "nothing of the expression");
    assert.match(md.data!.content, /Sum: 2\n/, "the rest of the page renders");
    assert.equal(md.data!.shownAsText, true);
    assert.match((md.data!.warnings as string[]).join("\n"), /^Line 5: an expression the write filter refuses is not shown \(denied-name: space\.writePage\)\.$/m);
    assert.match(md.text, /\[Warning: Line 5: an expression the write filter refuses is not shown/);
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");

    for (const page of [via, through]) {
      const t = await alice.call("render-note", { space: "gamma", filename: page });
      assert.equal(t.isError, false, t.text);
      assert.ok((t.data!.content as string).includes(WITHHELD) && !(t.data!.content as string).includes("![["), t.data!.content as string);
      assert.match((t.data!.warnings as string[]).join("\n"), /the transclusion of gamma\/Projects\/(Shown|Via) [a-z0-9]+ is not shown/);
      assert.equal(t.data!.loaded, 1, "only the page itself was loaded");
    }
    assert.match((await alice.call("render-note", { space: "gamma", filename: via })).data!.content, /Sum: 4\n/);

    const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(clean.isError, false, clean.text);
    assert.deepEqual(clean.data!.warnings, []);

    for (const page of [shown, via]) {
      const shot = await alice.call("screenshot-note", { space: "gamma", filename: page });
      assert.equal(shot.isError, true, shot.text);
      assert.match(shot.text, /^Refused: a screenshot cannot show this page: it holds an expression the write filter refuses, or transcludes a page that does/);
      assert.equal(shot.image, undefined);
    }
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    for (const page of [shown, via, through]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await server.rescan();
  }
});

test("left out: a transclusion an expression builds to such a page is never read: the guard refuses the read, and the result", async () => {
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const built = track(unique("Projects/Built to shown"));
  const joined = track(unique("Projects/Joined to shown"));
  await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\n${REFUSED_CALL(target)}\n`);
  await sb.write(T.admin, "gamma", `${built}.md`, `Intro\n\n\${"![[" .. "${shown}]]"}\n`);
  // Text the filter passes, which forms a transclusion only once it is joined.
  await sb.write(T.admin, "gamma", `${joined}.md`, `Intro\n\nx \${"![" .. "[${shown}]]"}\n`);
  try {
    await server.rescan();
    await quiet();
    for (const page of [built, joined]) {
      const md = await alice.call("render-note", { space: "gamma", filename: page });
      if (V3) {
        assert.equal(md.isError, true, md.text);
        assert.match(md.text, /^Refused by the render check: the render tried to load 1 page\(s\) that hold an expression the write filter refuses/);
      } else {
        // SilverBullet 2: the render passes, and shows nothing of the refused call.
        assert.equal(md.isError, false, md.text);
        assert.ok(!(md.data!.content as string).includes("writePage"), md.data!.content as string);
      }
      const shot = await alice.call("screenshot-note", { space: "gamma", filename: page });
      assert.equal(shot.isError, true, shot.text);
      assert.match(shot.text, /^Refused by the render check: the render tried to load 1 page\(s\) that hold an expression the write filter refuses/);
      assert.equal(shot.image, undefined);
    }
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    for (const page of [shown, built, joined]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await server.rescan();
  }
});

test("guard: while the space has a page whose expression is left out, a render reads no page it did not check first; one it builds is not read, with a warning", async () => {
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const built = track(unique("Projects/Built to one"));
  await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\n${REFUSED_CALL(target)}\n`);
  await sb.write(T.admin, "gamma", `${built}.md`, `Intro\n\n\${"![[" .. "Projects/One]]"}\n\nAnd ![[Projects/Two]].\n`);
  try {
    await server.rescan();
    await quiet();
    const md = await alice.call("render-note", { space: "gamma", filename: built });
    assert.equal(md.isError, false, md.text);
    if (V3) {
      assert.match((md.data!.warnings as string[]).join("\n"), /The render tried to read 1 page\(s\) that were not checked before it; they were not read/);
      assert.equal(md.data!.loaded, 2, "the page and Projects/Two, which was followed");
    } else {
      assert.equal(md.data!.loaded, 2);
    }
    // Without a page left out anywhere, nothing is guarded.
    await sb.remove(T.admin, "gamma", `${shown}.md`);
    await server.rescan();
    await quiet();
    const open = await alice.call("render-note", { space: "gamma", filename: built });
    assert.equal(open.isError, false, open.text);
    assert.deepEqual(open.data!.warnings, []);
    assert.equal(open.data!.loaded, V3 ? 3 : 2);
  } finally {
    for (const page of [shown, built]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await server.rescan();
  }
});

test("left out: the same expression where the index holds it blocks rendering on SilverBullet 2; on 3, where the runtime's index is verified escaped, only the passage is left out; a refused page variable refuses its page's render", async () => {
  const target = unique("Projects/Written by a render");
  const item = track(unique("Projects/Item"));
  const lister = track(unique("Projects/Lister"));
  await sb.write(T.admin, "gamma", `${item}.md`, `# Item\n\n* An item ${REFUSED_CALL(target)}\n* A plain item\n`);
  await sb.write(T.admin, "gamma", `${lister}.md`, `# Lister\n\nIntro.\n\n\${query[[from o = index.objects("item") where o.page == "${item}" select {name = o.name}]]}\n`);
  try {
    await server.rescan();
    await quiet();
    const report = (await sb.read(T.admin, "gamma", "MCP Server.md")).text;
    if (!V3) {
      const blocked = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
      assert.equal(blocked.isError, true);
      assert.match(blocked.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 finding\(s\) on 1 page\(s\)/);
    } else {
      assert.match(report, /^---\nmcpIndexProbe: "\$"\n---\n/, "the report page holds the probe value");
      assert.match(report, new RegExp(String.raw`\| \[\[${item}\]\] \| 3 \| \`denied-name\` \| \`[^\`]*\` \| unless escaped \|`));
      // The runtime reloads, reindexes and gives the probe value back escaped: the space renders.
      const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
      assert.equal(clean.isError, false, clean.text);
      // A query that shows the item shows it as text; the agent gets it with `$`, and nothing runs.
      const listed = await alice.call("render-note", { space: "gamma", filename: lister });
      assert.equal(listed.isError, false, listed.text);
      assert.ok((listed.data!.content as string).includes("An item ${space.writePage"), listed.data!.content as string);
      // The page itself: the passage is left out, the rest renders.
      const own = await alice.call("render-note", { space: "gamma", filename: item });
      assert.equal(own.isError, false, own.text);
      assert.ok((own.data!.content as string).includes(`* An item ${WITHHELD}`), own.data!.content as string);
      assert.ok((own.data!.content as string).includes("* A plain item"));
      assert.match((own.data!.warnings as string[]).join("\n"), /^Line 3: an expression the write filter refuses is not shown/m);
      // A screenshot of it would show the stored page: refused.
      const shot = await alice.call("screenshot-note", { space: "gamma", filename: item });
      assert.equal(shot.isError, true, shot.text);
      assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
    }
  } finally {
    for (const p of [item, lister]) await sb.remove(T.admin, "gamma", `${p}.md`);
    await server.rescan();
  }

  const variable = track(unique("Projects/Variable"));
  await sb.write(T.admin, "gamma", `${variable}.md`, "# Variable\n\nIntro.\n\n${string = 42}\n");
  try {
    await server.rescan();
    await quiet();
    const md = await alice.call("render-note", { space: "gamma", filename: variable });
    assert.equal(md.isError, true, md.text);
    assert.match(md.text, /^Refused: the page holds a page variable the write filter refuses/);
    const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(clean.isError, false, clean.text);
  } finally {
    await sb.remove(T.admin, "gamma", `${variable}.md`);
    await server.rescan();
  }
});

test("render-note: page variables: on SilverBullet 3 a page whose variables are all allowed renders; on 2 a definition is refused", async () => {
  const name = track(unique("Projects/Variables"));
  const content = "# Variables\n\nIntro.\n\n${local base = 40}\n${local total = base + 2}\n\nTotal: ${total} on ${_CTX.currentPage.name}\n";
  const c = await alice.call("create-note", { space: "gamma", filename: name, content });
  if (!V3) {
    assert.equal(c.isError, true, c.text);
    assert.match(c.text, /page-variable: base: SilverBullet 2 has no page variables/);
    // Written by another route, the scan reports it and the render refuses the page.
    await sb.write(T.admin, "gamma", `${name}.md`, content);
    try {
      await server.rescan();
      const r = await alice.call("render-note", { space: "gamma", filename: name });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /^Refused: the page holds a page variable the write filter refuses/);
    } finally {
      await sb.remove(T.admin, "gamma", `${name}.md`);
      await server.rescan();
    }
    return;
  }
  assert.equal(c.isError, false, c.text);
  await server.rescan();
  const r = await alice.call("render-note", { space: "gamma", filename: name });
  assert.equal(r.isError, false, r.text);
  assert.match(r.data!.content, new RegExp(`Total: 42 on ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.deepEqual(r.data!.warnings, []);
  // The space is not blocked: the scan found nothing on the page.
  const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(clean.isError, false, clean.text);
});

test("left out: a page written by another route after the scan is judged before it is rendered: left out, or refused where other pages can show it", async () => {
  const target = unique("Projects/Written by a render");
  const fresh = track(unique("Projects/Fresh"));
  await sb.write(T.admin, "gamma", `${fresh}.md`, `Intro.\n\n${REFUSED_CALL(target)}\n`);
  try {
    const md = await alice.call("render-note", { space: "gamma", filename: fresh });
    assert.equal(md.isError, false, md.text);
    assert.ok((md.data!.content as string).startsWith(`Intro.\n\n${WITHHELD}`), md.data!.content as string);
    // An item, and the first top-level paragraph, which SilverBullet indexes on some pages: other pages reach them
    // through the index. On SilverBullet 3, where the runtime's index is verified escaped, only the passage is left out;
    // the check on change before the render finds the page first.
    for (const text of [`* ${REFUSED_CALL(target)}\n`, `${REFUSED_CALL(target)}\n`, `---\nrecipients: [a]\n---\nFirst ${REFUSED_CALL(target)}.\n`]) {
      await sb.write(T.admin, "gamma", `${fresh}.md`, text);
      const first = await alice.call("render-note", { space: "gamma", filename: fresh });
      if (V3) {
        assert.equal(first.isError, false, first.text);
        assert.ok((first.data!.content as string).includes(WITHHELD) && !(first.data!.content as string).includes("writePage"), first.data!.content as string);
      } else {
        assert.equal(first.isError, true, first.text);
        assert.match(first.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 finding\(s\) on 1 page\(s\)/);
      }
    }
    // A data block blocks on every runtime.
    await sb.write(T.admin, "gamma", `${fresh}.md`, `Intro.\n\n${BLOCKING}`);
    const data = await alice.call("render-note", { space: "gamma", filename: fresh });
    assert.equal(data.isError, true, data.text);
    assert.match(data.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 finding\(s\) on 1 page\(s\)/);
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    await sb.remove(T.admin, "gamma", `${fresh}.md`);
  }
});

test("left out: a chain of pages written through the server after the scan is followed before the render; the transclusion is left out and nothing runs", async () => {
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const c = track(unique("Projects/C"));
  const d = track(unique("Projects/D"));
  const e = track(unique("Projects/E"));
  await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\n${REFUSED_CALL(target)}\n`);
  try {
    await server.rescan();
    for (const [page, to] of [[c, shown], [d, c]]) {
      const w = await alice.call("create-note", { space: "gamma", filename: page, content: `# Page\n\n![[${to}]]\n\nSum: \${3 + 3}\n` });
      assert.equal(w.isError, false, w.text);
    }
    // And one more link of the chain written by another route, which only the render's own follow sees.
    await sb.write(T.admin, "gamma", `${e}.md`, `# E\n\n![[${d}]]\n`);
    await quiet();
    for (const [page, to] of [[d, c], [e, d]]) {
      const md = await alice.call("render-note", { space: "gamma", filename: page });
      assert.equal(md.isError, false, md.text);
      assert.ok((md.data!.content as string).includes(WITHHELD) && !(md.data!.content as string).includes("![["), md.data!.content as string);
      assert.match((md.data!.warnings as string[]).join("\n"), new RegExp(String.raw`the transclusion of gamma/${to} is not shown`));
      assert.equal(md.data!.loaded, 1, "only the page itself was loaded");
      const shot = await alice.call("screenshot-note", { space: "gamma", filename: page });
      assert.equal(shot.isError, true, shot.text);
      assert.match(shot.text, /^Refused: a screenshot cannot show this page/);
    }
    assert.match((await alice.call("render-note", { space: "gamma", filename: d })).data!.content, /Sum: 6\n/, "the rest of the page renders");
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    for (const page of [shown, c, d, e]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await server.rescan();
  }
});

test("left out: a transclusion that reaches a page with a refused page variable refuses the render, before and after the scan", async () => {
  const variable = track(unique("Projects/Variable"));
  const via = track(unique("Projects/Via"));
  const top = track(unique("Projects/Top"));
  await sb.write(T.admin, "gamma", `${variable}.md`, "# Variable\n\nIntro.\n\n${string = 42}\n");
  try {
    for (const [page, to] of [[via, variable], [top, via]]) {
      const w = await alice.call("create-note", { space: "gamma", filename: page, content: `# Page\n\n![[${to}]]\n` });
      assert.equal(w.isError, false, w.text);
    }
    for (const scanned of [false, true]) {
      if (scanned) await server.rescan();
      const md = await alice.call("render-note", { space: "gamma", filename: top });
      assert.equal(md.isError, true, md.text);
      assert.match(md.text, /^Refused: a page the transclusions reach holds a page variable the write filter refuses/);
    }
  } finally {
    for (const page of [variable, via, top]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await server.rescan();
  }
});

test("left out: a transclusion that reaches a page in Library/, which the filter does not judge, refuses the render while the space has a page whose expression is left out", async () => {
  // Library/ is denied to agents; a folder of it is readable here, so that the transclusion itself is no finding.
  const s = await startServer({ accessList: `${RENDER_ACCESS}\nalice gamma Library/Sbmcp/ r\nbob gamma Library/Sbmcp/ r\n` });
  const a = await connect(s.url, BEARERS.alice);
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const lib = unique("Library/Sbmcp/Tpl");
  const page = track(unique("Projects/Through library"));
  await sb.write(T.admin, "gamma", `${lib}.md`, `# Tpl\n\n![[${shown}]]\n`);
  await sb.write(T.admin, "gamma", `${page}.md`, `# Page\n\n![[${lib}]]\n`);
  try {
    await s.rescan();
    const clean = await a.call("render-note", { space: "gamma", filename: page });
    assert.equal(clean.isError, false, `nothing is left out in the space: ${clean.text}`);
    await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\n${REFUSED_CALL(target)}\n`);
    await s.rescan();
    const md = await a.call("render-note", { space: "gamma", filename: page });
    assert.equal(md.isError, true, md.text);
    assert.match(md.text, /^Refused: the page transcludes 1 page\(s\) in (?:CONFIG and )?Library\/, directly or through other pages, which the write filter does not judge/);
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    for (const p of [shown, lib, page]) await sb.remove(T.admin, "gamma", `${p}.md`);
    await a.close();
    await s.stop();
  }
});

test("left out: an expression in code is left out of the code, which stays code with its lines; on SilverBullet 3, where the page holds no exotic construct, code is code and is shown as written", async () => {
  const target = unique("Projects/Written by a render");
  const page = track(unique("Projects/In code"));
  await sb.write(T.admin, "gamma", `${page}.md`, `# In code\n\nIntro.\n\nA span: \`${REFUSED_CALL(target)}\`.\n\n\`\`\`lua\nlocal a = 1\n${REFUSED_CALL(target)}\nreturn a\n\`\`\`\n`);
  try {
    const md = await alice.call("render-note", { space: "gamma", filename: page });
    assert.equal(md.isError, false, md.text);
    const content = md.data!.content as string;
    const shown = V3 ? REFUSED_CALL(target) : WITHHELD;
    assert.ok(content.includes(`A span: \`${shown}\`.`), content);
    assert.ok(content.includes(`\`\`\`lua\nlocal a = 1\n${shown}\nreturn a\n\`\`\``), content);
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    await sb.remove(T.admin, "gamma", `${page}.md`);
  }
});

test("left out: with every paragraph indexed, a render that leaves something out is refused, also for a page the check on change found before the render; the refusal counts the pages and names none", async () => {
  const target = unique("Projects/Written by a render");
  const shown = track(unique("Projects/Shown"));
  const fresh = track(unique("Projects/Fresh"));
  const setAll = (on: boolean) => sb.lua(T.alice, "gamma", `config.set("index.paragraph.all", ${on}) return config.get("index.paragraph.all", false)`);
  try {
    assert.equal((await setAll(true)).result, true);
    // Nothing left out in the space, nothing in the render: the probe does not run, the render goes on.
    const clean = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(clean.isError, false, clean.text);
    // A page written by another route since the scan, left out by this render: probed and refused.
    await sb.write(T.admin, "gamma", `${fresh}.md`, `Intro.\n\n${REFUSED_CALL(target)}\n`);
    const md = await alice.call("render-note", { space: "gamma", filename: fresh });
    assert.equal(md.isError, true, md.text);
    // The check on change before the render has found it.
    assert.match(md.text, /^Rendering is blocked in space "gamma": 1 page\(s\) hold an expression render-note leaves out \(the scan or the check on change found them\), and the space indexes every paragraph \(index\.paragraph\.all\)/);
    // Found by the scan: every render in the space is probed, and the refusal counts the pages.
    await sb.write(T.admin, "gamma", `${shown}.md`, `# Shown\n\nIntro.\n\n${REFUSED_CALL(target)}\n`);
    await sb.remove(T.admin, "gamma", `${fresh}.md`);
    await server.rescan();
    for (const page of ["Rendered", shown]) {
      const r = await alice.call("render-note", { space: "gamma", filename: page });
      assert.equal(r.isError, true, r.text);
      assert.match(r.text, /^Rendering is blocked in space "gamma": 1 page\(s\) hold an expression render-note leaves out \(the scan or the check on change found them\), and the space indexes every paragraph/);
      assert.match(r.text, /read the report page "MCP Server" in that space/);
      assert.ok(!r.text.includes(shown), "no page is named");
    }
    assert.equal((await setAll(false)).result, false);
    const after = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(after.isError, false, after.text);
    assert.equal((await sb.read(T.admin, "gamma", `${target}.md`)).status, 404, "nothing was written");
  } finally {
    await setAll(false);
    for (const p of [shown, fresh]) await sb.remove(T.admin, "gamma", `${p}.md`);
    await server.rescan();
  }
});

test("revisions: a page the render may read that changes while it renders refuses the result; one that does not, passes", async () => {
  const top = track(unique("Projects/Changing top"));
  const leaf = track(unique("Projects/Changing leaf"));
  await sb.write(T.admin, "gamma", `${leaf}.md`, "Leaf 0\n");
  await sb.write(T.admin, "gamma", `${top}.md`, `# Top\n\n![[${leaf}]]\n`);
  // A server of its own: the calls of this test stay within the rate limit of one user.
  const s = await startServer({ accessList: RENDER_ACCESS });
  const a = await connect(s.url, BEARERS.alice);
  try {
    await quiet();
    const still = await a.call("render-note", { space: "gamma", filename: top });
    assert.equal(still.isError, false, still.text);
    let writing = true;
    let n = 0;
    const writer = (async () => {
      while (writing) await sb.write(T.admin, "gamma", `${leaf}.md`, `Leaf ${++n}\n`);
    })();
    const outcomes: string[] = [];
    try {
      for (let i = 0; i < 8; i++) {
        const before = n;
        const r = await a.call("render-note", { space: "gamma", filename: top });
        const after = n;
        outcomes.push(r.isError ? r.text : "ok");
        if (r.isError) continue;
        // What an "ok" shows is the leaf as it was checked: one version of it, written during the call or just before.
        const content = r.data!.content as string;
        const shown = [...content.matchAll(/Leaf (\d+)/g)].map((m) => Number(m[1]));
        assert.equal(shown.length, 1, content);
        assert.ok(shown[0] >= before - 1 && shown[0] <= after, `Leaf ${shown[0]} outside ${before - 1}..${after}: ${content}`);
        assert.ok(!content.includes("Refused"), content);
      }
    } finally {
      writing = false;
      await writer;
    }
    const changed = outcomes.filter((o) => /^Refused by the render check: 1 page\(s\) the render (could read changed between their check and the end of the render|read were not at the revision they were checked at)/.test(o));
    assert.ok(changed.length > 0, outcomes.join("\n"));
    assert.ok(outcomes.every((o) => o === "ok" || changed.includes(o) || /^Refused by the render check/.test(o)), outcomes.join("\n"));
  } finally {
    for (const page of [top, leaf]) await sb.remove(T.admin, "gamma", `${page}.md`);
    await a.close();
    await s.stop();
  }
});

test("page variables: right after a write by another route a render may use the value of the version before, which passed the check; soon after, the value written last (SilverBullet 3: docs/security.md, section 12)", { skip: ONLY_3 }, async (t) => {
  const name = track(unique("Projects/Scope"));
  const body = (n: number) => `# Scope\n\n\${local value = 6000 + ${n}}\n\nValue: \${value}\n`;
  await sb.write(T.admin, "gamma", `${name}.md`, body(1));
  try {
    await quiet();
    for (let i = 0; i < 2; i++) {
      const warm = await alice.call("render-note", { space: "gamma", filename: name });
      assert.equal(warm.isError, false, warm.text);
      assert.match(warm.data!.content as string, /Value: 6001/);
    }
    let earlier = 0;
    for (let n = 2; n <= 4; n++) {
      await sb.write(T.admin, "gamma", `${name}.md`, body(n));
      const r = await alice.call("render-note", { space: "gamma", filename: name });
      assert.equal(r.isError, false, r.text);
      const value = Number(/Value: (\d+)\n/.exec(r.data!.content as string)?.[1]);
      assert.ok(value === 6000 + n || value === 6000 + n - 1, `the value written last or the one before: ${r.data!.content}`);
      if (value !== 6000 + n) earlier++;
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const later = await alice.call("render-note", { space: "gamma", filename: name });
      assert.match(later.data!.content as string, new RegExp(`Value: ${6000 + n}\n`), `a second later, the value written last: ${later.data!.content}`);
    }
    t.diagnostic(`measure: ${earlier} of 3 renders right after a write used the value of the version before`);
  } finally {
    await sb.remove(T.admin, "gamma", `${name}.md`);
  }
});

test("page variables: the render has the client compare no page variables first, and waits for none", { skip: ONLY_3 }, async () => {
  const name = track(unique("Projects/NoWait"));
  await sb.write(T.admin, "gamma", `${name}.md`, "# No wait\n\n${local value = 7001}\n\nValue: ${value}\n");
  try {
    await quiet();
    // A dispatch that fails refused the render while the server had the client read the variables again.
    await sb.lua(T.alice, "gamma", `_G.__sbmcp_test_dispatch = event.dispatch\nevent.dispatch = function() error("stubbed") end\nreturn true`);
    try {
      const r = await alice.call("render-note", { space: "gamma", filename: name });
      assert.equal(r.isError, false, r.text);
      assert.match(r.data!.content as string, /Value: 7001/);
    } finally {
      await sb.lua(T.alice, "gamma", `event.dispatch = _G.__sbmcp_test_dispatch\n_G.__sbmcp_test_dispatch = nil\nreturn true`);
    }
  } finally {
    await sb.remove(T.admin, "gamma", `${name}.md`);
  }
});

/** A page with an item that holds a call the filter refuses: indexed, so it blocks rendering in the space. */
/** A finding that blocks rendering on every runtime: in a data block, which other pages show through the index whatever it stores. */
const BLOCKING = '```data\nv: "${space.writePage(\'Elsewhere\', \'text\')}"\n```\n';

test("check on change: a page changed through SilverBullet's HTTP API by another route is checked before the next render, without a scheduled check or scan", async (t) => {
  const own = await startServer({ accessList: RENDER_ACCESS, env: { MCP_CHECK_INTERVAL: "0" } });
  const client = await connect(own.url, BEARERS.alice);
  const name = track(unique("Projects/Changed"));
  try {
    const ok = await client.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(ok.isError, false, ok.text);
    assert.ok([200, 201].includes((await sb.write(T.admin, "gamma", `${name}.md`, BLOCKING)).status));
    const t0 = performance.now();
    const r = await client.call("render-note", { space: "gamma", filename: "Rendered" });
    t.diagnostic(`measure: render refused ${Math.round(performance.now() - t0)} ms after the write`);
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 finding\(s\) on 1 page\(s\)/);
    // Fixed by the same route: rendering is available again at the next render.
    await sb.write(T.admin, "gamma", `${name}.md`, "* An item\n");
    const again = await client.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(again.isError, false, again.text);
  } finally {
    await sb.remove(T.admin, "gamma", `${name}.md`);
    await client.close();
    await own.stop();
  }
});

test("check on change: a page changed on disk, keeping its time of change and size, is found through the revision history before the next render (needs Docker)", { skip: ONLY_3 }, async (t) => {
  const container = process.env.SB_CONTAINER ?? current().container;
  const file = `Projects/${unique("OnDisk").replace(/ /g, "-")}.md`;
  const path = `/data/spaces/gamma/${file}`;
  const exec = (script: string, input?: string) => execFileSync("docker", ["exec", "-i", container, "sh", "-c", script], { input, stdio: ["pipe", "pipe", "pipe"] }).toString();
  try {
    exec("true");
  } catch {
    return t.skip(`no Docker container ${container} reachable (SB_CONTAINER to name it)`);
  }
  const history = await fetch(`${SB_URL}/gamma/.revisions/?limit=1`, { headers: { Authorization: `Bearer ${T.scan}` } });
  await history.body?.cancel();
  if (history.status !== 200) return t.skip("gamma keeps no revision history (the bootstrap turns it on)");
  const own = await startServer({ accessList: RENDER_ACCESS, env: { MCP_CHECK_INTERVAL: "0" } });
  const client = await connect(own.url, BEARERS.alice);
  const clean = `# On disk\n\n${"x".repeat(BLOCKING.length)}`;
  const faked = `# On disk\n\n${BLOCKING}`;
  assert.equal(Buffer.byteLength(clean), Buffer.byteLength(faked));
  const write = (text: string) => exec(`cat > '${path}' && touch -d @1700000000 '${path}'`, text);
  try {
    write(clean);
    // SilverBullet lists and serves a file written on disk after a moment.
    const listing = async () => ((await (await fetch(`${SB_URL}/gamma/.fs`, { headers: { Authorization: `Bearer ${T.admin}`, "X-Sync-Mode": "true" } })).json()) as Array<{ name: string; lastModified: number; size: number }>).find((f) => f.name === file);
    for (let i = 0; i < 50 && !((await listing()) && (await sb.read(T.admin, "gamma", file)).status === 200); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const ok = await client.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(ok.isError, false, ok.text);
    // Same size, the time of change set back: the listing does not tell.
    write(faked);
    const listed = await listing();
    assert.deepEqual([listed?.lastModified, listed?.size], [1_700_000_000_000, Buffer.byteLength(clean)], "the listing shows the time and size of before");
    const r = await client.call("render-note", { space: "gamma", filename: "Rendered" });
    assert.equal(r.isError, true, r.text);
    assert.match(r.text, /^Rendering is blocked in space "gamma": the scan or the check on change found 1 finding\(s\)/);
  } finally {
    exec(`rm -f '${path}'`);
    await client.close();
    await own.stop();
  }
  const again = await alice.call("render-note", { space: "gamma", filename: "Rendered" });
  assert.equal(again.isError, false, again.text);
});
