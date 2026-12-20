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
  await lua(`pcall(space.deletePage, ${luaString(DRAFT)}) return true`);
  // a page written just before may not be indexed yet, so clean() can miss it
  await lua(`pcall(space.deletePage, ${luaString(ARCHIVE(1))}) pcall(space.deletePage, ${luaString(ARCHIVE(2))}) pcall(space.deletePage, ${luaString(ARCHIVE(3))}) return true`);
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
  assert.match(Object.values(failed).join(";"), /P\/a versioning .*makes a new version of the page: review it on its own/);
  assert.doesNotMatch(Object.values(failed).join(";"), /starts a draft/);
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

test("version: newVersion answering nil and a reason at apply time refuses with it, nothing is written, the proposal stays open", async () => {
  const from = fm(2), to = fm(3);
  await writePage(DR, from);
  await propose("P/nil", from, to);
  await open("review:P/nil", ".proposals-header");
  assert.match(await shown(".proposals-review"), /archives version 2/);
  await lua(`ITAM.newVersion = function() return nil, "the archive page ${ARCHIVE(2)} exists with another text" end return true`);
  const [ok, why] = await apply("P/nil", ", versioning = true");
  assert.equal(ok, false);
  assert.match(String(why), /exists with another text/);
  assert.equal(await readPage(DR), from);
  assert.equal(await readPage(ARCHIVE(2)), null);
  assert.equal(await isOpen("P/nil"), true);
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

// ---- ITAM's decision workflow: a plan with a `transition` (a draft of the next version) ----

const DRAFT = "Drafts/T/Decision";
/** A stand-in with the workflow: the sealed page stays, newVersion makes the draft and returns its name. */
const WORKFLOW = (mode: "plan" | "nodraft" | "draft" | "refuse" | "fails") => `
local mode = ${luaString(mode)}
ITAM = {
  versionPlan = function(target, old, new)
    if mode == "draft" then return nil end
    if mode == "refuse" then return { refuse = "a draft is open: ${DRAFT}" } end
    return { transition = "modify", label = "Modify", from = 1, to = 2, draft = mode ~= "nodraft" and ${luaString(DRAFT)} or nil,
      question = "Start the draft?", text = "---\\ntags: dr\\nversion: 2\\nstatus: draft\\n---\\nPlanned.\\n" }
  end,
  newVersion = function(target, args)
    if mode == "fails" then return nil, "the draft could not be started: boom" end
    space.writePage(${luaString(DRAFT)}, args.text)
    return ${luaString(DRAFT)}
  end
}
return true`;

const sealed = `---\ntags: dr\nstatus: accepted\nversion: 1\n---\nText.\n`;
const changed = `---\ntags: dr\nstatus: accepted\nversion: 1\n---\nChanged.\n`;
async function proposeSealed(name: string, group?: string) {
  await writeProposal(name, {
    action: "edit", target: DR, revision: await revisionOf(sealed), group, reason: "Change.",
    edits: [{ oldText: "Text.", newText: "Changed.", expectedMatches: 1 }],
  });
}

test("workflow: a draft plan calls newVersion with the proposal's text; the target is untouched and the proposal closes", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf");
  await lua(WORKFLOW("plan"));
  const [ok, proposal] = await apply("P/wf", ", versioning = true");
  assert.equal(ok, true);
  assert.equal((proposal as { draft: string }).draft, DRAFT);
  assert.equal(await readPage(DRAFT), changed);
  assert.equal(await readPage(DR), sealed);
  assert.equal(await lua(`return proposals.closed["P/wf"] ~= nil`), true);
});

test("workflow: the review shows label, versions, draft, question and the frontmatter of plan.text", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf review");
  await lua(WORKFLOW("plan"));
  await open("review:P/wf review", ".proposals-header");
  const text = await shown(".proposals-review");
  assert.match(text, new RegExp(`Applying runs Modify: version 1 stays in force and a draft of version 2 \\(${DRAFT}\\) gets the proposed text\\.`));
  assert.ok(text.includes(`Applying runs Modify: version 1 stays in force and a draft of version 2 (${DRAFT}) gets the proposed text.`));
  assert.ok(!text.includes("Start the draft?"), "the plan's question is not in the review");
  assert.match(text, /status: draft/);
  await lua(WORKFLOW("nodraft"));
  await open("review:P/wf review", ".proposals-header");
  await lua(`proposals.refresh()`);
  assert.match(await shown(".proposals-review"), /\(a new draft\)/);
});

test("workflow: a refusal is shown, Apply refuses, the target and the proposal stay", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf refused");
  await lua(WORKFLOW("refuse"));
  await open("review:P/wf refused", ".proposals-header");
  assert.match(await shown(".proposals-notice"), /a draft is open/);
  await click(".proposals-header", "Apply");
  const [ok, why] = await apply("P/wf refused", ", versioning = true");
  assert.equal(ok, false);
  assert.match(String(why), /a draft is open/);
  assert.equal(await readPage(DR), sealed);
  assert.equal(await readPage(DRAFT), null);
  assert.equal(await isOpen("P/wf refused"), true);
});

test("workflow: a target that is a draft (nil) is written in place", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf inplace");
  await lua(WORKFLOW("draft"));
  assert.equal((await apply("P/wf inplace", ", versioning = true"))[0], true);
  assert.equal(await readPage(DR), changed);
  assert.equal(await readPage(DRAFT), null);
});

test("workflow: newVersion failing at apply time refuses with its reason, nothing is written, the proposal stays open", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf fails");
  await lua(WORKFLOW("fails"));
  const [ok, why] = await apply("P/wf fails", ", versioning = true");
  assert.equal(ok, false);
  assert.match(String(why), /boom/);
  assert.equal(await readPage(DR), sealed);
  assert.equal(await isOpen("P/wf fails"), true);
});

test("workflow: Apply all and Apply group apply the plain proposal and list the draft and the refused ones with reasons", async () => {
  await writePage(DR, sealed);
  await writePage("T/Plain", "one\n");
  await proposeSealed("P/a draft", "g");
  await writeProposal("P/b plain", { action: "edit", target: "T/Plain", revision: await revisionOf("one\n"), group: "g", reason: "x", edits: [{ oldText: "one", newText: "two", expectedMatches: 1 }] });
  await writePage("T/Other", sealed);
  await writeProposal("P/c refused", { action: "edit", target: "T/Other", revision: await revisionOf(sealed), group: "g", reason: "x", edits: [{ oldText: "Text.", newText: "Other.", expectedMatches: 1 }] });
  await lua(`${WORKFLOW("plan").replace(/\nreturn true$/, "")}
local plan = ITAM.versionPlan
ITAM.versionPlan = function(target, old, new)
  if target == "T/Other" then return { refuse = "may not modify" } end
  if target == "T/Plain" then return nil end
  return plan(target, old, new)
end
return true`);
  await indexed(["P/a draft", "P/b plain", "P/c refused"]);
  const [applied, failed] = await lua<[number, Record<string, string>]>(
    `local expects = {}
for _, n in ipairs({"P/a draft", "P/b plain", "P/c refused"}) do expects[n] = proposals.binding(proposals.read(n)) end
return {proposals.applyMany({"P/a draft", "P/b plain", "P/c refused"}, expects)}`,
  );
  assert.equal(applied, 1);
  const lines = Object.values(failed).join(";");
  assert.match(lines, /P\/a draft .*starts a draft of the next version: review it on its own/);
  assert.doesNotMatch(lines, /P\/a draft .*makes a new version/);
  assert.match(lines, /P\/c refused .*may not modify/);
  assert.equal(await readPage("T/Plain"), "two\n");
  assert.equal(await readPage(DR), sealed);
  assert.equal(await readPage(DRAFT), null);
  assert.equal(await isOpen("P/a draft"), true);
  assert.equal(await isOpen("P/c refused"), true);
});

test("workflow: Accept with a draft plan calls newVersion with the working copy's text", async () => {
  await writePage(DR, sealed);
  await proposeSealed("P/wf copy");
  await lua(WORKFLOW("plan"));
  await lua(`return proposals.makeCopy("P/wf copy", false) ~= nil`);
  const copy = sealed.replace("Text.", "Mine.");
  await writePage("Working copies/P/wf copy", copy);
  const [ok] = await lua<[boolean, unknown]>(`return {proposals.accept("P/wf copy", nil, true)}`);
  assert.equal(ok, true);
  assert.equal(await readPage(DRAFT), copy);
  assert.equal(await readPage(DR), sealed);
});
