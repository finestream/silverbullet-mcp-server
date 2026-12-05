// The index-time transform of SilverBullet 3 (docs/security.md, section 10): with the page
// Library/Finestream/IndexEscape installed, a `${…}` in a value the index holds (frontmatter, a data
// block, an item, a task, a heading, a table row, a tagged paragraph, a link's snippet and alias, an inline attribute) is shown as
// text by a query, a template over query rows, Linked Mentions and Linked Tasks, in the expansion
// and in the editor; the page itself still evaluates its own; a library's transform for the same tag
// still runs; Library/ and the frontmatter of template pages are kept; without the page the same
// values run. Runs as alice on gamma with pages under EscapeCheck/, removed at the end; the
// bootstrap installs the escape page, and the control removes it for one step and puts it back.

import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { sb, T, S, ONLY_3, sleep, until } from "../lib/env.ts";
import { renderScript } from "../lib/lua.ts";
import { escapePage } from "../lib/transform.ts";
import { ESCAPE_PAGE } from "../../src/escape.ts";

const DIR = "EscapeCheck";
const PLANT = `${DIR}/Plant`;
const QUERY = `${DIR}/Query`;
const TARGET = `${DIR}/Target`;
const LINKER = `${DIR}/Linker`;
const TEMPLATE = `${DIR}/Template`;
const MINE = "Library/EscapeCheck/Mine";
const LIBDATA = "Library/EscapeCheck/Data";

/** Each value holds a sum: where it runs, the sum shows instead of the expression. */
const PLANT_TEXT = `---
fm: "front \${1+41} end"
---
# Plant

\`\`\`data
dv: "data \${1+42} end"
\`\`\`

\`\`\`#escapecheck
ov: "own \${1+48} end"
\`\`\`

* item \${1+43} end
* [ ] task \${1+44} end

## head \${1+45} end

| col |
|-----|
| cell \${1+46} end |

para \${1+47} end #escapetag
`;

const QUERY_TEXT = `# Query

\${query[[from o = index.objects("page") where o.name == "${PLANT}" select {fm = o.fm}]]}

\${query[[from o = index.objects("data") where o.page == "${PLANT}" select {dv = o.dv}]]}

\${query[[from o = index.objects("item") where o.page == "${PLANT}" select {name = o.name}]]}

\${query[[from o = index.objects("task") where o.page == "${PLANT}" select {name = o.name}]]}

\${query[[from o = index.objects("header") where o.page == "${PLANT}" and o.level == 2 select {name = o.name}]]}

\${query[[from o = index.objects("table") where o.page == "${PLANT}" select {col = o.col}]]}

\${query[[from o = index.objects("paragraph") where o.page == "${PLANT}" select {text = o.text}]]}

Rows: \${template.each(query[[from o = index.objects("item") where o.page == "${PLANT}"]], function(o) return o.name .. " | " end)}

\${query[[from o = index.objects("escapecheck") where o.page == "${PLANT}" select {ov = o.ov}]]}
`;

/** The values as the expansion and the editor show them with the escape page: the expression as text. */
const SHOWN_AS_TEXT = ["front &#36;{1+41} end", "data &#36;{1+42} end", "item &#36;{1+43} end", "task &#36;{1+44} end", "head &#36;{1+45} end", "cell &#36;{1+46} end", "para &#36;{1+47} end"];
/** The same values where they run. */
const RUN = ["front 42 end", "data 43 end", "item 44 end", "task 45 end", "head 46 end", "cell 47 end", "para 48 end"];

const lua = async (script: string) => {
  const r = await sb.lua(T.alice, S.gamma, script);
  assert.equal(r.status, 200, r.raw);
  return r.result;
};
const write = async (name: string, text: string) => {
  const r = await sb.write(T.alice, S.gamma, `${name}.md`, text);
  assert.ok([200, 201, 204].includes(r.status), `${name}: ${r.status}`);
};
const itemName = async () => (await lua(`index.awaitPendingChanges() local r = query[[from o = index.objects("item") where o.page == "${PLANT}" select o.name]] return r[1] or ""`)) as string;
/** Reloads the scripts and rebuilds the runtime's index, until the planted item is stored as `want`. */
const reindexUntil = async (want: string) => {
  await lua("system.loadScripts() return 1");
  await sleep(1000);
  await lua("system.loadScripts() return 1");
  await lua("index.reindexSpace() return 1");
  const r = await until(async () => (await itemName()) === want, 60000, 1000);
  assert.ok(r.value, `the item is stored as ${JSON.stringify(want)}, not ${JSON.stringify(await itemName())}`);
};
const expand = async (page: string) => (await lua(renderScript(page))) as string;
/** The text the editor shows of a page, Linked Mentions and Linked Tasks included: read at the top and, since the editor draws only what is in view, again scrolled to the end. */
const editorText = async (page: string, marker: string) => {
  await lua(`editor.navigate(${JSON.stringify(page)}) return 1`);
  const read = async () => (await lua(`return js.window.eval("document.body.innerText")`)) as string;
  let seen = "";
  const r = await until(async () => {
    const top = await read();
    await lua(`return js.window.eval("(() => { for (const e of document.querySelectorAll('.cm-scroller')) e.scrollTop = e.scrollHeight; return true; })()")`);
    await sleep(300);
    seen = top + "\n" + (await read());
    await lua(`return js.window.eval("(() => { for (const e of document.querySelectorAll('.cm-scroller')) e.scrollTop = 0; return true; })()")`);
    return seen.includes(marker) ? seen : "";
  }, 20000, 500);
  return r.value ?? seen;
};

before(async () => {
  if (ONLY_3) return;
  await write(MINE, '```space-lua\n-- boot: true\ntag.define { name = "task", transform = function(o) o.mine = "mine $ ran" return o end }\n```\n');
  await write(LIBDATA, "* library item ${1+50} kept\n");
  await write(TEMPLATE, '---\ntags: meta/template/page\nsuggestedName: "Inbox/${1+1}"\n---\nBody\n');
  await write(TARGET, "# Target\n");
  await write(LINKER, `see [[${TARGET}]] mention \${1+49} end and [[${TARGET}|alias \${1+53} end]]\n\n* [ ] linked task [[${TARGET}]] \${1+51} end\n\n* item [k: \${1+54} end] attributed\n`);
  await write(PLANT, PLANT_TEXT);
  await write(QUERY, QUERY_TEXT);
  await reindexUntil("item &#36;{1+43} end");
});

after(async () => {
  if (ONLY_3) return;
  await sb.write(T.admin, S.gamma, `${ESCAPE_PAGE}.md`, escapePage());
  for (const name of [PLANT, QUERY, TARGET, LINKER, TEMPLATE, MINE, LIBDATA]) await sb.remove(T.alice, S.gamma, `${name}.md`);
  await lua(`editor.navigate("index") return 1`);
  await lua("system.loadScripts() return 1");
  await sleep(1000);
  await lua("system.loadScripts() return 1");
});

test("escape: a query, a template over query rows show the planted values of frontmatter, a data block and indexed text as text, in the expansion", { skip: ONLY_3 }, async () => {
  const md = await expand(QUERY);
  for (const shown of SHOWN_AS_TEXT) assert.ok(md.includes(shown), `${shown} in:\n${md}`);
  for (const ran of RUN) assert.ok(!md.includes(ran), `${ran} ran:\n${md}`);
  assert.match(md, /Rows: item &#36;\{1\+43\} end \|/);
});

test("escape: the editor shows them as text too: the query tables, Linked Mentions and Linked Tasks", { skip: ONLY_3 }, async () => {
  const query = await editorText(QUERY, "para &#36;");
  for (const shown of SHOWN_AS_TEXT) assert.ok(query.includes(shown), `${shown} in:\n${query}`);
  for (const ran of RUN) assert.ok(!query.includes(ran), `${ran} ran:\n${query}`);
  const target = await editorText(TARGET, "mention &#36;");
  assert.ok(target.includes("mention &#36;{1+49} end"), `Linked Mentions:\n${target}`);
  assert.ok(target.includes("linked task") && target.includes("&#36;{1+51} end"), `Linked Tasks:\n${target}`);
  assert.ok(!target.includes("mention 50 end") && !target.includes("52 end"), target);
});

test("escape: the page itself is not changed: its own expressions still run there", { skip: ONLY_3 }, async () => {
  const md = await expand(PLANT);
  assert.ok(md.includes("item 44 end") && md.includes("head 46 end") && md.includes("cell 47 end"), md);
  assert.equal(await lua(`return space.readPage(${JSON.stringify(PLANT)})`), PLANT_TEXT);
});

test("escape: a library's own transform for the same tag still runs, and its result is escaped; Library/ and a template page's frontmatter are kept", { skip: ONLY_3 }, async () => {
  const r = (await lua(`return {
    task = (query[[from o = index.objects("task") where o.page == "${PLANT}" select {name = o.name, mine = o.mine}]])[1],
    lib = (query[[from o = index.objects("item") where o.page == "${LIBDATA}" select o.name]])[1],
    tpl = index.getObjectByRef("${TEMPLATE}", "page", "${TEMPLATE}").suggestedName,
    page = index.getObjectByRef("${PLANT}", "page", "${PLANT}").name,
  }`)) as Record<string, unknown>;
  assert.deepEqual(r, { task: { name: "task &#36;{1+44} end", mine: "mine &#36; ran" }, lib: "library item ${1+50} kept", tpl: "Inbox/${1+1}", page: PLANT });
});

test("escape: link objects are the relations, escaped (snippet and alias); an inline attribute is a field of its object, escaped; no attribute objects are indexed from a page", { skip: ONLY_3 }, async () => {
  // SilverBullet 3 stores no object under the tag `link`: index.objects("link") and getObjectByRef read the
  // `relation` objects and map them, so the transform of `relation` covers what a link shows.
  const r = (await lua(`index.awaitPendingChanges() return {
    links = query[[from o = index.objects("link") where o.page == "${LINKER}" and o.alias ~= nil select {alias = o.alias, snippet = o.snippet}]],
    items = query[[from o = index.objects("item") where o.page == "${LINKER}" and o.k ~= nil select o.k]],
    attributes = #query[[from o = index.objects("attribute") where o.page == "${LINKER}"]],
  }`)) as { links: Array<{ alias: string; snippet: string }>; items: string[]; attributes: number };
  assert.equal(r.links.length, 1, JSON.stringify(r));
  assert.equal(r.links[0].alias, "alias &#36;{1+53} end");
  assert.ok(r.links[0].snippet.includes("mention &#36;{1+49} end") && !r.links[0].snippet.includes("${"), r.links[0].snippet);
  assert.deepEqual(r.items, ["&#36;{1+54} end"]);
  assert.equal(r.attributes, 0);
});

test("[watch] escape: a data block with its own tag is not covered: a transform is defined per tag, and its tag is the block's (docs/security.md, section 10)", { skip: ONLY_3 }, async () => {
  const md = await expand(QUERY);
  assert.ok(md.includes("own 49 end"), md);
});

test("escape: the control: without the escape page the same values run; with it back, they are text again", { skip: ONLY_3 }, async () => {
  assert.equal((await sb.remove(T.admin, S.gamma, `${ESCAPE_PAGE}.md`)).status, 200);
  try {
    await reindexUntil("item ${1+43} end");
    const md = await expand(QUERY);
    for (const ran of RUN) assert.ok(md.includes(ran), `${ran} without the page:\n${md}`);
  } finally {
    await sb.write(T.admin, S.gamma, `${ESCAPE_PAGE}.md`, escapePage());
  }
  await reindexUntil("item &#36;{1+43} end");
  const again = await expand(QUERY);
  for (const shown of SHOWN_AS_TEXT) assert.ok(again.includes(shown), shown);
});
