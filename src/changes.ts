// The check on change and the schedule of the full scan (docs/security.md, section 7). Before every
// agent render, and every `MCP_CHECK_INTERVAL`, the server reads each guarded space's file listing and
// checks only the pages that are new or changed (Scanner.checkChanges); where the space keeps a revision
// history, it also asks which files changed since the last commit it compared from. A full scan runs at
// start, after a configuration change, when a change in CONFIG, Library/ or a plug was found, and every
// `MCP_SCAN_INTERVAL` (every `MCP_SCAN_INTERVAL_NO_HISTORY` at most where a space keeps no history); it
// skips pages whose content and context are unchanged.

import type { Config } from "./config.ts";
import type { Log } from "./log.ts";
import { fullScanInterval, type ChangeSummary, type Scanner } from "./scan.ts";
import type { State } from "./state.ts";

/** How often the schedule looks at the spaces when the check on change is off. */
const IDLE_TICK = 60_000;
/** How long a render waits for the full scan a change in the libraries started, before it is refused. */
export const LIBRARY_WAIT = 10_000;

export class Changes {
  private readonly scanner: Scanner;
  private readonly state: State;
  private readonly config: Config;
  private readonly log: Log;
  /** Per space: the check running now, and the one that starts after it, which every caller since shares. */
  private readonly running = new Map<string, Promise<ChangeSummary>>();
  private readonly next = new Map<string, Promise<ChangeSummary>>();
  /** Spaces a full scan is asked for (null: every space); run as soon as no scan runs. */
  private wanted: Set<string> | null | undefined = undefined;
  private timer: NodeJS.Timeout | null = null;
  /** When a full scan of a space was last asked for by the schedule. */
  private readonly tried = new Map<string, number>();

  constructor(d: { scanner: Scanner; state: State; config: Config; log: Log }) {
    this.scanner = d.scanner;
    this.state = d.state;
    this.config = d.config;
    this.log = d.log;
  }

  /**
   * A check on change of the space that starts after this call, and what it did: joins the next
   * one when a check is running, so that a change made before the call is seen. Rejects when the
   * check fails (the listing or the history cannot be read): a render is then refused.
   */
  current(space: string): Promise<ChangeSummary> {
    const queued = this.next.get(space);
    if (queued) return queued;
    const before = this.running.get(space) ?? Promise.resolve(null);
    const p = before
      .catch(() => null)
      .then(() => {
        this.next.delete(space);
        const run = this.scanner.checkChanges(space, (sp) => this.fullScan([sp]));
        this.running.set(space, run);
        return run.finally(() => {
          if (this.running.get(space) === run) this.running.delete(space);
        });
      });
    this.next.set(space, p);
    return p;
  }

  /**
   * Waits, up to `ms`, for the full scan that a change in CONFIG, Library/ or a plug started in the
   * space (`SpaceState.libraryPending`); until it ends, rendering there is refused (State.renderBlock).
   */
  async settled(space: string, ms = LIBRARY_WAIT): Promise<void> {
    const until = Date.now() + ms;
    while (this.state.spaces.get(space)?.libraryPending != null && Date.now() < until) {
      this.drain();
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  /** Asks for a full scan of the spaces (all when none are named); it runs as soon as no scan runs. */
  fullScan(spaces?: readonly string[]) {
    if (spaces === undefined || this.wanted === null) this.wanted = null;
    else this.wanted = new Set([...(this.wanted ?? []), ...spaces]);
    this.drain();
  }

  private drain() {
    if (this.wanted === undefined || this.state.scanning) return;
    const only = this.wanted === null ? undefined : [...this.wanted];
    this.wanted = undefined;
    void this.scanner
      .run(only ? { only } : {})
      .catch((e) => this.log.error("scan.failed", { error: (e as Error).message }))
      .finally(() => this.drain());
  }

  /** Every tick: the full scans that are due, then a check on change of every other guarded space. */
  async tick(now = Date.now()): Promise<void> {
    this.drain();
    const due: string[] = [];
    for (const s of this.state.spaces.values()) {
      const interval = fullScanInterval(this.config, s);
      // Due an interval after the last scan or the last try, whichever is newer: a scan that fails, or
      // one that is still running, is tried again at the same interval, not on every tick.
      const last = Math.max(s.lastScan?.getTime() ?? -Infinity, this.tried.get(s.space) ?? -Infinity);
      const scheduled = interval > 0 ? now - last >= interval : last === -Infinity;
      // A change in the libraries waits for a full scan: asked again until one ends. Only a scheduled try
      // moves the next one, so that ticks of a pending change do not put off the regular scan.
      if (scheduled) this.tried.set(s.space, now);
      if (scheduled || s.libraryPending !== null) due.push(s.space);
    }
    if (due.length) this.fullScan(due);
    if (this.config.checkInterval === 0) return;
    await Promise.all(
      [...this.state.spaces.values()]
        .filter((s) => s.guarded && !due.includes(s.space))
        .map((s) =>
          this.current(s.space).then(
            (r) => {
              if (r.changed) this.log.info("check.changed", { space: s.space, ...r });
            },
            (e) => this.log.error("check.failed", { space: s.space, error: (e as Error).message }),
          ),
        ),
    );
  }

  start() {
    const every = this.config.checkInterval > 0 ? this.config.checkInterval : IDLE_TICK;
    this.timer = setInterval(() => void this.tick(), every);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
