// The transclusions of a page followed to their end before it is rendered (docs/security.md, section
// 12). SilverBullet expands a transclusion from the stored page it names, and that page's
// transclusions in turn; a page whose expression render-note leaves out must not be expanded that
// way, however many pages lie between. What the last scan and the writes through the server recorded
// (State.textOnly) is not enough: a page written by another route since then is not in it. So every
// page a transclusion reaches is read and checked here, before the render, and a chain that cannot be
// followed to its end refuses the render, and so does a page on the way that holds a page variable
// the filter refuses.
//
// What was followed is what the render may load: the guard of the render (render.ts) lets the
// client read the rendered page and the clean pages followed here, and nothing else while anything is
// left out; after the render the revisions of these pages are compared with the ones read here.

import { pageNameOf } from "./access.ts";
import { FileIndex, isCodePlace, transclusionTargets, type Transclusion } from "./filter/filter.ts";
import type { Allowlist } from "./filter/allowlist.ts";
import type { VariableContext } from "./filter/variables.ts";
import { definesVariables } from "./filter/shown.ts";

/** The most pages one render follows; past it the transclusions count as not followed completely. */
export const FOLLOW_LIMIT = 64;

export class Unfollowable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "Unfollowable";
  }
}

/** A page the transclusions reach holds a page variable the filter refuses: SilverBullet 3 evaluates it from the stored page, so leaving the transclusion out is not enough. */
export class RefusedVariable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RefusedVariable";
  }
}

/** A page as read for the follow: its text and its revision. */
export type ReadPage = { text: string; etag: string | null };

/** What the check says about a page for the follow. */
export type PageVerdict = { refused: boolean; variable: boolean; transclusions: readonly Transclusion[] };

export type FollowDeps = {
  /** The page as the reader's SilverBullet gives it, or null when it gives none (no such page, or none for this reader): the render cannot load it either. */
  read(file: string): Promise<ReadPage | null>;
  /** The paths of the space's files, for a target SilverBullet looks up among them (`FileIndex`). */
  list(): Promise<readonly string[]>;
  /**
   * The write filter and the rule on a page, within `timeLimitMs`: whether they refuse anything on it,
   * and its transclusions. Throws when the check cannot decide. `etag`: the revision read, for a cache.
   */
  check(source: string, page: string, timeLimitMs: number, file: string, etag: string | null): Promise<PageVerdict>;
  /** The pages already known to hold a page variable the filter refuses (State.variablePages). */
  variables: ReadonlySet<string>;
  /** The pages already known to hold an expression left out of renders, or to transclude one (State.textOnly). */
  textOnly: ReadonlySet<string>;
  /** Whether CONFIG is an ordinary page (State.libraryOnly). */
  libraryOnly: boolean;
};

export type FollowOptions = {
  /** The most pages followed. */
  limit?: number;
  /** The time all checks of the follow may take together, in ms; past it the transclusions count as not followed completely. */
  budgetMs?: number;
};

export type Followed<T extends Transclusion = Transclusion> = {
  /** The transclusions of the page that lead, directly or through other pages, to a page that holds what the filter refuses; with the page each names. */
  text: Array<{ transclusion: T; target: string }>;
  /** Pages in CONFIG or Library/ the transclusions reach: the filter does not judge them, so where they lead is not known. */
  unscanned: string[];
};

type Node = { kind: "missing" | "text" | "unscanned" } | { kind: "page"; edges: string[] };

/** Every page a follower reached, by what it found there. */
export type Visited = {
  /** Pages read and judged clean, with the revision read and whether the page may define page variables. */
  checked: Array<{ file: string; etag: string | null; variables: boolean }>;
  /** Pages that hold what the filter refuses, or transclude one that does (also those known from the scan, not read). */
  refused: string[];
  /** Pages the reader's SilverBullet gave nothing for. */
  missing: string[];
};

/**
 * Follows transclusions; one follower per render, so that the pages it reached, and its time budget,
 * are shared by every follow of that render (the page's own text, and the text shown).
 */
export class Follower {
  private readonly deps: FollowDeps;
  private readonly limit: number;
  private readonly until: number;
  private readonly budgetMs: number;
  private index: FileIndex | null = null;
  private readonly nodes = new Map<string, Promise<Node>>();
  private readonly etags = new Map<string, string | null>();
  private readonly defining = new Set<string>();
  private visitedCount = 0;

  constructor(deps: FollowDeps, opts: FollowOptions = {}) {
    this.deps = deps;
    this.limit = opts.limit ?? FOLLOW_LIMIT;
    this.budgetMs = opts.budgetMs ?? Number.POSITIVE_INFINITY;
    this.until = Date.now() + this.budgetMs;
  }

  /** What every follow of this follower reached so far. */
  async visited(): Promise<Visited> {
    const out: Visited = { checked: [], refused: [], missing: [] };
    for (const [file, n] of this.nodes) {
      const node = await n.catch(() => null);
      if (!node) continue;
      if (node.kind === "page") out.checked.push({ file, etag: this.etags.get(file) ?? null, variables: this.defining.has(file) });
      else if (node.kind === "text") out.refused.push(file);
      else if (node.kind === "missing") out.missing.push(file);
    }
    return out;
  }

  /** The files a transclusion on `from` may stand for, pages only. */
  private async targetsOf(t: Transclusion, from: string): Promise<string[]> {
    const out = new Set<string>();
    for (const target of transclusionTargets(t.raw, from, t.image)) {
      if (target.path.endsWith(".md")) out.add(target.path);
      if (!target.lookup) continue;
      this.index ??= new FileIndex(await this.deps.list());
      for (const other of this.index.others(target.path)) if (other.endsWith(".md")) out.add(other);
    }
    return [...out];
  }

  private async evaluate(file: string): Promise<Node> {
    const { deps } = this;
    const name = pageNameOf(file);
    if (deps.variables.has(name)) throw new RefusedVariable("a page the transclusions reach holds a page variable the write filter refuses");
    if (deps.textOnly.has(name)) return { kind: "text" };
    if (isCodePlace(name, deps.libraryOnly)) return { kind: "unscanned" };
    if (++this.visitedCount > this.limit) throw new Unfollowable(`the transclusions reach more than ${this.limit} pages`);
    const page = await deps.read(file);
    if (page === null) return { kind: "missing" };
    this.etags.set(file, page.etag);
    if (definesVariables(page.text)) this.defining.add(file);
    const left = this.until - Date.now();
    if (left <= 0) throw new Unfollowable(`the checks of the pages the transclusions reach took more than ${this.budgetMs} ms together`);
    const verdict = await deps.check(page.text, name, Math.min(left, this.budgetMs), file, page.etag);
    if (verdict.variable) throw new RefusedVariable("a page the transclusions reach holds a page variable the write filter refuses");
    if (verdict.refused) return { kind: "text" };
    const edges = new Set<string>();
    for (const t of verdict.transclusions) for (const target of await this.targetsOf(t, name)) edges.add(target);
    return { kind: "page", edges: [...edges] };
  }

  private node(file: string): Promise<Node> {
    let n = this.nodes.get(file);
    if (!n) {
      n = this.evaluate(file);
      this.nodes.set(file, n);
    }
    return n;
  }

  /** The transclusions of `page` followed to their end: which lead to what the filter refuses, and which pages could not be judged. */
  async follow<T extends Transclusion>(page: string, transclusions: readonly T[]): Promise<Followed<T>> {
    const text: Followed<T>["text"] = [];
    const unscanned = new Set<string>();
    for (const t of transclusions) {
      let leads: string | null = null;
      for (const start of await this.targetsOf(t, page)) {
        // Every page reachable from this target, each once.
        const seen = new Set([start]);
        const queue = [start];
        while (queue.length) {
          const file = queue.shift()!;
          const n = await this.node(file);
          if (n.kind === "text") {
            leads ??= start;
            break;
          }
          if (n.kind === "unscanned") unscanned.add(pageNameOf(file));
          if (n.kind !== "page") continue;
          for (const e of n.edges) {
            if (!seen.has(e)) {
              seen.add(e);
              queue.push(e);
            }
          }
        }
        if (leads) break;
      }
      if (leads) text.push({ transclusion: t, target: leads });
    }
    return { text, unscanned: [...unscanned].sort() };
  }
}

/** The transclusions of `page` followed to their end, by a follower of its own. */
export async function followTransclusions<T extends Transclusion>(page: string, transclusions: readonly T[], deps: FollowDeps, opts: FollowOptions = {}): Promise<Followed<T>> {
  return new Follower(deps, opts).follow(page, transclusions);
}

/**
 * Verdicts by page revision: a page read again at the same revision, with the same allowlist and the
 * same variable context, is not checked again. Bounded; the entry used least recently goes first.
 */
export class VerdictCache {
  private readonly entries = new Map<string, { allow: Allowlist; verdict: PageVerdict }>();
  private readonly max: number;

  constructor(max = 512) {
    this.max = max;
  }

  private key(space: string, file: string, etag: string, context: VariableContext): string {
    return JSON.stringify([space, file, etag, context.major, context.libraryRoots, context.rootsUnknown ?? "", context.codeWidgets ?? null, context.customSyntax ?? null, context.cutPages ?? []]);
  }

  get(space: string, file: string, etag: string | null, allow: Allowlist, context: VariableContext): PageVerdict | undefined {
    if (etag === null || etag.startsWith("W/")) return undefined;
    const k = this.key(space, file, etag, context);
    const e = this.entries.get(k);
    if (!e || e.allow !== allow) return undefined;
    this.entries.delete(k);
    this.entries.set(k, e);
    return e.verdict;
  }

  set(space: string, file: string, etag: string | null, allow: Allowlist, context: VariableContext, verdict: PageVerdict) {
    if (etag === null || etag.startsWith("W/")) return;
    const k = this.key(space, file, etag, context);
    this.entries.delete(k);
    this.entries.set(k, { allow, verdict });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }
}
