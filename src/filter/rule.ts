// The rule on what a page shows (beside the write filter, which judges what is written).
// Text a page shows must be text the filter can check completely within the time limit. Every `${`
// is judged wherever it stands; strings and data are judged decoded; joins in shown text follow the
// joining rule.
//
// In code (a fence, a code span, indented code) a complete directive also passes when evaluating
// it can run nothing (`runsSomething` below): pages that document shell, compose or template
// variables hold many `${NAME}` that are no Lua at all. A call that is not on the allowlist, a
// never-allowed name and a start that never closes stay refused there as everywhere.
//
// `judgePage` returns the reasons it finds, each with an id from REASONS, the page, the line and
// the range; shown.ts turns each into a refusal (writes) or a finding (the scan). The rule reads;
// it never evaluates or follows
// anything. Its one limit is the time limit the caller passes; the Markdown parse itself cannot be
// interrupted, so a caller that must hold the limit runs this in a worker (check.ts).

import { parser as luaParser } from "./vendor/silverbullet/parse-lua.js";
import type { SyntaxNode } from "@lezer/common";
import { parseMarkdown } from "./markdown.ts";
import { isNeverAllowed, type Allowlist } from "./allowlist.ts";
import { argumentsOf, calleePath, checkExpression, faultDetail, lineIndex, scanDirective, BAKED_OPEN, type Budget } from "./filter.ts";
import { judgeParts, type JoinPart } from "./join.ts";
import { definedNames, isDefined, prepare, type DefinedNames, type PageVariables, type Place } from "./variables.ts";

/** Every reason the rule can give, with one line for the reports. */
export const REASONS = {
  expression: { text: "an expression in the text must pass the write filter" },
  "nest-literal": { text: "a string an expression shows must pass the filter" },
  "nest-data": { text: "the frontmatter and data blocks must pass the filter" },
  "nest-name": { text: "the page's name must pass the filter" },
  "join-values": { text: "shown text may not join two values" },
  "join-cut": { text: "shown text may not join a cut string" },
  "join-literal": { text: "shown text built by joining must be checkable as a whole" },
  "join-function": { text: "template.each takes a template" },
  codes: { text: "shown text may not be built from character codes" },
  "make-text": { text: "shown text may not be made by text-changing functions" },
  "yaml-plain": { text: "data must be plain YAML scalars" },
  time: { text: "the check must end within the time limit" },
  complex: { text: "the check must be able to follow the page to its end" },
  variable: { text: "a page variable must be one the rule allows, used as it allows" },
  "code-fence": { text: "an expression in a fenced block must pass the filter or run nothing" },
  "code-span": { text: "an expression in code must pass the filter or run nothing" },
  "code-indent": { text: "an expression in indented code must pass the filter or run nothing" },
  "index-adjacent": { text: "text must pass the filter in every form SilverBullet indexes" },
  attribute: { text: "inline attribute values must pass the filter" },
  url: { text: "link targets must pass the filter" },
  escape: { text: "no form of the directive opener other than `${`" },
  unclosed: { text: "every `${` must close" },
  cr: { text: "line breaks must be `\\n`" },
  ctx: { text: "_CTX only for the current page and the source page's name" },
  "data-reads": { text: "data and names may not read data" },
} as const satisfies Record<string, { text: string }>;

export type ReasonId = keyof typeof REASONS;

export type Reason = {
  id: ReasonId;
  page: string;
  /** 1-based line in the page; 0 for the page as a whole (its name, the time limit). */
  line: number;
  /** Offsets in the page source, as the filter's violations carry them. */
  from: number;
  to: number;
  detail: string;
  /** For a directive in a code span, fence or indented code: what its body is, so that reports can split code by what it holds. */
  holds?: BodyShape;
};

/** What a directive body is: no Lua at all (a shell or template variable), a bare name or constant, or any other Lua. */
export type BodyShape = "not-lua" | "name-or-constant" | "lua";

export type Judgement = {
  page: string;
  reasons: Reason[];
  /** Whether a reason was found. */
  refused: boolean;
  directives: number;
  ms: number;
};

export type RuleOptions = {
  /** The time limit in ms, the rule's only limit. The caller holds it; the rule stops judging when it is over. */
  timeLimitMs: number;
  /**
   * The page's variables (variables.ts). With them a definition the filter allows is judged by its
   * value, and every other directive with each variable replaced by its value; without, every
   * definition is refused as the expression that does not parse it is.
   */
  variables?: PageVariables;
  /**
   * The roots the space's libraries assign (variables.ts); null or absent when they are not known.
   * A directive in code runs nothing only where its names are known to be defined by nobody.
   */
  libraryRoots?: readonly string[] | null;
};

/** `string.*` functions that cut a string: fine alone, refused in a join. */
const CUTS = new Set(["string.sub", "string.match", "string.gmatch", "string.split", "string.find"]);
/** `string.*` functions that build text from codes. */
const CODES = new Set(["string.char", "string.pack"]);
/** `string.*` functions that make or change text in a way a reader of the page cannot see. */
const MAKERS = new Set(["string.format", "string.gsub", "string.rep", "string.reverse", "string.lower", "string.upper"]);
/** Query clauses whose expressions are never shown. */
const UNSHOWN_CLAUSES = new Set(["WhereClause", "HavingClause", "OrderByClause", "LimitClause", "OffsetClause"]);
/** Roots that read data; a directive in data or a name may use none of them. */
const READERS = new Set(["query", "index", "_CTX"]);

/** Where a directive stands; decides the reason id of what is found in it. */
type Where = "text" | "literal" | "data" | "name" | "fence" | "span" | "indent" | "url" | "attribute";
const CONTEXT_ID: Record<Where, ReasonId> = {
  text: "expression",
  literal: "nest-literal",
  data: "nest-data",
  name: "nest-name",
  fence: "code-fence",
  span: "code-span",
  indent: "code-indent",
  url: "url",
  attribute: "attribute",
};
const DATA_CONTEXTS = new Set<Where>(["data", "name", "attribute"]);
/** Where a directive stands, as the page's variables reach it (variables.ts): code counts as text. */
const PLACE: Record<Where, Place> = { text: "text", fence: "text", span: "text", indent: "text", literal: "string", data: "elsewhere", name: "elsewhere", url: "elsewhere", attribute: "elsewhere" };
/** Contexts whose id a finding in a string inside a directive keeps. */
const KEPT_CONTEXTS = new Set<Where>(["fence", "span", "indent", "url", "attribute"]);
/** Where a directive that can run nothing passes although the write filter's rules refuse it: code. */
const CODE_CONTEXTS = new Set<Where>(["fence", "span", "indent"]);

type Found = { id: ReasonId; detail: string; holds?: BodyShape };

/** A character position in some text, mapped to an offset of the page source. */
type Mapped = (pos: number) => number;
const identity: Mapped = (p) => p;

class Deadline {
  readonly until: number;
  over = false;
  constructor(ms: number) {
    this.until = performance.now() + ms;
  }
  check(): boolean {
    if (!this.over && performance.now() > this.until) this.over = true;
    return this.over;
  }
}

/**
 * The reasons the rule finds on a page. `page` is the page's name without `.md`; the name is
 * judged too (SilverBullet shows names). The server calls it through shown.ts, in check.ts's worker.
 */
export function judgePage(source: string, page: string, allow: Allowlist, options: RuleOptions): Judgement {
  const t0 = performance.now();
  const deadline = new Deadline(options.timeLimitMs);
  const judge = new Judge(source, page, allow, deadline, options.variables, options.libraryRoots);
  try {
    judge.run();
  } catch (e) {
    // The fault is attributed to the directive (or other construct) being judged when it was raised, so
    // that the scan's report names the line a person must fix; a fault before any construct is line 0.
    judge.recordFault(e);
  }
  return {
    page,
    reasons: judge.reasons,
    refused: judge.reasons.length > 0,
    directives: judge.directives,
    ms: Math.round(performance.now() - t0),
  };
}

/** The reasons the rule finds in a page's or file's name: a directive in it is shown by every list that names the page. */
export function judgeName(name: string, allow: Allowlist, options: RuleOptions): Reason[] {
  const judge = new Judge("", name, allow, new Deadline(options.timeLimitMs));
  try {
    judge.judgeNameOnly();
  } catch (e) {
    judge.recordFault(e);
  }
  return judge.reasons;
}

class Judge {
  readonly reasons: Reason[] = [];
  directives = 0;
  private readonly text: string;
  /** Offsets of `text` mapped to offsets of `source`; identity unless line breaks other than `\n` were removed. */
  private readonly toSource: Mapped;
  private readonly lineOf: (pos: number) => number;
  private readonly seen = new Set<string>();
  private readonly budget: Budget = { left: Number.POSITIVE_INFINITY };
  private readonly page: string;
  private readonly allow: Allowlist;
  private readonly deadline: Deadline;
  private readonly vars: PageVariables | undefined;
  /** The names something defines in the space (variables.ts); null when they are not known. */
  private readonly defined: DefinedNames | null;
  /** The text position of the construct being judged, so that a fault can be attributed to its line; -1 before any. */
  private at = -1;

  constructor(source: string, page: string, allow: Allowlist, deadline: Deadline, vars?: PageVariables, libraryRoots?: readonly string[] | null) {
    this.page = page;
    this.allow = allow;
    this.deadline = deadline;
    this.vars = vars;
    this.defined = definedNames(allow, libraryRoots, vars ? [...vars.allowed.keys(), ...vars.refused.keys()] : []);
    this.lineOf = lineIndex(source);
    // Line breaks other than `\n` are removed before judging; positions map back to the source.
    if (!source.includes("\r")) {
      this.text = source;
      this.toSource = identity;
      return;
    }
    const map: number[] = [];
    let text = "";
    for (let i = 0; i < source.length; i++) {
      if (source[i] === "\r") {
        if (source[i + 1] !== "\n") this.push({ id: "cr", detail: "line breaks must be `\n`" }, i, i + 1);
        continue;
      }
      map.push(i);
      text += source[i];
    }
    map.push(source.length);
    this.text = text;
    this.toSource = (p) => map[Math.min(p, map.length - 1)];
  }

  /** Records a finding at a range of the source; `from` below zero means the page as a whole. */
  private push(f: Found, from: number, to: number) {
    const key = `${f.id}\n${from}\n${f.detail}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const reason: Reason = { id: f.id, page: this.page, line: from < 0 ? 0 : this.lineOf(from), from: Math.max(0, from), to: Math.max(0, to), detail: f.detail };
    if (f.holds) reason.holds = f.holds;
    this.reasons.push(reason);
  }

  private timeUp(): boolean {
    if (!this.deadline.check()) return false;
    this.push({ id: "time", detail: "the check did not end within the time limit" }, -1, -1);
    return true;
  }

  /** Records a fault (a stack overflow or other throw) as `complex`, at the line of the construct being judged when it was raised. */
  recordFault(e: unknown) {
    const from = this.at < 0 ? -1 : this.toSource(this.at);
    this.push({ id: "complex", detail: faultDetail(e) }, from, from < 0 ? -1 : from + 2);
  }

  judgeNameOnly() {
    if (!this.page.includes("${")) return;
    this.judgeText(this.page, "name", () => -1);
  }

  run() {
    const text = this.text;
    this.judgeNameOnly();

    // What the Markdown parser makes of the page: where code is, which fences are data.
    const tree = parseMarkdown(text);
    const ranges: Array<{ from: number; to: number; where: Where }> = [];
    const yaml: Array<{ from: number; to: number }> = [];
    tree.iterate({
      enter: (n) => {
        if (n.name === "InlineCode") ranges.push({ from: n.from, to: n.to, where: "span" });
        else if (n.name === "CodeBlock") ranges.push({ from: n.from, to: n.to, where: "indent" });
        else if (n.name === "FencedCode") {
          const info = n.node.getChild("CodeInfo");
          const lang = info ? text.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
          if (lang === "data" || lang.startsWith("#")) {
            // A data block: judged decoded, as data. The body is the lines between the fence lines.
            const open = text.indexOf("\n", n.from);
            const closeLine = text.lastIndexOf("\n", n.to - 1);
            if (open !== -1 && closeLine > open) yaml.push({ from: open + 1, to: closeLine });
          }
          ranges.push({ from: n.from, to: n.to, where: "fence" });
        }
      },
    });
    ranges.sort((a, b) => a.from - b.from);
    const frontmatter = frontmatterOf(text);
    if (frontmatter) yaml.push(frontmatter);
    yaml.sort((a, b) => a.from - b.from);
    const inYaml = (pos: number) => yaml.some((y) => pos >= y.from && pos < y.to);
    const whereOf = (pos: number): Where => {
      // The innermost range: the ranges are nested or disjoint, so the last one that starts before `pos` and holds it.
      let found: Where = "text";
      for (const r of ranges) {
        if (r.from > pos) break;
        if (pos < r.to) found = r.where;
      }
      return found;
    };

    // Every directive start in the text, judged where it stands; the YAML regions are judged decoded below.
    for (let pos = text.indexOf("${"); pos !== -1; pos = text.indexOf("${", pos + 2)) {
      if (this.timeUp()) return;
      if (inYaml(pos)) continue;
      this.at = pos;
      const where = whereOf(pos);
      const judged = this.judgeDirective(text, pos, where);
      const from = this.toSource(pos);
      // A directive must be complete on its page. In code it keeps the code context's id.
      const unclosedId = where === "text" ? "unclosed" : CONTEXT_ID[where];
      const code = where !== "text";
      if (judged === "unclosed") {
        this.push({ id: unclosedId, detail: "a directive start that never closes on its page", ...(code ? { holds: "not-lua" as const } : {}) }, from, from + 2);
        continue;
      }
      for (const f of judged.found) {
        const wrapped = wrap(where, f);
        if (code) wrapped.holds = judged.holds;
        this.push(wrapped, from, this.toSource(judged.to));
      }
    }

    // Baked sections: their expression is re-evaluated by a person's command.
    for (const m of text.matchAll(BAKED_OPEN)) {
      if (this.timeUp()) return;
      this.at = m.index!;
      // Re-evaluated by a command, not as part of the page: the page's variables do not reach it.
      for (const f of this.judgeBody(m[1], "text", true, false)) this.push(f, this.toSource(m.index!), this.toSource(m.index! + m[0].length));
    }

    // Data: the frontmatter and the data blocks, decoded as YAML scalars are decoded.
    for (const y of yaml) {
      if (this.timeUp()) return;
      this.at = y.from;
      const decoded = decodeYaml(text.slice(y.from, y.to));
      const map: Mapped = (p) => this.toSource(y.from + decoded.map[Math.min(p, decoded.map.length - 1)]);
      for (const at of [...decoded.aliases, ...decoded.tags].sort((x, y) => x - y)) this.push({ id: "yaml-plain", detail: "not a plain scalar" }, map(at), map(at) + 1);
      this.judgeText(decoded.text, "data", map);
    }

    // Attribute values and link targets are judged as data. Between the per-construct loops no one
    // line holds a fault, so a fault here is the page as a whole (line 0), not the last construct's line.
    this.at = -1;
    const scan = new IndexScan(text, () => this.timeUp());
    for (const a of scan.attributes()) {
      if (this.timeUp()) return;
      this.at = a.from;
      const decoded = decodeYaml(a.value);
      const map: Mapped = (p) => this.toSource(a.from + decoded.map[Math.min(p, decoded.map.length - 1)]);
      this.judgeText(decoded.text, "attribute", map);
    }

    this.at = -1;
    for (const u of urlsOf(text)) {
      if (this.timeUp()) return;
      this.at = u.from;
      let decoded: string;
      try {
        decoded = decodeURIComponent(u.url);
      } catch {
        continue;
      }
      if (decoded === u.url) continue;
      this.judgeText(decoded, "url", () => this.toSource(u.from));
    }

    this.at = -1;
    // Text is judged in every form SilverBullet indexes.
    for (const j of scan.joins()) {
      if (this.timeUp()) return;
      this.push({ id: "index-adjacent", detail: "the text must pass the filter in every form SilverBullet indexes" }, this.toSource(j.from), this.toSource(j.to));
    }

    // No other form of the directive opener, anywhere.
    for (const m of text.matchAll(ESCAPED_START)) {
      if (this.timeUp()) return;
      if (m[0] === "${") continue; // the plain start: judged as a directive
      this.push({ id: "escape", detail: "a form of the directive opener other than `${`" }, this.toSource(m.index!), this.toSource(m.index! + m[0].length));
    }
  }

  /**
   * Judges every directive start in `text` (a decoded string, a name, decoded data). Each finding
   * is wrapped in the context's id and either recorded at the mapped position or, with `collect`,
   * handed back to the caller (a string inside a directive: the caller reports it in place).
   */
  private judgeText(text: string, where: Where, map: Mapped, collect?: Found[]) {
    for (let pos = text.indexOf("${"); pos !== -1; pos = text.indexOf("${", pos + 2)) {
      if (this.timeUp()) return;
      const judged = this.judgeDirective(text, pos, where);
      const found = judged === "unclosed" ? [{ id: CONTEXT_ID[where], detail: "a directive that never closes" }] : judged.found.map((f) => wrap(where, f));
      for (const f of found) {
        if (collect) collect.push(f);
        else this.push(f, map(pos), map(judged === "unclosed" ? pos + 2 : judged.to));
      }
    }
  }

  /**
   * One directive start: its bodies by the end either release takes, each judged. "unclosed": refused
   * unless both releases close it on the page.
   */
  private judgeDirective(text: string, pos: number, where: Where): { found: Found[]; to: number; holds: BodyShape } | "unclosed" {
    const { bodies, luaOpen } = scanDirective(text, pos, this.budget);
    if (bodies.length === 0 || luaOpen) {
      if (bodies.length) this.directives++;
      return "unclosed";
    }
    this.directives++;
    const found: Found[] = [];
    let to = pos + 2;
    for (const body of bodies) {
      to = Math.max(to, body.to);
      for (const f of this.judgeBody(body.body, where, bodies.length === 1)) if (!found.some((g) => g.id === f.id && g.detail === f.detail)) found.push(f);
    }
    return { found, to, holds: bodyShape(bodies[bodies.length - 1].body) };
  }

  /**
   * The findings on one directive body: the write filter's rules, then the rule's own. `oneReading`
   * says that both releases read the directive with this one body (the baked markers have one too).
   * In code, what the filter's rules find is dropped when evaluating the body can run nothing.
   */
  private judgeBody(written: string, where: Where, oneReading = true, scoped = true): Found[] {
    const found: Found[] = [];
    const seen = new Set<string>();
    const add = (id: ReasonId, detail: string) => {
      const key = `${id}\n${detail}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ id, detail });
    };
    // The page's variables: a definition is judged by its value, as text the page shows, whether it
    // shows it or not; a reference as the value it stands for.
    let body = written;
    if (this.vars && scoped) {
      const p = prepare(written, this.vars, PLACE[where]);
      if (p.kind === "refused") return [{ id: "variable", detail: `${p.name}: ${p.why}` }];
      if (p.kind === "body" && p.problem) add("variable", p.problem);
      body = p.body;
    }
    const violations = checkExpression(body, this.allow);
    if (violations.length > 0) {
      const runs = CODE_CONTEXTS.has(where) ? (oneReading ? runsSomething(body, this.allow, () => this.timeUp(), this.defined) : "it can be read in more than one way") : null;
      if (!CODE_CONTEXTS.has(where)) for (const v of violations) add("expression", `${v.rule}: ${v.detail}`);
      else if (runs !== null) for (const v of violations) add("expression", `${v.rule}: ${v.detail} (${runs})`);
    }

    const src = `_(${body})`;
    const tree = luaParser.parse(src);
    const textOf = (n: SyntaxNode) => src.slice(n.from, n.to);
    const short = (n: SyntaxNode) => textOf(n).slice(0, 40);
    // A string inside a directive is shown as text: its directives are judged like any other. In code,
    // a link target or an attribute the finding keeps that context's id.
    const inner: Where = KEPT_CONTEXTS.has(where) ? where : "literal";
    const nested = (t: string) => {
      const collected: Found[] = [];
      this.judgeText(t, inner, identity, collected);
      for (const f of collected) add(f.id, f.detail);
    };
    const handled = new Set<number>(); // strings and chains judged as part of a join, by position
    let reads = false;
    const noteReads = () => {
      reads = true;
    };

    const walk = (n: SyntaxNode, shown: boolean) => {
      if (n.type.isError) return;
      switch (n.name) {
        case "Query":
          reads = true;
          for (let c = n.firstChild; c; c = c.nextSibling) {
            const clause = c.name === "QueryClause" ? c.firstChild! : c;
            walk(clause, shown && !UNSHOWN_CLAUSES.has(clause.name));
          }
          return;
        case "LiteralString":
          if (shown && !handled.has(n.from)) nested(decodeLuaString(textOf(n)));
          return;
        case "BinaryExpression":
          if (shown && n.getChild("Concat")) this.judgeJoin(n, src, add, nested, handled);
          break;
        case "FunctionCall": {
          if (n.from === 0 && n.parent?.name === "Block") break; // the `_(...)` wrapper
          const joined = calleePath(n.firstChild!, src).join(".");
          const args = argumentsOf(n);
          if (shown && CODES.has(joined)) add("codes", short(n));
          if (shown && MAKERS.has(joined)) add("make-text", short(n));
          if (joined === "template.each" && args[1] && !isTemplate(args[1], src)) add("join-function", short(args[1]));
          break;
        }
        case "Name":
        case "Property":
        case "MemberExpression": {
          const p = n.parent;
          const innerOfChain = p !== null && (p.name === "Property" || p.name === "MemberExpression") && p.firstChild!.from === n.from;
          const callee = p?.name === "FunctionCall" && p.firstChild!.from === n.from;
          if (!innerOfChain && (n.name !== "Name" || callee || isValueName(n))) this.judgeChain(calleePath(n, src), n, src, add, noteReads);
          break; // the index expressions of a[x] are walked below
        }
      }
      for (let c = n.firstChild; c; c = c.nextSibling) walk(c, shown);
    };
    walk(tree.topNode, true);
    if (reads && DATA_CONTEXTS.has(where)) add("data-reads", body.trim().slice(0, 40));
    return found;
  }

  /** A reference chain: `_CTX` beyond what is data. */
  private judgeChain(path: string[], n: SyntaxNode, src: string, add: (id: ReasonId, detail: string) => void, reads: () => void) {
    if (path[0] === "_CTX") {
      reads();
      const ok = (path[1] === "currentPage" && !path.includes("<dynamic>")) || (path.length === 3 && path[1] === "sourcePage" && path[2] === "name");
      if (!ok) add("ctx", src.slice(n.from, n.to).slice(0, 40));
    } else if (READERS.has(path[0])) reads();
  }

  /**
   * A chain of `..`: shown text built by joining must be checkable as a whole. Constants side by
   * side are one text, judged as the text they produce; the parts are judged by join.ts.
   */
  private judgeJoin(n: SyntaxNode, src: string, add: (id: ReasonId, detail: string) => void, nested: (t: string) => void, handled: Set<number>) {
    if (handled.has(n.from)) return;
    const operands: SyntaxNode[] = [];
    const flatten = (e: SyntaxNode) => {
      if (e.name === "BinaryExpression" && e.getChild("Concat")) {
        handled.add(e.from);
        for (let c = e.firstChild; c; c = c.nextSibling) if (c.name !== "Concat") flatten(c);
      } else operands.push(e);
    };
    flatten(n);
    const parts: JoinPart[] = [];
    for (const e of operands) {
      const constant = constantOf(e, src);
      if (constant !== null) {
        markStrings(e, handled);
        parts.push({ kind: "constant", text: constant });
      } else {
        const cut = e.name === "FunctionCall" && CUTS.has(calleePath(e.firstChild!, src).join("."));
        parts.push({ kind: "value", cut });
      }
    }
    const detail = src.slice(n.from, n.to).slice(0, 40);
    // An empty constant is nothing: the values on both sides of it stand side by side.
    const judged = judgeParts(parts);
    for (const text of judged.constants) nested(text);
    for (const id of judged.problems) add(id, detail);
  }
}

/**
 * A finding of the write filter's rules on a directive outside the text is reported under the
 * context's id, with the filter's finding as detail: it is the context (a string, data, a name, code,
 * a URL, an attribute) that makes the directive reachable. The rule's own findings keep their id
 * wherever the directive stands.
 */
function wrap(where: Where, f: Found): Found {
  if (where === "text" || f.id !== "expression") return { ...f };
  return { id: CONTEXT_ID[where], detail: `${f.id}: ${f.detail}`, holds: f.holds };
}

/** A `${name = expr}` or `${local name = expr}` body: SilverBullet 3.0 takes it for a page variable and evaluates what follows the sign on its own (`ASSIGNMENT_RE` of client/space_lua/assignment_directive.ts at tag 3.0.0, read wider). */
const ASSIGNMENT = /^\s*(?:local\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/;
/** The plain form of `tagRegex` (HASHTAG below, without the form in angle brackets). */
const PLAIN_HASHTAG = /#\d*[^\d\s!@#$%^&*(),.?":{}|<>\\';/\u2013\u2014][^\s!@#$%^&*(),.?":{}|<>\\]*(?<!-)/y;
/** The start of an inline attribute, anywhere (ATTRIBUTE_START below, not sticky). */
const ATTRIBUTE_ANYWHERE = /\[[\w$]+::?/;
/** A name with its members, as letters: `a`, `a.b`, `a . b`. */
const NAME_CHAIN = /(?<![A-Za-z0-9_.])[A-Za-z_][A-Za-z0-9_]*(?:[ \t]*\.[ \t]*[A-Za-z_][A-Za-z0-9_]*)*/g;
/** An HTML entity. */
const ENTITY = /&#?[0-9A-Za-z]+;/;

/**
 * Whether evaluating a body can run nothing, taken alone: null when it cannot run anything, else why
 * it may. Nothing runs when SilverBullet's parser refuses the body (it throws on the first error
 * node of the same grammar, `parseToAST` of client/space_lua/parse.ts at 2.12.1 and 3.0.0, before
 * anything is evaluated), or when the body is made of names, numbers, `nil`, `true` and `false`, by
 * arithmetic (`+ - * / // % ^`, unary minus, `#`), member and index access and table constructors
 * (an index may be a string): no call, no join, no other string. Every name the body reads is one
 * nobody defines (`defined`: the globals of the release, the roots of the space's libraries, the
 * page's variables, the words of Lua and of a query, and every name that starts with `_`), so it is
 * nil, bare or as the root of a member. Indexing nil, or arithmetic on nil or a table, fails with an
 * error that quotes a type, never a value. With `defined` null (the roots are not known) a name never passes.
 */
function inert(body: string, allow: Allowlist, defined: DefinedNames | null): string | null {
  if (ASSIGNMENT.test(body)) return "an assignment";
  const violations = checkExpression(body, allow);
  // A never-allowed name stays refused although the text around it is no Lua: if some reading of
  // the text were Lua after all, these are the names that must not be in it.
  if (violations.some((v) => v.rule === "denied-name")) return "a never-allowed name";
  if (violations.some((v) => v.rule === "parse-error")) {
    // The parser's tree of text that is no Lua may skip what it cannot place: read the names by
    // their letters too.
    for (const m of body.matchAll(NAME_CHAIN)) {
      const path = m[0].split(".").map((part) => part.trim());
      if (isNeverAllowed(path.join(".")) && !allow.excepts(path)) return "a never-allowed name";
    }
    return null;
  }
  const PLAIN = "more than names, numbers, arithmetic, member access and tables";
  const src = `_(${body})`;
  const call = luaParser.parse(src).topNode.firstChild?.firstChild; // Chunk > Block > the wrapper call
  // Exactly the wrapper call with one argument, from the first character to the last.
  const children: SyntaxNode[] = [];
  for (let c = call?.firstChild; c; c = c.nextSibling) children.push(c);
  const whole = call?.name === "FunctionCall" && call.from === 0 && call.to === src.length && !call.nextSibling;
  if (!whole || children.length !== 4 || children[0].name !== "Name" || children[1].name !== "(" || children[3].name !== ")") return PLAIN;
  const names: string[] = [];
  let structured = false;
  const only = (n: SyntaxNode, tokens: readonly string[], parts: (c: SyntaxNode) => boolean): boolean => {
    for (let c = n.firstChild; c; c = c.nextSibling) if (!tokens.includes(c.name) && !parts(c)) return false;
    return true;
  };
  const key = (n: SyntaxNode) => n.name === "LiteralString" || plain(n);
  const plain = (n: SyntaxNode): boolean => {
    switch (n.name) {
      case "Name":
        names.push(src.slice(n.from, n.to));
        return true;
      case "Number":
      case "nil":
      case "true":
      case "false":
        return true;
      case "Parens":
      case "BinaryExpression":
      case "UnaryExpression":
        return only(n, ["(", ")", "ArithOp", "LenOp"], plain);
      case "Property": {
        // `object.field`: the field is a name of the object, not one the body reads.
        structured = true;
        const object = n.firstChild;
        const dot = object?.nextSibling;
        const field = dot?.nextSibling;
        return !!object && dot?.name === "." && field?.name === "Name" && !field.nextSibling && plain(object);
      }
      case "MemberExpression": {
        structured = true;
        const object = n.firstChild;
        return !!object && plain(object) && only(n, ["[", "]"], (c) => c === object || key(c));
      }
      case "TableConstructor":
        structured = true;
        return only(n, ["{", "}", ",", ";"], (f) => {
          if (f.name === "FieldExp") return only(f, [], plain);
          if (f.name === "FieldProp") return f.firstChild?.name === "Name" && only(f, ["="], (c) => c === f.firstChild || plain(c));
          if (f.name === "FieldDynamic") {
            const k = f.firstChild?.nextSibling;
            return only(f, ["[", "]", "="], (c) => (c === k ? key(c) : plain(c)));
          }
          return false;
        });
      default:
        return false;
    }
  };
  if (!plain(children[2])) return PLAIN;
  // What is left of the write filter's findings are references: names, and members and indexes of them.
  if (!violations.every((v) => v.rule === "reference-not-allowed" || (structured && v.rule === "dynamic-reference"))) return PLAIN;
  if (names.length && defined === null) return "the names the space defines are not known";
  for (const name of names) {
    // A name something defines may run code when it is read: a table of a library, a page variable, a
    // global of the release, a name that starts with `_` (`_CTX`, `_ENV`, `_G`), bare or as a root.
    if (isDefined(defined!, name)) return `it reads ${name}, which is defined`;
  }
  return null;
}

/**
 * Whether evaluating the body of a complete directive can run nothing: null when nothing can run,
 * else why something may. `tick` says that the time limit is over; then the answer is that
 * something may run.
 */
export function runsSomething(body: string, allow: Allowlist, tick: Tick = never, defined: DefinedNames | null = null): string | null {
  if (/[\n\r]/.test(body)) return "it runs over a line break";
  if (body.includes("\\")) return "it holds a backslash";
  if (body.includes("''")) return "it holds two apostrophes in a row";
  if (ENTITY.test(body)) return "it holds an HTML entity";
  if (ATTRIBUTE_ANYWHERE.test(body)) return "it holds what the index reads as an attribute";
  if (body.includes("#<")) return "it holds what the index reads as a hashtag in angle brackets";
  const first = inert(body, allow, defined);
  if (first !== null) return first;
  const removable: Array<[number, number]> = [];
  for (let i = 0; i < body.length; i++) {
    const m = body[i] === "#" ? at(PLAIN_HASHTAG, body, i) : body[i] === "$" ? at(ANCHOR, body, i) : null;
    if (m) removable.push([i, i + m[0].length]);
  }
  if (removable.length === 0) return null;
  const tried = new Set<string>([body]);
  const budget: Budget = { left: Number.POSITIVE_INFINITY };
  // Every subset but the empty one; the time limit is the only bound on how many.
  const pick: boolean[] = removable.map(() => false);
  for (;;) {
    let i = 0;
    while (i < pick.length && pick[i]) pick[i++] = false;
    if (i === pick.length) return null;
    pick[i] = true;
    if (tick()) return "the check did not end in time";
    let cleaned = "";
    let from = 0;
    for (const [k, [a, b]] of removable.entries()) {
      if (!pick[k] || a < from) continue;
      cleaned += body.slice(from, a);
      from = b;
    }
    cleaned += body.slice(from);
    if (tried.has(cleaned)) continue;
    tried.add(cleaned);
    const shown = "${" + cleaned + "}";
    const scan = scanDirective(shown, 0, budget);
    if (scan.luaOpen || scan.bodies.length !== 1 || scan.bodies[0].to !== shown.length) return "with a hashtag or an anchor taken out it ends elsewhere";
    const why = inert(cleaned, allow, defined);
    if (why !== null) return `with a hashtag or an anchor taken out: ${why}`;
  }
}

/** What a directive body is, for reports that split code by what it holds: by SilverBullet's Lua parser, as the filter reads it. */
export function bodyShape(body: string): BodyShape {
  const src = `_(${body})`;
  const tree = luaParser.parse(src);
  let errors = false;
  tree.iterate({ enter: (n) => { if (n.type.isError) errors = true; } });
  if (errors) return "not-lua";
  // The one argument of the wrapper call: a name, a dotted name, a string or a number is a bare value.
  const call = tree.topNode.firstChild?.firstChild; // Chunk > Block > FunctionCall
  const args: string[] = [];
  for (let c = call?.firstChild?.nextSibling; c; c = c.nextSibling) if (!["(", ")", ","].includes(c.name)) args.push(c.name);
  if (args.length === 1 && ["Name", "Property", "LiteralString", "Number", "nil", "true", "false"].includes(args[0])) return "name-or-constant";
  return "lua";
}

/** The text a constant expression produces: a string or number literal, in parentheses too; null for a value. */
function constantOf(e: SyntaxNode, src: string): string | null {
  switch (e.name) {
    case "LiteralString":
      return decodeLuaString(src.slice(e.from, e.to));
    case "Number":
      return src.slice(e.from, e.to);
    case "Parens": {
      for (let c = e.firstChild; c; c = c.nextSibling) if (c.name !== "(" && c.name !== ")") return constantOf(c, src);
      return null;
    }
    case "BinaryExpression": {
      if (!e.getChild("Concat")) return null;
      let out = "";
      for (let c = e.firstChild; c; c = c.nextSibling) {
        if (c.name === "Concat") continue;
        const part = constantOf(c, src);
        if (part === null) return null;
        out += part;
      }
      return out;
    }
    default:
      return null;
  }
}

function markStrings(e: SyntaxNode, handled: Set<number>) {
  if (e.name === "LiteralString") handled.add(e.from);
  for (let c = e.firstChild; c; c = c.nextSibling) markStrings(c, handled);
}

/** `templates.<name>`: a template of the library, which puts each row on a line of its own. */
function isTemplate(arg: SyntaxNode, src: string): boolean {
  const path = calleePath(arg, src);
  return arg.name === "Property" && path.length === 2 && path[0] === "templates";
}

/** A Name that stands for a value, not a member name, key, parameter or label. */
function isValueName(n: SyntaxNode): boolean {
  const p = n.parent;
  if (!p) return true;
  if (p.name === "Property" && n.prevSibling) return false;
  if (p.name === "FunctionCall" && n.prevSibling?.name === ":") return false;
  if (p.name === "FieldProp") return n.prevSibling !== null;
  return !["AttName", "FuncName", "Label", "Goto", "ForNumeric", "NameList", "ArgList"].includes(p.name);
}

/**
 * The text of a Lua string literal as SilverBullet's Lua reads it: the quotes removed, the
 * escapes decoded (`\xNN`, `\u{N}`, `\ddd`, the letter escapes, a line break after a backslash);
 * a long bracket drops a first line break. An unknown escape is taken as the character after the
 * backslash.
 */
export function decodeLuaString(literal: string): string {
  const long = /^\[(=*)\[/.exec(literal);
  if (long) {
    let body = literal.slice(long[0].length, literal.length - long[0].length);
    if (body.startsWith("\r\n")) body = body.slice(2);
    else if (body.startsWith("\n") || body.startsWith("\r")) body = body.slice(1);
    return body;
  }
  const body = literal.slice(1, -1);
  let out = "";
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c !== "\\") {
      out += c;
      continue;
    }
    const d = body[++i];
    if (d === undefined) break;
    switch (d) {
      case "a": out += "\x07"; break;
      case "b": out += "\b"; break;
      case "f": out += "\f"; break;
      case "n": out += "\n"; break;
      case "r": out += "\r"; break;
      case "t": out += "\t"; break;
      case "v": out += "\v"; break;
      case "\n": out += "\n"; break;
      case "z": while (i + 1 < body.length && /\s/.test(body[i + 1])) i++; break;
      case "x": {
        const hex = body.slice(i + 1, i + 3);
        if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 2;
        } else out += d;
        break;
      }
      case "u": {
        const m = /^\{([0-9A-Fa-f]+)\}/.exec(body.slice(i + 1));
        if (m) {
          const code = parseInt(m[1], 16);
          out += code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
          i += m[0].length;
        } else out += d;
        break;
      }
      default: {
        const dec = /^\d{1,3}/.exec(body.slice(i));
        if (dec) {
          out += String.fromCharCode(parseInt(dec[0], 10) & 0xff);
          i += dec[0].length - 1;
        } else out += d;
      }
    }
  }
  return out;
}

/** The frontmatter's YAML: between the opening `---` (after an optional byte order mark) and the closing `---` or `...`. */
function frontmatterOf(text: string): { from: number; to: number } | null {
  // Frontmatter bounds as SilverBullet's parser reads them (parser.ts, FrontMatter, 2.12.1 and 3.0.0).
  const open = /^\uFEFF?---\n/.exec(text);
  if (!open) return null;
  const from = open[0].length;
  const close = /\n---(?=\n|$)/.exec(text.slice(from - 1));
  const to = close ? from - 1 + close.index : text.length;
  return { from, to: Math.max(from, to) };
}

type DecodedYaml = { text: string; map: number[]; aliases: number[]; tags: number[] };

/**
 * YAML text with its quoted scalars decoded: double quotes with their escapes (`\xNN`, `\uNNNN`,
 * `\UNNNNNNNN`, the letter escapes, an escaped line break that joins the lines), single quotes with
 * `''`. The structure is not read: every decoded character is judged wherever it stands (a key, a
 * value, a list entry, a tag). Aliases and tags are noted by position. `map[i]` is the offset in the YAML text of decoded character `i`.
 */
export function decodeYaml(yaml: string): DecodedYaml {
  let text = "";
  const map: number[] = [];
  const aliases: number[] = [];
  const tags: number[] = [];
  const emit = (s: string, at: number) => {
    for (const ch of s) {
      text += ch;
      map.push(at);
    }
  };
  const isSeparator = (ch: string | undefined) => ch === undefined || /[\s:\-,[{]/.test(ch);
  let i = 0;
  while (i < yaml.length) {
    const c = yaml[i];
    if (c === '"') {
      i++;
      while (i < yaml.length && yaml[i] !== '"') {
        const ch = yaml[i];
        if (ch === "\\") {
          const e = yaml[i + 1];
          const simple: Record<string, string> = { "0": "\0", a: "\x07", b: "\b", t: "\t", "\t": "\t", n: "\n", v: "\v", f: "\f", r: "\r", e: "\x1b", " ": " ", '"': '"', "/": "/", "\\": "\\", N: "\u0085", _: "\u00a0", L: "\u2028", P: "\u2029" };
          if (e === undefined) {
            i++;
          } else if (e === "\n") {
            // An escaped line break: the lines join, the next line's indentation is dropped.
            i += 2;
            while (i < yaml.length && (yaml[i] === " " || yaml[i] === "\t")) i++;
          } else if (e === "x" || e === "u" || e === "U") {
            const len = e === "x" ? 2 : e === "u" ? 4 : 8;
            const hex = yaml.slice(i + 2, i + 2 + len);
            if (new RegExp(`^[0-9A-Fa-f]{${len}}$`).test(hex)) {
              const code = parseInt(hex, 16);
              emit(code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd", i);
              i += 2 + len;
            } else {
              emit(e, i);
              i += 2;
            }
          } else if (e in simple) {
            emit(simple[e], i);
            i += 2;
          } else {
            emit(e, i);
            i += 2;
          }
        } else if (ch === "\n") {
          // Quoted lines are joined before judging (stricter than YAML).
          i++;
          while (i < yaml.length && (yaml[i] === " " || yaml[i] === "\t" || yaml[i] === "\n")) i++;
        } else {
          emit(ch, i);
          i++;
        }
      }
      if (i < yaml.length) i++; // the closing quote
    } else if (c === "'") {
      i++;
      while (i < yaml.length) {
        if (yaml[i] === "'") {
          if (yaml[i + 1] === "'") {
            emit("'", i);
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (yaml[i] === "\n") {
          // Quoted lines are joined before judging, as above.
          i++;
          while (i < yaml.length && (yaml[i] === " " || yaml[i] === "\t" || yaml[i] === "\n")) i++;
          continue;
        }
        emit(yaml[i], i);
        i++;
      }
    } else {
      if (c === "*" && isSeparator(yaml[i - 1]) && /[A-Za-z0-9_-]/.test(yaml[i + 1] ?? "")) aliases.push(i);
      if (c === "!" && isSeparator(yaml[i - 1]) && yaml[i + 1] !== undefined && !/\s/.test(yaml[i + 1])) tags.push(i);
      emit(c, i);
      i++;
    }
  }
  map.push(yaml.length);
  return { text, map, aliases, tags };
}

/** `attributeStartRegex` of parser.ts, sticky: matched in place. */
const ATTRIBUTE_START = /\[([\w$]+)(::?\s*)/y;
/** `tagRegex` of constants.ts, sticky. */
const HASHTAG = /#(?:(?:\d*[^\d\s!@#$%^&*(),.?":{}|<>\\';/\u2013\u2014][^\s!@#$%^&*(),.?":{}|<>\\]*)|(?:<[^>\n]+>))(?<!-)/y;
/** A blank line: a line break, optional spaces or tabs, another line break. It ends a paragraph, the scope of an inline attribute. */
const BLANK_LINE = /\n[ \t]*\n/;
/** The directive opener in any form; the plain `${` is a directive and judged as one. */
const ESCAPED_START = /(?:\\x24|\\u0024|\\U00000024|\\u\{0*24\}|\\036|\\36(?!\d)|\$)(?:\\\n[ \t>*\-"']*|\\z[ \t\n\r\f\v]*)*(?:\\x7[bB]|\\u007[bB]|\\U0000007[bB]|\\u\{0*7[bB]\}|\\123|\{)/g;
/** Whether `text` holds a form of the directive opener other than `${` (ESCAPED_START). */
export function hasEscapedStart(text: string): boolean {
  for (const m of text.matchAll(ESCAPED_START)) if (m[0] !== "${") return true;
  return false;
}
/** `anchorRegex` of constants.ts, sticky. */
const ANCHOR = /\$[A-Za-z_][A-Za-z0-9_/:-]*/y;

/** Matches a sticky pattern at `pos`; the match or null. */
function at(re: RegExp, text: string, pos: number): RegExpExecArray | null {
  re.lastIndex = pos;
  return re.exec(text);
}

/** Tells the scans below that the time limit is over; they stop and the caller reports `time`. The default never does. */
export type Tick = () => boolean;
const never: Tick = () => false;
/** How many characters a scan walks between two looks at the clock: a cadence, not a limit. */
const TICK_EVERY = 4096;

/**
 * One scan of a text for what the index takes out or decodes, by the patterns above. Every `[` is
 * tried as an attribute and every `$` as the start of a run. It stays fast by finding the matching
 * brackets once and by remembering, per position, where a run of nodes ends. Stops when `tick` says
 * the time is up.
 */
export class IndexScan {
  /** For the position of a `[`: the `]` that balances it within its paragraph (a blank line ends one). */
  private readonly closing = new Map<number, number>();
  /** The end of the run of nodes that starts at a position, once walked. */
  private readonly runEnd = new Map<number, number>();
  private readonly text: string;
  private readonly tick: Tick;

  constructor(text: string, tick: Tick = never) {
    this.text = text;
    this.tick = tick;
    const open: number[] = [];
    for (let i = 0, steps = 0; i < text.length; i++) {
      if (++steps % TICK_EVERY === 0 && tick()) break;
      const ch = text[i];
      if (ch === "[") open.push(i);
      else if (ch === "]") {
        const from = open.pop();
        if (from !== undefined) this.closing.set(from, i);
      } else if (ch === "\n" && text[i + 1] === "\n") open.length = 0;
    }
  }

  /** The end of the inline attribute that starts at `pos` (a `[`), as parser.ts finds it; null when there is none. */
  attributeEnd(pos: number): { valueFrom: number; end: number } | null {
    const m = at(ATTRIBUTE_START, this.text, pos);
    // An attribute ends within its paragraph.
    if (!m || BLANK_LINE.test(m[0])) return null;
    const close = this.closing.get(pos);
    return close === undefined ? null : { valueFrom: pos + m[0].length, end: close + 1 };
  }

  /** Inline attributes `[name: value]` and `[name:: value]` as parser.ts reads them: the value's text and where it starts. */
  attributes(): Array<{ from: number; value: string }> {
    const out: Array<{ from: number; value: string }> = [];
    for (let pos = this.text.indexOf("["), steps = 0; pos !== -1; pos = this.text.indexOf("[", pos + 1)) {
      if (++steps % TICK_EVERY === 0 && this.tick()) break;
      const a = this.attributeEnd(pos);
      if (a) out.push({ from: a.valueFrom, value: this.text.slice(a.valueFrom, a.end - 1) });
    }
    return out;
  }

  /** The end of one node (attribute, hashtag or anchor) that starts at `pos`, or -1. */
  private nodeEnd(pos: number): number {
    const ch = this.text[pos];
    let m: RegExpExecArray | null;
    if (ch === "[") return this.attributeEnd(pos)?.end ?? -1;
    if (ch === "#" && (m = at(HASHTAG, this.text, pos))) return pos + m[0].length;
    if (ch === "$" && (m = at(ANCHOR, this.text, pos))) return pos + m[0].length;
    return -1;
  }

  /** Where the run of nodes that starts at `pos` ends (`pos` itself when none starts there); remembered per position. */
  private endOfRun(pos: number): number {
    const path: number[] = [];
    let i = pos;
    let end: number;
    for (let steps = 0; ; ) {
      const known = this.runEnd.get(i);
      if (known !== undefined) {
        end = known;
        break;
      }
      if (++steps % TICK_EVERY === 0 && this.tick()) {
        end = i;
        break;
      }
      const next = this.nodeEnd(i);
      if (next < 0) {
        end = i;
        break;
      }
      path.push(i);
      i = next;
    }
    for (const p of path) this.runEnd.set(p, end);
    return end;
  }

  /** The places where `${` stands once attributes, hashtags and anchors are removed. Every dollar is tried, on every line. */
  joins(): Array<{ from: number; to: number }> {
    const out: Array<{ from: number; to: number }> = [];
    for (let pos = this.text.indexOf("$"), steps = 0; pos !== -1; pos = this.text.indexOf("$", pos + 1)) {
      if (++steps % TICK_EVERY === 0 && this.tick()) break;
      const end = this.endOfRun(pos + 1);
      if (end > pos + 1 && this.text[end] === "{") out.push({ from: pos, to: end + 1 });
    }
    return out;
  }
}

/** Inline attributes of a text, as `IndexScan.attributes`. */
export function attributesOf(text: string, tick: Tick = never): Array<{ from: number; value: string }> {
  return new IndexScan(text, tick).attributes();
}

/** The dollar-brace joins of a text, as `IndexScan.joins`. */
export function indexJoinsOf(text: string, tick: Tick = never): Array<{ from: number; to: number }> {
  return new IndexScan(text, tick).joins();
}

/** The URLs of `[text](url)` and `![alt](url)`, as written. */
export function urlsOf(text: string): Array<{ from: number; url: string }> {
  const out: Array<{ from: number; url: string }> = [];
  for (let pos = text.indexOf("]("); pos !== -1; pos = text.indexOf("](", pos + 2)) {
    let i = pos + 2;
    let url: string;
    if (text[i] === "<") {
      const end = text.indexOf(">", i + 1);
      if (end === -1) continue;
      url = text.slice(i + 1, end);
    } else {
      // Up to the closing parenthesis, balanced parentheses inside allowed, as CommonMark reads a destination.
      const start = i;
      let depth = 0;
      while (i < text.length && !/\s/.test(text[i])) {
        if (text[i] === "(") depth++;
        else if (text[i] === ")" && depth-- === 0) break;
        i++;
      }
      url = text.slice(start, i);
    }
    if (url.includes("%")) out.push({ from: pos + 2, url });
  }
  return out;
}

/** One line per reason, as the reports show it. */
export function describeReason(r: Reason): string {
  return `${r.page}:${r.line} ${r.id}: ${r.detail}`;
}
