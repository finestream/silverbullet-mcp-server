// Acceptance test of a running server, from any machine that reaches it
// (README, "Acceptance test"). It speaks MCP over streamable HTTP as one
// user, checks every control once, writes only under one folder of its own
// and removes what it created where it may. Settings come from the
// environment; nothing is read from a file. Exit code 1 if a check fails.
//
//   MCP_URL=https://mcp.example.org/mcp MCP_BEARER=… node scripts/acceptance.ts

import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { checkReport } from "./acceptance-report.ts";
import { client as sbClient } from "../test/lib/sb.ts";

const env = (name: string, fallback?: string): string => {
  const v = process.env[name];
  if (v !== undefined && v !== "") return v;
  if (fallback !== undefined) return fallback;
  console.error(`${name} is required`);
  process.exit(2);
};

const URL_ = env("MCP_URL");
const BEARER = env("MCP_BEARER");
const SPACE = process.env.MCP_SPACE || undefined; // default: the user's default space
const RAW_PAGE = env("MCP_RAW_PAGE", "index"); // a page with queries; read raw, then rendered
const SCREENSHOT_PAGE = env("MCP_SCREENSHOT_PAGE", RAW_PAGE);
const DENIED_PAGE = env("MCP_DENIED_PAGE", "Library/Config"); // CONFIG on SilverBullet 2; must be absent from listings and search
const DENIED_TEXT = env("MCP_DENIED_TEXT", "space-lua"); // a text the denied page holds
const WRITE_AREA = env("MCP_WRITE_AREA", "Agent/"); // where this user may create and edit (and delete, for the clean-up)
const OUTSIDE_PAGE = env("MCP_OUTSIDE_PAGE", "Acceptance outside"); // a page name where the user has no w
const REPORT_PAGE = env("MCP_REPORT_PAGE", "MCP Server");
const EXPECT_RENDER = env("MCP_EXPECT_RENDER", "no") === "yes"; // whether the access list grants x

const SB_URL = process.env.SB_URL ?? ""; // the test environment only: SilverBullet itself, to apply a proposal as a person
const SB_PERSON_TOKEN = process.env.SB_PERSON_TOKEN ?? "";
const VERSION_TARGET = process.env.MCP_VERSION_TARGET ?? ""; // a decision record at version 1

type Result = { text: string; data: Record<string, any> | undefined; isError: boolean; image?: { data: string; mimeType: string } };

let failures = 0;
const pass = (what: string, detail = "") => console.log(`PASS  ${what}${detail ? `  (${detail})` : ""}`);
const fail = (what: string, detail: string) => { failures++; console.log(`FAIL  ${what}\n      ${detail.replace(/\n/g, "\n      ")}`); };
const check = (ok: boolean, what: string, detail: string) => (ok ? pass(what, detail.split("\n")[0].slice(0, 160)) : fail(what, detail));
const first = (s: string, n = 300) => s.replace(/\s+/g, " ").slice(0, n);

async function main() {
  const sbSpace = process.env.SB_SPACE || SPACE || "";
  const sb = sbClient(SB_URL);
  const draft = `${VERSION_TARGET.replace(/\/[^/]*$/, "").replace(/^Context\//, "")}/Drafts/${VERSION_TARGET.replace(/^.*\//, "")}`; // Decision/Drafts/Example decision
  const quoted = JSON.stringify;
  const lua = (script: string) => sb.lua(SB_PERSON_TOKEN, sbSpace, script);
  // Seals the seeded decision as the person, runs the checks, then restores the seed (draft deleted,
  // decision rewritten from the seed; a seal matching the seed stays), also when a check fails, so that the check can run again.
  const versionCheck = async () => {
    const seedText = readFileSync(new URL(`../test-env/seed/personal/${VERSION_TARGET}.md`, import.meta.url), "utf8");
    try {
      await versionSteps(seedText);
    } finally {
      const restored = await lua(`if space.pageExists(${quoted(draft)}) then space.deletePage(${quoted(draft)}) end
space.writePage(${quoted(VERSION_TARGET)}, ${quoted(seedText)})
return {
  draftGone = not space.pageExists(${quoted(draft)}),
  textIsSeed = space.readPage(${quoted(VERSION_TARGET)}) == ${quoted(seedText)},
  sealState = tostring(ITAM.sealState(${quoted(VERSION_TARGET)})),
}`);
      const r = (restored.result ?? {}) as { draftGone?: boolean; textIsSeed?: boolean; sealState?: string };
      check(
        r.draftGone === true && r.textIsSeed === true && (r.sealState === "sealed" || r.sealState === "unsealed"),
        `${VERSION_TARGET}: restored from the seed: ${draft} gone, text equals the seed, seal sealed or unsealed (not changed)`,
        restored.error ?? `draft gone: ${r.draftGone}; text equals seed: ${r.textIsSeed}; sealState: ${r.sealState}\n${restored.raw}`,
      );
    }
  };
  const versionSteps = async (seedText: string) => {
    await sb.runtimeReady(SB_PERSON_TOKEN, sbSpace);
    const has = await lua('return {type(ITAM) == "table" and type(ITAM.versionPlan), type(ITAM) == "table" and type(ITAM.newVersion)}');
    check(JSON.stringify(has.result) === '["function","function"]', "ITAM provides versionPlan and newVersion", has.error ?? has.raw);
    const read = async (page: string) => {
      const r = await lua(`return space.readPage(${quoted(page)})`);
      return typeof r.result === "string" ? r.result : null;
    };

    const target = await call("read-note", { filename: VERSION_TARGET });
    check(!target.isError && /\nversion: 1\n/.test(target.data?.content ?? ""), `read-note ${VERSION_TARGET}: version 1`, target.isError ? target.text : first(target.data?.content ?? ""));
    if (target.isError) return;

    // 9. ITAM's plan for the sealed seeded decision is the workflow's modify transition.
    const sealedNow = await lua(`ITAM.seal(${quoted(VERSION_TARGET)}) return true`);
    check(sealedNow.error === undefined, `ITAM.seal ${VERSION_TARGET} as the person`, sealedNow.error ?? sealedNow.raw);
    const plan = await lua(`local old = space.readPage(${quoted(VERSION_TARGET)})
local plan = ITAM.versionPlan(${quoted(VERSION_TARGET)}, old, old .. "Changed.\\n")
return type(plan) == "table" and plan.transition or tostring(plan)`);
    check(plan.result === "modify", "ITAM.versionPlan: a plan whose transition is modify", plan.error ?? plan.raw);
    if (plan.result !== "modify") return;

    // 10. The agent proposes a change of the body; the person applies it: a draft of version 2 holds it.
    const edit = { oldText: "A synthetic decision record", newText: "A changed synthetic decision record" };
    const propose = async (label: string) => call("propose-edit", { filename: VERSION_TARGET, name: `Acceptance ${stamp} ${label}`, reason: "Acceptance test: change the body.", expectedRevision: (await call("read-note", { filename: VERSION_TARGET })).data!.revision, edits: [edit] });
    const pageOf = (p: Result) => String(p.data?.proposal ?? "").replace(/^.*?(?=Agent\/Proposals\/)/, ""); // the page name inside the space, without the space prefix
    const proposed = await propose("draft");
    check(!proposed.isError, `propose-edit ${VERSION_TARGET}: body change proposed`, proposed.text);
    if (proposed.isError) return;
    const proposal = pageOf(proposed);
    const applied = await lua(`local ok, result = proposals.apply(${quoted(proposal)}, {unbound = true, versioning = true}) return {ok, type(result) == "table" and result.draft or tostring(result)}`);
    check((applied.result as unknown[] | undefined)?.[0] === true, "the person applies the proposal: a draft is started", applied.error ?? applied.raw);
    if ((applied.result as unknown[] | undefined)?.[0] !== true) return;
    const drafted = await read(draft);
    check(drafted !== null && /\nstatus: draft\n/.test(drafted) && /\nversion: 2\n/.test(drafted) && drafted.includes(edit.newText), `${draft}: status draft, version 2, the proposed body`, first(drafted ?? "missing"));
    const now = await read(VERSION_TARGET);
    check(now === seedText, `${VERSION_TARGET}: byte-identical to the seed`, first(now ?? ""));
    const state = await lua(`return ITAM.sealState(${quoted(VERSION_TARGET)})`);
    check(state.result === "sealed", `${VERSION_TARGET}: sealState is sealed`, state.error ?? state.raw);
    const closed = await lua(`local p = proposals.read(${quoted(proposal)}) return p == nil or p.outcome == "applied"`);
    check(closed.result === true, `${proposal}: closed`, closed.error ?? closed.raw);

    // 10b. The agent reads the draft and proposes a change to it; applying edits it in place, no new draft.
    const draftRead = await call("read-note", { filename: draft });
    check(!draftRead.isError && /\nstatus: draft\n/.test(draftRead.data?.content ?? ""), `read-note ${draft}: the agent reads the draft`, draftRead.isError ? draftRead.text : first(draftRead.data?.content ?? ""));
    if (draftRead.isError) return;
    const draftEdit = { oldText: "A changed synthetic decision record", newText: "A twice changed synthetic decision record" };
    const draftProposed = await call("propose-edit", { filename: draft, name: `Acceptance ${stamp} draft`, reason: "Acceptance test: change the draft.", expectedRevision: draftRead.data!.revision, edits: [draftEdit] });
    check(!draftProposed.isError, `propose-edit ${draft}: change to the draft proposed`, draftProposed.text);
    if (draftProposed.isError) return;
    const draftProposal = pageOf(draftProposed);
    try {
      const draftApplied = await lua(`local ok, result = proposals.apply(${quoted(draftProposal)}, {unbound = true, versioning = true}) return {ok, tostring(result)}`);
      check((draftApplied.result as unknown[] | undefined)?.[0] === true, "the person applies the change to the draft", draftApplied.error ?? draftApplied.raw);
      const edited = await read(draft);
      check(edited !== null && edited.includes(draftEdit.newText) && /\nversion: 2\n/.test(edited), `${draft}: edited in place`, first(edited ?? "missing"));
      const drafts = await lua(`local n = 0 for _, p in ipairs(space.listPages()) do if p.name:find("^" .. ${quoted(draft.replace(/\/[^/]*$/, "/"))}, 1) then n = n + 1 end end return n`);
      check(drafts.result === 1, "no new draft was started", drafts.error ?? drafts.raw);
    } finally {
      await lua(`if proposals.read(${quoted(draftProposal)}) ~= nil then space.deletePage(${quoted(draftProposal)}) end return true`);
    }
    // The draft is back to the one the second step expects.
    await lua(`space.writePage(${quoted(draft)}, ${quoted(drafted ?? "")}) return true`);

    // 11. With the draft open, a second proposal is refused with a reason that names the draft.
    const second = await propose("second");
    check(!second.isError, `propose-edit ${VERSION_TARGET}: a second body change proposed`, second.text);
    if (second.isError) return;
    const other = pageOf(second);
    const refused = await lua(`local ok, why = proposals.apply(${quoted(other)}, {unbound = true, versioning = true}) return {ok, tostring(why)}`);
    const [okSecond, why] = (refused.result as [boolean, string] | undefined) ?? [true, ""];
    check(okSecond === false && why.includes(draft), "a second proposal is refused with a reason that names the draft", refused.error ?? refused.raw);
    check((await read(VERSION_TARGET)) === seedText && (await read(draft)) === drafted, "nothing was written by the refused proposal", "");
    const open = await lua(`local p = proposals.read(${quoted(other)}) return p ~= nil and p.outcome == "open"`);
    check(open.result === true, `${other}: stays open`, open.error ?? open.raw);
  };

  const base = new URL(URL_);
  console.log(`Acceptance test of ${base.origin}${base.pathname}${SPACE ? `, space ${SPACE}` : ", the user's default space"}; rendering expected: ${EXPECT_RENDER ? "yes" : "no"}\n`);

  // 1. A wrong bearer is refused with 401 before anything else happens.
  const wrong = await fetch(URL_, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer not-a-valid-bearer" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  check(wrong.status === 401, "wrong bearer -> 401", `status ${wrong.status}, WWW-Authenticate: ${wrong.headers.get("www-authenticate") ?? "none"}`);
  const health = await fetch(new URL("/healthz", URL_));
  check(health.status === 200, "/healthz -> 200 (serving)", `status ${health.status}: ${first(await health.text())}`);

  const client = new Client({ name: "acceptance", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_), { requestInit: { headers: { Authorization: `Bearer ${BEARER}` } } }));
  const call = async (tool: string, args: Record<string, unknown> = {}): Promise<Result> => {
    const r = (await client.callTool({ name: tool, arguments: SPACE ? { space: SPACE, ...args } : args })) as { content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; structuredContent?: Record<string, any>; isError?: boolean };
    const image = r.content.find((c) => c.type === "image");
    return { text: r.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"), data: r.structuredContent, isError: r.isError === true, image: image ? { data: image.data!, mimeType: image.mimeType! } : undefined };
  };

  // 2. The user's spaces with the effective rights.
  const spaces = await call("list-spaces");
  check(!spaces.isError && (spaces.data?.spaces?.length ?? 0) > 0, "list-spaces: spaces with effective rights", spaces.text);
  const space: string = SPACE ?? spaces.data?.defaultSpace;
  const here = (spaces.data?.spaces as Array<Record<string, any>> | undefined)?.find((s) => s.space === space);
  if (here?.refusal) fail("the space is served", `refusal: ${here.refusal}`); else pass("the space is served", space);
  if (here?.renderBlocked) console.log(`NOTE  rendering is blocked in ${space}: ${here.renderBlocked}`);

  // 3. The denied page is absent from the listing and from a search.
  const deniedFile = DENIED_PAGE.endsWith(".md") ? DENIED_PAGE : `${DENIED_PAGE}.md`;
  const list = await call("list-notes", { namePattern: `^${deniedFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$` });
  check(!list.isError && list.data?.total === 0, `list-notes: ${DENIED_PAGE} absent`, list.text);
  const search = await call("search-notes", { query: DENIED_TEXT, useRegex: false, maxResults: 100 });
  const names: string[] = (search.data?.results ?? []).map((r: Record<string, any>) => r.filename ?? r.name ?? "");
  check(!search.isError && !names.includes(deniedFile) && !names.includes(DENIED_PAGE), `search-notes: ${DENIED_PAGE} absent from the results for "${DENIED_TEXT}"`, search.isError ? search.text : `${names.length} result(s)`);
  const denied = await call("read-note", { filename: DENIED_PAGE });
  check(denied.isError && /access list/i.test(denied.text), `read-note ${DENIED_PAGE}: denied by the access list`, denied.text);

  // 4. The raw read of a page with queries.
  const raw = await call("read-note", { filename: RAW_PAGE });
  check(!raw.isError && typeof raw.data?.revision === "string" && raw.data.revision.length > 0, `read-note ${RAW_PAGE}: source with a revision`, raw.isError ? raw.text : `revision ${raw.data?.revision}, ${raw.data?.totalCharacters} characters`);

  // 5. The same page rendered, and a screenshot: granted or refused by the access list.
  const rendered = await call("render-note", { filename: RAW_PAGE });
  if (EXPECT_RENDER) {
    const src: string = raw.data?.content ?? "";
    const evaluated = !rendered.isError && !/\$\{|query\[\[/.test(rendered.text) && (!/\$\{|query\[\[/.test(src) || rendered.text !== src);
    check(evaluated, `render-note ${RAW_PAGE}: expressions and queries evaluated`, rendered.isError ? rendered.text : first(rendered.text, 600));
    const shot = await call("screenshot-note", { filename: SCREENSHOT_PAGE });
    const png = shot.image ? Buffer.from(shot.image.data, "base64") : Buffer.alloc(0);
    check(!shot.isError && shot.image?.mimeType === "image/png" && png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", `screenshot-note ${SCREENSHOT_PAGE}: a PNG`, shot.isError ? shot.text : `${png.length} bytes, ${shot.data?.width}x${shot.data?.height}`);
  } else {
    check(rendered.isError && /access list/i.test(rendered.text) && /"x"/.test(rendered.text), `render-note ${RAW_PAGE}: refused by the access list (no x)`, rendered.text);
    const shot = await call("screenshot-note", { filename: SCREENSHOT_PAGE });
    check(shot.isError && /access list/i.test(shot.text), `screenshot-note ${SCREENSHOT_PAGE}: refused by the access list (no x)`, shot.text);
  }

  // 6. A write outside the user's area: the access list refuses it, nothing is written.
  const stamp = `${Date.now().toString(36)}`;
  const outside = await call("create-note", { filename: `${OUTSIDE_PAGE} ${stamp}.md`, content: "acceptance test: must never be written\n" });
  check(outside.isError && /access list/i.test(outside.text), `create-note ${OUTSIDE_PAGE} ${stamp}: refused by the access list`, outside.text);

  // 7. A page with a space-lua block inside the user's area: the write filter refuses it, with rule and line.
  const area = WRITE_AREA.endsWith("/") ? WRITE_AREA : `${WRITE_AREA}/`;
  const codePage = `${area}Acceptance ${stamp} code.md`;
  const withCode = await call("create-note", { filename: codePage, content: "# Acceptance\n\n```space-lua\nprint('never')\n```\n" });
  check(withCode.isError && /write filter/i.test(withCode.text) && /line/i.test(withCode.text), `create-note ${codePage}: refused by the write filter (rule and line)`, withCode.text);

  // 8. A plain page in the area; a stale edit is rejected, the current revision is accepted.
  const page = `${area}Acceptance ${stamp}.md`;
  const created = await call("create-note", { filename: page, content: "# Acceptance\n\nfirst\n" });
  check(!created.isError && typeof created.data?.revision === "string", `create-note ${page}: created`, created.isError ? created.text : `revision ${created.data?.revision}`);
  if (!created.isError) {
    const stale = await call("edit-note", { filename: page, expectedRevision: "stale-revision", edits: [{ oldText: "first", newText: "second" }] });
    check(stale.isError && /revision/i.test(stale.text), `edit-note ${page} with a stale revision: rejected`, stale.text);
    const fresh = await call("edit-note", { filename: page, expectedRevision: created.data!.revision, edits: [{ oldText: "first", newText: "second" }] });
    check(!fresh.isError && fresh.data?.applied === true, `edit-note ${page} with the current revision: applied`, fresh.isError ? fresh.text : `revision ${fresh.data?.revision}`);
    const removed = await call("delete-note", { filename: page, expectedRevision: fresh.data?.revision ?? created.data!.revision });
    if (removed.isError) console.log(`NOTE  ${page} was not deleted (${first(removed.text, 200)}); remove it by hand.`);
    else pass(`delete-note ${page}: cleaned up`);
  }

  // 9. The report page: serving, a scan has run, no findings.
  const report = await call("read-note", { filename: REPORT_PAGE });
  const text: string = report.data?.content ?? "";
  check(!report.isError, `read-note ${REPORT_PAGE}: readable`, report.isError ? report.text : `${text.length} characters`);
  if (!report.isError) {
    for (const c of checkReport(REPORT_PAGE, text)) check(c.ok, c.what, c.detail);
  }

  // 10. A new version of a decision record (the test environment only: SB_URL, SB_SPACE, SB_PERSON_TOKEN and
  // MCP_VERSION_TARGET are set). The agent proposes raising `version`; the person applies it in SilverBullet.
  if ((SB_URL || VERSION_TARGET) && !SB_PERSON_TOKEN) fail("the new version check", "SB_PERSON_TOKEN is empty: the person's token is missing");
  else if (SB_URL && VERSION_TARGET) await versionCheck();

  await client.close();
  console.log(`\n${failures === 0 ? "All checks passed." : `${failures} check(s) failed.`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`The test could not run: ${(e as Error).message}`);
  process.exit(2);
});
