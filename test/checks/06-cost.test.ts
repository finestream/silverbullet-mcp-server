// Cost figures as a smoke test: they go to the report as measurements; the
// assertions only catch an order-of-magnitude change (docs/security.md,
// section 5; docs/architecture.md, "Cost of a runtime").

import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { parser as mdParser } from "@lezer/markdown";
import { checkPage } from "../../src/filter/filter.ts";
import { shippedAllowlist } from "../../src/filter/allowlist.ts";
import { analyseShown } from "../../src/filter/shown.ts";
import { checkShownLimited, CheckTimeout, CHECK_TIMEOUT } from "../../src/filter/check.ts";
import { sb, T } from "../lib/env.ts";
import { current } from "../instance.ts";

const chunk = `## Section

A paragraph with a link to [[Some/Page]] and a reference \`${"${"}1 + 1}\` in a code span. Lorem ipsum dolor sit amet,
consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.

* an item with ${"${"}template.each(query[[from p = index.tag "page" where string.startsWith(p.name, "Agent/") limit 5]], templates.pageItem)}
* another item, plain
* [ ] a task

| a | b | c |
|---|---|---|
| 1 | 2 | 3 |
| 4 | 5 | ${"${"}2 * 3} |

\`\`\`lua
function example() return 1 end
\`\`\`

`;

function median(fn: () => unknown, runs = 30) {
  fn();
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

test("cost: the write filter checks a 50 KB page with ~200 directives in well under 100 ms", (t) => {
  let page = "";
  while (page.length < 50 * 1024) page += chunk;
  const allow = shippedAllowlist();
  const verdict = checkPage(page, allow);
  assert.ok(verdict.ok, "the benchmark page is accepted");
  const md = median(() => mdParser.parse(page));
  const full = median(() => checkPage(page, allow));
  const space = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };
  const shown = median(() => analyseShown(page, "Notes/Cost", allow, 10_000, space), 15);
  t.diagnostic(`measure: filter, 50 KB page, ${verdict.directives} directives = ${full.toFixed(1)} ms (markdown parse alone ${md.toFixed(1)} ms)`);
  t.diagnostic(`measure: filter and the check of what a page shows (the server's verdict), 50 KB page = ${shown.toFixed(1)} ms`);
  assert.ok(full < 100, `${full.toFixed(1)} ms per 50 KB page`);
});

/**
 * The shapes that cost the filter most (docs/facts/evaluation.md, section 4): each is checked as the
 * server checks a write, in the worker with the shipped time limit, and must end in a verdict within the
 * limit and its grace, or be refused as not checked in time; `calls` marks a shape that holds a call
 * off the allowlist, which must never be accepted.
 */
const fill = (unit: string, bytes: number) => unit.repeat(Math.ceil(bytes / unit.length));
const PLAIN = "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.\n\n";
const SHAPES: Array<{ name: string; page: string; calls?: boolean }> = [
  { name: "typical page, 50 KB", page: fill(chunk, 50 * 1024) },
  { name: "typical page, 1 MB", page: fill(chunk, 1024 * 1024) },
  { name: "10 000 small directives, 100 KB", page: fill("x ${1 + 2}\n", 100_000) },
  { name: "table of 5 000 rows with a directive each", page: "| a | b |\n|---|---|\n" + fill("| x | ${1 + 1} |\n", 100_000) },
  { name: "frontmatter of 5 000 keys", page: "---\n" + Array.from({ length: 5000 }, (_, i) => `k${i}: "v ${i}"`).join("\n") + "\n---\nbody\n" },
  { name: "chain of 500 page variables", page: Array.from({ length: 500 }, (_, i) => `\${v${i} = ${i === 0 ? '"x"' : `v${i - 1} .. "x"`}}`).join("\n") + "\n\n${v499}\n" },
  { name: "one string of 100 KB", page: '${"' + "x".repeat(100_000) + '" .. tostring(1)}\n', calls: true },
  { name: "joins of 5 000 literals", page: "${" + Array.from({ length: 5000 }, (_, i) => `"s${i}"`).join(" .. ") + "}\n" },
  { name: "global name of 200 000 characters", page: "${" + "a".repeat(200_000) + "(1)}\n", calls: true },
  { name: "3 000 nested parentheses around a call", page: "${" + "(".repeat(3000) + "tostring(1)" + ")".repeat(3000) + "}\n", calls: true },
  { name: "5 000 nested `not` before a call", page: "${" + "not ".repeat(5000) + "tostring(1)}\n", calls: true },
  { name: "member chain of 20 000", page: "${string" + ".a".repeat(20_000) + "(1)}\n", calls: true },
  { name: "2 000 directives nested in strings", page: '${"' + '${"'.repeat(2000) + '"}'.repeat(2000) + '"}\n' },
  { name: "200 000 unclosed ${", page: "${".repeat(200_000) },
  { name: "20 000 lines with an unclosed ${", page: fill("cost ${ not closed\n", 360_000) },
  { name: "20 000 image openers ![a](, 100 KB", page: "![a](".repeat(20_000) },
  { name: "50 000 link openers [[", page: "[[a".repeat(50_000) },
  { name: "50 000 backticks", page: "`a".repeat(50_000) },
  { name: "5 MB of text, no directive (beyond what an agent may write; the scan reads such pages)", page: fill(PLAIN, 5_000_000) },
  { name: "5 MB of text with a directive every 120 characters", page: fill(PLAIN + "x ${1 + 2}\n\n", 5_000_000) },
  { name: "20 000 unclosed baked markers <!--#lua", page: "<!--#lua 1\n".repeat(20_000) },
  { name: "20 000 unclosed attributes [k:", page: "x [k: v\n".repeat(20_000) },
  { name: "20 000 unclosed hashtags #[[", page: "x #[[a\n".repeat(20_000) },
  { name: "20 000 HTML blocks never closed", page: "<div>\nx\n".repeat(20_000) },
  { name: "20 000 footnote labels [^", page: "x [^a ".repeat(20_000) },
  { name: "5 000 code spans holding an unclosed ${", page: "top\n\n" + "`${` ".repeat(5_000) + "\n" },
  { name: "20 000 code spans holding an unclosed ${", page: "top\n\n" + "`${` ".repeat(20_000) + "\n" },
  { name: "10 000 code spans `${HOME}`", page: "top\n\n" + "Set `${HOME}` here. ".repeat(10_000) + "\n" },
];

test("cost: the shapes that cost the filter most end in a verdict within the shipped limit, or are refused as not checked in time; none that holds a call is accepted", async (t) => {
  const allow = shippedAllowlist();
  const space = { major: 3, libraryRoots: [], codeWidgets: [], customSyntax: [] };
  const wrong: string[] = [];
  for (const { name, page, calls } of SHAPES) {
    const t0 = performance.now();
    const verdict = await checkShownLimited(page, "Notes/Cost", allow, undefined, CHECK_TIMEOUT, space).then(
      (v) => (v.ok && v.exotic.length === 0 ? "accepted" : "refused"),
      (e: Error) => (e instanceof CheckTimeout ? "refused: not checked in time" : `error: ${e.message}`),
    );
    const ms = performance.now() - t0;
    t.diagnostic(`measure: filter, ${name} (${Math.round(page.length / 1024)} KB) = ${ms.toFixed(0)} ms, ${verdict}`);
    // A page over the limit ends soon after it, as not checked in time: the limit, the worker's grace to answer (250 ms), and a margin for a busy host.
    if (ms > CHECK_TIMEOUT + 250 + 500) wrong.push(`${name}: ${ms.toFixed(0)} ms, past the limit and its grace`);
    if (verdict.startsWith("error")) wrong.push(`${name}: ${verdict}`);
    if (calls && verdict === "accepted") wrong.push(`${name}: accepted`);
  }
  assert.deepEqual(wrong, []);
});

test("cost: memory of the SilverBullet container with its runtimes (from the container's cgroup; needs Docker)", async (t) => {
  const container = process.env.SB_CONTAINER ?? current().container;
  let bytes: number;
  try {
    bytes = Number(execFileSync("docker", ["exec", container, "cat", "/sys/fs/cgroup/memory.current"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim());
  } catch {
    return t.skip(`not measured: no Docker container ${container} reachable (SB_CONTAINER to name it)`);
  }
  const runtimes = (await sb.admin.runtimes(T.admin)).length;
  const mib = Math.round(bytes / 1048576);
  t.diagnostic(`measure: container memory with ${runtimes} runtime(s) = ${mib} MiB`);
  assert.ok(runtimes > 0, "at least one runtime is alive after the runtime checks");
  assert.ok(mib / runtimes < 1024, `${Math.round(mib / runtimes)} MiB per runtime: an order of magnitude above the 175 MiB measured on 2.12.1`);
});
