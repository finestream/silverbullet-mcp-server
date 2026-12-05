// The write filter in a worker thread with a time limit (docs/security.md, section 5). The
// Markdown parser is quadratic on some inputs: a page of 20 000 `![a](` (100 KB) takes seconds to
// parse, 1 MB minutes, and the server's single thread would answer nobody meanwhile. So the parse
// and the code rules (`analysePage`) run in a worker, as match.ts does for regular expressions, and
// a check that exceeds the limit ends the worker and is refused: the page is undecidable. The
// transclusion rule needs the access list, so it is applied here, on what the worker found.
//
// One worker, started on first use and kept, so that the scan does not load the parsers once per
// page; the checks go through it one at a time, so a check waits for the one before it, at most the
// limit. After a timeout or a crash the next check starts a fresh worker.

import { Worker } from "node:worker_threads";
import type { Allowlist } from "./allowlist.ts";
import { verdictOf, type Analysis, type TransclusionCheck, type Verdict } from "./filter.ts";
import type { Judgement } from "./rule.ts";
import type { ShownAnalysis, ShownFinding } from "./shown.ts";
import type { VariableContext } from "./variables.ts";
import type { ExoticFinding } from "./exotic.ts";

/**
 * The time limit of one check, in ms, unless the caller passes the configured one (`MCP_CHECK_TIMEOUT`,
 * src/config.ts). The 50 KB benchmark page takes about 7 ms; 1 MB of the same text about 200 ms.
 */
export const CHECK_TIMEOUT = 2000;
/** What a full check may take beyond its limit for the rule to notice the limit and answer; past it the worker is ended. */
const ANSWER_GRACE = 250;

export class CheckTimeout extends Error {
  constructor(ms: number) {
    super(`the check took more than ${ms} ms: whether the page holds code is undecidable`);
    this.name = "CheckTimeout";
  }
}

export type CheckRequest = { id: number; source: string; entries: readonly string[] };
/** The rule (rule.ts) on a page, in the same worker: the time limit is the rule's only limit, so it is given the limit too. */
export type JudgeRequest = { id: number; kind: "judge"; source: string; page: string; entries: readonly string[]; timeLimitMs: number };
/** The filter and the rule together (shown.ts), with one time limit for both. */
export type ShownRequest = { id: number; kind: "shown"; source: string; page: string; entries: readonly string[]; timeLimitMs: number; variables?: VariableContext; baseline?: string };
export type CheckReply = { id: number; analysis: Analysis } | { id: number; judgement: Judgement } | { id: number; shown: ShownAnalysis };

type Reply = Analysis | Judgement | ShownAnalysis;
/** A check waiting for the worker; the reply is of the kind its request asks for. */
type Pending = { req: CheckRequest | JudgeRequest | ShownRequest; timeoutMs: number; resolve(a: Reply): void; reject(e: Error): void };

/**
 * The verdict of the write filter and the rule on what a page shows: every refusal with its scope
 * (shown.ts), the transclusion rule's included (always `space`).
 */
export type ShownVerdict = {
  ok: boolean;
  findings: ShownFinding[];
  directives: number;
  /** The transclusions outside code, as the filter found them. */
  transclusions: Analysis["transclusions"];
  /** The constructs on which SilverBullet and the filter may read code differently (exotic.ts); with a baseline, those the page adds. Agent writes refuse them. */
  exotic: ExoticFinding[];
  /** Whether the page's code was taken for code (rule.ts, `codeIsCode`). */
  codeIsCode: boolean;
};

export class Checker {
  private worker: Worker | null = null;
  private readonly queue: Pending[] = [];
  private busy: Pending | null = null;
  private timer: NodeJS.Timeout | null = null;
  private nextId = 1;

  /** The analysis of a page by the worker; rejects with CheckTimeout when it takes more than `timeoutMs`. */
  analyse(source: string, allow: Allowlist, timeoutMs = CHECK_TIMEOUT): Promise<Analysis> {
    return new Promise((resolve, reject) => {
      this.queue.push({ req: { id: this.nextId++, source, entries: allow.entries }, timeoutMs, resolve: (a) => resolve(a as Analysis), reject });
      this.next();
    });
  }

  /** The rule's judgement of a page alone (rule.ts), for the tests; rejects with CheckTimeout when it does not answer within `timeoutMs` and the grace. */
  judge(source: string, page: string, allow: Allowlist, timeoutMs = CHECK_TIMEOUT): Promise<Judgement> {
    return new Promise((resolve, reject) => {
      this.queue.push({ req: { id: this.nextId++, kind: "judge", source, page, entries: allow.entries, timeLimitMs: timeoutMs }, timeoutMs: timeoutMs + ANSWER_GRACE, resolve: (a) => resolve(a as Judgement), reject });
      this.next();
    });
  }

  /**
   * The filter and the rule on a page, with the transclusion rule; rejects with CheckTimeout when the
   * check does not end within `timeoutMs`, the only limit of the rule.
   */
  async shown(source: string, page: string, allow: Allowlist, transclusion?: TransclusionCheck, timeoutMs = CHECK_TIMEOUT, variables?: VariableContext, baseline?: string): Promise<ShownVerdict> {
    const r: ShownAnalysis = await new Promise((resolve, reject) => {
      this.queue.push({ req: { id: this.nextId++, kind: "shown", source, page, entries: allow.entries, timeLimitMs: timeoutMs, variables, baseline }, timeoutMs: timeoutMs + ANSWER_GRACE, resolve: (a) => resolve(a as ShownAnalysis), reject });
      this.next();
    });
    if (r.timedOut) throw new CheckTimeout(timeoutMs);
    const transclusions = verdictOf(source, { violations: [], directives: 0, transclusions: r.analysis.transclusions }, transclusion).violations;
    const findings: ShownFinding[] = [...r.findings, ...transclusions.map((v) => ({ ...v, scope: "space" as const, variable: false }))];
    return { ok: findings.length === 0, findings, directives: r.directives, transclusions: r.analysis.transclusions, exotic: r.exotic, codeIsCode: r.codeIsCode };
  }

  /** The filter's verdict on a page, the transclusion rule included; rejects with CheckTimeout. */
  async check(source: string, allow: Allowlist, transclusion?: TransclusionCheck, timeoutMs = CHECK_TIMEOUT): Promise<Verdict> {
    return verdictOf(source, await this.analyse(source, allow, timeoutMs), transclusion);
  }

  private next() {
    if (this.busy || this.queue.length === 0) return;
    this.busy = this.queue.shift()!;
    // The timer keeps the process alive while a check runs; the worker itself is unref'd, so an
    // idle one does not keep `--scan` or a test from exiting. A fresh worker spends its first
    // 100 ms or so loading the parsers; that counts against the first check's limit.
    const busy = this.busy;
    const limit = "timeLimitMs" in busy.req ? busy.req.timeLimitMs : busy.timeoutMs;
    this.timer = setTimeout(() => this.fail(new CheckTimeout(limit)), busy.timeoutMs);
    this.ensureWorker().postMessage(this.busy.req);
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("./check-worker.ts", import.meta.url));
    worker.on("message", (reply: CheckReply) => {
      if (this.busy && reply.id === this.busy.req.id) this.done("analysis" in reply ? reply.analysis : "judgement" in reply ? reply.judgement : reply.shown);
    });
    worker.on("error", (e) => this.fail(e));
    worker.on("exit", () => {
      // Ended on its own (fail() has already forgotten a worker it terminated).
      if (this.worker === worker) {
        this.worker = null;
        this.fail(new Error("the filter worker exited"));
      }
    });
    worker.unref();
    this.worker = worker;
    return worker;
  }

  private settle(): Pending {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const pending = this.busy!;
    this.busy = null;
    return pending;
  }

  private done(result: Reply) {
    const pending = this.settle();
    pending.resolve(result);
    this.next();
  }

  /** The current check failed; the worker is in an unknown state and is replaced for the next one. */
  private fail(e: Error) {
    if (!this.busy) return;
    const pending = this.settle();
    const worker = this.worker;
    this.worker = null;
    if (worker) void worker.terminate();
    pending.reject(e);
    this.next();
  }
}

const shared = new Checker();

/**
 * The filter and the rule with the time limit, through the server's one worker; rejects with
 * CheckTimeout. `variables`: what the last scan knows about the space for the page variables
 * (src/filter/variables.ts) and its code widgets and custom syntax; without it every definition is
 * refused, and code is judged. `baseline`: the page before an edit, so that `exotic` holds only what
 * the edit adds.
 */
export function checkShownLimited(source: string, page: string, allow: Allowlist, transclusion?: TransclusionCheck, timeoutMs = CHECK_TIMEOUT, variables?: VariableContext, baseline?: string): Promise<ShownVerdict> {
  return shared.shown(source, page, allow, transclusion, timeoutMs, variables, baseline);
}

/** `checkPage` with the time limit, through the server's one worker; rejects with CheckTimeout. */
export function checkPageLimited(source: string, allow: Allowlist, transclusion?: TransclusionCheck): Promise<Verdict> {
  return shared.check(source, allow, transclusion);
}
