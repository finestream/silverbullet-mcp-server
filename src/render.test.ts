import test from "node:test";
import assert from "node:assert/strict";
import { State } from "./state.ts";
import { Log } from "./log.ts";
import type { Config } from "./config.ts";
import type { Credential } from "./credentials.ts";
import type { SilverBullet } from "./sb.ts";
import { SHIPPED_ALLOWLIST } from "./filter/allowlist.ts";
import { assetKind, blockedWarning, guardBeginJs, guardEndJs, restoreScript, type Guard, BLANK_PAGE, indexCheckScript, NO_PAGE_DATA, OBJECT_FUNCTIONS, ROW_FUNCTIONS, rowRulesLua, CURRENT_PAGE_SCRIPT, INSPECT_SCRIPT, LOADS_SCRIPT, Renderer, type VerifyScreen, judgeLoads, judgeScreen, jsEval, loadedPath, LOADS_BUFFER, luaString, navigateScript, PARAGRAPHS_INDEXED, parseLoads, parseRedaction, parseUses, redactionWarnings, redactScript, renderScript, RESTORE_SCRIPT, UNDO_SCRIPT, type Seen, ESCAPED_PROBE, escapeProbeScript, INDEX_PROBE_KEY, REBOOT_SCRIPT, REINDEX_SCRIPT } from "./render.ts";

test("loads: a resource-timing URL of the space's file API becomes the file's path, decoded; everything else is ignored", () => {
  assert.equal(loadedPath("http://silverbullet:3000/gamma/.fs/Projects/One.md", "gamma"), "Projects/One.md");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.fs/Render/With%20Space.md", "gamma"), "Render/With Space.md");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.fs/Pictures/a%2Bb.png", "gamma"), "Pictures/a+b.png");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.fs", "gamma"), null, "the listing");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.fs/", "gamma"), null, "the listing with a slash");
  assert.equal(loadedPath("http://127.0.0.1:3000/beta/.fs/Secret.md", "gamma"), null, "another space");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.client/boot.js", "gamma"), null, "a client asset");
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.runtime/lua_script", "gamma"), null);
  assert.equal(loadedPath(`http://127.0.0.1:3000/gamma/.fs/${BLANK_PAGE}.md`, "gamma"), null, "the blank page the runtime is parked on");
  assert.equal(loadedPath("not a url", "gamma"), null);
  assert.equal(loadedPath("http://127.0.0.1:3000/gamma/.fs/%E0%A4%A", "gamma"), null, "undecodable");
});

test("loads: the read script's JSON becomes the files of the space, in order and without repeats, with the overflow flag", () => {
  const raw = JSON.stringify({
    full: false,
    urls: ["http://h/gamma/.fs/Rendered.md", "http://h/gamma/.fs/Projects/One.md", "http://h/gamma/.fs", "http://h/gamma/.fs/Rendered.md", "http://h/gamma/.client/x.js"],
  });
  assert.deepEqual(parseLoads(raw, "gamma"), { files: ["Rendered.md", "Projects/One.md"], full: false, entries: 5, blocked: [] });
  assert.deepEqual(parseLoads(JSON.stringify({ full: true, urls: [] }), "gamma"), { files: [], full: true, entries: 0, blocked: [] });
  assert.throws(() => parseLoads(undefined, "gamma"), /no resource timing/);
  assert.throws(() => parseLoads("{", "gamma"), SyntaxError);
});

test("judge: files the caller may not read are denied, the rendered page itself excepted; a readable set passes", () => {
  const mayRead = (f: string) => !f.startsWith("Private/") && f !== "CONFIG.md";
  const loads = { files: ["Notes/Page.md", "Projects/One.md", "Private/Plan.md", "CONFIG.md", "Pictures/a.png"], full: false, entries: 5 };
  assert.deepEqual(judgeLoads(loads, "Notes/Page.md", mayRead), { blind: null, denied: ["Private/Plan.md", "CONFIG.md"] });
  assert.deepEqual(judgeLoads({ files: ["Notes/Page.md", "Projects/One.md"], full: false, entries: 2 }, "Notes/Page.md", mayRead), { blind: null, denied: [] });
  // x suffices for the page rendered: no r needed on it.
  assert.deepEqual(judgeLoads({ files: ["Private/Plan.md"], full: false, entries: 1 }, "Private/Plan.md", mayRead), { blind: null, denied: [] });
});

test("judge: blind when the page's own read is missing or the browser dropped entries; the denied files are still named", () => {
  const mayRead = () => true;
  const missing = judgeLoads({ files: ["Projects/One.md"], full: false, entries: 1 }, "Notes/Page.md", mayRead);
  assert.match(missing.blind!, /the page's own read is missing from the browser's resource timing \(1 entries\)/);
  const empty = judgeLoads({ files: [], full: false, entries: 0 }, "Notes/Page.md", mayRead);
  assert.match(empty.blind!, /own read is missing/);
  const full = judgeLoads({ files: ["Notes/Page.md", "Private/Plan.md"], full: true, entries: LOADS_BUFFER }, "Notes/Page.md", () => false);
  assert.match(full.blind!, new RegExp(`more than ${LOADS_BUFFER} resources`));
  assert.deepEqual(full.denied, ["Private/Plan.md"]);
});

test("scripts: the render and navigate scripts start the resource timing before the page is read or shown; restore parks the runtime on the blank page", () => {
  const render = renderScript("gamma", "Notes/Page");
  const begin = render.indexOf("clearResourceTimings");
  assert.ok(begin > 0 && begin < render.indexOf("space.readPage(name)"), "timing cleared before the page is read");
  assert.ok(render.indexOf("getEntriesByType") > render.indexOf("markdown.expandMarkdown"), "timing read after the expansion");
  assert.match(render, /result\.loads = loads/);
  assert.match(render, /window\.__sbmcpSince = p\.now\(\)/, "the start of the record is kept");
  assert.match(LOADS_SCRIPT, /filter\(\(e\) => e\.startTime \+ e\.duration >= since\)/, "fetches that ended before the record began are left out");
  assert.match(INSPECT_SCRIPT, /e\.startTime \+ e\.duration >= since/);
  const navigate = navigateScript("gamma", "Notes/Page");
  assert.ok(navigate.indexOf("clearResourceTimings") < navigate.indexOf("editor.navigate"), "timing cleared before the navigation");
  assert.match(RESTORE_SCRIPT, new RegExp(`editor\\.navigate\\(\\[\\[\\n${BLANK_PAGE}\\]\\]\\)`));
  assert.equal(luaString("a]]b"), "[=[\na]]b]=]");
  assert.equal(luaString("a]"), "[=[\na]]=]", "a closing bracket at the end does not close the literal");
});

test("scripts: the paragraph probe runs first when asked, before the page is read or shown, and only then", () => {
  const probe = /pcall\(config\.get, "index\.paragraph\.all", false\)/;
  const render = renderScript("gamma", "Notes/Page", null, { text: "x", probeParagraphs: true });
  assert.match(render, probe);
  assert.ok(render.search(probe) < render.indexOf("space.readPage(name)"), "probed before the page is read");
  assert.ok(render.includes(`error(${luaString(PARAGRAPHS_INDEXED)})`));
  assert.doesNotMatch(renderScript("gamma", "Notes/Page", null, { text: "x" }), probe);
  const navigate = navigateScript("gamma", "Notes/Page", null, { probeParagraphs: true });
  assert.ok(navigate.search(probe) >= 0 && navigate.search(probe) < navigate.indexOf("editor.navigate"), "probed before the page is shown");
  assert.doesNotMatch(navigateScript("gamma", "Notes/Page"), probe);
});

test("row filter: every index function of the shipped allowlist is filtered or classified as carrying no page data, once", () => {
  const allowlisted = SHIPPED_ALLOWLIST.filter((n) => n.startsWith("index.")).map((n) => n.slice("index.".length)).sort();
  const classified = [...ROW_FUNCTIONS, ...OBJECT_FUNCTIONS, ...NO_PAGE_DATA];
  assert.equal(new Set(classified).size, classified.length, "no function in two lists");
  assert.deepEqual([...classified].sort(), allowlisted);
});

test("row filter: the rules travel as Lua tables with the rendered page; none without rules; the scripts install it after the shadow and restore it", () => {
  assert.equal(rowRulesLua(null, "P"), "nil");
  const rules = { exact: new Map([["CONFIG", false]]), folders: new Map([["Library/", false], ["Library/Open/", true]]), root: true };
  assert.equal(rowRulesLua(rules, "Notes/P"), "{exact = {[([[\nCONFIG]])] = false}, folders = {[([[\nLibrary/]])] = false, [([[\nLibrary/Open/]])] = true}, root = true, own = [[\nNotes/P]]}");
  const render = renderScript("gamma", "Notes/P", rules);
  assert.ok(render.indexOf("sbmcp_shadow()\nsbmcp_rows({exact") > 0, "installed with the shadow");
  assert.ok(render.indexOf("sbmcp_rows(") < render.indexOf("clearResourceTimings"), "before the page is read");
  assert.match(renderScript("gamma", "Notes/P"), /\nsbmcp_rows\(nil\)\n/, "no rules: shims left behind are restored, none installed");
  assert.match(navigateScript("gamma", "Notes/P", rules), /sbmcp_shadow\(\)\nsbmcp_rows\(\{exact = [\s\S]*\}\)\n_G\.__sbmcp_token = [\s\S]*?\njs\.window\.eval[\s\S]*editor\.navigate/);
  for (const f of [...ROW_FUNCTIONS, ...OBJECT_FUNCTIONS]) assert.ok(render.includes(`"${f}"`) || render.includes(`index.${f} = function`), `${f} is shimmed`);
  for (const f of NO_PAGE_DATA) assert.ok(!render.includes(`"${f}"`), `${f} is left alone`);
  assert.match(RESTORE_SCRIPT, /for f, fn in pairs\(_G\.__sbmcp_index_saved\) do index\[f\] = fn end/, "the restore puts the originals back");
  assert.match(indexCheckScript(["A"]), /\(_G\.__sbmcp_index_saved or \{\}\)\.getObjectByRef or index\.getObjectByRef/, "the index check reads past a filter left behind");
});

test("loads: the initiators tell what the document fetched to show it from the client's own reads", () => {
  const base = "http://127.0.0.1:3000/gamma/.fs/";
  const raw = JSON.stringify({ full: false, urls: [`${base}Notes/Page.md`, `${base}Theme/a.css`, `${base}Theme/f.woff2`, `${base}Pics/x.png`, `${base}Pics/x.png`], initiators: ["fetch", "css", "css", "fetch", "img"] });
  assert.deepEqual(parseLoads(raw, "gamma").presented, ["Theme/a.css", "Theme/f.woff2", "Pics/x.png"]);
  assert.equal(parseLoads(JSON.stringify({ urls: [`${base}A.md`], initiators: [] }), "gamma").presented, undefined, "no initiators, no presented list");
});

test("redaction: fonts, stylesheets and images are told by their extension; everything else is not an asset", () => {
  assert.equal(assetKind("Library/Theme/a.WOFF2"), "font");
  assert.equal(assetKind("Library/Theme/a.otf"), "font");
  assert.equal(assetKind("Library/Theme/a.css"), "style");
  assert.equal(assetKind("Pics/a.JPEG"), "image");
  assert.equal(assetKind("Pics/a.svg"), "image");
  assert.equal(assetKind("Notes/Page.md"), null);
  assert.equal(assetKind("Notes/file.html"), null);
  assert.equal(assetKind("Notes/png"), null);
  assert.equal(assetKind("Notes.v2/README"), null);
});

const seen = (s: Partial<Seen> & { files?: string[]; presented?: string[] | null }): Seen => ({
  loads: { files: s.files ?? ["Notes/Page.md"], full: false, entries: 9, presented: s.presented === null ? undefined : (s.presented ?? []) },
  uses: s.uses ?? { uses: [], blob: false, canvas: false },
  redacted: s.redacted ?? new Set(),
});
const mayRead = (f: string) => !f.startsWith("Library/");

test("judge screen: denied fonts, stylesheets and images in use are redacted; a denied page refuses; the rendered page and readable files pass", () => {
  const j = judgeScreen(
    seen({
      files: ["Notes/Page.md", "Library/Note.md", "Library/f.woff2"],
      presented: ["Library/f.woff2"],
      uses: { uses: [{ path: "Library/f.woff2", via: "font" }, { path: "Library/t.css", via: "sheet" }, { path: "Library/x.png", via: "element" }, { path: "Library/x.png", via: "css" }, { path: "Pics/ok.png", via: "element" }], blob: false, canvas: false },
    }),
    "Notes/Page.md",
    mayRead,
  );
  assert.deepEqual(j, { blind: null, denied: ["Library/Note.md"], redact: { font: ["Library/f.woff2"], style: ["Library/t.css"], image: ["Library/x.png"] } });
});

test("judge screen: an asset the redaction cannot reach, or a page in a url(), refuses at once", () => {
  const j = judgeScreen(seen({ uses: { uses: [{ path: "Library/x.png", via: "fixed" }, { path: "Library/Note.md", via: "css" }], blob: false, canvas: false } }), "Notes/Page.md", mayRead);
  assert.deepEqual(j.denied, ["Library/x.png", "Library/Note.md"]);
  assert.deepEqual(j.redact, { font: [], style: [], image: [] });
});

test("judge screen: a denied asset the document fetched to show it but no longer uses refuses unless it was redacted", () => {
  const fetched = { files: ["Notes/Page.md", "Library/x.png"], presented: ["Library/x.png"] };
  assert.deepEqual(judgeScreen(seen(fetched), "Notes/Page.md", mayRead).denied, ["Library/x.png"]);
  assert.deepEqual(judgeScreen(seen({ ...fetched, redacted: new Set(["Library/x.png"]) }), "Notes/Page.md", mayRead).denied, []);
});

test("judge screen: a denied asset the client loaded any other way (fetch, XHR) refuses, whether in use or not; a readable one passes", () => {
  const files = ["Notes/Page.md", "Library/y.png", "Library/f.woff2", "Pics/ok.png"];
  assert.deepEqual(judgeScreen(seen({ files }), "Notes/Page.md", mayRead).denied, ["Library/y.png", "Library/f.woff2"]);
  const inUse = judgeScreen(seen({ files, uses: { uses: [{ path: "Library/y.png", via: "element" }], blob: false, canvas: false } }), "Notes/Page.md", mayRead);
  assert.deepEqual(inUse.denied, ["Library/y.png", "Library/f.woff2"]);
});

test("judge screen: blind when the page's own read is missing, the initiators are missing, a blob: URL is shown or the page has a canvas", () => {
  assert.match(judgeScreen(seen({ files: [] }), "Notes/Page.md", mayRead).blind!, /own read is missing/);
  assert.match(judgeScreen(seen({ presented: null }), "Notes/Page.md", mayRead).blind!, /gave no initiators/);
  assert.match(judgeScreen(seen({ uses: { uses: [], blob: true, canvas: false } }), "Notes/Page.md", mayRead).blind!, /blob: URL/);
  assert.match(judgeScreen(seen({ uses: { uses: [], blob: false, canvas: true } }), "Notes/Page.md", mayRead).blind!, /canvas/);
  assert.equal(judgeScreen(seen({}), "Notes/Page.md", mayRead).blind, null);
});

test("redaction: the inventory and the redaction result become paths of the space; a malformed inventory throws, an unknown via or a non-string URL included", () => {
  const base = "http://127.0.0.1:3000/gamma/.fs/";
  assert.deepEqual(parseUses(JSON.stringify({ urls: [`${base}Library/a%20b.png`, "https://example.org/x.png", `${base}Library/M%C3%A4rk-%C5%91.png`], via: ["element", "css", "fixed"], blob: false, canvas: true }), "gamma"), {
    uses: [
      { path: "Library/a b.png", via: "element" },
      { path: "Library/Märk-ő.png", via: "fixed" },
    ],
    blob: false,
    canvas: true,
  });
  assert.throws(() => parseUses(undefined, "gamma"), /no inventory/);
  assert.throws(() => parseUses(JSON.stringify({ urls: ["a"], via: [] }), "gamma"), /malformed/);
  assert.throws(() => parseUses(JSON.stringify({ urls: [`${base}Library/f.woff2`], via: ["nonsense"] }), "gamma"), /malformed .*entry 0/);
  assert.throws(() => parseUses(JSON.stringify({ urls: [`${base}A.png`, 7], via: ["css", "css"] }), "gamma"), /malformed .*entry 1/);
  assert.deepEqual(parseRedaction(JSON.stringify({ acted: [`${base}Library/x.png`, `${base}Library/x.png`], withdrawn: [`${base}Library/t.css`], stylesOff: true }), "gamma"), { paths: ["Library/x.png", "Library/t.css"], stylesOff: true });
});

test("redaction: one warning per kind, naming the files and what the screenshot shows instead", () => {
  const w = redactionWarnings("gamma", "alice", { font: ["Library/f.woff2"], style: [], image: ["Library/x.png", "Library/y.png"] }, false);
  assert.deepEqual(w, [
    'Fonts not readable (user "alice" has no "r" on it in the access list), shown with a substitute font: gamma/Library/f.woff2.',
    'Images not readable (user "alice" has no "r" on it in the access list), replaced by a placeholder: gamma/Library/x.png, gamma/Library/y.png.',
  ]);
  assert.match(redactionWarnings("gamma", "alice", { font: [], style: ["Library/t.css"], image: [] }, true)[0], /^Stylesheets not readable .*default theme \(space styles off\): gamma\/Library\/t\.css\.$/);
  assert.match(redactionWarnings("gamma", "alice", { font: ["Library/f.woff2"], style: [], image: [] }, true)[0], /shown with SilverBullet's default theme/);
  assert.deepEqual(redactionWarnings("gamma", "alice", { font: [], style: [], image: [] }, false), []);
});

/** The client code inside a script, decoded as the window decodes it. */
const clientCode = (script: string) => Buffer.from(/atob\("([^"]+)"\)/.exec(script)![1], "base64").toString("utf8");

test("redaction: the client script travels as base64 of its UTF-8, so the Lua source is ASCII and a file name outside Latin-1 arrives intact; the restore undoes the redactions", () => {
  for (const script of [INSPECT_SCRIPT, UNDO_SCRIPT, RESTORE_SCRIPT, redactScript("gamma", { font: ["a b.woff2"], style: [], image: ["Bilder/Märk-ő €.png"] })]) {
    assert.ok([...script].every((c) => c === "\n" || c === "\t" || (c >= " " && c <= "~")), "ASCII only");
    assert.doesNotMatch(script, /sbmcp\.redact|sbmcp\.undo|sbmcp\.inventory/, "no client code in the Lua source");
  }
  assert.match(clientCode(redactScript("gamma", { font: [], style: [], image: ["Pics/x.png"] })), /sbmcp\.redact\(\{"font":\[\],"style":\[\],"image":\["\/gamma\/\.fs\/Pics\/x\.png"\]\}\)/);
  assert.ok(clientCode(redactScript("gamma", { font: [], style: [], image: ["Bilder/Märk-ő €.png"] })).includes('"/gamma/.fs/Bilder/Märk-ő €.png"'), "the name survives the transport");
  assert.match(jsEval("1 + 1"), /new TextDecoder\(\)\.decode\(Uint8Array\.from\(atob\("MSArIDE="\)/);
  // What the window does with it, here in Node: atob, the bytes, UTF-8.
  const expr = /eval\((new TextDecoder[^\n]*)\)\]\]\)$/.exec(jsEval('"Märk-ő €"'))![1];
  assert.equal(eval(eval(expr)), "Märk-ő €");
  assert.ok(RESTORE_SCRIPT.indexOf("atob") < RESTORE_SCRIPT.lastIndexOf("sbmcp_restore()"), "undone before the writing functions are restored and the runtime parked");
});

// The screenshot loop against a fake runtime: the scripts are told apart by their text.

const BASE = "http://127.0.0.1:3000/gamma/.fs/";
const PAGE = "Notes/Page";
const fakePng = () => {
  const b = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(b);
  b.writeUInt32BE(800, 16);
  b.writeUInt32BE(600, 20);
  return b;
};
type Look = { presented: string[]; uses: Array<[string, string]> };
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
function fakeRenderer(opts: { looks: (n: number) => Look; acted: (n: number) => string[]; slowInspect?: (n: number) => number; renderTimeout?: number }) {
  const calls: string[] = [];
  let inspects = 0;
  let redactions = 0;
  let navigated: string | undefined;
  const loads = (presented: string[]) => JSON.stringify({ full: false, urls: [`${BASE}${PAGE}.md`, ...presented.map((p) => BASE + p)], initiators: ["fetch", ...presented.map(() => "img")] });
  const sb = {
    async lua(_token: string, _space: string, script: string) {
      if (script === CURRENT_PAGE_SCRIPT) return calls.push("current"), BLANK_PAGE;
      const token = script.match(UUID)?.[0];
      if (token && script === navigateScript("gamma", PAGE, null, {}, token)) return calls.push("navigate"), (navigated = token), PAGE;
      if (script === LOADS_SCRIPT) return { page: PAGE, loads: loads(opts.looks(inspects).presented) };
      if (script === UNDO_SCRIPT) return calls.push("undo"), 0;
      if (script === restoreScript(navigated ?? "")) return calls.push("restore"), true;
      if (script === INSPECT_SCRIPT) {
        const n = inspects++;
        calls.push("inspect");
        const look = opts.looks(n);
        await new Promise((r) => setTimeout(r, opts.slowInspect?.(n) ?? 0));
        return { page: PAGE, loads: loads(look.presented), uses: JSON.stringify({ urls: look.uses.map(([p]) => BASE + p), via: look.uses.map(([, v]) => v), blob: false, canvas: false }) };
      }
      if (script.includes("atob")) {
        calls.push("redact");
        return JSON.stringify({ acted: opts.acted(redactions++).map((p) => BASE + p), withdrawn: [], stylesOff: false });
      }
      throw new Error(`unexpected script: ${script.slice(0, 60)}`);
    },
    async screenshot() {
      calls.push("capture");
      return fakePng();
    },
  };
  const config = { renderParallel: 1, renderTimeout: opts.renderTimeout ?? 60_000, indexWait: 0 } as unknown as Config;
  const renderer = new Renderer({ sb: sb as unknown as SilverBullet, state: new State("Report", "scan"), config, log: new Log("error", () => {}) });
  const verify: VerifyScreen = (s, last) => {
    const j = judgeScreen(s, `${PAGE}.md`, mayRead);
    if (j.blind || j.denied.length) throw new Error(`refused: ${j.blind ?? j.denied.join(", ")}`);
    if (last && (j.redact.font.length || j.redact.style.length || j.redact.image.length)) throw new Error("refused: unsettled");
    return j.redact;
  };
  const shot = () => renderer.screenshot({ user: "alice", token: "t" } as Credential, "gamma", PAGE, {}, async () => ({ input: {}, verify }));
  return { shot, calls };
}

test("screenshot loop: a denied image the client replaced is redacted, named in the warning and the runtime restored", async () => {
  const { shot, calls } = fakeRenderer({
    looks: (n) => ({ presented: ["Library/x.png"], uses: n === 0 ? [["Library/x.png", "element"]] : [] }),
    acted: () => ["Library/x.png"],
  });
  const r = await shot();
  assert.deepEqual(r.redacted, { font: [], style: [], image: ["Library/x.png"] });
  assert.match(r.warnings.join(" "), /Images not readable .*gamma\/Library\/x\.png/);
  assert.equal(calls.at(-1), "restore");
});

test("screenshot loop: a redaction the client did not carry out does not count; the image, no longer in use but presented, refuses", async () => {
  const { shot, calls } = fakeRenderer({
    looks: (n) => ({ presented: ["Library/x.png"], uses: n === 0 ? [["Library/x.png", "element"]] : [] }),
    acted: () => [],
  });
  await assert.rejects(shot(), /refused: Library\/x\.png/);
  assert.ok(!calls.includes("capture"), "nothing captured");
  assert.equal(calls.at(-1), "restore", "restored after a refusal too");
});

test("screenshot loop: when the deadline passes after the capture, the screenshot stands and the restore still runs", async () => {
  const { shot, calls } = fakeRenderer({
    looks: () => ({ presented: [], uses: [] }),
    acted: () => [],
    renderTimeout: 1000,
    // The look after the capture (the second inspect) returns past the deadline.
    slowInspect: (n) => (n === 1 ? 1300 : 0),
  });
  const r = await shot();
  assert.equal(r.width, 800);
  assert.equal(calls.at(-1), "restore");
});

/** Runs the guard's script in a stand-in window whose `fetch` answers with the URL it was given, with a revision for pages. */
function guardWindow(guard: Guard | null, token = "A") {
  const W: Record<string, unknown> = { location: { href: "http://sb.test/gamma/Notes/Page", origin: "http://sb.test" } };
  const own = async (input: unknown) => {
    const url = String(input instanceof Request ? input.url : input);
    const answer = new Response(`read ${url}`, { status: url.includes("Missing") ? 404 : 200, headers: url.endsWith(".md") ? { ETag: `"e-${url.split("/").at(-1)}"` } : {} });
    return answer;
  };
  W.fetch = own;
  const run = (js: string) => new Function("window", `return ${js}`)(W);
  run(guardBeginJs("gamma", guard, token));
  const read = (input: unknown, init?: RequestInit) =>
    (W.fetch as typeof fetch)(input as string, init).then(
      (r) => r.text(),
      (e: Error) => `refused: ${e.message}`,
    );
  return { W, own, run, read };
}

test("guard: only the pages it lets through are read; others are refused and recorded, meta reads and other files pass", async () => {
  const { W, read } = guardWindow({ block: ["Text/Shown.md"], only: ["Notes/Page.md", "Notes/Clean.md"] });
  assert.equal(await read("/gamma/.fs/Notes/Page.md"), "read /gamma/.fs/Notes/Page.md");
  assert.equal(await read("http://sb.test/gamma/.fs/Notes/Clean.md"), "read http://sb.test/gamma/.fs/Notes/Clean.md");
  assert.match(await read("/gamma/.fs/Notes/Other.md"), /^refused/);
  assert.match(await read("/gamma/.fs/text/SHOWN.md"), /^refused/, "the block list is compared without case");
  assert.match(await read(new Request("http://sb.test/gamma/.fs/Notes/Other%20Page.md")), /^refused/);
  assert.match(await read("/gamma/.fs/Notes/Clean.md", { method: "GET" }), /^read/);
  assert.match(await read("/gamma/.fs/Notes/Other.md", { headers: { "X-Get-Meta": "true" } }), /^read/, "a meta read returns no content");
  assert.match(await read("/gamma/.fs/Notes/Other.md", { method: "PUT" }), /^read/, "writes are not the guard's");
  assert.match(await read("/gamma/.fs/Pics/a.png"), /^read/);
  assert.match(await read("/gamma/.fs/%E0%A4%A.md"), /^refused/, "an undecodable path is refused");
  assert.match(await read("http://other.test/gamma/.fs/Notes/Other.md"), /^read/);
  assert.deepEqual(W.__sbmcpBlocked, ["Notes/Other.md", "text/SHOWN.md", "Notes/Other Page.md", "/gamma/.fs/%E0%A4%A.md"]);
});

test("guard: every read of the space that passes is recorded with the revision of its answer, with a guard or without one", async () => {
  const { W, read } = guardWindow(null);
  assert.match(await read("/gamma/.fs/Notes/Page.md"), /^read/);
  assert.match(await read("/gamma/.fs/Notes/Missing.md"), /^read/);
  assert.match(await read("/gamma/.fs/Pics/a.png"), /^read/);
  assert.match(await read("/gamma/.fs/Notes/Other.md", { headers: { "X-Get-Meta": "true" } }), /^read/);
  assert.deepEqual(W.__sbmcpRead, [
    ["Notes/Page.md", '"e-Page.md"'],
    ["Notes/Missing.md", null],
    ["Pics/a.png", null],
  ]);
  const loads = parseLoads(JSON.stringify({ urls: [], read: W.__sbmcpRead }), "gamma");
  assert.deepEqual(loads.read, [
    { file: "Notes/Page.md", etag: '"e-Page.md"' },
    { file: "Notes/Missing.md", etag: null },
    { file: "Pics/a.png", etag: null },
  ]);
  assert.equal(parseLoads(JSON.stringify({ urls: [], read: null }), "gamma").read, undefined, "nothing recorded: no list");
  // A record that is not a path with a revision, or whose revision could not be read, is malformed: the render check refuses it.
  for (const read of [[["A.md"]], [[1, "x"]], ["A.md"], [["A.md", 5]], [["A.md", "?"]], "x", {}]) {
    assert.equal(parseLoads(JSON.stringify({ urls: [], read }), "gamma").readMalformed, true, JSON.stringify(read));
  }
  assert.equal(parseLoads(JSON.stringify({ urls: [], read: [["A.md", null]] }), "gamma").readMalformed, undefined);
});

test("guard: without `only`, only the block list is refused; with no guard nothing is; a guard left behind is removed first", async () => {
  const a = guardWindow({ block: ["Text/Shown.md"], only: null });
  assert.match(await a.read("/gamma/.fs/Notes/Other.md"), /^read/);
  assert.match(await a.read("/gamma/.fs/Text/Shown.md"), /^refused/);
  // A guard left behind by an interrupted call: the next begin restores the window's own fetch first.
  a.run(guardBeginJs("gamma", null, "B"));
  assert.equal(a.W.__sbmcpFetch, a.own, "never a guard around a guard");
  assert.match(await a.read("/gamma/.fs/Text/Shown.md"), /^read/, "no guard: nothing is refused");
  assert.deepEqual(a.W.__sbmcpBlocked, []);
  assert.equal(a.run(guardEndJs("B")), true);
  assert.equal(a.W.fetch, a.own);
  assert.equal(a.run(guardEndJs(null)), false, "nothing left to remove");
});

test("guard: calls that overlap: the end of a call that ran past its deadline leaves the guard of the call after it, and its reads are not recorded as that call's", async () => {
  const w = guardWindow({ block: ["Text/Shown.md"], only: null }, "A");
  const aBlocked = w.W.__sbmcpBlocked;
  // A's read is under way when B begins.
  const late = (w.W.fetch as typeof fetch)("/gamma/.fs/Notes/Late.md");
  w.run(guardBeginJs("gamma", { block: ["Text/Other.md"], only: null }, "B"));
  const bGuard = w.W.fetch;
  await late;
  assert.deepEqual(w.W.__sbmcpRead, [], "A's read that ended after B began is not B's");
  // A ends now: its end and its restore leave B's guard in place.
  assert.equal(w.run(guardEndJs("A")), false);
  assert.equal(w.W.fetch, bGuard);
  assert.match(await w.read("/gamma/.fs/Text/Other.md"), /^refused/, "B's guard still refuses");
  assert.deepEqual(w.W.__sbmcpBlocked, ["Text/Other.md"]);
  assert.deepEqual(aBlocked, []);
  // B ends: the window's own fetch again.
  assert.equal(w.run(guardEndJs("B")), true);
  assert.equal(w.W.fetch, w.own);
  // The restore scripts carry the same check, for the guard and for the shadow and the row filter.
  const restore = restoreScript("A");
  assert.ok(restore.includes(luaString(guardEndJs("A"))), "the guard is removed only while it is A's");
  assert.match(restore, /\nsbmcp_restore\(\[\[\nA\]\]\)\n/, "the shadow and the row filter are restored only while they are A's");
  assert.match(RESTORE_SCRIPT, /\nsbmcp_restore\(\)\n/, "without a token: whatever is installed");
  assert.match(restore, /if token ~= nil and _G\.__sbmcp_token ~= token then return false end/);
  const render = renderScript("gamma", "P", null, {}, "R");
  assert.match(render, /_G\.__sbmcp_token = token\n/);
  assert.match(render, /\nsbmcp_restore\(token\)\n/);
  assert.ok(render.includes(luaString(guardEndJs("R"))), "the render removes its own guard only");
});

test("scripts: the guard is installed before the timing begins, the guard is removed after the timing is read, and no page variables are refreshed", () => {
  const guard: Guard = { block: ["T.md"], only: ["Notes/Page.md"] };
  const render = renderScript("gamma", "Notes/Page", null, { text: "x", guard });
  const begin = render.indexOf("W.__sbmcpBlocked = blocked");
  assert.ok(begin > 0 && begin < render.indexOf("clearResourceTimings"), "guard, then timing");
  assert.ok(render.indexOf("getEntriesByType") < render.lastIndexOf("W.fetch = W.__sbmcpFetch"), "removed after the timing is read");
  assert.ok(render.lastIndexOf("W.fetch = W.__sbmcpFetch") < render.indexOf("if not ok then error(result) end"), "removed before an error is raised");
  assert.ok(!render.includes("file:changed"), "the render does not have the client compare page variables first (SilverBullet 3: docs/security.md, section 12)");
  const navigate = navigateScript("gamma", "Notes/Page", null, { guard });
  assert.ok(navigate.indexOf("W.__sbmcpBlocked = blocked") < navigate.indexOf("editor.navigate"));
  assert.match(RESTORE_SCRIPT, /W\.fetch = W\.__sbmcpFetch/, "the restore of a screenshot removes it");
  assert.deepEqual(parseLoads(JSON.stringify({ urls: [], blocked: ["A.md", "A.md"] }), "gamma").blocked, ["A.md"]);
  assert.deepEqual(blockedWarning({ files: [], full: false, entries: 0, blocked: ["A.md", "B.md"] }).length, 1);
  assert.deepEqual(blockedWarning({ files: [], full: false, entries: 0 }), []);
});

test("escape check: on SilverBullet 3 with findings in indexed text, a runtime reloads, reindexes and is probed once per state of the libraries; a failed probe keeps them blocking", async () => {
  const scripts: string[] = [];
  let probe: { indexed: unknown; preview: unknown } = { indexed: ESCAPED_PROBE, preview: ESCAPED_PROBE };
  const sb = {
    async lua(_token: string, _space: string, script: string) {
      if (script === REBOOT_SCRIPT) return scripts.push("reboot"), true;
      if (script === "return 1") return 1;
      if (script === REINDEX_SCRIPT) return scripts.push("reindex"), true;
      if (script === escapeProbeScript("Report")) return scripts.push("probe"), probe;
      if (script.includes("expandMarkdown")) return { markdown: "x", shim: false, loads: JSON.stringify({ full: false, urls: [], initiators: [] }) };
      throw new Error(`unexpected script: ${script.slice(0, 60)}`);
    },
  };
  const state = new State("Report", "scan");
  const s = state.space("gamma");
  s.release = "3.0.0";
  s.codeFingerprint = "f1";
  s.findings = [{ page: "P", line: 1, rule: "denied-name", detail: "", scope: "index" }];
  const config = { renderParallel: 1, renderTimeout: 60_000, indexWait: 0, reportPage: "Report" } as unknown as Config;
  const renderer = new Renderer({ sb: sb as unknown as SilverBullet, state, config, log: new Log("error", () => {}) });
  const user = { user: "alice", token: "t" } as Credential;
  const render = async () => {
    let escaped: boolean | undefined;
    await renderer.render(user, "gamma", "P", async (_deadline, facts) => {
      escaped = facts.indexEscaped;
      return { input: {}, verify: () => {} };
    });
    return escaped;
  };
  assert.equal(await render(), true);
  assert.deepEqual(scripts, ["reboot", "reindex", "probe"]);
  // The same state of the libraries: not checked again.
  assert.equal(await render(), true);
  assert.equal(scripts.length, 3);
  // A change in Library/ (a new fingerprint), with a probe that comes back unescaped: blocking, and the reason kept.
  s.codeFingerprint = "f2";
  probe = { indexed: "$", preview: ESCAPED_PROBE };
  assert.equal(await render(), false);
  assert.match(s.escapeWhy, /came back unescaped/);
  assert.match(state.renderBlock("gamma") ?? "", /not been verified to store escaped: the report page's probe value came back unescaped/);
  // Not tried again within the retry time.
  assert.equal(await render(), false);
  assert.equal(scripts.length, 6);
  // No findings in indexed text, or SilverBullet 2: no check at all.
  s.codeFingerprint = "f3";
  s.findings = [{ page: "P", line: 1, rule: "denied-name", detail: "", scope: "page" }];
  assert.equal(await render(), false);
  s.findings = [{ page: "P", line: 1, rule: "denied-name", detail: "", scope: "index" }];
  s.release = "2.12.1";
  assert.equal(await render(), false);
  assert.equal(scripts.length, 6);
});

test("escape check: a reboot of the runtime for the index wait clears what the check verified; the next render checks again", async () => {
  const scripts: string[] = [];
  let stale = false;
  const sb = {
    async lua(_token: string, _space: string, script: string) {
      if (script === REBOOT_SCRIPT) return scripts.push("reboot"), true;
      if (script === "return 1") return 1;
      if (script === REINDEX_SCRIPT) return scripts.push("reindex"), true;
      if (script === escapeProbeScript("Report")) return scripts.push("probe"), { indexed: ESCAPED_PROBE, preview: ESCAPED_PROBE };
      if (script === indexCheckScript(["P"])) return stale ? { count: 1, pages: ["P"] } : { count: 0, pages: [] };
      if (script.includes("expandMarkdown")) return { markdown: "x", shim: false, loads: JSON.stringify({ full: false, urls: [], initiators: [] }) };
      throw new Error(`unexpected script: ${script.slice(0, 60)}`);
    },
  };
  const state = new State("Report", "scan");
  const s = state.space("gamma");
  s.release = "3.0.0";
  s.codeFingerprint = "f1";
  s.findings = [{ page: "P", line: 1, rule: "denied-name", detail: "", scope: "index" }];
  const config = { renderParallel: 1, renderTimeout: 60_000, indexWait: 0, reportPage: "Report" } as unknown as Config;
  const renderer = new Renderer({ sb: sb as unknown as SilverBullet, state, config, log: new Log("error", () => {}) });
  const user = { user: "alice", token: "t" } as Credential;
  const render = () => renderer.render(user, "gamma", "P", async () => ({ input: {}, verify: () => {} }));
  await render();
  assert.deepEqual(scripts, ["reboot", "reindex", "probe"]);
  // A write the index does not take within the wait: the runtime is rebooted, and the escape is checked again.
  stale = true;
  state.recordWrite("gamma", "P");
  await render();
  assert.deepEqual(scripts, ["reboot", "reindex", "probe", "reboot", "reboot", "reindex", "probe"]);
});

test("escape check: the scripts use the documented reload and reindex commands, and read the report page's probe value", () => {
  assert.match(REBOOT_SCRIPT, /^system\.reboot\(\)/);
  assert.match(REINDEX_SCRIPT, /editor\.invokeCommand\("Space: Reindex"\)/);
  const probe = escapeProbeScript("MCP Server");
  assert.match(probe, new RegExp(`index\\.getObjectByRef\\(name, "page", name\\)`));
  assert.ok(probe.includes(INDEX_PROBE_KEY));
  assert.match(probe, /index\.previewProcessedObjects/);
});
