// The acceptance test's reading of the report page (scripts/acceptance-report.ts) against the page
// the scan really writes (src/scan.ts, `renderReport`): a change of wording there fails here, not in
// the acceptance run of a release.

import test from "node:test";
import assert from "node:assert/strict";
import { checkReport, LAST_SCAN } from "./acceptance-report.ts";
import { renderReport } from "../src/scan.ts";
import { State } from "../src/state.ts";
import type { Config } from "../src/config.ts";

const config = { reportPage: "MCP Server", scanUser: "scan", scanMode: "report", scanInterval: 3_600_000, scanIntervalNoHistory: 900_000, checkInterval: 15_000 } as unknown as Config;

function report(scanned: boolean): string {
  const state = new State("MCP Server", "scan");
  state.allowlist = state.credentials = state.accessList = { ok: true, problems: [] };
  const s = state.space("s");
  if (scanned) {
    s.lastScan = new Date("2026-12-12T10:00:00.000Z");
    s.transform = "present";
  }
  return renderReport("s", s, state, config, 0);
}

test("acceptance: the report page writes `* Last full scan:` and the acceptance test reads it", () => {
  const text = report(true);
  assert.match(text, /^\* Last full scan: 2026-12-12T10:00:00\.000Z, /m);
  const scan = checkReport("MCP Server", text).find((c) => c.what.endsWith("a scan has run"))!;
  assert.equal(scan.ok, true, scan.detail);
  assert.match(scan.detail, /^\* Last full scan: 2026-12-12T10:00:00\.000Z/);
});

test("acceptance: a report page before the first scan says `never`, which is not a scan", () => {
  const text = report(false);
  assert.match(text, /^\* Last full scan: never, /m);
  const scan = checkReport("MCP Server", text).find((c) => c.what.endsWith("a scan has run"))!;
  assert.equal(scan.ok, false);
});

test("acceptance: the older wording `* Last scan:` is still read; other lines that mention a scan are not", () => {
  assert.equal(LAST_SCAN.exec("* Last scan: 2026-01-02T03:04:05.000Z, 12 ms")?.[1], "2026-01-02T03:04:05.000Z");
  assert.equal(LAST_SCAN.exec("* Last check on change: 2026-01-02T03:04:05.000Z, 3 ms"), null);
  assert.equal(LAST_SCAN.exec("text * Last full scan: 2026-01-02T03:04:05.000Z"), null, "only at the start of a line");
});

test("acceptance: the other lines it reads are the report's own: serving, findings, files", () => {
  const text = report(true);
  const checks = checkReport("MCP Server", text);
  assert.deepEqual(
    checks.map((c) => c.what),
    ["MCP Server: serving", "MCP Server: a scan has run", "MCP Server: no findings", "MCP Server: no files outside the allowed-files list"],
  );
  // Each reads a line the report wrote (this bare state is not serving: no release named, no library; the check says so).
  assert.match(checks[0].detail, /^\* Serving: /);
  assert.equal(checks[0].ok, /^\* Serving: yes$/m.test(text));
  assert.equal(checks[2].detail, "## Findings (0)");
  assert.equal(checks[3].detail, "## Files that are not pages (0)");
  assert.equal(checkReport("MCP Server", text.replace(/^\* Serving: .*$/m, "* Serving: yes"))[0].ok, true);
});
