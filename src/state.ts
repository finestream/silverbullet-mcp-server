// What the server knows about itself and the spaces it guards: the result of
// the configuration checks, the result of the last scan per space, and the
// statistics the report page shows. The refuse-to-serve and render-block
// decisions (docs/security.md, sections 9 and 7) are read from here.

import { codePlaces, isCodePlace, TRANSCLUSION_RULE } from "./filter/filter.ts";
import type { LibraryCheck } from "./proposal.ts";
import type { VariableContext } from "./filter/variables.ts";
import { isShippedPlug, type LibrarySyntax } from "./filter/syntax.ts";
import { createHash } from "node:crypto";
import { majorOf, type SbFile } from "./sb.ts";
import { pageNameOf } from "./access.ts";
import { ESCAPE_PAGE } from "./escape.ts";
import { leftOut } from "./filter/shown.ts";

/**
 * A refusal the scan found on a page. `scope` (src/filter/shown.ts): `page` for an expression in
 * running text that only the page itself shows, which `render-note` leaves out and which does not
 * block rendering in the space; `index` for one that other pages reach only through the index,
 * which counts as `page` in a render on a runtime whose index is verified escaped and as `space` on
 * any other; `space` (or absent) for everything else, which blocks. `variable`: an assignment, which
 * SilverBullet 3 evaluates from the stored page whenever it renders it.
 */
export type Finding = { page: string; line: number; rule: string; detail: string; scope?: "page" | "index" | "space"; variable?: boolean };
export type FileFinding = { file: string; contentType: string; size: number };
/** A page name or a link target that holds `${`, on a page people wrote (src/filter/names.ts); reported, not blocking. */
export type NameFinding = { page: string; line: number; name: string };

/**
 * What the last check of a page found, with what it was checked from: the listing's time of change
 * and size, the hash of the content read (`contentHash`), and the context of the check (`context`: the
 * allowlist, the libraries' roots and syntax, the release, the access list), so that a check is skipped
 * only when both are the same. `racy`: the content was read so soon after its time of change that a
 * write in the same instant could keep time and size; the next check on change reads it again.
 */
export type PageRecord = {
  lastModified: number;
  size: number;
  hash: string;
  context: string;
  findings: Finding[];
  names: NameFinding[];
  /** The files the page's transclusions may stand for. */
  targets: string[];
  /**
   * The names its transclusions look up by the end of a path (`FileIndex.others`), and the key of what
   * they found (`lookupKey`): a file added or removed that one of them may stand for gets the page checked
   * again, though it did not change.
   */
  lookups?: string[];
  lookupKey?: string;
  /** Whether it transcludes by position or line (src/filter/exotic.ts). */
  cuts: boolean;
  /** Whether its code was taken for code: judged again when a page turns out to cut it. */
  codeTaken: boolean;
  racy: boolean;
};

/** A code file (`codeFiles`) as the roots were read from it: time of change, size, and the hash of a changeable page. */
export type CodeRecord = { lastModified: number; size: number; hash: string | null };

export type SpaceState = {
  space: string;
  /** Whether the scan user reaches the space (as a write member). */
  guarded: boolean;
  /** Why the space is not guarded, when it is not. */
  unguardedReason: string | null;
  /** The instance's release as last named, kept while SilverBullet does not answer; null when it named none. */
  release: string | null;
  /**
   * Whether CONFIG is a page like any other, as SilverBullet 3 and newer take it, which load code
   * from Library/ only. Also while the release is not known: CONFIG is exempt from the filter and
   * the scan only where the release is known to be 2.
   */
  libraryOnly: boolean;
  /**
   * The index-time transforms the release needs (docs/security.md, section 10): on SilverBullet 2 the
   * block in CONFIG, on 3 the page that stores `$` escaped in the index; while the release is not known,
   * both. "present" when every page needed holds its block verbatim.
   */
  transform: "present" | "missing" | "unchecked";
  /** The pages whose transform block is missing or differs from the shipped one; empty when present. */
  transformMissing: string[];
  findings: Finding[];
  files: FileFinding[];
  /** What each page transcluded at the last scan: the files each transclusion may stand for. */
  transcludes: Map<string, string[]>;
  /** The pages that transclude by position or line (exotic.ts): what they transclude may be shown cut, so its code is judged. */
  cutters: Set<string>;
  /** Pages the last scan quarantined. */
  quarantined: string[];
  lastScan: Date | null;
  scanMs: number;
  pagesChecked: number;
  /** The review library as the last scan found it; the proposal tools are refused while it has a problem. */
  library: LibraryCheck;
  /**
   * The global names that `space-lua` in the space's `Library/` assigns anywhere, as the last scan
   * read them: no page variable may take one of these names (src/filter/variables.ts). null while
   * they are not known: before the first scan, when a library could not be read or parsed, on a
   * release without page variables, after a write into `Library/` through the server until the next
   * scan, and when a page in `Library/` changed during the scan.
   */
  libraryRoots: string[] | null;
  /** Why `libraryRoots` is null. */
  libraryRootsUnknown: string;
  /** The pages of `CONFIG` and `Library/` as the scan listed and read them when it read the roots (`codeFingerprint`); null when it did not. */
  codeFingerprint: string | null;
  /** The code widgets and custom syntax of the space's libraries (src/filter/syntax.ts), read with the roots; known only while the roots are. */
  librarySyntax: LibrarySyntax | null;
  /**
   * The writes and deletes of pages through the server, in order, with what each page transcludes
   * since (null: deleted), and how often `Library/` changed: a scan that runs meanwhile read some
   * pages before them, and re-applies them when it ends (src/scan.ts).
   */
  writeLog: Array<{ seq: number; page: string; transcludes: string[] | null; cuts?: boolean; findings?: Finding[]; names?: NameFinding[] }>;
  /** The last write the log dropped because it was full (0: none): a scan that started before it cannot re-apply it. */
  writeLogDropped: number;
  /** Why what the last scan found is not current (null: it is): rendering is blocked in the space until a scan ends that is. */
  scanStale: string | null;
  /** Why the last check that a runtime's index is escaped failed, for the refusal and the report (src/render.ts); empty when none failed. */
  escapeWhy: string;
  libraryGeneration: number;
  /** The last check of every page outside the code places, by file (`PageRecord`); what the scan and the check on change skip by. */
  pages: Map<string, PageRecord>;
  /** The names with `${` the scan and the check on change found on pages people wrote. */
  names: NameFinding[];
  /** The code files as the roots were last read from them; a change in the listing or in the history means they are read again. */
  code: Map<string, CodeRecord>;
  /** Whether the space keeps a revision history (`GET /.revisions/`): unknown until a check asked. */
  history: "on" | "off" | "unknown";
  /** The newest commit of the history the last check on change compared from; null: none yet. */
  historyBase: string | null;
  /**
   * The paths the history names as changed since its newest commit, with when a check last read them as
   * such: a check reads a path it names anew at once, and of the others the ones read longest ago, a few
   * at a time (Scanner.checkChanges), so that a check stays cheap while many changes wait for a commit.
   */
  suspects: Map<string, number>;
  /**
   * A change in CONFIG, Library/ or a plug that the check on change found, by the generation of the
   * libraries it made (`libraryGeneration`); null: none. Every page is judged against the libraries,
   * so rendering is refused until a full scan that started after it has ended (`renderBlock`).
   */
  libraryPending: number | null;
  lastCheck: Date | null;
  checkMs: number;
  /** Pages read and checked by the last check on change. */
  pagesChanged: number;
  /** Pages the last full scan did not check again because content and context were unchanged. */
  pagesSkipped: number;
};

export type Check = { ok: boolean; problems: string[] };

/** A page written or deleted through the server, which a render in that space waits for (docs/security.md, section 12). */
export type PendingWrite = { seq: number; page: string; at: number };

/** A `(user, space)` runtime the server has used since its start; SilverBullet keeps it until restart. */
export type RuntimeInfo = {
  user: string;
  space: string;
  firstUsed: Date;
  lastUsed: Date;
  calls: number;
  reboots: number;
  /** The last pending write this runtime's index was seen to hold (or was rebooted for). */
  confirmedSeq: number;
  /**
   * The last check that this runtime's index is escaped (src/render.ts, `ensureEscape`): the libraries'
   * fingerprint it ran under, whether the probe passed, when, and why not.
   */
  escape?: { fingerprint: string; ok: boolean; at: Date; why: string };
};

/** How long a write stays pending for the index wait; later renders no longer check it. */
const PENDING_TTL = 10 * 60_000;
const PENDING_MAX = 1000;

export class State {
  readonly startedAt = new Date();
  readonly spaces = new Map<string, SpaceState>();
  allowlist: Check = { ok: false, problems: ["not loaded"] };
  fileTypes: Check = { ok: true, problems: [] };
  credentials: Check = { ok: false, problems: ["not loaded"] };
  accessList: Check = { ok: false, problems: ["not loaded"] };
  /** Settings weaker than the shipped defaults, reported once (docs/security.md, section 11). */
  relaxed: string[] = [];
  readonly requests = new Map<string, number>();
  readonly refusals = new Map<string, number>();
  readonly usersSeen = new Set<string>();
  readonly spacesSeen = new Set<string>();
  scanning = false;
  readonly reportPage: string;
  /** The technical user of the scan, named in the refusal of an unguarded space. */
  readonly scanUser: string;
  /** Writes through the server per space, for the index wait of the render tools. */
  readonly pendingWrites = new Map<string, PendingWrite[]>();
  private writeSeq = 0;
  private logSeq = 0;
  /** The runtimes used since start, keyed `user/space`, for the report page. */
  readonly runtimes = new Map<string, RuntimeInfo>();

  constructor(reportPage: string, scanUser: string) {
    this.reportPage = reportPage;
    this.scanUser = scanUser;
  }

  space(name: string): SpaceState {
    let s = this.spaces.get(name);
    if (!s) {
      s = {
        space: name,
        guarded: false,
        unguardedReason: "not yet checked",
        release: null,
        libraryOnly: true,
        transform: "unchecked",
        transformMissing: [],
        findings: [],
        files: [],
        transcludes: new Map(),
        cutters: new Set(),
        quarantined: [],
        lastScan: null,
        scanMs: 0,
        pagesChecked: 0,
        library: { version: null, format: null, problem: "not yet checked" },
        libraryRoots: null,
        libraryRootsUnknown: "no scan has read them",
        codeFingerprint: null,
        librarySyntax: null,
        writeLog: [],
        writeLogDropped: 0,
        scanStale: null,
        escapeWhy: "",
        libraryGeneration: 0,
        pages: new Map(),
        names: [],
        code: new Map(),
        history: "unknown",
        historyBase: null,
        suspects: new Map(),
        libraryPending: null,
        lastCheck: null,
        checkMs: 0,
        pagesChanged: 0,
        pagesSkipped: 0,
      };
      this.spaces.set(name, s);
    }
    return s;
  }

  count(map: Map<string, number>, key: string) {
    map.set(key, (map.get(key) ?? 0) + 1);
  }

  /** After a write or delete of a page through the server: a render in that space first waits for the runtime's index. */
  recordWrite(space: string, page: string) {
    const now = Date.now();
    const list = (this.pendingWrites.get(space) ?? []).filter((w) => now - w.at < PENDING_TTL && w.page !== page);
    list.push({ seq: ++this.writeSeq, page, at: now });
    this.pendingWrites.set(space, list.slice(-PENDING_MAX));
  }

  /** The pending writes of a space that a runtime has not yet confirmed. */
  pendingFor(space: string, confirmedSeq: number): PendingWrite[] {
    const now = Date.now();
    return (this.pendingWrites.get(space) ?? []).filter((w) => w.seq > confirmedSeq && now - w.at < PENDING_TTL);
  }

  /** The predefined refuse-to-serve error for the whole server, or null. */
  globalRefusal(): string | null {
    if (!this.allowlist.ok) {
      return `Refusing to serve: the allowlist file is missing or invalid (${this.allowlist.problems.join("; ")}). Operator: fix the allowlist (docs/security.md, section 6) and restart the server or send it SIGHUP.`;
    }
    if (!this.fileTypes.ok) {
      return `Refusing to serve: the configured file types are invalid (${this.fileTypes.problems.join("; ")}). Operator: fix MCP_FILE_TYPES (docs/security.md, section 5) and restart the server.`;
    }
    if (!this.accessList.ok) {
      // A malformed line could be a denial; the list is applied whole or not at all.
      return `Refusing to serve: the access list file is missing or invalid (${this.accessList.problems.join("; ")}). Operator: fix the access list (docs/security.md, section 4) and restart the server or send it SIGHUP.`;
    }
    return null;
  }

  /** The predefined refuse-to-serve error for a space, or null when the space is served. */
  refusal(space: string | null): string | null {
    const global = this.globalRefusal();
    if (global) return global;
    if (space === null) return null;
    const s = this.spaces.get(space);
    if (!s || !s.guarded) {
      const why = s?.unguardedReason ?? "the server has not seen this space";
      return `Refusing to serve space "${space}": it is not guarded (${why}). Operator: make the technical user "${this.scanUser}" a write member of the space (docs/security.md, section 7); the server re-checks on the next scan or SIGHUP.`;
    }
    if (s.transform !== "present") {
      const pages = s.transformMissing.length ? s.transformMissing : ["CONFIG"];
      return `Refusing to serve space "${space}": the index-time transform is missing from ${pages.join(" and ")} or differs from the shipped block. Operator: put the block of docs/security.md, section 10, verbatim into ${pages.length > 1 ? "each of these pages" : "that page"} and run "Space: Reindex" in every client; the server re-checks on the next scan or SIGHUP. The instance runs SilverBullet ${s.release ?? "of a release it does not name"}; SilverBullet 2 needs the block in CONFIG, SilverBullet 3 the one in ${ESCAPE_PAGE}.`;
    }
    return null;
  }

  /**
   * What the write filter needs for the page variables of a space (src/filter/variables.ts): the
   * release and the libraries' roots, as the last scan found them.
   */
  variableContext(space: string): VariableContext {
    const s = this.spaces.get(space);
    if (!s) return { major: null, libraryRoots: null, rootsUnknown: "no scan has read them", codeWidgets: null, customSyntax: null };
    const syntax = s.libraryRoots !== null ? s.librarySyntax : null;
    const cutPages = [...new Set([...s.cutters].flatMap((p) => s.transcludes.get(p) ?? []))];
    return { major: majorOf(s.release), libraryRoots: s.libraryRoots, rootsUnknown: s.libraryRootsUnknown, codeWidgets: syntax?.codeWidgets ?? null, customSyntax: syntax?.customSyntax ?? null, cutPages };
  }

  /**
   * The context of `variableContext`, with the pages of `CONFIG` and `Library/` of a listing taken
   * now (`files`), and the contents of those that can change (`hashes`, `codeHashes`), compared with
   * those the scan read the roots from: when one was added, removed or changed since, by any route,
   * the roots are not known, and they are read again (`requestScan`).
   */
  currentVariableContext(space: string, files: readonly SbFile[], hashes: ReadonlyMap<string, string>): VariableContext {
    const s = this.spaces.get(space);
    if (s && s.libraryRoots !== null && s.codeFingerprint !== codeFingerprint(files, hashes)) {
      s.libraryRoots = null;
      s.libraryRootsUnknown = "a page in CONFIG or Library/ changed after the last scan";
      s.libraryGeneration++;
      this.requestScan?.(space);
    }
    return this.variableContext(space);
  }

  /** Reads the roots of the space again soon (set by the server, src/scan.ts `rereadRoots`; null in tests). */
  requestScan: ((space: string) => void) | null = null;

  /**
   * A change in `CONFIG`, `Library/` or a plug found by the check on change: the roots are not known,
   * and rendering is refused until a full scan that starts from now has judged every page again.
   */
  libraryChangedOutside(space: string) {
    const s = this.spaces.get(space);
    if (!s) return;
    this.libraryChanged(space);
    s.libraryPending = s.libraryGeneration;
  }

  /** After a write or delete in `CONFIG` or `Library/` through the server: the roots are not known until the next scan reads them again. */
  libraryChanged(space: string) {
    const s = this.spaces.get(space);
    if (!s) return;
    s.libraryRoots = null;
    s.libraryRootsUnknown = "a page in CONFIG or Library/ changed after the last scan";
    s.libraryGeneration++;
  }

  /** The last entry of the write log so far, in every space: a scan notes it when it reads a page (`scanEnd`). */
  currentSeq(): number {
    return this.logSeq;
  }

  /** Where a scan of the space starts: the last write recorded so far, and the library's generation. */
  scanStart(space: string): { seq: number; library: number } {
    const s = this.space(space);
    return { seq: this.logSeq, library: s.libraryGeneration };
  }

  /**
   * Where a scan of the space ends: what it found is replaced by what was written through the server, or
   * found by a check on change, after the scan read the page (`readAt`: the last log entry when it read
   * each page; a page it did not read counts from `start`): those pages' findings go, their
   * transclusions are the ones written. An entry older than the scan's read of the page does not
   * replace what the scan read later. The
   * libraries' roots stay unknown if `Library/` changed meanwhile. The writes it started after are forgotten.
   * When more was written meanwhile than the log holds (`PENDING_MAX`), what the scan found is not
   * current: the roots are unknown and rendering is blocked in the space until a scan ends that is
   * current; returns false then (the caller scans again).
   */
  scanEnd(space: string, start: { seq: number; library: number }, findings: Finding[], transcludes: Map<string, string[]>, cutters: Set<string> = new Set(), names: NameFinding[] = [], readAt: ReadonlyMap<string, number> = new Map()): boolean {
    const s = this.space(space);
    const current = s.writeLogDropped <= start.seq;
    s.scanStale = current ? null : `more pages were written through the server during the last scan than it could take into account (over ${PENDING_MAX})`;
    const later = s.writeLog.filter((w) => w.seq > Math.max(start.seq, readAt.get(w.page) ?? start.seq));
    // The last entry of a page counts: a write through the server (no findings) or a check on change (what it found).
    const last = new Map(later.map((w) => [w.page, w]));
    s.findings = [...findings.filter((f) => !last.has(f.page)), ...[...last.values()].flatMap((w) => w.findings ?? [])];
    s.names = [...names.filter((n) => !last.has(n.page)), ...[...last.values()].flatMap((w) => w.names ?? [])];
    for (const w of later) {
      if (w.transcludes && w.transcludes.length) transcludes.set(w.page, [...w.transcludes]);
      else transcludes.delete(w.page);
      if (w.cuts) cutters.add(w.page);
      else cutters.delete(w.page);
    }
    s.transcludes = transcludes;
    s.cutters = cutters;
    if (s.libraryGeneration !== start.library) {
      s.libraryRoots = null;
      s.libraryRootsUnknown = "a page in CONFIG or Library/ changed during the last scan";
    }
    if (!current) {
      s.libraryRoots = null;
      s.libraryRootsUnknown = s.scanStale!;
    }
    s.writeLog = [];
    return current;
  }

  /** Whether CONFIG is an ordinary page in the space: unless a scan has seen that the release is 2. */
  libraryOnly(space: string): boolean {
    return this.spaces.get(space)?.libraryOnly ?? true;
  }

  /**
   * Why rendering is blocked in a space (docs/security.md, section 7), or null. Read by the render tools.
   * `indexEscaped`: the runtime's index is verified escaped, so findings of scope `index` do not block.
   */
  renderBlock(space: string, indexEscaped = false): string | null {
    const s = this.spaces.get(space);
    if (!s) return null;
    if (s.scanStale) return `Rendering is blocked in space "${space}": ${s.scanStale}; it is available again after the next scan.`;
    if (s.libraryPending !== null) return `Rendering is blocked in space "${space}" for now: a page in CONFIG, Library/ or a plug changed outside the server, and every page is judged against the libraries; the full scan that judges them again has started and has not ended yet. Call again shortly; agents may still read and write (docs/security.md, section 7).`;
    const blocking = s.findings.filter((f) => !leftOut(f.scope, indexEscaped));
    const code = blocking.filter((f) => f.rule !== TRANSCLUSION_RULE);
    const transclusions = blocking.length - code.length;
    const n = code.length;
    const pages = new Set(code.map((f) => f.page)).size;
    const m = s.files.length;
    if (n === 0 && m === 0 && transclusions === 0) return null;
    const parts: string[] = [];
    const indexed = code.filter((f) => f.scope === "index").length;
    if (n > 0) parts.push(`${n} finding(s) on ${pages} page(s) with code outside ${codePlaces(s.libraryOnly)}${indexed ? ` (${indexed} of them in text that other pages reach only through the index, which this render's runtime has not been verified to store escaped${s.escapeWhy ? `: ${s.escapeWhy}` : ""})` : ""}`);
    if (transclusions > 0) parts.push(`${transclusions} transclusion(s) of a page that a user who may render there may not read`);
    if (m > 0) parts.push(`${m} file(s) that are not pages and are not on the allowed-files list`);
    return `Rendering is blocked in space "${space}": the scan or the check on change found ${parts.join(" and ")}. Operator: read the report page "${this.reportPage}" in that space, then fix or allow; agents may still read and write, and a cleaned page is accepted.`;
  }

  /**
   * The pages whose findings are all left out of renders: of scope `page`, or `index` where the
   * runtime's index is verified escaped (`indexEscaped`). `render-note` leaves their refused expressions out (src/filter/shown.ts).
   */
  shownAsText(space: string, indexEscaped = false): Set<string> {
    const s = this.spaces.get(space);
    if (!s) return new Set();
    const blocking = new Set(s.findings.filter((f) => !leftOut(f.scope, indexEscaped)).map((f) => f.page));
    return new Set(s.findings.filter((f) => leftOut(f.scope, indexEscaped) && !blocking.has(f.page)).map((f) => f.page));
  }

  /** Whether the space has findings that only a runtime whose index is verified escaped leaves out (scope `index`). */
  hasIndexFindings(space: string): boolean {
    return this.spaces.get(space)?.findings.some((f) => f.scope === "index") ?? false;
  }

  /**
   * The pages with a page variable the filter refuses, and every page that transcludes one of them,
   * directly or through other pages, as the last scan and the writes since found them: a render that
   * reaches one is refused (src/follow.ts).
   */
  variablePages(space: string): Set<string> {
    const s = this.spaces.get(space);
    const out = new Set(s ? s.findings.filter((f) => f.variable).map((f) => f.page) : []);
    if (!s || out.size === 0) return out;
    for (let grew = true; grew; ) {
      grew = false;
      for (const [page, targets] of s.transcludes) {
        if (out.has(page)) continue;
        if (targets.some((t) => out.has(t.replace(/\.md$/, "")))) {
          out.add(page);
          grew = true;
        }
      }
    }
    return out;
  }

  /**
   * The pages that hold an expression left out of renders, and every page that transcludes one of them,
   * directly or through other pages, as the last scan found them. `render-note` shows such a
   * transclusion out; a render or screenshot that loads one of these pages anyway is refused.
   */
  textOnly(space: string, indexEscaped = false): Set<string> {
    const s = this.spaces.get(space);
    const out = this.shownAsText(space, indexEscaped);
    if (!s || out.size === 0) return out;
    for (let grew = true; grew; ) {
      grew = false;
      for (const [page, targets] of s.transcludes) {
        if (out.has(page)) continue;
        if (targets.some((t) => out.has(t.replace(/\.md$/, "")))) {
          out.add(page);
          grew = true;
        }
      }
    }
    return out;
  }

  /** Why the proposal tools are refused in a space (docs/proposals.md, section 6), or null. Everything else goes on. */
  proposalsRefusal(space: string): string | null {
    const s = this.spaces.get(space);
    const problem = s ? s.library.problem : "not yet checked";
    if (problem === null) return null;
    return `The proposal tools are unavailable in space "${space}": ${problem}. Operator: install the Proposals library of this server's release (docs/proposals.md, section 5); the server re-checks on the next scan or SIGHUP. Reading, writing and rendering are not affected.`;
  }

  /**
   * After a successful write or delete through the server: the page is clean or gone, so its findings
   * go; what it transcludes now (`transcludes`, the files each transclusion may stand for) replaces
   * what the last scan recorded, so that `textOnly` follows the pages written since.
   */
  dropFindings(space: string, page: string, deletedFile?: string, transcludes: readonly string[] = [], cuts = false) {
    this.applyCheck(space, page, { findings: [], names: [], targets: [...transcludes], cuts }, deletedFile);
    // The record no longer holds what is stored: the next check on change reads the page again.
    if (deletedFile) this.spaces.get(space)?.pages.delete(deletedFile);
    else this.spaces.get(space)?.pages.delete(`${page}.md`);
  }

  /**
   * What a check of a page found (src/changes.ts), or a write or delete through the server (`dropFindings`,
   * clean): its findings and names replace those it had, what it transcludes replaces what was recorded, and
   * the entry is logged so that a scan running meanwhile takes it over when it ends (`scanEnd`).
   */
  applyCheck(space: string, page: string, found: { findings: Finding[]; names: NameFinding[]; targets: readonly string[]; cuts: boolean }, deletedFile?: string) {
    const s = this.spaces.get(space);
    if (!s) return;
    const { findings, names, cuts } = found;
    const transcludes = deletedFile ? [] : found.targets;
    s.findings = [...s.findings.filter((f) => f.page !== page), ...(deletedFile ? [] : findings)];
    s.names = [...s.names.filter((n) => n.page !== page), ...(deletedFile ? [] : names)];
    if (transcludes.length) s.transcludes.set(page, [...transcludes]);
    else s.transcludes.delete(page);
    if (cuts && !deletedFile) s.cutters.add(page);
    else s.cutters.delete(page);
    s.writeLog.push({ seq: ++this.logSeq, page, transcludes: deletedFile ? null : [...transcludes], cuts: cuts && !deletedFile, ...(findings.length && !deletedFile ? { findings } : {}), ...(names.length && !deletedFile ? { names } : {}) });
    if (s.writeLog.length > PENDING_MAX) s.writeLogDropped = s.writeLog.splice(0, s.writeLog.length - PENDING_MAX).at(-1)!.seq;
    if (deletedFile) s.files = s.files.filter((f) => f.file !== deletedFile);
  }
}

/** The files the roots, code widgets and custom syntax are read from, or depend on: the pages of `CONFIG` and `Library/`, and the plugs. */
export function codeFiles(files: readonly SbFile[]): SbFile[] {
  return files.filter((f) => (f.name.endsWith(".md") && isCodePlace(pageNameOf(f.name), false)) || f.name.endsWith(".plug.js"));
}

/** The code pages whose content can change: every one but those SilverBullet ships read-only. */
export function changeableCodePages(files: readonly SbFile[]): SbFile[] {
  return codeFiles(files).filter((f) => f.name.endsWith(".md") && !isShippedPlug(f));
}

/** The SHA-256 of a content, as the fingerprint holds it. */
export const contentHash = (body: Buffer | string): string => createHash("sha256").update(body).digest("hex");

/**
 * The content hashes of the changeable code pages of a listing (`changeableCodePages`), read with
 * `read`; a page that cannot be read has none, which no fingerprint matches.
 */
export async function codeHashes(files: readonly SbFile[], read: (file: string) => Promise<Buffer>): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(
    changeableCodePages(files).map(async (f) => {
      try {
        out.set(f.name, contentHash(await read(f.name)));
      } catch {
        out.set(f.name, "unreadable");
      }
    }),
  );
  return out;
}

/**
 * The code files of a listing (`codeFiles`), each with its time of change and size, and the changeable
 * pages with the hash of their content (`hashes`), as one string: what the roots, code widgets and
 * custom syntax of the libraries were read from (src/scan.ts). A change of content that keeps the
 * time and the size changes it too.
 */
export function codeFingerprint(files: readonly SbFile[], hashes: ReadonlyMap<string, string>): string {
  const changeable = new Set(changeableCodePages(files).map((f) => f.name));
  return codeFiles(files)
    .map((f) => `${f.name}\u0000${f.lastModified}\u0000${f.size}${changeable.has(f.name) ? `\u0000${hashes.get(f.name) ?? "none"}` : ""}`)
    .sort()
    .join("\n");
}
