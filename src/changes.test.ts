import test from "node:test";
import assert from "node:assert/strict";
import { fullScanInterval, Scanner, SUSPECTS_AGAIN } from "./scan.ts";
import { Changes } from "./changes.ts";
import { ESCAPE_PAGE, SHIPPED_ESCAPE } from "./escape.ts";
import { State } from "./state.ts";
import { SbError, type RevisionLog, type SilverBullet } from "./sb.ts";
import { shippedAllowlist } from "./filter/allowlist.ts";
import type { Config } from "./config.ts";
import type { Log } from "./log.ts";
import { compileAccessList, parseAccessList } from "./access.ts";

const REFUSED = '${space.writePage("Other", "text")}';
/** An item is indexed: a finding in it blocks rendering in the space. */
const BLOCKING = `* An item ${REFUSED}\n`;
/** A clean page, and the same page with a finding, of the same size. */
const CLEAN = `# A plain page\n\n${"x".repeat(BLOCKING.length)}`;
const FAKED = `# A plain page\n\n${BLOCKING}`;

type File = { text: string; lastModified: number };
type History = { head: string | null; uncommitted: string[]; range: Map<string, string[]> | null };

/** A space `s` of `files` on SilverBullet 3, with a revision history when `history` is given; the server's scan and check on change over it. */
function space(initial: Record<string, string>, opts: { history?: History; historyError?: () => Error | null; scanMode?: string; accessList?: string; checkTimeout?: number } = {}) {
  const files = new Map<string, File>(Object.entries({ [`${ESCAPE_PAGE}.md`]: `\`\`\`space-lua\n${SHIPPED_ESCAPE}\n\`\`\`\n`, ...initial }).map(([k, v]) => [k, { text: v, lastModified: 1000 }]));
  const reads: string[] = [];
  let reports = 0;
  let report = "";
  const sb = {
    config: () => Promise.resolve({ readOnly: false, spacePrefixes: ["/s"] }),
    version: () => Promise.resolve("3.0.0"),
    list: () => Promise.resolve([...files].map(([name, f]) => ({ name, lastModified: f.lastModified, contentType: "text/markdown", size: Buffer.byteLength(f.text), perm: "rw" as const }))),
    read: (_t: string, sp: string, path: string) => {
      reads.push(path);
      const f = files.get(path);
      return f ? Promise.resolve({ etag: '"e"', body: Buffer.from(f.text), contentType: "text/markdown" }) : Promise.reject(new SbError(404, sp, path, ""));
    },
    write: (_t: string, _s: string, path: string, text: string) => {
      assert.equal(path, "MCP Server.md");
      reports++;
      report = text;
      return Promise.resolve({ etag: null });
    },
    revisionLog: (): Promise<RevisionLog | null> => opts.historyError?.() ? Promise.reject(opts.historyError()!) : Promise.resolve(opts.history ? { mode: "managed", head: opts.history.head, uncommitted: [...opts.history.uncommitted] } : null),
    revisionRange: (_t: string, _s: string, rev: string) => Promise.resolve(opts.history?.range?.get(rev) ?? (opts.history?.range ? null : [])),
  } as unknown as SilverBullet;
  const state = new State("MCP Server", "scan");
  state.allowlist = state.credentials = state.accessList = { ok: true, problems: [] };
  const log = { info() {}, warn() {}, error() {} } as unknown as Log;
  const config = { spaces: ["s"], reportPage: "MCP Server", scanUser: "scan", scanMode: opts.scanMode ?? "report", scanInterval: 3_600_000, scanIntervalNoHistory: 900_000, checkInterval: 15_000, checkTimeout: opts.checkTimeout ?? 2000 } as unknown as Config;
  const acl = opts.accessList === undefined ? null : compileAccessList(parseAccessList(opts.accessList).entries);
  const scanner = new Scanner({ sb, state, config, log, scanToken: () => "t", seedSpaces: () => ["s"], allowlist: shippedAllowlist, allowedFiles: () => [], accessList: () => acl, subjects: () => [{ user: "alice", groups: [] }], version: "0" });
  const scans: string[] = [];
  const check = () => scanner.checkChanges("s", (sp) => scans.push(sp));
  /** A change of the file; `keep`: the time of change stays as it was (a writer that sets it). */
  const put = (name: string, text: string, at: number, keep = false) => files.set(name, { text, lastModified: keep ? (files.get(name)?.lastModified ?? at) : at });
  return { files, reads, state, s: state.space("s"), scanner, check, put, scans, config, reports: () => reports, report: () => report };
}

test("full scan: a page whose content and context are unchanged is not checked again", async () => {
  const t = space({ "A.md": "# A\n", "B.md": BLOCKING });
  await t.scanner.run();
  assert.equal(t.s.pagesSkipped, 0);
  assert.equal(t.s.findings.length, 1);
  await t.scanner.run();
  assert.equal(t.s.pagesChecked, 2);
  assert.equal(t.s.pagesSkipped, 2, "both read, neither checked again");
  assert.equal(t.s.findings.length, 1, "the finding of the page not checked again stands");
  t.put("A.md", BLOCKING, 1000, true);
  await t.scanner.run();
  assert.equal(t.s.pagesSkipped, 1, "a changed content is checked, whatever the time of change says");
  assert.deepEqual(t.s.findings.map((f) => f.page).sort(), ["A", "B"]);
});

test("check on change: a new or changed page is checked at once, only that page is read, and what it finds blocks rendering", async () => {
  const t = space({ "A.md": "# A\n", "B.md": "# B\n" });
  await t.scanner.run();
  t.reads.length = 0;
  let r = await t.check();
  assert.deepEqual([r.read, r.changed, t.reads.length], [0, 0, 0], "nothing changed: nothing read");
  t.put("A.md", BLOCKING, 5000);
  t.put("C.md", "# C\n", 5000);
  r = await t.check();
  assert.deepEqual(t.reads.sort(), ["A.md", "C.md"]);
  assert.equal(r.changed, 2);
  assert.match(t.state.renderBlock("s") ?? "", /1 finding\(s\) on 1 page\(s\)/);
  assert.match(t.report(), /\| \[\[A\]\] \| 1 \| `denied-name`/, "the report page is written again");
  // Fixed by another route: the finding goes.
  t.put("A.md", "# A again\n", 6000);
  await t.check();
  assert.equal(t.state.renderBlock("s"), null);
  // Deleted: what it held goes.
  t.put("B.md", BLOCKING, 7000);
  await t.check();
  t.files.delete("B.md");
  await t.check();
  assert.deepEqual(t.s.findings, []);
  assert.equal(t.s.pages.has("B.md"), false);
});

test("check on change: a change that keeps time and size is found where the revision history names it, and only there", async () => {
  // Without a history: not found until the full scan.
  assert.equal(Buffer.byteLength(CLEAN), Buffer.byteLength(FAKED));
  const plain = space({ "A.md": CLEAN });
  await plain.scanner.run();
  plain.put("A.md", FAKED, 1000, true);
  await plain.check();
  assert.deepEqual(plain.s.findings, [], "the listing does not tell");
  assert.equal(plain.s.history, "off");
  assert.equal(fullScanInterval(plain.config, plain.s), 900_000, "without a history the full scan runs every 15 minutes");
  await plain.scanner.run();
  assert.equal(plain.s.findings.length, 1, "the full scan finds it");

  // Not committed yet: `uncommitted` names it.
  const history: History = { head: "a".repeat(40), uncommitted: [], range: new Map([["a".repeat(40), []]]) };
  const t = space({ "A.md": CLEAN }, { history });
  await t.scanner.run();
  assert.equal(t.s.history, "on");
  assert.equal(t.s.historyBase, "a".repeat(40));
  assert.equal(fullScanInterval(t.config, t.s), 3_600_000, "with a history the full scan runs hourly");
  t.put("A.md", FAKED, 1000, true);
  history.uncommitted = ["A.md"];
  await t.check();
  assert.equal(t.s.findings.length, 1, "found through the history");

  // Committed since the base: the range names it.
  t.put("A.md", CLEAN, 1000, true);
  await t.check();
  assert.deepEqual(t.s.findings, []);
  history.uncommitted = [];
  history.head = "b".repeat(40);
  history.range!.set("a".repeat(40), ["A.md"]);
  t.put("A.md", FAKED, 1000, true);
  await t.check();
  assert.equal(t.s.findings.length, 1, "found through the commits since the base");
  assert.equal(t.s.historyBase, "b".repeat(40), "the next check compares from the newest commit");

  // The base is gone (the history was rewritten): a full scan is asked for.
  history.head = "c".repeat(40);
  history.range!.delete("b".repeat(40));
  t.scans.length = 0;
  await t.check();
  assert.deepEqual(t.scans, ["s"]);
  assert.equal(t.s.historyBase, null);
});

test("check on change: of many paths the history goes on naming before a commit, a check reads the new ones and a few of the others", async () => {
  const names = Array.from({ length: 100 }, (_, i) => `P${i}.md`);
  const history: History = { head: "a".repeat(40), uncommitted: [], range: new Map([["a".repeat(40), []]]) };
  const t = space(Object.fromEntries(names.map((n) => [n, CLEAN])), { history });
  await t.scanner.run();
  history.uncommitted = [...names];
  t.reads.length = 0;
  await t.check();
  assert.equal(t.reads.length, 100, "named anew: all read");
  t.reads.length = 0;
  await t.check();
  assert.equal(t.reads.length, SUSPECTS_AGAIN, "named again: the ones read longest ago, a few");
  t.put("P99.md", FAKED, 1000, true);
  for (let i = 0; i < Math.ceil(100 / SUSPECTS_AGAIN) + 1 && !t.s.findings.length; i++) await t.check();
  assert.equal(t.s.findings.length, 1, "every path the history names is read again within a few checks");
  // Committed: the history no longer names them; nothing is read.
  history.uncommitted = [];
  history.head = "b".repeat(40);
  history.range!.set("a".repeat(40), []);
  t.reads.length = 0;
  await t.check();
  assert.equal(t.reads.length, 0);
  assert.equal(t.s.suspects.size, 0);
});

test("check on change: a page read right after its time of change is read again by the next check", async () => {
  const t = space({ "A.md": "# A\n" });
  await t.scanner.run();
  const now = Date.now();
  t.put("A.md", CLEAN, now);
  await t.check();
  assert.equal(t.s.pages.get("A.md")?.racy, true);
  t.put("A.md", FAKED, now, true);
  await t.check();
  assert.equal(t.s.findings.length, 1, "the second write in the same instant is found");
});

test("check on change: a change in Library/ asks for a full scan; names with `${` on pages people wrote are reported, and do not block", async () => {
  const t = space({ "A.md": "# A\n", "Library/Mine.md": "# Mine\n" });
  await t.scanner.run();
  t.put("Library/Mine.md", "# Mine, changed\n", 9000);
  await t.check();
  assert.deepEqual(t.scans, ["s"]);
  assert.equal(t.s.libraryRoots, null, "the roots are not known until that scan");
  assert.match(t.state.renderBlock("s") ?? "", /CONFIG, Library\/ or a plug changed outside the server/, "rendering is refused until that scan has ended");
  await t.check();
  assert.notEqual(t.state.renderBlock("s"), null, "a check does not end it");
  await t.scanner.run();
  assert.equal(t.state.renderBlock("s"), null, "the full scan ends it");
  assert.notEqual(t.s.libraryRoots, null);

  t.put("Notes/Named ${1+1}.md", "# Named\n", 9000);
  t.put("A.md", "# A\n\n[[Other ${1+2}]] and [x](Else%20${1+3}) and `[[In code ${1}]]`\n", 9000);
  await t.check();
  assert.deepEqual(t.s.names.map((n) => [n.page, n.line, n.name]), [
    ["A", 3, "Other ${1+2}"],
    ["A", 3, "Else%20${1+3}"],
    ["Notes/Named ${1+1}", 0, "Notes/Named ${1+1}"],
  ]);
  assert.equal(t.state.renderBlock("s"), null);
  assert.match(t.report(), /## Names with an expression opener \(3\)/);
  assert.ok(!t.report().includes("${"), "the report holds no `${`");
});

test("check on change: what a check finds while a full scan runs stays when the scan ends", async () => {
  const t = space({ "A.md": "# A\n", "B.md": "# B\n" });
  await t.scanner.run();
  // The scan reads A, then the check finds a change in A before the scan ends.
  let done = false;
  const origRead = (t.scanner as unknown as { d: { sb: { read: (...a: unknown[]) => unknown } } }).d.sb.read;
  (t.scanner as unknown as { d: { sb: { read: (...a: unknown[]) => unknown } } }).d.sb.read = async (...a: unknown[]) => {
    const out = await (origRead as (...x: unknown[]) => Promise<unknown>)(...a);
    if (a[2] === "B.md" && !done && t.state.scanning) {
      done = true;
      t.put("A.md", BLOCKING, 9000);
      await t.check();
    }
    return out;
  };
  await t.scanner.run();
  assert.deepEqual(t.s.findings.map((f) => f.page), ["A"]);
});

test("check on change: a check that ran before the scan read a page does not replace what the scan read; later checks keep the scan's finding", async () => {
  const t = space({ "A.md": "# A\n", "B.md": "# B\n" });
  await t.scanner.run();
  // While the scan reads A: B is changed (clean) and checked, then changed again by another route, and the scan reads it after that.
  let done = false;
  const d = (t.scanner as unknown as { d: { sb: { read: (...a: unknown[]) => unknown } } }).d;
  const origRead = d.sb.read;
  d.sb.read = async (...a: unknown[]) => {
    if (a[2] === "A.md" && !done && t.state.scanning) {
      done = true;
      t.put("B.md", "# B changed, clean\n", 5000);
      await t.check();
      t.put("B.md", BLOCKING, 9000);
    }
    return await (origRead as (...x: unknown[]) => Promise<unknown>)(...a);
  };
  await t.scanner.run();
  assert.deepEqual(t.s.findings.map((f) => f.page), ["B"], "the scan's read is newer than the check");
  assert.notEqual(t.state.renderBlock("s"), null);
  await t.check();
  await t.check();
  assert.deepEqual(t.s.findings.map((f) => f.page), ["B"], "the checks after it keep the finding");
  assert.notEqual(t.state.renderBlock("s"), null);
});

test("check on change: a check that ran before the scan read a page does not block what the scan then read clean", async () => {
  const t = space({ "A.md": "# A\n", "B.md": "# B\n" });
  await t.scanner.run();
  let done = false;
  const d = (t.scanner as unknown as { d: { sb: { read: (...a: unknown[]) => unknown } } }).d;
  const origRead = d.sb.read;
  d.sb.read = async (...a: unknown[]) => {
    if (a[2] === "A.md" && !done && t.state.scanning) {
      done = true;
      t.put("B.md", BLOCKING, 5000);
      await t.check();
      t.put("B.md", "# B fixed\n", 9000);
    }
    return await (origRead as (...x: unknown[]) => Promise<unknown>)(...a);
  };
  await t.scanner.run();
  assert.deepEqual(t.s.findings, []);
  assert.equal(t.state.renderBlock("s"), null);
});

test("check on change: a record that stands is applied again when the space holds another verdict for its page", async () => {
  const t = space({ "A.md": BLOCKING });
  await t.scanner.run();
  assert.deepEqual(t.s.findings.map((f) => f.page), ["A"]);
  // The space lost the finding while the record kept it (an older verdict applied over it).
  t.s.findings = [];
  t.s.pages.set("A.md", { ...t.s.pages.get("A.md")!, racy: true });
  await t.check();
  assert.deepEqual(t.s.findings.map((f) => f.page), ["A"]);
});

test("check on change: a change in Library/ found while a full scan runs is ended only by a scan that starts after it; a render waits for that scan", async () => {
  const t = space({ "A.md": "# A\n", "B.md": "# B\n", "Library/Mine.md": "# Mine\n" });
  await t.scanner.run();
  let done = false;
  const d = (t.scanner as unknown as { d: { sb: { read: (...a: unknown[]) => Promise<unknown> } } }).d;
  const origRead = d.sb.read;
  d.sb.read = async (...a: unknown[]) => {
    const out = await origRead(...a);
    if (a[2] === "B.md" && !done && t.state.scanning) {
      done = true;
      t.put("Library/Mine.md", "# Mine, changed\n", 9000);
      await t.check();
    }
    return out;
  };
  await t.scanner.run();
  assert.equal(done, true);
  assert.notEqual(t.state.renderBlock("s"), null, "the scan that ran read the libraries before the change");
  const changes = new Changes({ scanner: t.scanner, state: t.state, config: t.config, log: { info() {}, warn() {}, error() {} } as unknown as Log });
  changes.fullScan(["s"]);
  await changes.settled("s", 2000);
  assert.equal(t.state.renderBlock("s"), null, "the scan asked for after it ends it");
});

test("Changes: a caller gets a check that starts after its call; callers meanwhile share one", async () => {
  const t = space({ "A.md": "# A\n" });
  await t.scanner.run();
  const changes = new Changes({ scanner: t.scanner, state: t.state, config: t.config, log: { info() {}, warn() {}, error() {} } as unknown as Log });
  let runs = 0;
  const orig = t.scanner.checkChanges.bind(t.scanner);
  t.scanner.checkChanges = async (sp, req) => {
    runs++;
    await new Promise((r) => setTimeout(r, 20));
    return orig(sp, req);
  };
  const first = changes.current("s");
  await new Promise((r) => setTimeout(r, 5));
  // A change after the first check started: the callers from now on wait for the next one.
  t.put("A.md", BLOCKING, 9000);
  const second = changes.current("s");
  const third = changes.current("s");
  assert.equal(second, third);
  await Promise.all([first, second, third]);
  assert.equal(runs, 2);
  assert.equal(t.s.findings.length, 1, "the change is seen by the check the later callers waited for");
});

test("a ![[name]] that a file added later may stand for: the unchanged page is checked again, by the check on change and by the full scan", async () => {
  const accessList = "alice s / rx\nalice s Private/ -\n";
  for (const by of ["check", "scan"] as const) {
    const t = space({ "Notes/Page.md": "![[foo]]\n" }, { accessList });
    await t.scanner.run();
    assert.equal(t.s.findings.length, 0, by);
    t.put("Private/foo.md", "secret\n", 5000);
    if (by === "check") await t.check();
    else await t.scanner.run();
    assert.deepEqual(
      t.s.findings.map((f) => [f.page, f.detail]),
      [["Notes/Page", "![[foo]]: alice may render this page (x) and may not read Private/foo"]],
      by,
    );
    assert.ok(t.s.pages.get("Notes/Page.md")!.targets.includes("Private/foo.md"), `${by}: the new target is known`);
    // Nothing changed since: the record stands.
    t.reads.length = 0;
    await t.check();
    assert.ok(!t.reads.includes("Notes/Page.md"), by);
  }
});

test("full scan: a page whose check timed out is checked again by the next scan", async () => {
  const t = space({ "Slow.md": "![a](".repeat(60_000), "Fine.md": "Fine.\n" }, { checkTimeout: 1000 });
  await t.scanner.run();
  assert.deepEqual(t.s.findings.map((f) => [f.page, f.rule]), [["Slow", "timeout"]]);
  await t.scanner.run();
  assert.equal(t.s.pagesSkipped, 1, "only the page that passed is not checked again");
});

test("check on change: a revision history that fails fails the check (a render is refused); a full scan follows once it answers", async () => {
  let failing: Error | null = null;
  const history: History = { head: "a".repeat(40), uncommitted: [], range: new Map([["a".repeat(40), []]]) };
  const t = space({ "A.md": "# A\n" }, { history, historyError: () => failing });
  await t.scanner.run();
  assert.equal(t.s.history, "on");
  failing = new SbError(503, "s", ".revisions", "unavailable");
  t.put("A.md", BLOCKING, 5000);
  await assert.rejects(() => t.check(), /503/);
  assert.equal(t.s.history, "unknown");
  assert.deepEqual(t.scans, [], "no full scan while the history fails");
  failing = null;
  await t.check();
  assert.equal(t.s.history, "on");
  assert.deepEqual(t.scans, ["s"], "the history answers again, with no commit to compare from: a full scan");
});

test("Changes: a full scan that fails, or is still running, is tried again at the scan interval, not on every tick", async () => {
  const t = space({ "A.md": "# A\n" });
  await t.scanner.run();
  const changes = new Changes({ scanner: t.scanner, state: t.state, config: t.config, log: { info() {}, warn() {}, error() {} } as unknown as Log });
  let runs = 0;
  t.scanner.run = () => {
    runs++;
    return Promise.reject(new Error("unreachable"));
  };
  const last = t.s.lastScan!.getTime();
  const settle = () => new Promise((r) => setTimeout(r, 10));
  await changes.tick(last + 899_000);
  await settle();
  assert.equal(runs, 0, "not due yet");
  await changes.tick(last + 900_000);
  await settle();
  assert.equal(runs, 1, "due");
  for (const at of [915_000, 930_000, 1_000_000]) await changes.tick(last + at);
  await settle();
  assert.equal(runs, 1, "the failed scan is not tried on every tick");
  await changes.tick(last + 1_800_000);
  await settle();
  assert.equal(runs, 2, "tried again an interval after the last try");
});

test("check on change: the order of the listing is no change of what a ![[name]] may stand for", async () => {
  const t = space({ "Notes/Page.md": "![[foo]]\n", "A/foo.md": "a\n", "B/foo.md": "b\n" });
  await t.scanner.run();
  // The same files, listed in another order.
  const a = t.files.get("A/foo.md")!;
  t.files.delete("A/foo.md");
  t.files.set("A/foo.md", a);
  t.reads.length = 0;
  await t.check();
  assert.ok(!t.reads.includes("Notes/Page.md"));
});
