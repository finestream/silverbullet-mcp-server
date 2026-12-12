import test from "node:test";
import assert from "node:assert/strict";
import { quarantine, Scanner, SHIPPED_TRANSFORM } from "./scan.ts";
import { ESCAPE_PAGE, SHIPPED_ESCAPE } from "./escape.ts";
import { contentHash, State } from "./state.ts";
import { majorOf, SbError, type SilverBullet } from "./sb.ts";
import { shippedAllowlist } from "./filter/allowlist.ts";
import { checkPage } from "./filter/filter.ts";
import { analyseShown } from "./filter/shown.ts";
import { findExotic } from "./filter/exotic.ts";
import { compileAccessList, parseAccessList } from "./access.ts";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";

const BLOCK = `# Configuration\n\n\`\`\`space-lua\n${SHIPPED_TRANSFORM}\n\`\`\`\n`;
/** The escape page of SilverBullet 3, as the operator installs it. */
const ESCAPE: Record<string, string> = { [`${ESCAPE_PAGE}.md`]: `# Index escape\n\n\`\`\`space-lua\n${SHIPPED_ESCAPE}\n\`\`\`\n` };

type Answer = string | null | Error;

/** One scan of a space `s` that holds `files`, on an instance that names `release` (an error: it does not answer); returns the state and the report. */
async function scan(release: Answer, files: Record<string, string>, opts: { state?: State; accessList?: string; checkTimeout?: number; declaredPlugs?: Map<string, string[]>; harmlessWidgets?: string[]; onRead?: (path: string, state: State) => void } = {}) {
  let report = "";
  const state = opts.state ?? new State("MCP Server", "scan");
  const sb = {
    config: () => Promise.resolve({ readOnly: false, spacePrefixes: ["/s"] }),
    version: () => (release instanceof Error ? Promise.reject(release) : Promise.resolve(release)),
    list: () => Promise.resolve(Object.keys(files).map((name) => ({ name, lastModified: 0, contentType: "text/markdown", size: files[name].length, perm: "rw" as const }))),
    read: (_t: string, space: string, path: string) => {
      const out = path in files ? Promise.resolve({ etag: '"e"', body: Buffer.from(files[path]), contentType: "text/markdown" }) : Promise.reject(new SbError(404, space, path, ""));
      opts.onRead?.(path, state);
      return out;
    },
    write: (_t: string, _s: string, path: string, text: string) => {
      assert.equal(path, "MCP Server.md");
      report = text;
      return Promise.resolve({ etag: null });
    },
  } as unknown as SilverBullet;
  state.allowlist = state.credentials = state.accessList = { ok: true, problems: [] };
  const log = { info() {}, warn() {}, error() {} } as unknown as Log;
  const config = { spaces: ["s"], reportPage: "MCP Server", scanUser: "scan", scanMode: "report", scanInterval: 900_000, checkTimeout: opts.checkTimeout ?? 2000, declaredPlugs: opts.declaredPlugs ?? new Map(), harmlessWidgets: opts.harmlessWidgets ?? [] } as unknown as Config;
  const acl = opts.accessList === undefined ? null : compileAccessList(parseAccessList(opts.accessList).entries);
  const subjects = [{ user: "alice", groups: [] }];
  const scanner = new Scanner({ sb, state, config, log, scanToken: () => "t", seedSpaces: () => ["s"], allowlist: shippedAllowlist, allowedFiles: () => [{ space: "*", path: "Files/" }], accessList: () => acl, subjects: () => subjects, version: "0" });
  const summary = await scanner.run();
  return { state, s: state.space("s"), summary, report, refusal: state.refusal("s"), scanner };
}

test("majorOf: the major release of a version string", () => {
  assert.equal(majorOf("3.0.0-0-g0f9b90bb-2026-11-24T11-45-24Z"), 3);
  assert.equal(majorOf("2.12.1"), 2);
  assert.equal(majorOf("v10.1"), 10);
  for (const v of [null, "", "edge", "3", "x3.0.0"]) assert.equal(majorOf(v), null, String(v));
});

test("scan: SilverBullet 2 needs the transform in CONFIG; Library/Config does not count; a release that cannot be told needs it and the escape page, and CONFIG is exempt only where the release is known to be 2", async () => {
  for (const release of ["2.12.1-0-g4d5eac53", null, "edge"]) {
    const known = release !== null && release !== "edge";
    const ok = await scan(release, { "CONFIG.md": BLOCK, ...(known ? {} : ESCAPE) });
    assert.equal(ok.s.transform, "present");
    assert.equal(ok.refusal, null);
    assert.equal(ok.state.libraryOnly("s"), !known);
    assert.deepEqual(ok.s.findings.map((f) => [f.page, f.rule]), known ? [] : [["CONFIG", "fence"]]);
    for (const files of [{ "Library/Config.md": BLOCK }, { "CONFIG.md": "nothing\n" }, {}] as Array<Record<string, string>>) {
      const missing = await scan(release, { ...files, ...(known ? {} : ESCAPE) });
      assert.equal(missing.s.transform, "missing");
      assert.deepEqual(missing.s.transformMissing, ["CONFIG"]);
      assert.deepEqual(missing.summary.missingTransform, ["s"]);
      assert.match(missing.refusal ?? "", /^Refusing to serve space "s": the index-time transform is missing from CONFIG or differs from the shipped block/);
      assert.match(missing.report, /Index-time transform: \*\*missing\*\* from `CONFIG`/);
    }
    if (!known) {
      const neither = await scan(release, {});
      assert.deepEqual(neither.s.transformMissing, ["CONFIG", ESCAPE_PAGE]);
      assert.match(neither.refusal ?? "", new RegExp(`missing from CONFIG and ${ESCAPE_PAGE} or differs`));
    }
  }
});

test("scan: SilverBullet 3 needs the escape page in Library/, verbatim; CONFIG is a page like any other there", async () => {
  const plain = await scan("3.0.0-0-g0f9b90bb", { "index.md": "Hello\n", "Library/Config.md": "```space-lua\nx = 1\n```\n", ...ESCAPE });
  assert.equal(plain.s.transform, "present");
  assert.equal(plain.refusal, null);
  assert.deepEqual(plain.summary.missingTransform, []);
  assert.equal(plain.s.findings.length, 0);
  assert.match(plain.report, /\* SilverBullet: `3\.0\.0-0-g0f9b90bb`\n\* Index-time transform: present/);
  assert.match(plain.report, /every page outside Library\/ is data/);
  const left = await scan("3.0.0", { "CONFIG.md": BLOCK, "Library/Config.md": BLOCK, ...ESCAPE });
  assert.deepEqual(left.s.findings.map((f) => [f.page, f.rule]), [["CONFIG", "fence"]]);
  assert.equal(left.refusal, null, "findings block rendering, not the space");
  assert.match(left.state.renderBlock("s") ?? "", /1 finding\(s\) on 1 page\(s\) with code outside Library\//);
  const changed = SHIPPED_ESCAPE.replace('"paragraph", ', "");
  for (const files of [{}, { "CONFIG.md": BLOCK }, { [`${ESCAPE_PAGE}.md`]: "```space-lua\n" + changed + "\n```\n" }, { [`${ESCAPE_PAGE}.md`]: SHIPPED_ESCAPE + "\n" }, { "Library/Config.md": ESCAPE[`${ESCAPE_PAGE}.md`] }] as Array<Record<string, string>>) {
    const missing = await scan("3.0.0", files);
    assert.equal(missing.s.transform, "missing", JSON.stringify(Object.keys(files)));
    assert.deepEqual(missing.s.transformMissing, [ESCAPE_PAGE]);
    assert.match(missing.refusal ?? "", new RegExp(`^Refusing to serve space "s": the index-time transform is missing from ${ESCAPE_PAGE} or differs from the shipped block\\. Operator: put the block of docs/security\\.md, section 10, verbatim into that page and run "Space: Reindex" in every client`));
    assert.match(missing.report, new RegExp(`Index-time transform: \\*\\*missing\\*\\* from \`${ESCAPE_PAGE}\``));
  }
});

test("scan: while the release cannot be asked for, the last one named holds", async () => {
  const down = new SbError(503, "s", null, "");
  const files = { "index.md": "Hello\n", ...ESCAPE };
  const three = await scan("3.0.0-0-g0f9b90bb", files);
  const again = await scan(down, files, { state: three.state });
  assert.equal(again.s.release, "3.0.0-0-g0f9b90bb");
  assert.equal(again.s.transform, "present");
  assert.equal(again.refusal, null, "the space is still served");
  assert.equal(again.state.libraryOnly("s"), true);

  const two = await scan("2.12.1", { "CONFIG.md": BLOCK });
  const kept = await scan(down, { "CONFIG.md": BLOCK }, { state: two.state });
  assert.equal(kept.s.transform, "present");
  assert.equal(kept.s.findings.length, 0, "CONFIG is still a code place");

  // An answer that names no release is not a failure.
  const unnamed = await scan(null, { "CONFIG.md": BLOCK }, { state: two.state });
  assert.equal(unnamed.s.release, null);
  assert.equal(unnamed.state.libraryOnly("s"), true);

  // Nothing named yet: what cannot be told is taken as it is safe.
  const first = await scan(down, files);
  assert.equal(first.s.transform, "missing");
  assert.match(first.refusal ?? "", /^Refusing to serve space "s": the index-time transform is missing from CONFIG/);
});

test("version: an answer names the release or none; an error or no answer throws", async () => {
  const { createServer } = await import("node:http");
  let status = 200;
  let header: string | null = "3.0.0";
  const http = createServer((_req, res) => res.writeHead(status, header === null ? {} : { "X-Server-Version": header }).end("OK"));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { SilverBullet } = await import("./sb.ts");
  const sb = new SilverBullet(`http://127.0.0.1:${(http.address() as { port: number }).port}`);
  try {
    assert.equal(await sb.version("t", "s"), "3.0.0");
    header = null;
    assert.equal(await sb.version("t", "s"), null);
    status = 502;
    await assert.rejects(sb.version("t", "s"), (e) => e instanceof SbError && e.status === 502);
  } finally {
    await new Promise((resolve) => http.close(resolve));
  }
  await assert.rejects(sb.version("t", "s"), (e) => e instanceof SbError && e.status === 0);
});

test("SilverBullet calls: one that gets no answer in time fails as no answer (the file API, the ping, the revision history)", async () => {
  const { createServer } = await import("node:http");
  const http = createServer(() => {}); // never answers
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { SilverBullet } = await import("./sb.ts");
  const sb = new SilverBullet(`http://127.0.0.1:${(http.address() as { port: number }).port}`, 200);
  try {
    for (const call of [() => sb.list("t", "s"), () => sb.read("t", "s", "P.md"), () => sb.version("t", "s"), () => sb.revisionLog("t", "s"), () => sb.revisionRange("t", "s", "abc")]) {
      await assert.rejects(call(), (e) => e instanceof SbError && e.status === 0);
    }
  } finally {
    http.closeAllConnections();
    await new Promise((resolve) => http.close(resolve));
  }
});

test("scan: a ![[target]] is looked up by the end of its path, on both releases; the image form is not; a full path is; an image is no finding", async () => {
  const accessList = "alice s / rx\nalice s Private/ -\n";
  const files = { "CONFIG.md": "", "Private/Plan.md": "x\n", "Files/pic.png": "", "Private/pic.png": "", "Private/x.pdf": "", "x.pdf.md": "a page\n", "Other/Note.md": "y\n" };
  const findings = async (release: string, text: string) => (await scan(release, { ...files, "Notes/Page.md": text }, { accessList })).s.findings.filter((f) => f.page === "Notes/Page").map((f) => f.detail);
  for (const release of ["2.12.1", "3.0.0"]) {
    assert.deepEqual(await findings(release, "![[plan.MD]]\n"), ["![[plan.MD]]: alice may render this page (x) and may not read Private/Plan"], release);
    assert.deepEqual(await findings(release, "![[Plan]] and ![[PLAN]]\n"), ["![[Plan]]: alice may render this page (x) and may not read Private/Plan", "![[PLAN]]: alice may render this page (x) and may not read Private/Plan"]);
    assert.deepEqual(await findings(release, "![[x.pdf]]\n"), ["![[x.pdf]]: alice may render this page (x) and may not read Private/x.pdf"], "the page x.pdf.md is not the file x.pdf");
    // An image is judged by each render (refused by render-note, left out of a screenshot), not by the scan.
    assert.deepEqual(await findings(release, "![[pic.png]]\n"), []);
    assert.deepEqual(await findings(release, "![p](/Private/pic.png)\n"), []);
    for (const fine of ["![p](pic.png)", "![p](../Files/pic.png)", "![p](Plan)", "![[Files/pic.png]]", "![[Note]]", "![[Not yet written]]", "![[Other/Note#Part]]"]) assert.deepEqual(await findings(release, `${fine}\n`), [], `${release}: ${fine}`);
  }
});

test("quarantine: violations in one another, overlapping and side by side are neutralised, and the page passes the filter", () => {
  const allow = shippedAllowlist();
  const cases: Array<[string, string | null]> = [
    ["a ${tostring(1)} b ${tostring(2)} c\n", "a `${tostring(1)}` b `${tostring(2)}` c\n\n#quarantined\n"],
    ["a ${tostring(${tostring(1)})} b\n", "a `${tostring(${tostring(1)})}` b\n\n#quarantined\n"],
    ['a ${"${tostring(1)}"} b ${tostring(2)} c\n', null],
    ["a ${tostring(1)}${tostring(2)} b\n", "a `${tostring(1)}${tostring(2)}` b\n\n#quarantined\n"],
    ["a ${[[ {\n\n${tostring(1)} } ]] }\n\nafter ${tostring(2)} `code`\n", null],
    ["<!--#lua tostring(1) --> x <!--/lua-->\n", "<!-- #lua tostring(1) --> x <!--/lua-->\n\n#quarantined\n"],
    ["```space-lua\nx = 1\n<!--#lua tostring(1) -->\n```\n\n${tostring(1)}\n", "```lua\nx = 1\n<!-- #lua tostring(1) -->\n```\n\n`${tostring(1)}`\n\n#quarantined\n"],
    ["a ${tostring(1) ..\n\n```space-lua\nx = 1\n```\n\n[[b]]}\n", null],
  ];
  for (const [page, expected] of cases) {
    const before = checkPage(page, allow);
    assert.equal(before.ok, false, page);
    const out = quarantine(page, before.violations);
    if (expected !== null) assert.equal(out, expected);
    const after = checkPage(out, allow);
    assert.deepEqual(after.violations, [], `${page}\n->\n${out}`);
    // Nothing is lost: what stood outside the violations is there as it was.
    for (const word of ["a ", " b", " c", "after "].filter((w) => page.includes(w))) assert.ok(out.includes(word), `${word} in ${out}`);
  }
});

test("quarantine for the scan: the expression's opener is broken too, so that the rule on what a page shows passes the page", () => {
  const allow = shippedAllowlist();
  for (const page of ["a ${tostring(1)} b\n", "```space-lua\nx = 1\n```\n\n${tostring(1)}\n", "a ${tostring(${tostring(1)})} b\n"]) {
    const before = analyseShown(page, "Notes/Page", allow, 2000);
    const out = quarantine(page, before.findings, { breakOpeners: true });
    assert.deepEqual(analyseShown(out, "Notes/Page", allow, 2000).findings, [], `${page}\n->\n${out}`);
  }
  assert.equal(quarantine("a ${tostring(1)} b\n", analyseShown("a ${tostring(1)} b\n", "P", allow, 2000).findings, { breakOpeners: true }), "a `$\\{tostring(1)}` b\n\n#quarantined\n");
});

test("scan: an expression only its page shows does not block rendering; the pages that transclude it are listed; anything else still blocks", async () => {
  const refused = '${space.writePage("Other", "text")}';
  const files: Record<string, string> = {
    "A.md": `# A\n\nIntro.\n\n${refused}\n`,
    "B.md": "# B\n\n![[A]]\n",
    "C.md": "# C\n\n![[B]]\n",
    "D.md": "# D\n\nPlain.\n",
  };
  const local = await scan("3.0.0", files);
  assert.deepEqual(
    local.s.findings.map((f) => [f.page, f.rule, f.scope]),
    [["A", "denied-name", "page"]],
  );
  assert.equal(local.state.renderBlock("s"), null, "rendering is available in the space");
  assert.deepEqual([...local.state.shownAsText("s")], ["A"]);
  assert.deepEqual([...local.state.textOnly("s")].sort(), ["A", "B", "C"]);
  assert.match(local.report, /\| Page \| Line \| Rule \| Detail \| Blocks rendering \|/);
  assert.match(local.report, /\| \[\[A\]\] \| 5 \| `denied-name` \| `[^`]*` \| no \|/);
  assert.match(local.report, /## Left out of renders \(1\)\n\n[^\n]+\n\n\* \[\[A\]\]\n\nPages that transclude one of them[^\n]+\n\n\* \[\[B\]\]\n\* \[\[C\]\]\n/);

  // An item is held by the index and shown by queries elsewhere: it blocks rendering in the space, unless the
  // render's runtime has its index verified escaped; then it is left out like text only its page shows.
  const item = await scan("3.0.0", { ...files, "E.md": `* An item ${refused}\n` });
  assert.deepEqual(
    item.s.findings.filter((f) => f.page === "E").map((f) => f.scope),
    ["index"],
  );
  assert.ok(item.state.hasIndexFindings("s"));
  assert.match(item.state.renderBlock("s") ?? "", /1 finding\(s\) on 1 page\(s\) with code outside Library\/ \(1 of them in text that other pages reach only through the index/);
  assert.equal(item.state.renderBlock("s", true), null);
  assert.deepEqual([...item.state.shownAsText("s")], ["A"]);
  assert.deepEqual([...item.state.shownAsText("s", true)].sort(), ["A", "E"]);
  assert.match(item.report, /\| \[\[E\]\] \| 1 \| `denied-name` \| `[^`]*` \| unless escaped \|/);
  assert.ok(item.report.startsWith('---\nmcpIndexProbe: "$"\n---\n'), "the report page holds the probe value");
  // A data block blocks on every runtime.
  const data = await scan("3.0.0", { ...files, "F.md": `\`\`\`#thing\nv: ${refused}\n\`\`\`\n` });
  assert.ok(data.s.findings.filter((f) => f.page === "F").every((f) => f.scope === "space"));
  assert.notEqual(data.state.renderBlock("s", true), null);

  // A write through the server that passes the filter drops the page's findings and what it transcluded.
  local.state.dropFindings("s", "A");
  assert.deepEqual([...local.state.textOnly("s")], []);
});

test("scan: the time limit is the configured one", async () => {
  const state = new State("MCP Server", "scan");
  const slow = "![a](".repeat(20_000);
  const r = await scan("3.0.0", { "Slow.md": slow, "Fine.md": "Fine.\n" }, { state, checkTimeout: 50 });
  assert.deepEqual(
    r.s.findings.map((f) => [f.page, f.rule, f.line]),
    [["Slow", "timeout", 0]],
  );
  assert.match(r.s.findings[0].detail, /more than 50 ms/);
});

test("scan: page variables are judged against the roots the space's libraries define, read from Library/; on 2 none are allowed, and the roots are read there too", async () => {
  const library = "# Kit\n\n```space-lua\nKit = {}\nfunction Kit.list() return {} end\n```\n";
  const files = { "Library/Kit.md": library, "Notes/Sums.md": "${local base = 40}\n\nTotal: ${base + 2}\n", "Notes/Named.md": "${Kit = 1}\n" };
  const three = await scan("3.0.0", files);
  assert.deepEqual(three.s.libraryRoots, ["Kit"]);
  assert.deepEqual(three.s.findings.map((f) => [f.page, f.rule, f.detail]), [["Notes/Named", "page-variable", "Kit: the name is defined by a library of the space"]]);
  assert.deepEqual(three.state.variableContext("s"), { major: 3, libraryRoots: ["Kit"], rootsUnknown: "", codeWidgets: [], customSyntax: [], cutPages: [] });
  // A write into Library/ through the server: the roots are not known until the next scan.
  three.state.libraryChanged("s");
  assert.equal(three.state.variableContext("s").libraryRoots, null);

  // A library that does not parse: every variable in the space is refused.
  const broken = await scan("3.0.0", { ...files, "Library/Broken.md": "```space-lua\nx = = 1\n```\n" });
  assert.equal(broken.s.libraryRoots, null);
  assert.match(broken.s.libraryRootsUnknown, /^Library\/Broken: a space-lua block does not parse$/);
  assert.ok(broken.s.findings.some((f) => f.page === "Notes/Sums" && f.rule === "page-variable" && /the names the libraries of the space define are not known/.test(f.detail)));

  // SilverBullet 2 has none; Library/ is read all the same, for the names code may read.
  const two = await scan("2.12.1", { ...files, "CONFIG.md": BLOCK });
  assert.deepEqual(two.s.libraryRoots, ["Kit"]);
  assert.ok(two.s.findings.some((f) => f.page === "Notes/Sums" && /SilverBullet 2 has no page variables/.test(f.detail)));
});

test("scan: what is written through the server while the scan reads replaces what the scan read of those pages", async () => {
  const files = {
    "A.md": '# A\n\n![[B]]\n\n* An item ${space.writePage("Other", "text")}\n',
    "B.md": "Plain\n",
    "D.md": "![[B]]\n",
  };
  const r = await scan("3.0.0", files, {
    onRead: (path, state) => {
      // A is written (clean, transcluding C) and D deleted right after the scan read them.
      if (path === "A.md") state.dropFindings("s", "A", undefined, ["C.md"]);
      if (path === "D.md") state.dropFindings("s", "D", "D.md");
    },
  });
  assert.deepEqual(r.s.findings.filter((f) => f.page === "A"), [], "the finding of the old A is gone");
  assert.ok(r.s.findings.length === 0);
  assert.deepEqual(r.s.transcludes.get("A"), ["C.md"]);
  assert.equal(r.s.transcludes.has("D"), false);
  assert.deepEqual(r.s.writeLog, [], "the writes the scan has applied are forgotten");
  // A write before the scan started is what the scan reads; it is not re-applied.
  const state = new State("MCP Server", "scan");
  state.space("s");
  state.dropFindings("s", "A", undefined, ["Old.md"]);
  const again = await scan("3.0.0", files, { state });
  assert.deepEqual(again.s.transcludes.get("A"), ["B.md"]);
  assert.ok(again.s.findings.some((f) => f.page === "A"));
});

test("scan: more writes during a scan than the log holds leave what it found stale: it scans once more, and blocks rendering if that is stale too", async () => {
  const files = { "Library/Mine.md": "```space-lua\nmine = {}\n```\n", "P.md": "Text\n" };
  const flood = (state: State) => {
    for (let i = 0; i <= 1000; i++) state.dropFindings("s", `W${i}`, undefined, []);
  };
  let passes = 0;
  const once = await scan("3.0.0", files, { onRead: (path, state) => path === "P.md" && passes++ === 0 && flood(state) });
  assert.equal(passes, 2, "scanned once more");
  assert.equal(once.s.scanStale, null);
  assert.deepEqual(once.s.libraryRoots, ["mine"]);
  assert.equal(once.state.renderBlock("s"), null);
  const r = await scan("3.0.0", files, { onRead: (path, state) => path === "P.md" && flood(state) });
  assert.equal(r.s.libraryRoots, null);
  assert.match(r.s.libraryRootsUnknown, /written through the server during the last scan/);
  assert.match(r.state.renderBlock("s") ?? "", /Rendering is blocked in space "s": more pages were written through the server during the last scan/);
});

test("scan: a change of Library/ while the scan reads leaves the libraries' roots unknown", async () => {
  const files = { "Library/Mine.md": "```space-lua\nmine = {}\n```\n", "P.md": "Text\n" };
  const quiet = await scan("3.0.0", files);
  assert.deepEqual(quiet.s.libraryRoots, ["mine"]);
  const r = await scan("3.0.0", files, { onRead: (path, state) => path === "Library/Mine.md" && state.libraryChanged("s") });
  assert.equal(r.s.libraryRoots, null);
  assert.match(r.s.libraryRootsUnknown, /changed during the last scan/);
});

test("scan: the roots are read from every place code runs from, CONFIG too, on both releases; a change there by any route leaves them unknown until they are read again", async () => {
  const files = { "CONFIG.md": `${BLOCK}\n\`\`\`space-lua\nFromConfig = {}\n\`\`\`\n`, "Library/Kit.md": "```space-lua\nKit = {}\n```\n", "P.md": "Text\n" };
  for (const release of ["2.12.1", "3.0.0"]) {
    const r = await scan(release, files);
    assert.deepEqual(r.s.libraryRoots, ["FromConfig", "Kit"], release);
    const listing = Object.keys(files).map((name) => ({ name, lastModified: 0, contentType: "text/markdown", size: files[name as keyof typeof files].length, perm: "rw" as const }));
    let asked = 0;
    r.state.requestScan = () => asked++;
    // An ordinary page changed: the roots stand.
    const hashes = new Map(Object.entries(files).map(([name, text]) => [name, contentHash(text)]));
    const ordinary = listing.map((f) => (f.name === "P.md" ? { ...f, lastModified: 5 } : f));
    assert.deepEqual(r.state.currentVariableContext("s", ordinary, hashes).libraryRoots, ["FromConfig", "Kit"]);
    assert.equal(asked, 0);
    // CONFIG changed, a library page added: unknown, and a scan is asked for.
    for (const changed of [listing.map((f) => (f.name === "CONFIG.md" ? { ...f, lastModified: 5 } : f)), [...listing, { ...listing[1], name: "Library/New.md" }]]) {
      const again = await scan(release, files);
      let n = 0;
      again.state.requestScan = () => n++;
      const ctx = again.state.currentVariableContext("s", changed, hashes);
      assert.equal(ctx.libraryRoots, null);
      assert.match(ctx.rootsUnknown ?? "", /a page in CONFIG or Library\/ changed after the last scan/);
      assert.equal(n, 1);
    }
  }
  // Read again: only the roots, from the pages as they are now.
  const live: Record<string, string> = { ...files };
  const re = await scan("3.0.0", live);
  live["Library/Kit.md"] = "```space-lua\nKit = {}\nMore = {}\n```\n";
  re.state.libraryChanged("s");
  await re.scanner.rereadRoots("s");
  assert.deepEqual(re.s.libraryRoots, ["FromConfig", "Kit", "More"]);
  // A write through the server into CONFIG leaves them unknown too.
  const w = await scan("2.12.1", files);
  w.state.libraryChanged("s");
  assert.equal(w.state.variableContext("s").libraryRoots, null);
});

test("scan: a library page whose content changed while its time of change and size stayed leaves the roots unknown", async () => {
  const files = { "Library/Kit.md": "```space-lua\nKit = {}\n```\n", "P.md": "Text\n" };
  const r = await scan("3.0.0", files);
  assert.deepEqual(r.s.libraryRoots, ["Kit"]);
  const listing = Object.keys(files).map((name) => ({ name, lastModified: 0, contentType: "text/markdown", size: files[name as keyof typeof files].length, perm: "rw" as const }));
  r.state.requestScan = () => {};
  const same = new Map([["Library/Kit.md", contentHash(files["Library/Kit.md"])]]);
  assert.deepEqual(r.state.currentVariableContext("s", listing, same).libraryRoots, ["Kit"]);
  const other = new Map([["Library/Kit.md", contentHash("```space-lua\nKat = {}\n```\n")]]);
  const ctx = r.state.currentVariableContext("s", listing, other);
  assert.equal(ctx.libraryRoots, null);
  assert.equal(ctx.codeWidgets, null);
});

test("scan: the code widgets and custom syntax of the libraries are read with the roots; a plug the filter cannot read leaves them unknown", async () => {
  const lib = "```space-lua\ncodeWidget.define { language = \"chart\", render = function(b) return b end }\nsyntax.define { name = \"Hl\", startMarker = \"%%\", endMarker = \"%%\", mode = \"inline\" }\n```\n";
  const r = await scan("3.0.0", { "Library/Kit.md": lib, "P.md": "Text\n" });
  const ctx = r.state.variableContext("s");
  assert.deepEqual(ctx.codeWidgets, ["chart"]);
  assert.deepEqual(ctx.customSyntax, [{ name: "Hl", startMarker: "%%", mode: "inline" }]);
  const dynamic = await scan("3.0.0", { "Library/Kit.md": "```space-lua\nconfig.set(key, {})\n```\n", "P.md": "Text\n" });
  assert.equal(dynamic.state.variableContext("s").codeWidgets, null);
  assert.deepEqual(dynamic.state.variableContext("s").libraryRoots, []);
  const plugged = await scan("3.0.0", { "Library/Kit.md": "```space-lua\nKit = {}\n```\n", "Library/x.plug.js": "export {}", "P.md": "Text\n" });
  assert.equal(plugged.state.variableContext("s").customSyntax, null);
  // A plug the operator declares counts with the code widgets declared for it; another one still leaves them unknown.
  const declared = await scan("3.0.0", { "Library/Kit.md": "```space-lua\nKit = {}\n```\n", "Library/x.plug.js": "export {}", "P.md": "Text\n" }, { declaredPlugs: new Map([["Library/x.plug.js", ["plantuml"]]]) });
  assert.deepEqual(declared.state.variableContext("s").codeWidgets, ["plantuml"]);
  assert.deepEqual(declared.state.variableContext("s").customSyntax, []);
  const other = await scan("3.0.0", { "Library/x.plug.js": "export {}", "Library/y.plug.js": "export {}", "P.md": "Text\n" }, { declaredPlugs: new Map([["Library/x.plug.js", []]]) });
  assert.equal(other.state.variableContext("s").codeWidgets, null);
});

test("scan: a fence language the operator declares harmless is no code widget to the filter; the others stay", async () => {
  const lib = '```space-lua\ncodeWidget.define { language = "mermaid", render = function(b) return b end }\ncodeWidget.define { language = "chart", render = function(b) return b end }\n```\n';
  const files = { "Library/Kit.md": lib, "P.md": "Text\n" };
  const none = await scan("3.0.0", files);
  assert.deepEqual(none.state.variableContext("s").codeWidgets, ["mermaid", "chart"]);
  const declared = await scan("3.0.0", files, { harmlessWidgets: ["mermaid"] });
  const ctx = declared.state.variableContext("s");
  assert.deepEqual(ctx.codeWidgets, ["chart"]);
  const found = (page: string, c: object) => findExotic(page, c).found.map((f) => f.id);
  const diagram = "```mermaid\ngraph TD\nA-->B\n```\n";
  assert.deepEqual(found(diagram, ctx), []);
  assert.ok(found("```chart\nx\n```\n", ctx).includes("code-widget"));
  assert.ok(found(diagram, none.state.variableContext("s")).includes("code-widget"));
});

test("scan: the code of a page another page transcludes by position or line is judged; elsewhere code is code", async () => {
  const code = '# A\n\nIntro.\n\n```\n${space.writePage("Other", "text")}\n```\n';
  const plain = await scan("3.0.0", { "A.md": code, "B.md": "# B\n\n![[A]]\n" });
  assert.deepEqual(plain.s.findings, []);
  assert.deepEqual(plain.state.variableContext("s").cutPages, []);
  const cut = await scan("3.0.0", { "A.md": code, "B.md": "# B\n\n![[A@12]]\n" });
  assert.ok(cut.s.findings.some((f) => f.page === "A"));
  assert.ok(cut.state.variableContext("s").cutPages?.includes("A.md"));
  // A write through the server records whether the page transcludes by position or line.
  cut.state.dropFindings("s", "B", undefined, ["A.md"], false);
  assert.deepEqual(cut.state.variableContext("s").cutPages, []);
});

test("scan: a deeply nested page refused with scope space has the report name the page and the directive's line", async () => {
  // A fault (too-complex), or any refusal in a data block, blocks rendering for the whole space (scope
  // space); the report must point a person at the line to fix, not only the page (docs/facts/evaluation.md,
  // section 4; docs/security.md, section 7). A denied call inside deep nesting is refused whether or not
  // the nesting overflows the check's stack (which varies by host and worker), so the line is stable.
  const deep = "${" + "not ".repeat(5000) + "os.time()}";
  const page = "```data\nk: \"" + deep + "\"\n```\n"; // the directive is on line 2
  const r = await scan("3.0.0", { "Deep.md": page, "CONFIG.md": BLOCK, ...ESCAPE });
  const finding = r.s.findings.find((f) => f.page === "Deep");
  assert.ok(finding, `Deep is refused: ${JSON.stringify(r.s.findings.map((f) => f.page))}`);
  assert.equal(finding!.scope, "space", "it blocks rendering in the whole space");
  assert.equal(finding!.line, 2, `the finding names the directive's line: ${JSON.stringify(r.s.findings)}`);
  // The report's Findings table carries the page and the line so a person can find it.
  assert.match(r.report, /\| \[\[Deep\]\] \| 2 \|/);
});
