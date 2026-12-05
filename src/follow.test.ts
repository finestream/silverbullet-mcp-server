import test from "node:test";
import assert from "node:assert/strict";
import { Follower, followTransclusions, RefusedVariable, Unfollowable, VerdictCache, type FollowDeps } from "./follow.ts";
import { analyseShown } from "./filter/shown.ts";
import { CheckTimeout } from "./filter/check.ts";
import { shippedAllowlist } from "./filter/allowlist.ts";
import type { VariableContext } from "./filter/variables.ts";

const allow = shippedAllowlist();
const V3: VariableContext = { major: 3, libraryRoots: [] };
const REFUSED = '${space.writePage("Other", "text")}';

/** A space of pages for the follow, checked by the filter and the rule as the server checks them; `reads` counts what was read. */
function space(files: Record<string, string>, opts: Partial<FollowDeps> = {}) {
  const reads: string[] = [];
  const deps: FollowDeps = {
    read: async (file) => {
      reads.push(file);
      return file in files ? { text: files[file], etag: `"${file}:${files[file].length}"` } : null;
    },
    list: async () => Object.keys(files),
    check: async (source, page) => {
      const a = analyseShown(source, page, allow, 2000, V3);
      return { refused: a.findings.length > 0, variable: a.findings.some((f) => f.variable), transclusions: a.analysis.transclusions };
    },
    textOnly: new Set(),
    variables: new Set(),
    libraryOnly: true,
    ...opts,
  };
  return { deps, reads };
}

const transclusionsOf = (source: string, page: string) => analyseShown(source, page, allow, 2000).analysis.transclusions;

async function follow(page: string, files: Record<string, string>, opts: Partial<FollowDeps> = {}, limit?: number) {
  const { deps, reads } = space(files, opts);
  const r = await followTransclusions(page, transclusionsOf(files[`${page}.md`], page), deps, { limit });
  return { ...r, reads, targets: r.text.map((t) => [t.transclusion.raw, t.target]) };
}

test("follow: a chain of pages that ends in a refused expression is left out at its start, however long", async () => {
  const files = {
    "B.md": `# B\n\n${REFUSED}\n`,
    "C.md": "# C\n\n![[B]]\n",
    "D.md": "# D\n\n![[C]]\n\nAnd ![[Plain]].\n",
    "E.md": "# E\n\n![[D]]\n",
    "Plain.md": "Plain text.\n",
  };
  assert.deepEqual((await follow("D", files)).targets, [["C", "C.md"]]);
  assert.deepEqual((await follow("E", files)).targets, [["D", "D.md"]]);
  assert.deepEqual((await follow("C", files)).targets, [["B", "B.md"]]);
  const plain = await follow("Plain", { ...files, "Plain.md": "![[C]] is not here.\n" });
  assert.deepEqual(plain.targets, [["C", "C.md"]]);
});

test("follow: any refusal on a page reached counts, whatever its scope, also on a page written since the last scan", async () => {
  const files = { "B.md": `* An item ${REFUSED}\n`, "C.md": "![[B]]\n" };
  assert.deepEqual((await follow("C", files)).targets, [["B", "B.md"]]);
});

test("follow: what the server already knows to lead to text is not read again", async () => {
  const files = { "C.md": "Plain.\n", "D.md": "![[C]]\n" };
  const r = await follow("D", files, { textOnly: new Set(["C"]) });
  assert.deepEqual(r.targets, [["C", "C.md"]]);
  assert.deepEqual(r.reads, []);
});

test("follow: clean chains, missing pages and cycles show nothing as text and end", async () => {
  const files = {
    "A.md": "![[B]] and ![[Missing]] and ![image](Pic.png)\n",
    "B.md": "![[C]]\n",
    "C.md": "![[B]] and ![[A]]\n",
  };
  const r = await follow("A", files);
  assert.deepEqual(r.targets, []);
  assert.deepEqual(r.unscanned, []);
  assert.deepEqual([...new Set(r.reads)].sort(), ["A.md", "B.md", "C.md", "Missing.md"]);
  assert.equal(r.reads.length, new Set(r.reads).size, "each page is read once");
});

test("follow: a cycle back to the rendered page, whose stored text holds the refused expression, is left out", async () => {
  const files = { "A.md": `${REFUSED}\n\n![[B]]\n`, "B.md": "![[A]]\n" };
  assert.deepEqual((await follow("A", files)).targets, [["B", "B.md"]]);
});

test("follow: a target SilverBullet looks up is followed to every page it may stand for", async () => {
  const files = { "Folder/Deep.md": `${REFUSED}\n`, "C.md": "![[deep]]\n" };
  assert.deepEqual((await follow("C", files)).targets, [["deep", "Folder/Deep.md"]]);
});

test("follow: a page in a code place is not judged; it is named as unscanned and not followed", async () => {
  const files = { "Library/Tpl.md": "![[B]]\n", "B.md": `${REFUSED}\n`, "C.md": "![[Library/Tpl]]\n" };
  const r = await follow("C", files);
  assert.deepEqual(r.targets, []);
  assert.deepEqual(r.unscanned, ["Library/Tpl"]);
  assert.ok(!r.reads.includes("Library/Tpl.md"));
  // On SilverBullet 2 CONFIG is a code place too; on 3 it is a page like any other.
  const config = { "CONFIG.md": `${REFUSED}\n`, "C.md": "![[CONFIG]]\n" };
  assert.deepEqual((await follow("C", config, { libraryOnly: false })).unscanned, ["CONFIG"]);
  assert.deepEqual((await follow("C", config, { libraryOnly: true })).targets, [["CONFIG", "CONFIG.md"]]);
});

test("follow: more pages than the limit, or a page the check cannot decide, cannot be followed", async () => {
  const files: Record<string, string> = { "P0.md": "![[P1]]\n" };
  for (let i = 1; i < 10; i++) files[`P${i}.md`] = `![[P${i + 1}]]\n`;
  await assert.rejects(follow("P0", files, {}, 5), Unfollowable);
  assert.deepEqual((await follow("P0", files, {}, 20)).targets, []);
  const timeout = { check: async () => Promise.reject(new CheckTimeout(1)) };
  await assert.rejects(follow("P0", files, timeout), CheckTimeout);
});

test("follow: a page on the way with a page variable the filter refuses refuses the render; an allowed one is followed", async () => {
  const refused = { "A.md": "![[B]]\n", "B.md": "![[C]]\n", "C.md": "${local string = 1}\n" };
  await assert.rejects(follow("A", refused), RefusedVariable);
  // Known from the scan: refused without reading it.
  const known = await follow("A", { "A.md": "![[B]]\n", "B.md": "Text\n" }, { variables: new Set(["B"]) }).then(() => null, (e: Error) => e);
  assert.ok(known instanceof RefusedVariable);
  const allowed = { "A.md": "![[B]]\n", "B.md": "${local total = 42}\n\nTotal: ${total}\n" };
  assert.deepEqual((await follow("A", allowed)).targets, []);
});

test("follow: all checks of one follower share one time budget; past it the chain is not followed", async () => {
  const files: Record<string, string> = { "P0.md": "![[P1]]\n" };
  for (let i = 1; i < 6; i++) files[`P${i}.md`] = `![[P${i + 1}]]\n`;
  const limits: number[] = [];
  const { deps } = space(files, {
    check: async (source, page, ms) => {
      limits.push(ms);
      await new Promise((r) => setTimeout(r, 30));
      const a = analyseShown(source, page, allow, 2000, V3);
      return { refused: false, variable: false, transclusions: a.analysis.transclusions };
    },
  });
  const follower = new Follower(deps, { budgetMs: 70 });
  await assert.rejects(follower.follow("P0", transclusionsOf(files["P0.md"], "P0")), (e: Error) => e instanceof Unfollowable && /together/.test(e.message));
  assert.ok(limits.length >= 2 && limits.length <= 4, `checks made: ${limits.length}`);
  assert.ok(limits.every((ms, i) => ms <= 70 && (i === 0 || ms < limits[i - 1])), `each check gets what is left: ${limits}`);
});

test("follow: what a follower reached is told by kind, with the revisions read; a second follow of the same follower reads nothing again", async () => {
  const files = { "A.md": "![[B]] ![[C]] ![[Gone]]\n", "B.md": "Plain\n", "C.md": `${REFUSED}\n` };
  const { deps, reads } = space(files);
  const follower = new Follower(deps);
  await follower.follow("A", transclusionsOf(files["A.md"], "A"));
  const v = await follower.visited();
  assert.deepEqual(v.checked, [{ file: "B.md", etag: '"B.md:6"', variables: false }]);
  assert.deepEqual(v.refused, ["C.md"]);
  assert.deepEqual(v.missing, ["Gone.md"]);
  const before = reads.length;
  await follower.follow("A", transclusionsOf("![[B]] ![[C]]\n", "A"));
  assert.equal(reads.length, before);
});

test("follow: the verdict cache answers only for the same space, file, revision, allowlist and variable context", () => {
  const cache = new VerdictCache(2);
  const v = { refused: false, variable: false, transclusions: [] };
  cache.set("s", "A.md", '"1"', allow, V3, v);
  assert.equal(cache.get("s", "A.md", '"1"', allow, V3), v);
  assert.equal(cache.get("s", "A.md", '"2"', allow, V3), undefined);
  assert.equal(cache.get("t", "A.md", '"1"', allow, V3), undefined);
  assert.equal(cache.get("s", "A.md", '"1"', allow, { major: 3, libraryRoots: ["x"] }), undefined);
  assert.equal(cache.get("s", "A.md", '"1"', shippedAllowlist(), V3), undefined, "another allowlist object");
  assert.equal(cache.get("s", "A.md", null, allow, V3), undefined);
  cache.set("s", "W.md", 'W/"1"', allow, V3, v);
  assert.equal(cache.get("s", "W.md", 'W/"1"', allow, V3), undefined, "a weak revision is not cached");
  cache.set("s", "B.md", '"1"', allow, V3, v);
  cache.set("s", "C.md", '"1"', allow, V3, v);
  assert.equal(cache.get("s", "A.md", '"1"', allow, V3), undefined, "bounded");
});
