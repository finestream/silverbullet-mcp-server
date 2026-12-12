// What the acceptance test (scripts/acceptance.ts, step 9) reads on the report page that the scan
// writes (src/scan.ts, `renderReport`). Kept apart from the script, which runs on import, so that
// scripts/acceptance.test.ts can hold these patterns to the lines the report really writes.

export type ReportCheck = { ok: boolean; what: string; detail: string };

/** The state line of the last full scan: `* Last full scan: <ISO time>, …` (`* Last scan:` before 0.10). */
export const LAST_SCAN = /^\* Last (?:full )?scan: (\d{4}-\d{2}-\d{2}T[^,]*|never)/m;

const first = (s: string, n = 300) => s.replace(/\s+/g, " ").slice(0, n);

/** The checks of the report page, with the line each one read. */
export function checkReport(page: string, text: string): ReportCheck[] {
  const scan = text.match(LAST_SCAN);
  return [
    { ok: /^\* Serving: yes/m.test(text), what: `${page}: serving`, detail: first(text.match(/^\* Serving:.*/m)?.[0] ?? "no Serving line") },
    { ok: scan !== null && scan[1] !== "never", what: `${page}: a scan has run`, detail: first(text.match(/^\* Last (?:full )?scan:.*/m)?.[0] ?? "no Last full scan line") },
    { ok: /^## Findings \(0\)/m.test(text), what: `${page}: no findings`, detail: first(text.match(/^## Findings \(\d+\)/m)?.[0] ?? "no Findings heading") },
    { ok: /^## Files that are not pages \(0\)/m.test(text), what: `${page}: no files outside the allowed-files list`, detail: first(text.match(/^## Files that are not pages \(\d+\)/m)?.[0] ?? "no heading") },
  ];
}
