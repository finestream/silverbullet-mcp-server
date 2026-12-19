// A proposal that raises `version` on a decision record makes a new version:
// the library asks ITAM.versionPlan and writes with ITAM.newVersion.
//
// These tests drive the library's contract with ITAM (nil, a plan, { refuse })
// through a stand-in `ITAM` that follows the issue's rules, set in dora's
// client, so they hold for every ITAM release. The release with the step is
// checked by the test environment (test-env/), whose LIBRARIES_REF pins it.

import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { clean, click, configure, freshRuntime, lua, luaString, open, readPage, removePage, revisionOf, shown, writePage, writeProposal, indexed } from "./lib.ts";

test.before(async () => {
  await freshRuntime();
});

/** The stand-in: `version` is read from the frontmatter; archives live in Q/Archive/. */
const STAND_IN = `
local function versionOf(text)
  if not text then return nil end
  return tonumber(string.match(text, "\\nversion: (%d+)") or string.match(text, "^version: (%d+)"))
end
ITAM = {
  versionPlan = function(target, old, new)
    if string.startsWith(target, "Q/Archive/") then return { refuse = "an archived version is not changed" } end
    local before, after = versionOf(old), versionOf(new)
    if not before then return nil end
    if after == nil then return { refuse = "version is removed" } end
    if after == before or after < before then return nil end
    if after > before + 1 then return { refuse = "version rises by more than one" } end
    local archive = "Q/Archive/" .. target .. " v" .. before
    if space.fileExists(archive .. ".md") and space.readPage(archive) ~= old then
      return { refuse = "the archive page " .. archive .. " exists with another text" }
    end
    return { archive = archive, version = before, text = new .. "<!-- date today, supersedes -->\\n" }
  end,
  newVersion = function(target, args)
    local old = space.readPage(target)
    local plan = ITAM.versionPlan(target, old, args.text)
    if not plan or plan.refuse then return { refuse = plan and plan.refuse or "no plan" } end
    space.writePage(plan.archive, old .. "<!-- status superseded -->\\n")
    space.writePage(target, plan.text)
    return true
  end
}
return true`;

const fm = (version: number | null, body = "Text.\n") => `---\ntags: dr\n${version === null ? "" : `version: ${version}\n`}---\n${body}`;
const DR = "T/Decision";
const ARCHIVE = (n: number) => `Q/Archive/${DR} v${n}`;

async function propose(name: string, from: string, to: string, group?: string) {
  await writeProposal(name, {
    action: "edit", target: DR, revision: await revisionOf(from), group, reason: "Raise.",
    edits: [{ oldText: from, newText: to, expectedMatches: 1 }],
  });
}
const apply = (name: string, extra = "") => lua<[boolean, unknown]>(`return {proposals.apply(${luaString(name)}, {unbound = true${extra}})}`);
const isOpen = (name: string) => lua<boolean>(`return proposals.read(${luaString(name)}).outcome == "open"`);

beforeEach(async () => {
  await clean();
  await configure({ afterLast: "T/Done" });
  await lua(STAND_IN);
});

test("version: a raise by one archives the old text and writes the new one; the proposal closes", async () => {
  const from = fm(2), to = fm(3, "Changed.\n");
  await writePage(DR, from);
  await propose("P/raise", from, to);
  const [ok] = await apply("P/raise", ", versioning = true");
  assert.equal(ok, true);
  assert.match((await readPage(ARCHIVE(2))) ?? "", /status superseded/);
  assert.ok((await readPage(ARCHIVE(2)))!.startsWith(from));
  assert.ok((await readPage(DR))!.startsWith(to));
  assert.equal(await lua(`return proposals.closed["P/raise"] ~= nil`), true);
});

test("version: no raise writes the proposal's text as it is, without a copy", async () => {
  const from = fm(2), to = fm(2, "Changed.\n");
  await writePage(DR, from);
  await propose("P/same", from, to);
  assert.equal((await apply("P/same", ", versioning = true"))[0], true);
  assert.equal(await readPage(DR), to);
  assert.equal(await readPage(ARCHIVE(2)), null);
});

test("version: a raise by two is refused with the reason; page, archive and proposal are untouched", async () => {
  const from = fm(2), to = fm(4);
  await writePage(DR, from);
  await propose("P/two", from, to);
  const [ok, why] = await apply("P/two", ", versioning = true");
  assert.equal(ok, false);
  assert.match(String(why), /more than one/);
  assert.equal(await readPage(DR), from);
  assert.equal(await readPage(ARCHIVE(2)), null);
  assert.equal(await isOpen("P/two"), true);
});

test("version: the working copy decides, one case per row", async () => {
  const cases: [string, string, string, string, string][] = [
    // [name, page, proposal's text, working copy, expected]
    ["kept", fm(3), fm(4, "A.\n"), fm(4, "A.\n"), "archived"],
    ["lowered", fm(3), fm(4, "A.\n"), fm(3, "A.\n"), "plain"],
    ["removed", fm(3), fm(3, "A.\n"), fm(null, "A.\n"), "refused"],
    ["raised", fm(3), fm(3, "A.\n"), fm(4, "A.\n"), "archived"],
  ];
  for (const [label, page, proposed, copy, expected] of cases) {
    await clean();
    await removePage(ARCHIVE(3));
    await configure({ afterLast: "T/Done" });
    await lua(STAND_IN);
    const name =`P/copy ${label}`;
    await writePage(DR, page);
    await propose(name, page, proposed);
    await lua(`return proposals.makeCopy(${luaString(name)}, false) ~= nil`);
    await writePage(`Working copies/${name}`, copy);
    const [ok] = await lua<[boolean, unknown]>(`return {proposals.accept(${luaString(name)}, nil, true)}`);
    if (expected === "refused") {
      assert.equal(ok, false, label);
      assert.equal(await readPage(DR), page, label);
      assert.equal(await isOpen(name), true, label);
    } else {
      assert.equal(ok, true, label);
      assert.equal((await readPage(ARCHIVE(3))) !== null, expected === "archived", label);
      assert.ok((await readPage(DR))!.startsWith(copy), label);
    }
  }
});

test("version: the review names the archive page and the version, shows date and supersedes, and refuses when the archive name is taken", async () => {
  const from = fm(2), to = fm(3, "Changed.\n");
  await writePage(DR, from);
  await propose("P/review", from, to);
  await open("review:P/review", ".proposals-header");
  const text = await shown(".proposals-review");
  assert.match(text, new RegExp(`archives version 2 as ${ARCHIVE(2)} \\(status superseded\\) and sets date and supersedes`));
  assert.match(text, /date today, supersedes/);

  await writePage(ARCHIVE(2), "something else\n");
  await open("review:P/review", ".proposals-header");
  await lua(`proposals.refresh()`);
  assert.match(await shown(".proposals-notice"), /exists with another text/);
  await click(".proposals-header", "Apply");
  assert.equal(await readPage(DR), from);
  assert.equal(await isOpen("P/review"), true);
});

test("version: Apply all applies the plain proposal and lists the versioning one as left out", async () => {
  const from = fm(2), to = fm(3);
  await writePage(DR, from);
  await writePage("T/Plain", "one\n");
  await propose("P/a versioning", from, to);
  await writeProposal("P/b plain", { action: "edit", target: "T/Plain", revision: await revisionOf("one\n"), reason: "x", edits: [{ oldText: "one", newText: "two", expectedMatches: 1 }] });
  await indexed(["P/a versioning", "P/b plain"]);
  const [applied, failed] = await lua<[number, Record<string, string>]>(
    `local expects = {}
for _, n in ipairs({"P/a versioning", "P/b plain"}) do expects[n] = proposals.binding(proposals.read(n)) end
return {proposals.applyMany({"P/a versioning", "P/b plain"}, expects)}`,
  );
  assert.equal(applied, 1);
  assert.match(Object.values(failed).join(";"), /P\/a versioning .*new version/);
  assert.equal(await readPage("T/Plain"), "two\n");
  assert.equal(await readPage(DR), from);
  assert.equal(await isOpen("P/a versioning"), true);
});

test("version: a page changed between the review and Apply is refused, and no copy is written", async () => {
  const from = fm(2), to = fm(3);
  await writePage(DR, from);
  await propose("P/late", from, to);
  const [ok, why] = await lua<[boolean, string]>(`local proposal = proposals.read("P/late")
local expect = proposals.binding(proposal, proposals.evaluate(proposal))
space.writePage(${luaString(DR)}, ${luaString(from + "late\n")})
return {proposals.apply("P/late", {versioning = true, expect = expect})}`);
  assert.equal(ok, false);
  assert.match(why, /changed since it was shown/);
  assert.equal(await readPage(ARCHIVE(2)), null);
});

test("version: a step that fails at apply time returns false, leaves the page and keeps the proposal open", async () => {
  const from = fm(2), to = fm(3);
  await writePage(DR, from);
  await propose("P/fails", from, to);
  // the archive name is taken after the plan was drawn
  await lua(`local plan = proposals.versionPlan(${luaString(DR)}, ${luaString(from)}, ${luaString(to)})
local real = ITAM.versionPlan
local calls = 0
ITAM.versionPlan = function(...) calls = calls + 1 if calls > 2 then return { archive = plan.archive, version = 2, text = "x" } end return real(...) end
return true`);
  await writePage(ARCHIVE(2), "taken\n");
  const [ok] = await apply("P/fails", ", versioning = true");
  assert.equal(ok, false);
  assert.equal(await readPage(DR), from);
  assert.equal(await isOpen("P/fails"), true);
});

test("version: a proposal on an archived version is refused and nothing is written", async () => {
  const archived = `---\ntags: dr\nstatus: superseded\nversion: 1\n---\nOld.\n`;
  await writePage(ARCHIVE(1), archived);
  await writeProposal("P/archived", {
    action: "edit", target: ARCHIVE(1), revision: await revisionOf(archived), reason: "x",
    edits: [{ oldText: "version: 1", newText: "version: 2", expectedMatches: 1 }],
  });
  const [ok, why] = await apply("P/archived", ", versioning = true");
  assert.equal(ok, false);
  assert.match(String(why), /archived/);
  assert.equal(await readPage(ARCHIVE(1)), archived);
});

test("version: without ITAM a proposal that raises version is applied as before", async () => {
  const from = fm(2), to = fm(3, "Changed.\n");
  await writePage(DR, from);
  await propose("P/plain", from, to);
  await lua(`ITAM = nil return true`);
  assert.equal((await apply("P/plain"))[0], true);
  assert.equal(await readPage(DR), to);
  assert.equal(await readPage(ARCHIVE(2)), null);
});
