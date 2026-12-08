// The scan (docs/security.md, sections 7 and 8) and the transform check
// (section 10), as the technical user (`MCP_SCAN_USER`, default `scan`): which spaces are guarded,
// which release the instance runs and whether the space holds the shipped transform block of that
// release (CONFIG on SilverBullet 2, the escape page in Library/ on 3), which pages outside Library/ (and CONFIG on
// SilverBullet 2) hold code, which files are not pages; the report page per
// space; the quarantine when the operator chose it.

import { checkPage, codePlaces, FileIndex, isCodePlace, transclusionTargets, type TransclusionCheck, type Violation } from "./filter/filter.ts";
import { checkShownLimited, CheckTimeout, type ShownVerdict } from "./filter/check.ts";
import { compileAllowlist, type Allowlist } from "./filter/allowlist.ts";
import { pageNameOf, pathMatches, renderersWithoutRead, type AccessList, type Subject } from "./access.ts";
import { SbError, majorOf, type SilverBullet, type SbFile } from "./sb.ts";
import type { Config } from "./config.ts";
import { codeFiles, codeFingerprint, contentHash, type State, type SpaceState, type Finding, type FileFinding, type NameFinding, type PageRecord, type CodeRecord } from "./state.ts";
import type { Log } from "./log.ts";
import { checkLibrary, LIBRARY_PAGE } from "./proposal.ts";
import { libraryRoots, type VariableContext } from "./filter/variables.ts";
import { assetKind, INDEX_PROBE_KEY } from "./render.ts";
import { holdsExpression, namesWithExpression } from "./filter/names.ts";
import { isShippedPlug, librarySyntax, type LibrarySyntax } from "./filter/syntax.ts";
import { parser as mdParser } from "@lezer/markdown";
import { ESCAPE_PAGE, SHIPPED_ESCAPE } from "./escape.ts";

/** The rule of a page whose check did not end within the limit (docs/security.md, section 7). */
export const TIMEOUT_RULE = "timeout";

/** The index-time transform block, verbatim as in docs/security.md, section 10. The checks in test/ assert that. */
export const SHIPPED_TRANSFORM = `-- Shipped with the MCP server. Keep verbatim; the server checks for it at start.
local function confine(o)
  local page = string.match(o.ref, "^(.*)@%d+$") or ""
  if page == "CONFIG" or string.startsWith(page, "Library/") then return o end
  if o.script then o.script = "-- not loaded: outside CONFIG and Library/" end
  if o.style then o.style = "/* not loaded: outside CONFIG and Library/ */" end
  return o
end
tag.define { name = "space-lua", transform = confine }
tag.define { name = "space-style", transform = confine }`;

/** The major release since which SilverBullet runs space-lua and space-style from Library/ only (docs/facts/execution-model.md, section 8). */
export const LIBRARY_ONLY_SINCE = 3;

/** Whether a page holds the shipped block (by default the one of SilverBullet 2), verbatim, inside a space-lua fence. */
export function hasTransform(configSource: string, block: string = SHIPPED_TRANSFORM): boolean {
  const src = configSource.replace(/\r\n/g, "\n");
  const tree = mdParser.parse(src);
  let found = false;
  tree.iterate({
    enter(n) {
      if (found || n.name !== "FencedCode") return;
      const info = n.node.getChild("CodeInfo");
      const lang = info ? src.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (lang !== "space-lua") return;
      const body = src.slice(n.from, n.to);
      if (body.includes(block)) found = true;
    },
  });
  return found;
}

export type AllowedFile = { space: string; path: string };

/** How long after its time of change a page read counts as racy (`PageRecord.racy`): a write in the same instant could keep time and size. */
export const RACY_MS = 2000;
/** How many paths the history still names, already read, a check on change reads again: the ones read longest ago. */
export const SUSPECTS_AGAIN = 32;

/** What a check of pages shares in one pass (`Scanner.pass`). */
type Pass = { space: string; token: string; s: SpaceState; allow: Allowlist; variables: VariableContext; index: FileIndex; context: string };

/** What one check on change did: files listed, files read, pages whose content changed, the history's state, milliseconds. */
export type ChangeSummary = { listed: number; read: number; changed: number; history: SpaceState["history"]; ms: number };

/** The pages a scan checks: outside the code places, not the report page. */
function pagesOf(files: readonly SbFile[], s: SpaceState, reportPage: string): SbFile[] {
  const report = `${reportPage}.md`;
  return files.filter((f) => f.name.endsWith(".md") && f.name !== report && !isCodePlace(pageNameOf(f.name), s.libraryOnly));
}

/** The allowed-files list: `space path` per line, `*` for every space; a path is a file or a folder ending in `/`. */
export function parseAllowedFiles(text: string): { value: AllowedFile[]; problems: string[] } {
  const value: AllowedFile[] = [];
  const problems: string[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) return;
    const sp = line.indexOf(" ");
    if (sp === -1) {
      problems.push(`line ${i + 1}: expected "space path"`);
      return;
    }
    value.push({ space: line.slice(0, sp), path: line.slice(sp + 1).trim() });
  });
  return { value, problems };
}

export type ScanDeps = {
  sb: SilverBullet;
  state: State;
  config: Config;
  log: Log;
  scanToken: () => string | null;
  /** The spaces to start discovery from: every default space of the credentials file. */
  seedSpaces: () => string[];
  allowlist: () => Allowlist | null;
  allowedFiles: () => AllowedFile[];
  /** The access list and the users of the credentials file, for the transclusion rule; without them it is not checked. */
  accessList?: () => AccessList | null;
  subjects?: () => readonly Subject[];
  /** The server's version, which the review library must have. */
  version: string;
};

/** `blocking`: the findings that block rendering in their space (all but those of scope `page`, state.ts). */
export type ScanSummary = { spaces: string[]; findings: number; blocking: number; files: number; unguarded: string[]; missingTransform: string[]; ms: number };

export class Scanner {
  private readonly d: ScanDeps;

  constructor(d: ScanDeps) {
    this.d = d;
  }

  /**
   * The configured list; otherwise every space prefix of the instance the scan user can see, from
   * the `/.config` of any reachable space. Without a token: the default spaces of the credentials
   * file and the spaces seen before, so that each is reported as unguarded.
   */
  async discover(token: string | null): Promise<string[]> {
    if (this.d.config.spaces.length) return [...this.d.config.spaces].sort();
    const known = new Set<string>([...this.d.seedSpaces(), ...this.d.state.spaces.keys()]);
    if (!token) return [...known].sort();
    for (const space of [...known]) {
      try {
        const cfg = await this.d.sb.config(token, space);
        for (const p of cfg.spacePrefixes) known.add(p.replace(/^\//, ""));
        break;
      } catch {}
    }
    return [...known].sort();
  }

  /**
   * Reads the roots of the libraries of one space again, as a scan does (`readLibraryRoots`), when the
   * pages they were read from changed (State.currentVariableContext); nothing else of the scan. A
   * scan that runs does it anyway; one at a time per space.
   */
  async rereadRoots(space: string): Promise<void> {
    const { state, sb } = this.d;
    const token = this.d.scanToken();
    if (!token || state.scanning || this.rereading.has(space)) return;
    this.rereading.add(space);
    try {
      const s = state.space(space);
      const generation = s.libraryGeneration;
      const files = await sb.list(token, space);
      await this.readLibraryRoots(space, token, s, files);
      if (s.libraryGeneration !== generation) {
        s.libraryRoots = null;
        s.libraryRootsUnknown = "a page in CONFIG or Library/ changed while the roots were read";
      }
    } finally {
      this.rereading.delete(space);
    }
  }
  private readonly rereading = new Set<string>();

  /**
   * One full scan over every space, or over `only` and the spaces not seen before; updates the state
   * and writes the report pages.
   */
  async run(opts: { only?: readonly string[] } = {}): Promise<ScanSummary> {
    const t0 = performance.now();
    const { state, log } = this.d;
    if (state.scanning) throw new Error("a scan is already running");
    state.scanning = true;
    const summary: ScanSummary = { spaces: [], findings: 0, blocking: 0, files: 0, unguarded: [], missingTransform: [], ms: 0 };
    try {
      const token = this.d.scanToken();
      for (const space of await this.discover(token)) {
        if (opts.only && !opts.only.includes(space) && state.spaces.has(space)) continue;
        const s = state.space(space);
        summary.spaces.push(space);
        if (!token) {
          s.guarded = false;
          s.unguardedReason = `the credentials file has no line for the technical user "${this.d.config.scanUser}"`;
          summary.unguarded.push(space);
          continue;
        }
        try {
          await this.scanSpace(space, token, s);
        } catch (e) {
          log.error("scan.space.failed", { space, error: (e as Error).message });
          s.guarded = false;
          s.unguardedReason = `the scan failed: ${(e as Error).message}`;
        }
        if (!s.guarded) summary.unguarded.push(space);
        if (s.guarded && s.transform !== "present") summary.missingTransform.push(space);
        summary.findings += s.findings.length;
        summary.blocking += s.findings.filter((f) => f.scope !== "page").length; // `index` too: whether a runtime leaves them out is decided per render
        summary.files += s.files.length;
      }
    } finally {
      state.scanning = false;
    }
    summary.ms = Math.round(performance.now() - t0);
    log.info("scan.done", { ...summary });
    return summary;
  }

  /** `again`: when more was written during the scan than it can take into account (State.scanEnd), whether it scans once more. */
  private async scanSpace(space: string, token: string, s: SpaceState, again = true): Promise<void> {
    const { sb, config, log } = this.d;
    const t0 = performance.now();
    let readOnly: boolean;
    try {
      readOnly = (await sb.config(token, space)).readOnly;
    } catch (e) {
      s.guarded = false;
      s.unguardedReason = e instanceof SbError && (e.status === 403 || e.status === 401) ? `the user "${this.d.config.scanUser}" is not a member of the space` : `cannot read the space's configuration: ${(e as Error).message}`;
      return;
    }
    if (readOnly) {
      s.guarded = false;
      s.unguardedReason = `the user "${this.d.config.scanUser}" is a read member; it must be a write member to write the report page`;
      return;
    }
    s.guarded = true;
    s.unguardedReason = null;

    // The index-time transform of the release. On SilverBullet 2 the block in CONFIG keeps code out of
    // the index: only CONFIG counts, since 2 does not run Library/Config before the initial index, so
    // a block there (as a downgrade leaves it) comes too late. On 3 the escape page in Library/ stores
    // `$` escaped in the index. On a release that cannot be told both are required, and CONFIG is
    // checked as on 3.
    try {
      s.release = await sb.version(token, space);
    } catch (e) {
      // A failure says nothing about the release: the last one named still holds.
      log.warn("scan.release.failed", { space, error: (e as Error).message, release: s.release });
    }
    const major = majorOf(s.release);
    s.libraryOnly = major === null || major >= LIBRARY_ONLY_SINCE;
    const needed: Array<{ page: string; block: string }> = [];
    if (major === null || major < LIBRARY_ONLY_SINCE) needed.push({ page: "CONFIG", block: SHIPPED_TRANSFORM });
    if (s.libraryOnly) needed.push({ page: ESCAPE_PAGE, block: SHIPPED_ESCAPE });
    const missing: string[] = [];
    for (const { page, block } of needed) {
      try {
        const r = await sb.read(token, space, `${page}.md`);
        if (!hasTransform(r.body.toString("utf8"), block)) missing.push(page);
      } catch (e) {
        if (e instanceof SbError && e.status === 404) missing.push(page);
        else throw e;
      }
    }
    s.transform = missing.length ? "missing" : "present";
    s.transformMissing = missing;

    // The review library, for the proposal tools; a page that cannot be read refuses them only.
    try {
      const page = await sb.read(token, space, `${LIBRARY_PAGE}.md`);
      s.library = checkLibrary(page.body.toString("utf8"), this.d.version);
    } catch (e) {
      if (e instanceof SbError && e.status === 404) s.library = checkLibrary(null, this.d.version);
      else s.library = { version: null, format: null, problem: `the library page ${LIBRARY_PAGE} cannot be read: ${(e as Error).message}` };
    }

    // Pages outside the code places, and files that are not pages. What is written through the server
    // while the scan reads is re-applied when it ends (State.scanEnd), and so is what a check on change finds.
    const start = this.d.state.scanStart(space);
    // The history from here on is what the checks on change compare from (src/changes.ts).
    const history = await this.historyHead(space, token, s);
    // A change in the libraries found before this point is judged by this scan.
    const generation = s.libraryGeneration;
    const files = await sb.list(token, space);
    await this.readLibraryRoots(space, token, s, files);
    const pass = this.pass(space, token, s, files);
    const findings: Finding[] = [];
    const names: NameFinding[] = [];
    const quarantined: string[] = [];
    let pagesChecked = 0;
    let pagesSkipped = 0;
    const transcludes = new Map<string, string[]>();
    const cutters = new Set<string>();
    /** The pages whose code was taken for code, by file: judged again if a page turns out to cut them. */
    const codeTaken = new Map<string, string>();
    const seen = new Set<string>();
    /** The last log entry when the scan read each page: what a write or a check logged before it is older than the read. */
    const readAt = new Map<string, number>();
    for (const f of pagesOf(files, s, config.reportPage)) {
      if (!pass) break; // without a valid allowlist the filter has nothing to decide with; the server refuses to serve anyway
      seen.add(f.name);
      pagesChecked++;
      const page = pageNameOf(f.name);
      readAt.set(page, this.d.state.currentSeq());
      const r = await this.checkPage(pass, f, false);
      if (!r) continue;
      if (r.reused) pagesSkipped++;
      if (r.quarantined) quarantined.push(page);
      s.pages.set(f.name, r.record);
      if (r.record.targets.length) transcludes.set(page, r.record.targets);
      if (r.record.cuts) cutters.add(page);
      if (r.record.codeTaken) codeTaken.set(f.name, page);
      findings.push(...r.record.findings);
      names.push(...r.record.names);
    }
    // A page that another transcludes by position or line may be shown cut: its code is judged (exotic.ts).
    const cutPages = [...new Set([...cutters].flatMap((p) => transcludes.get(p) ?? []))];
    for (const file of cutPages) {
      const page = codeTaken.get(file);
      const f = files.find((x) => x.name === file);
      if (page === undefined || !f || !pass) continue;
      readAt.set(page, this.d.state.currentSeq());
      const r = await this.checkPage({ ...pass, variables: { ...pass.variables, cutPages } }, f, true);
      if (!r) continue;
      s.pages.set(file, r.record);
      for (let i = findings.length - 1; i >= 0; i--) if (findings[i].page === page) findings.splice(i, 1);
      findings.push(...r.record.findings);
    }
    for (const file of [...s.pages.keys()]) if (!seen.has(file)) s.pages.delete(file);
    if (!this.d.state.scanEnd(space, start, findings, transcludes, cutters, names, readAt)) {
      log.warn("scan.stale", { space });
      if (again) return this.scanSpace(space, token, s, false);
    }
    if (history !== undefined && s.historyBase === null) s.historyBase = history;
    if (s.libraryPending !== null && s.libraryPending <= generation) s.libraryPending = null;
    s.files = this.nonPages(space, files, s);
    s.quarantined = quarantined;
    s.lastScan = new Date();
    s.scanMs = Math.round(performance.now() - t0);
    s.pagesChecked = pagesChecked;
    s.pagesSkipped = pagesSkipped;
    await this.writeReport(space, token, s, files.length);
  }

  /**
   * Whether the space keeps a revision history, and its newest commit (undefined: none to compare from).
   * A failure to ask says nothing: the history is then unknown, which the schedule takes for off.
   */
  private async historyHead(space: string, token: string, s: SpaceState): Promise<string | undefined> {
    try {
      const log = await this.d.sb.revisionLog(token, space);
      s.history = log && log.head ? "on" : "off";
      if (!log || !log.head) s.historyBase = null;
      // What the history names now is read by this scan, after this answer.
      const now = Date.now();
      s.suspects = new Map((log?.head ? log.uncommitted : []).map((p) => [p, now]));
      return log?.head ?? undefined;
    } catch (e) {
      this.d.log.warn("scan.history.failed", { space, error: (e as Error).message });
      s.history = "unknown";
      s.historyBase = null;
      s.suspects.clear();
      return undefined;
    }
  }

  /** The files of a listing that are not pages, outside the code places and the allowed-files list. */
  private nonPages(space: string, files: readonly SbFile[], s: SpaceState): FileFinding[] {
    const allowed = this.d.allowedFiles().filter((a) => a.space === space || a.space === "*");
    return files
      .filter((f) => !isCodePlace(pageNameOf(f.name), s.libraryOnly) && !f.name.endsWith(".md") && !allowed.some((a) => pathMatches(a.path, f.name)))
      .map((f) => ({ file: f.name, contentType: f.contentType, size: f.size }));
  }

  /**
   * What every page check of one pass shares: the allowlist, the libraries' context, the listing's index,
   * and the key of all of it (`PageRecord.context`). null without a valid allowlist.
   */
  private pass(space: string, token: string, s: SpaceState, files: readonly SbFile[]): Pass | null {
    const allow = this.d.allowlist();
    if (!allow) return null;
    const syntax = s.libraryRoots !== null ? s.librarySyntax : null;
    const variables: VariableContext = { major: majorOf(s.release), libraryRoots: s.libraryRoots, rootsUnknown: s.libraryRootsUnknown, codeWidgets: syntax?.codeWidgets ?? null, customSyntax: syntax?.customSyntax ?? null };
    const acl = this.d.accessList?.() ?? null;
    const context = contentHash(
      JSON.stringify({
        allow: allow.entries,
        variables,
        libraryOnly: s.libraryOnly,
        acl: acl ? acl.entries.map((e) => [e.subject, e.space, e.path, [...e.rights].sort().join("")]) : null,
        subjects: this.d.subjects?.() ?? [],
        timeout: this.d.config.checkTimeout,
        mode: this.d.config.scanMode,
      }),
    );
    return { space, token, s, allow, variables, index: new FileIndex(files.map((f) => f.name)), context };
  }

  /**
   * Reads a page and checks it, unless its content and the context of the pass are those of the
   * record: then the record stands (`reused`). `cut`: the page is transcluded by position or line
   * (`pass.variables.cutPages` names it), so its code is judged.
   */
  private async checkPage(pass: Pass, f: SbFile, cut: boolean): Promise<{ record: PageRecord; reused: boolean; quarantined: boolean } | null> {
    const { sb, config, log } = this.d;
    const { space, token, s, allow, index } = pass;
    const page = pageNameOf(f.name);
    const context = cut ? `${pass.context}\u0000cut` : pass.context;
    const readAt = Date.now();
    let read: Awaited<ReturnType<SilverBullet["read"]>>;
    try {
      read = await sb.read(token, space, f.name);
    } catch (e) {
      // Listed, and gone when read (deleted in between, or not yet served): nothing to check now; the next check sees it again.
      if (e instanceof SbError && e.status === 404) return null;
      throw e;
    }
    const hash = contentHash(read.body);
    const racy = f.lastModified > readAt - RACY_MS;
    const prev = s.pages.get(f.name);
    if (prev && prev.hash === hash && prev.context === context && lookupsHold(prev, index) && !(config.scanMode === "quarantine" && prev.findings.length)) {
      return { record: { ...prev, lastModified: f.lastModified, size: f.size, racy }, reused: true, quarantined: false };
    }
    const source = read.body.toString("utf8");
    const record: PageRecord = { lastModified: f.lastModified, size: f.size, hash, context, findings: [], names: [], targets: [], cuts: false, codeTaken: false, racy };
    if (holdsExpression(page)) record.names.push({ page, line: 0, name: page });
    for (const n of namesWithExpression(source)) record.names.push({ page, line: n.line, name: n.name });
    const transclusion = this.transclusionCheck(space, page, index);
    let verdict: ShownVerdict;
    try {
      verdict = await checkShownLimited(source, page, allow, transclusion, config.checkTimeout, pass.variables);
    } catch (e) {
      if (!(e instanceof CheckTimeout)) throw e;
      // Undecidable within the limit: a finding on the whole page (line 0), never quarantined,
      // since the neutralised page could not be checked either. A timeout may pass (a busy host): the
      // record keeps no hash, so the next full scan checks the page again.
      record.hash = "";
      record.findings.push({ page, line: 0, rule: TIMEOUT_RULE, detail: e.message, scope: "space" });
      log.warn("scan.timeout", { space, page, size: source.length });
      return { record, reused: false, quarantined: false };
    }
    // What the page transcludes, for the pages that render-note leaves out through a transclusion (state.ts).
    const targets = new Set<string>();
    const lookups = new Set<string>();
    for (const t of verdict.transclusions) {
      for (const target of transclusionTargets(t.raw, page, t.image)) {
        targets.add(target.path);
        if (!target.lookup) continue;
        lookups.add(target.path);
        for (const other of index.others(target.path)) targets.add(other);
      }
    }
    record.targets = [...targets];
    if (lookups.size) {
      record.lookups = [...lookups];
      record.lookupKey = lookupKey(record.lookups, index);
    }
    record.cuts = verdict.exotic.some((x) => x.id === "partial-transclusion");
    record.codeTaken = verdict.codeIsCode;
    if (verdict.ok) return { record, reused: false, quarantined: false };
    if (config.scanMode === "quarantine") {
      const neutralised = quarantine(source, verdict.findings, { breakOpeners: true });
      // The neutralised page must pass the filter itself; otherwise it stays a finding.
      if (await checkShownLimited(neutralised, page, allow, transclusion, config.checkTimeout, pass.variables).then((v) => v.ok, () => false)) {
        try {
          await sb.write(token, space, f.name, neutralised, { ifMatch: read.etag ?? undefined });
          log.warn("scan.quarantined", { space, page, violations: verdict.findings.length });
          // The page changed: the next check reads it again.
          return { record: { ...record, hash: "" }, reused: false, quarantined: true };
        } catch (e) {
          log.error("scan.quarantine.failed", { space, page, error: (e as Error).message });
        }
      } else {
        log.error("scan.quarantine.failed", { space, page, error: "the neutralised page still holds code" });
      }
    }
    for (const v of verdict.findings) record.findings.push({ page, line: v.line, rule: v.rule, detail: v.detail, scope: v.scope, ...(v.variable ? { variable: true } : {}) });
    return { record, reused: false, quarantined: false };
  }

  /**
   * The check on change of one space (docs/security.md, section 7; src/changes.ts): the listing is compared
   * with the records of the last checks, and the pages that are new, have another time of change or size,
   * were read too soon after a change (`racy`), or that the revision history names as changed since the
   * last commit compared from (or not committed), are read; those whose content changed are checked. What
   * a check finds counts at once. A change in `CONFIG`, `Library/` or a plug asks for a full scan
   * (`requestScan`), since every page is judged against the libraries. Returns what it did.
   */
  async checkChanges(space: string, requestScan: (space: string) => void): Promise<ChangeSummary> {
    const { sb, state, config, log } = this.d;
    const t0 = performance.now();
    const out: ChangeSummary = { listed: 0, read: 0, changed: 0, history: "unknown", ms: 0 };
    const token = this.d.scanToken();
    const s = state.spaces.get(space);
    if (!token || !s || !s.guarded || s.lastScan === null) return out;
    const before = JSON.stringify([s.findings, s.names, s.files]);
    const suspects = new Set<string>();
    // The history first, then the listing: a change after the history was asked is in the listing, or in the next check.
    let full = false;
    let head: string | null = null;
    try {
      const histLog = await sb.revisionLog(token, space);
      if (histLog && histLog.head) {
        s.history = "on";
        head = histLog.head;
        for (const p of histLog.uncommitted) suspects.add(p);
        if (s.historyBase === null) full = true;
        else if (s.historyBase !== head || histLog.uncommitted.length) {
          const range = await sb.revisionRange(token, space, s.historyBase);
          if (range === null) full = true;
          else for (const p of range) suspects.add(p);
        }
      } else {
        s.history = "off";
        s.historyBase = null;
      }
    } catch (e) {
      // The history does not answer (403, 5xx, a timeout): the check fails, so that a render is refused
      // rather than judged on the listing alone. With no commit to compare from, the next check asks for a full scan.
      log.warn("check.history.failed", { space, error: (e as Error).message });
      s.history = "unknown";
      s.historyBase = null;
      throw e;
    }
    // A path the history names anew is read now; one it went on naming since a check read it, a few at a time.
    for (const p of [...s.suspects.keys()]) if (!suspects.has(p)) s.suspects.delete(p);
    const again = [...s.suspects].sort((a, b) => a[1] - b[1]).slice(0, SUSPECTS_AGAIN).map(([p]) => p);
    const due = new Set([...[...suspects].filter((p) => !s.suspects.has(p)), ...again]);
    const readAt = Date.now();
    out.history = s.history;
    const files = await sb.list(token, space);
    out.listed = files.length;

    // CONFIG, Library/ and the plugs: what every page is judged against.
    const code = codeFiles(files);
    let libraryChanged = code.length !== s.code.size || code.some((f) => {
      const known = s.code.get(f.name);
      return !known || known.lastModified !== f.lastModified || known.size !== f.size;
    });
    if (!libraryChanged) {
      for (const f of code) {
        const known = s.code.get(f.name);
        if (!due.has(f.name) || !known || known.hash === null) continue;
        out.read++;
        if (contentHash((await sb.read(token, space, f.name)).body) !== known.hash) {
          libraryChanged = true;
          break;
        }
      }
    }
    if (libraryChanged) {
      log.info("check.library.changed", { space });
      state.libraryChangedOutside(space);
      requestScan(space);
    }

    const pass = this.pass(space, token, s, files);
    const pages = pagesOf(files, s, config.reportPage);
    const listed = new Set(pages.map((f) => f.name));
    for (const file of [...s.pages.keys()]) {
      if (listed.has(file)) continue;
      s.pages.delete(file);
      state.applyCheck(space, pageNameOf(file), { findings: [], names: [], targets: [], cuts: false }, file);
    }
    if (pass) {
      const cutBefore = new Set(state.variableContext(space).cutPages ?? []);
      const changed = new Set<string>();
      for (const f of pages) {
        const rec = s.pages.get(f.name);
        if (rec && rec.lastModified === f.lastModified && rec.size === f.size && !rec.racy && !due.has(f.name) && lookupsHold(rec, pass.index)) continue;
        out.read++;
        const cut = cutBefore.has(f.name);
        const r = await this.checkPage(cut ? { ...pass, variables: { ...pass.variables, cutPages: [...cutBefore] } } : pass, f, cut);
        if (!r) {
          if (s.pages.delete(f.name)) state.applyCheck(space, pageNameOf(f.name), { findings: [], names: [], targets: [], cuts: false }, f.name);
          continue;
        }
        s.pages.set(f.name, r.record);
        // A record that stands, while what the space holds for the page differs from it (a scan that ended
        // meanwhile kept an older verdict): the record's verdict is applied again.
        if (r.reused && sameVerdict(s, pageNameOf(f.name), r.record)) continue;
        if (!r.reused) changed.add(f.name);
        state.applyCheck(space, pageNameOf(f.name), r.record);
      }
      // A page that now cuts another, or no longer does: the code of what it transcludes is judged again.
      const cutAfter = new Set(state.variableContext(space).cutPages ?? []);
      for (const file of new Set([...cutBefore, ...cutAfter])) {
        if (cutBefore.has(file) === cutAfter.has(file) || changed.has(file)) continue;
        const f = files.find((x) => x.name === file);
        const rec = s.pages.get(file);
        if (!f || !rec || (!rec.codeTaken && !cutBefore.has(file))) continue;
        out.read++;
        const cut = cutAfter.has(file);
        const r = await this.checkPage(cut ? { ...pass, variables: { ...pass.variables, cutPages: [...cutAfter] } } : pass, f, cut);
        if (!r) continue;
        s.pages.set(file, r.record);
        state.applyCheck(space, pageNameOf(file), r.record);
      }
      out.changed = changed.size;
    }
    // Read now: last in the order the next checks read them again in.
    for (const p of due) {
      s.suspects.delete(p);
      s.suspects.set(p, readAt);
    }
    if (head !== null && !full) s.historyBase = head;
    s.files = this.nonPages(space, files, s);
    s.lastCheck = new Date();
    s.checkMs = Math.round(performance.now() - t0);
    s.pagesChanged = out.changed;
    if (full) {
      // No commit to compare from, or not the one known: every page is read by a full scan, from the newest commit on.
      s.historyBase = null;
      requestScan(space);
    }
    if (JSON.stringify([s.findings, s.names, s.files]) !== before) await this.writeReport(space, token, s, files.length);
    out.ms = s.checkMs;
    return out;
  }

  /**
   * The roots the libraries of the space define (src/filter/variables.ts), from the `space-lua` of every
   * page in `Library/` and of `CONFIG` (code on SilverBullet 2), read as the scan user, on every release;
   * with the listing they were read from (`codeFingerprint`), which the tools compare before relying on them. A page that cannot be read or parsed
   * leaves them unknown, which refuses every page variable in the space, and every directive in code
   * that reads a name.
   */
  private async readLibraryRoots(space: string, token: string, s: SpaceState, files: SbFile[]) {
    s.libraryRoots = null;
    s.codeFingerprint = null;
    s.librarySyntax = null;
    // What the check on change compares the listing with; the hashes of the pages read follow below.
    s.code = new Map<string, CodeRecord>(codeFiles(files).map((f) => [f.name, { lastModified: f.lastModified, size: f.size, hash: null }]));
    const roots = new Set<string>();
    const hashes = new Map<string, string>();
    // The code widgets and custom syntax (src/filter/syntax.ts): a plug that SilverBullet does not ship leaves them unknown.
    let syntax: LibrarySyntax | null = { codeWidgets: [], customSyntax: [] };
    let syntaxUnknown = "";
    const declared = this.d.config.declaredPlugs ?? new Map<string, string[]>();
    const plug = files.find((f) => f.name.endsWith(".plug.js") && !isShippedPlug(f) && !declared.has(f.name));
    if (plug) {
      syntax = null;
      syntaxUnknown = `${plug.name} is a plug, whose code widgets and syntax the filter does not read, and the operator has not declared it (MCP_DECLARED_PLUGS)`;
    } else {
      // What the operator declares for the plugs the space holds.
      for (const f of files) if (f.name.endsWith(".plug.js") && !isShippedPlug(f)) syntax.codeWidgets.push(...declared.get(f.name)!);
    }
    for (const f of files) {
      // Every place code runs from on either release: CONFIG runs on SilverBullet 2.
      if (!f.name.endsWith(".md") || !isCodePlace(pageNameOf(f.name), false)) continue;
      let source: string;
      try {
        const body = (await this.d.sb.read(token, space, f.name)).body;
        hashes.set(f.name, contentHash(body));
        const known = s.code.get(f.name);
        if (known) known.hash = contentHash(body);
        source = body.toString("utf8");
      } catch (e) {
        s.libraryRootsUnknown = `${pageNameOf(f.name)} cannot be read: ${(e as Error).message}`;
        this.d.log.warn("scan.library.unreadable", { space, page: pageNameOf(f.name), error: (e as Error).message });
        return;
      }
      const r = libraryRoots(source);
      if ("error" in r) {
        s.libraryRootsUnknown = `${pageNameOf(f.name)}: ${r.error}`;
        this.d.log.warn("scan.library.unparsed", { space, page: pageNameOf(f.name), error: r.error });
        return;
      }
      for (const root of r.roots) roots.add(root);
      if (syntax) {
        const found = librarySyntax(source, isShippedPlug(f));
        if ("error" in found) {
          syntax = null;
          syntaxUnknown = `${pageNameOf(f.name)}: ${found.error}`;
        } else {
          syntax.codeWidgets.push(...found.codeWidgets);
          syntax.customSyntax.push(...found.customSyntax);
        }
      }
    }
    s.libraryRoots = [...roots].sort();
    s.libraryRootsUnknown = "";
    // Languages the operator declares harmless are no code widget to the filter: a fence in one passes.
    const harmless = this.d.config.harmlessWidgets ?? [];
    if (syntax && harmless.length) syntax.codeWidgets = syntax.codeWidgets.filter((l) => !harmless.includes(l));
    s.librarySyntax = syntax;
    if (!syntax) this.d.log.warn("scan.library.syntax", { space, reason: syntaxUnknown });
    s.codeFingerprint = codeFingerprint(files, hashes);
  }

  /**
   * The scan has no writer to ask about: a transclusion is a finding when a user who may render
   * the page (`x`) may not read its target (`r`), whoever wrote the page (docs/security.md, section 7).
   * An image is not: each render judges what it loads, render-note refuses a denied image, and a
   * screenshot leaves it out (redaction, section 12), so it does not block the space.
   */
  private transclusionCheck(space: string, page: string, index: FileIndex): TransclusionCheck | undefined {
    const acl = this.d.accessList?.();
    const subjects = this.d.subjects?.() ?? [];
    if (!acl) return undefined;
    const renderers = subjects.filter((s) => acl.rights(s.user, s.groups, space, page).has("x"));
    const judge = (path: string) => {
      if (assetKind(path) === "image") return null;
      const who = renderersWithoutRead(acl, renderers, space, page, path);
      return who.length ? `${who.join(", ")} may render this page (x) and may not read ${pageNameOf(path)}` : null;
    };
    // The files a name may stand for are judged once, however the page spells it.
    const judged = new Map<readonly string[], string | null>();
    return {
      page,
      denied(path, lookup) {
        const why = judge(path);
        if (why !== null || !lookup || renderers.length === 0) return why;
        const others = index.others(path);
        let other = judged.get(others);
        if (other === undefined) {
          other = null;
          for (const file of others) if ((other = judge(file)) !== null) break;
          judged.set(others, other);
        }
        return other;
      },
    };
  }

  private async writeReport(space: string, token: string, s: SpaceState, fileCount: number) {
    const { sb, config, state, log } = this.d;
    const text = REPORT_FRONTMATTER + safeReport(renderReport(space, s, state, config, fileCount));
    const file = `${config.reportPage}.md`;
    try {
      await sb.write(token, space, file, text);
    } catch (e) {
      log.error("scan.report.failed", { space, error: (e as Error).message });
    }
  }
}

/** A fence longer than any run of backticks in the text, so that the text cannot close it. */
const fenceFor = (text: string) => "`".repeat(Math.max(3, (text.match(/`+/g) ?? []).reduce((m, t) => Math.max(m, t.length), 0) + 1));

/**
 * Neutralises the violations in place, keeping the text visible: an executable fence becomes a
 * `lua` fence, a baked marker loses its `#`, anything else is wrapped in a code span (or a fenced
 * block when it spans a blank line, which would end a code span), and the page is tagged
 * #quarantined. Violations may lie in one another and overlap: those that touch are taken together,
 * and wrapped as one when one of them is wrapped. With `breakOpeners` (the scan), every `${` in what
 * is wrapped is written `$\{` as well, which no release reads as an expression, in code or not.
 */
export function quarantine(source: string, violations: Violation[], opts: { breakOpeners?: boolean } = {}): string {
  type Cluster = { from: number; to: number; parts: Violation[] };
  const clusters: Cluster[] = [];
  for (const v of [...violations].sort((a, b) => a.from - b.from)) {
    const last = clusters[clusters.length - 1];
    if (last && v.from <= last.to) {
      last.to = Math.max(last.to, v.to);
      last.parts.push(v);
    } else clusters.push({ from: v.from, to: v.to, parts: [v] });
  }
  const isFence = (v: Violation) => v.rule === "fence" || v.rule === "fence-hidden";
  const isBaked = (v: Violation) => source.startsWith("<!--#lua", v.from);
  let out = "";
  let done = 0;
  for (const c of clusters) {
    let piece = source.slice(c.from, c.to);
    // Fences and markers first, the last one first, so that the offsets of those before it still hold.
    const inPlace = new Map(c.parts.filter((v) => isFence(v) || isBaked(v)).map((v) => [v.from - c.from, v]));
    for (const [at, v] of [...inPlace].sort(([a], [b]) => b - a)) {
      const rest = piece.slice(at);
      const neutral = isFence(v) ? rest.replace(/^([ \t]{0,3}(?:`{3,}|~{3,})[ \t]*)(space-lua|space-config|space-style)\b[^\n]*/, "$1lua") : "<!-- #lua" + rest.slice("<!--#lua".length);
      piece = piece.slice(0, at) + neutral;
    }
    if (c.parts.some((v) => !isFence(v) && !isBaked(v))) {
      if (/\n[ \t]*\n/.test(piece)) {
        const fence = fenceFor(piece);
        piece = `\n${fence}text\n${piece}\n${fence}\n`;
      } else {
        const ticks = fenceFor(piece).slice(2); // one more backtick than any run inside, at least one
        piece = `${ticks}${piece}${ticks}`;
      }
      // The expression's opener is broken as well, since expressions are judged wherever they stand.
      if (opts.breakOpeners) piece = piece.replaceAll("${", () => "$\\{");
    }
    out += source.slice(done, c.from) + piece;
    done = c.to;
  }
  out += source.slice(done);
  if (!/(^|\s)#quarantined(\s|$)/.test(out)) out = out.replace(/\s*$/, "\n\n#quarantined\n");
  return out;
}

/**
 * The time between full scans of a space (docs/security.md, section 7): `MCP_SCAN_INTERVAL` where the
 * space keeps a revision history, otherwise at most `MCP_SCAN_INTERVAL_NO_HISTORY`; 0: none scheduled.
 */
export function fullScanInterval(config: Pick<Config, "scanInterval" | "scanIntervalNoHistory">, s: Pick<SpaceState, "history">): number {
  if (config.scanInterval === 0) return 0;
  if (s.history === "on" || config.scanIntervalNoHistory === 0) return config.scanInterval;
  return Math.min(config.scanInterval, config.scanIntervalNoHistory);
}

/**
 * The report page's frontmatter: a value with `$`, which a runtime's index must give back escaped
 * before findings in indexed text leave only their passage out of renders (src/render.ts, `ensureEscape`).
 */
export const REPORT_FRONTMATTER = `---\n${INDEX_PROBE_KEY}: "$"\n---\n`;

/** The report page may contain no directive at all, whatever a page name, a detail or a file name holds. */
const NO_DIRECTIVES = compileAllowlist([]);

/**
 * Makes sure the report page is inert: if the rendered page holds a directive, a baked marker or an
 * executable fence (a page name such as `A ${...}` would smuggle one in), the whole report goes into
 * one fenced block that nothing inside can close.
 */
export function safeReport(text: string): string {
  const verdict = checkPage(text, NO_DIRECTIVES);
  if (verdict.ok && verdict.directives === 0) return text;
  const plain = text.replace(/<!--#/g, "<!-- #");
  const fence = fenceFor(plain);
  return `# Report\n\nA name or a detail in this report would have been live Markdown; the report is shown as plain text.\n\n${fence}text\n${plain}\n${fence}\n`;
}

/** Page names that are safe inside a wiki link; everything else goes into a code span. */
const LINKABLE = /^[A-Za-z0-9 _.()/-]+$/;
const pageRef = (page: string) => (LINKABLE.test(page) ? `[[${page}]]` : cell(page));

/** Inert in SilverBullet whatever it held: no backtick, pipe or newline, no `${`, no baked marker (which the baker would find even inside a code span). */
const inert = (s: string) => s.replace(/`/g, "'").replace(/\n/g, " ").replace(/\$\{/g, "$ {").replace(/<!--#/g, "<!-- #");
const cell = (s: string) => "`" + inert(s).replace(/\|/g, "\\|") + "`";

/** The report page (docs/security.md, section 8). Holds no directive: every detail is in a code span. */
export function renderReport(space: string, s: SpaceState, state: State, config: Config, fileCount: number): string {
  const lines: string[] = [];
  const now = new Date().toISOString();
  lines.push(`# ${config.reportPage}`, "");
  lines.push(`Written by the MCP server's scan as the user \`${config.scanUser}\` on ${now}; overwritten on every scan. What it means: [docs/security.md](https://github.com/finestream/silverbullet-mcp-server/blob/main/docs/security.md), sections 7 to 9.`, "");
  lines.push("## State", "");
  const refusal = state.refusal(space);
  const block = state.renderBlock(space);
  lines.push(`* Space: \`${space}\``);
  lines.push(`* Serving: ${refusal ? `**no**. ${cell(refusal)}` : "yes"}`);
  lines.push(`* Rendering: ${block ? `**blocked**. ${cell(block)}` : "available where the access list grants x"}`);
  lines.push(`* SilverBullet: ${s.release ? cell(s.release) : "release not named"}`);
  lines.push(`* Index-time transform: ${s.transform === "present" ? "present" : `**missing** from ${s.transformMissing.map((p) => cell(p)).join(", ")}`}`);
  lines.push(`* Proposals library: ${s.library.problem ? `**proposal tools unavailable**: ${cell(s.library.problem)}` : `version ${s.library.version}, proposal tools available`}`);
  lines.push(`* Allowlist: ${state.allowlist.ok ? "valid" : `**invalid**: ${cell(state.allowlist.problems.join("; "))}`}`);
  lines.push(`* Last full scan: ${s.lastScan?.toISOString() ?? "never"}, ${s.scanMs} ms, ${s.pagesChecked} page(s) read, ${s.pagesSkipped} of them unchanged and not checked again, ${fileCount} file(s) seen`);
  lines.push(`* Last check on change: ${s.lastCheck ? `${s.lastCheck.toISOString()}, ${s.checkMs} ms, ${s.pagesChanged} changed page(s) checked` : "none yet"}; before every render${config.checkInterval > 0 ? ` and every ${Math.round(config.checkInterval / 1000)} s` : " only (MCP_CHECK_INTERVAL=0)"}`);
  lines.push(`* Revision history: ${s.history === "on" ? "on; the check on change also compares with it" : s.history === "off" ? "off; changes are found by time of change and size, and by the full scan" : "not known"}`);
  lines.push(`* Scan mode: ${config.scanMode === "quarantine" ? "quarantine" : "report-only"}; full scan: ${fullScanInterval(config, s) === 0 ? "none scheduled (start, configuration change and SIGHUP only)" : `every ${Math.round(fullScanInterval(config, s) / 60000)} min`}`);
  lines.push("");
  lines.push(`## Findings (${s.findings.length})`, "");
  if (s.findings.length) {
    lines.push("Blocks rendering: yes for a finding that blocks rendering in the space; no for an expression render-note leaves out (see *Left out of renders*); unless escaped for an expression in text that other pages reach only through the index: render-note leaves it out on a runtime whose index the server has verified to store `$` escaped, and it blocks on any other.", "");
    lines.push("| Page | Line | Rule | Detail | Blocks rendering |", "|---|---|---|---|---|");
    for (const f of s.findings) lines.push(`| ${pageRef(f.page)} | ${f.line} | ${cell(f.rule)} | ${cell(f.detail)} | ${f.scope === "page" ? "no" : f.scope === "index" ? "unless escaped" : "yes"} |`);
  } else if (!state.allowlist.ok) lines.push("Pages were not checked: the allowlist is invalid, and the server refuses to serve.");
  else lines.push(`None: every page outside ${codePlaces(s.libraryOnly)} is data, and none transcludes what a user who may render it may not read.`);
  lines.push("");
  const asText = [...state.shownAsText(space)].sort();
  if (asText.length) {
    const through = [...state.textOnly(space)].filter((p) => !asText.includes(p)).sort();
    lines.push(`## Left out of renders (${asText.length})`, "");
    lines.push("These pages hold an expression the write filter refuses, in text that only the page itself shows. They do not block rendering: render-note leaves the expression out, with a fixed text in its place and a warning, and refuses a screenshot of the page; a render that loads one of them otherwise is refused. Agents can fix them; a write that passes the filter drops the finding.", "");
    for (const p of asText) lines.push(`* ${pageRef(p)}`);
    if (through.length) {
      lines.push("", "Pages that transclude one of them, directly or through other pages; render-note leaves the transclusion out:", "");
      for (const p of through) lines.push(`* ${pageRef(p)}`);
    }
    lines.push("");
  }
  if (s.names.length) {
    lines.push(`## Names with an expression opener (${s.names.length})`, "");
    lines.push("These page names and link targets hold a dollar sign followed by an opening brace. SilverBullet keeps names as they are in its index, and a page that lists names shows them as Markdown, where such text is evaluated as an expression. Agents may not write such names; these are on pages people wrote. They do not block rendering. In the table the opener is written with a space.", "");
    lines.push("| Page | Line | Name |", "|---|---|---|");
    for (const n of s.names) lines.push(`| ${pageRef(n.page)} | ${n.line} | ${cell(n.name)} |`);
    lines.push("");
  }
  if (s.quarantined.length) {
    lines.push(`## Quarantined in this run (${s.quarantined.length})`, "");
    for (const p of s.quarantined) lines.push(`* ${pageRef(p)}`);
    lines.push("");
  }
  lines.push(`## Files that are not pages (${s.files.length})`, "");
  if (s.files.length) {
    lines.push("Outside the allowed-files list. The operator removes them or allows them by path.", "", "| File | Type | Size |", "|---|---|---|");
    for (const f of s.files) lines.push(`| ${cell(f.file)} | ${cell(f.contentType)} | ${f.size} |`);
  } else lines.push("None outside the allowed-files list.");
  lines.push("");
  if (state.relaxed.length) {
    lines.push("## Settings weaker than the shipped defaults", "");
    for (const r of state.relaxed) lines.push(`* ${cell(r)}`);
    lines.push("");
  }
  lines.push("## Statistics since start", "");
  lines.push(`* Server started: ${state.startedAt.toISOString()}`);
  lines.push(`* Users seen: ${[...state.usersSeen].sort().map((u) => `\`${u}\``).join(", ") || "none"}`);
  lines.push(`* Spaces seen: ${[...state.spacesSeen].sort().map((u) => `\`${u}\``).join(", ") || "none"}`);
  if (state.requests.size) {
    lines.push("", "| Tool | Calls |", "|---|---|");
    for (const [tool, n] of [...state.requests].sort()) lines.push(`| ${cell(tool)} | ${n} |`);
  }
  if (state.refusals.size) {
    lines.push("", "| Refused by | Calls |", "|---|---|");
    for (const [control, n] of [...state.refusals].sort()) lines.push(`| ${cell(control)} | ${n} |`);
  }
  lines.push("");
  const runtimes = [...state.runtimes.values()].filter((r) => r.space === space).sort((a, b) => (a.user < b.user ? -1 : 1));
  lines.push(`## Runtimes used in this space since start (${runtimes.length})`, "");
  lines.push("Each is a headless browser of about 200 MiB inside the SilverBullet container, started by the first render of that user here and kept by SilverBullet until it restarts or an administrator stops it (Admin, Runtimes). The server cannot stop them.", "");
  if (runtimes.length) {
    lines.push("| User | First used | Last used | Calls | Reboots |", "|---|---|---|---|---|");
    for (const r of runtimes) lines.push(`| \`${r.user}\` | ${r.firstUsed.toISOString()} | ${r.lastUsed.toISOString()} | ${r.calls} | ${r.reboots} |`);
  } else lines.push("None.");
  lines.push("");
  return lines.join("\n");
}

/** Whether the findings and names the space holds for `page` are those of its record. */
function sameVerdict(s: SpaceState, page: string, record: PageRecord): boolean {
  const key = (x: unknown[]) => JSON.stringify(x);
  return key(s.findings.filter((f) => f.page === page)) === key(record.findings) && key(s.names.filter((n) => n.page === page)) === key(record.names);
}

/** The key of what the names a page looks up (`PageRecord.lookups`) stand for in a listing. */
function lookupKey(lookups: readonly string[], index: FileIndex): string {
  // Sorted: the listing's order is no change.
  return JSON.stringify(lookups.map((p) => [...index.others(p)].sort()));
}

/** Whether the names the page looks up stand for the files they stood for when it was checked. */
function lookupsHold(rec: PageRecord, index: FileIndex): boolean {
  return !rec.lookups || rec.lookupKey === lookupKey(rec.lookups, index);
}
