// The write filter and the rule on what a page shows (rule.ts), as one verdict with one time limit,
// and where each refusal stands (docs/security.md, sections 5, 7 and 12):
//
// * `page`: a refused expression in running text that SilverBullet keeps to the page itself (a
//   top-level paragraph that the index does not hold and no link snippet reaches, and never the
//   first top-level paragraph). `render-note` shows a fixed text in its place, with a warning, and
//   the rest of the space renders.
// * `index`: a refused expression in text that other pages reach only through SilverBullet's index
//   (items, tasks, headers, tables, indexed paragraphs, link snippets, the first paragraph, code in
//   any of them). On SilverBullet 3 the index-time transform stores it escaped (src/escape.ts), so
//   it is treated as `page` in a render on a runtime whose index the server has verified to be
//   escaped (src/render.ts, `ensureEscape`), and as `space` on any other.
// * `space`: everything else: frontmatter, data blocks, names, attributes, baked sections,
//   transclusions a reader may not read, a page the check could not finish, and what the rules
//   judge beyond an expression. These block rendering in the whole space, as before.
//
// This runs in the worker of check.ts; it holds nothing but data. The wording a person or an agent
// reads is here too (`WORDS`), one line per kind of finding.

import type { SyntaxNode, Tree } from "@lezer/common";
import { parseMarkdown } from "./markdown.ts";
import { added, findExotic, type ExoticFinding } from "./exotic.ts";
import { analysePage, faultDetail, lineIndex, scanDirective, TOO_COMPLEX, VARIABLE_RULE, type Analysis, type Budget, type Violation } from "./filter.ts";
import { judgePage, type Judgement, type ReasonId } from "./rule.ts";
import type { Allowlist } from "./allowlist.ts";
import { pageVariables, type VariableContext } from "./variables.ts";

export type Scope = "page" | "index" | "space";

/** A refusal of the write filter or of the rule, with where it stands. */
export type ShownFinding = Violation & {
  scope: Scope;
  /** An assignment in the text: on SilverBullet 3 a page variable, evaluated from the stored page whenever the page is rendered. */
  variable: boolean;
};

export type ShownAnalysis = {
  /** The filter's analysis, for the transclusions (judged on the main thread, with the access list). */
  analysis: Analysis;
  /** Every refusal, the filter's and the rule's, with its scope; the transclusion rule's are added by `check.ts`. */
  findings: ShownFinding[];
  /** The rule did not end within the time limit: the page is undecidable. */
  timedOut: boolean;
  directives: number;
  /**
   * The constructs on which SilverBullet and the filter may read code differently (exotic.ts) that the
   * page holds; with a `baseline`, only those the page holds more often than the baseline does.
   */
  exotic: ExoticFinding[];
  /** Whether the page's code was taken for code (rule.ts, `codeIsCode`). */
  codeIsCode: boolean;
};

/** The name a refusal of the rule carries in a refusal message and on the report page, and its line of text. */
export const WORDS: Record<ReasonId, { rule: string; text: string }> = {
  expression: { rule: "expression", text: "an expression breaks the write filter's rules" },
  "nest-literal": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "join-values": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "join-cut": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "join-literal": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "join-function": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  codes: { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "make-text": { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  ctx: { rule: "shown-text", text: "an expression shows text the write filter cannot check completely" },
  "nest-data": { rule: "data", text: "the frontmatter or a data block holds what the write filter cannot check completely" },
  "yaml-plain": { rule: "data", text: "the frontmatter or a data block holds what the write filter cannot check completely" },
  "data-reads": { rule: "data", text: "the frontmatter or a data block holds what the write filter cannot check completely" },
  "nest-name": { rule: "name", text: "the page's name holds an expression the write filter refuses" },
  "code-fence": { rule: "code", text: "an expression in code may run something" },
  "code-span": { rule: "code", text: "an expression in code may run something" },
  "code-indent": { rule: "code", text: "an expression in code may run something" },
  "index-adjacent": { rule: "shown-text", text: "text the write filter cannot check completely" },
  "attribute": { rule: "shown-text", text: "text the write filter cannot check completely" },
  "url": { rule: "shown-text", text: "text the write filter cannot check completely" },
  "escape": { rule: "shown-text", text: "text the write filter cannot check completely" },
  unclosed: { rule: "shown-text", text: "text the write filter cannot check completely" },
  cr: { rule: "shown-text", text: "text the write filter cannot check completely" },
  time: { rule: "timeout", text: "the check did not end within the time limit" },
  complex: { rule: "too-complex", text: "the page nests too deeply for the write filter to check" },
  variable: { rule: "page-variable", text: "a page variable the write filter refuses, or one used in a way it refuses" },
};

/** The rules of the write filter that judge an expression's content; anything else it finds (fences, size) is never left out. */
const EXPRESSION_RULES = new Set([
  "function-definition",
  "assignment",
  "call-not-allowed",
  "reference-not-allowed",
  "denied-name",
  "dynamic-call",
  "dynamic-reference",
  "unnamed-query",
  "tag-not-literal",
  "script-tag",
  "parse-error",
  "call-options",
  "page-variable",
]);

/** The rule's reasons about an expression in running text or in a code span, which can be left out where the index does not reach. */
const LOCAL_REASONS = new Set<ReasonId>(["expression", "variable", "nest-literal", "join-values", "join-cut", "join-literal", "join-function", "codes", "make-text", "ctx", "code-span", "code-fence", "code-indent"]);

/**
 * The rule's reasons about what the index makes of text (an attribute that decodes or is removed next to
 * an opener): harmless where the index is escaped, so of scope `index` at most, never `page`.
 */
const INDEX_REASONS = new Set<ReasonId>(["escape", "index-adjacent", "attribute"]);

/** Blocks a page-scope expression may stand in; their ancestors may only be a block quote and the document. */
const LOCAL_BLOCKS = new Set(["Paragraph", "FencedCode", "CodeBlock"]);
const LOCAL_ANCESTORS = new Set(["Document", "Blockquote"]);
/** Fences that are data: the index holds them. */
const isDataFence = (lang: string) => lang === "data" || lang.startsWith("#");

/**
 * What, outside expressions and code, makes text reachable from elsewhere: a link or a transclusion
 * (link snippets, *Linked Mentions*), a hashtag or an anchor (an indexed paragraph), a mention, an
 * attribute, a table (rows), an HTML tag.
 */
const REACHABLE = /[[\]#@<|]|:\/\/|\$(?!\{)[\p{L}_]/u;
/** What makes a link object, whose snippet the index keeps: a wiki link, a link, a transclusion, an autolink, a URL, a mention. */
const LINKISH = /[[\]<@]|:\/\//;

/**
 * The filter and the rule on one page, with the time limit for both. Runs in the worker. `variables`:
 * what the last scan knows about the space for the page variables (variables.ts); without it every
 * definition is refused. The page is parsed once for the filter and the scopes; the rule parses it in
 * its own time. Scoping, which follows, does not parse again: what is left is linear and stays within the
 * worker's grace.
 */
/**
 * The filter and the rule as one verdict. Never throws: a page that any part cannot follow to its end
 * is refused as a whole (`too-complex`, scope `space`), so that no caller can take a throw for an acceptance.
 */
export function analyseShown(source: string, page: string, allow: Allowlist, timeLimitMs: number, variables?: VariableContext, baseline?: string): ShownAnalysis {
  try {
    return analyseShownOrThrow(source, page, allow, timeLimitMs, variables, baseline);
  } catch (e) {
    const v: Violation = { rule: TOO_COMPLEX, detail: faultDetail(e), line: 0, from: 0, to: Math.min(source.length, 2) };
    return { analysis: { violations: [v], directives: 0, transclusions: [] }, findings: [{ ...v, scope: "space", variable: false }], timedOut: false, directives: 0, exotic: [], codeIsCode: false };
  }
}

function analyseShownOrThrow(source: string, page: string, allow: Allowlist, timeLimitMs: number, variables?: VariableContext, baseline?: string): ShownAnalysis {
  const t0 = performance.now();
  const until = t0 + timeLimitMs;
  const tick = () => performance.now() > until;
  const vars = pageVariables(source, allow, variables, tick);
  const tree = parseMarkdown(source);
  const exotic = findExotic(source, variables, tree, tick);
  // Code is code only on SilverBullet 3, where the page holds no construct, the libraries' syntax is known, and no page cuts this one by position.
  const codeIsCode = variables?.major === 3 && exotic.found.length === 0 && exotic.unknown === null && !(variables?.cutPages ?? []).includes(`${page}.md`);
  const analysis = analysePage(source, allow, vars, tree);
  const left = Math.max(1, until - performance.now());
  const judgement = judgePage(source, page, allow, { timeLimitMs: left, variables: vars, libraryRoots: variables?.libraryRoots ?? null });
  const all = shownFrom(source, analysis, judgement, tree);
  const shown = codeIsCode ? { ...all, findings: withoutCode(source, tree, all.findings) } : all;
  // What an edit adds: compared with the page before it; if that cannot be read completely, all of it counts.
  let introduced = exotic.found;
  if (baseline !== undefined && introduced.length > 0) {
    const before = findExotic(baseline, variables, undefined, tick);
    if (before.complete) introduced = added(exotic.found, before.found);
  }
  // A search for the constructs that could not finish leaves the page undecided: refused as not checked in time.
  return { ...shown, exotic: introduced, codeIsCode, timedOut: shown.timedOut || vars.timedOut || !exotic.complete };
}

/** The findings of an analysis and a judgement, deduplicated, with their scopes. */
export function shownFrom(source: string, analysis: Analysis, judgement: Judgement, tree?: Tree): ShownAnalysis {
  const timedOut = judgement.reasons.some((r) => r.id === "time");
  const findings: Raw[] = [];
  const filterAt = new Set(analysis.violations.map((v) => v.from));
  const variableAt = new Set(analysis.violations.filter((v) => v.rule === VARIABLE_RULE).map((v) => v.from));
  for (const v of analysis.violations) {
    findings.push({ ...v, local: EXPRESSION_RULES.has(v.rule), indexable: EXPRESSION_RULES.has(v.rule), variable: v.rule === "assignment" });
  }
  for (const r of judgement.reasons) {
    if (r.id === "time") continue;
    // The rule refuses whatever the filter refuses in the text, as `expression`: said once, in the filter's words.
    if (r.id === "expression" && filterAt.has(r.from)) continue;
    // A page variable the filter refuses there is said once too.
    if (r.id === "variable" && variableAt.has(r.from)) continue;
    const words = WORDS[r.id];
    const detail = r.id === "expression" || r.id === "variable" ? r.detail : words.text;
    findings.push({ rule: words.rule, detail, line: r.line, from: r.from, to: r.to, local: LOCAL_REASONS.has(r.id), indexable: LOCAL_REASONS.has(r.id) || INDEX_REASONS.has(r.id), variable: r.id === "expression" && r.detail.startsWith("assignment:") });
  }
  // `${name = …}` and `${local name = …}`: SilverBullet 3 takes them for page variables, whatever the filter calls them.
  for (const f of findings) if (VARIABLE.test(source.slice(f.from, f.from + 200))) f.variable = true;
  const unique = dedupe(findings);
  const scoped = unique.length && !timedOut ? scopes(source, unique, tree) : unique.map((f) => out(f, "space"));
  return { analysis, findings: scoped, timedOut, directives: Math.max(analysis.directives, judgement.directives), exotic: [], codeIsCode: false };
}

/**
 * Code is code (docs/security.md, section 5): the findings of scope `page` that lie inside code — a
 * fence that is no data block, indented code, a code span on one line — go. What the index or
 * another page reaches (scope `space`) stays: there SilverBullet may show the text cut or joined.
 */
function withoutCode(source: string, tree: Tree, findings: ShownFinding[]): ShownFinding[] {
  const code: Array<[number, number]> = [];
  tree.iterate({
    enter: (n) => {
      if (n.name === "CodeBlock") code.push([n.from, n.to]);
      else if (n.name === "InlineCode" && !source.slice(n.from, n.to).includes("\n")) code.push([n.from, n.to]);
      else if (n.name === "FencedCode") {
        const info = n.node.getChild("CodeInfo");
        const lang = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
        if (!isDataFence(lang)) code.push([n.from, n.to]);
      }
    },
  });
  return findings.filter((f) => f.scope !== "page" || !code.some(([a, b]) => f.from >= a && f.to <= b));
}

/** `local`: may be of scope `page`; `indexable`: may be of scope `index`. */
type Raw = Violation & { local: boolean; indexable: boolean; variable: boolean };
const out = (f: Raw, scope: Scope): ShownFinding => ({ rule: f.rule, detail: f.detail, line: f.line, from: f.from, to: f.to, scope, variable: f.variable });

/** One finding per rule and range: the first one's detail; a page variable if any of them is one; local only if all are. */
function dedupe(findings: readonly Raw[]): Raw[] {
  const byKey = new Map<string, Raw>();
  for (const f of findings) {
    const key = `${f.rule}\n${f.from}\n${f.to}`;
    const seen = byKey.get(key);
    if (!seen) byKey.set(key, { ...f });
    else {
      seen.variable ||= f.variable;
      seen.local &&= f.local;
      seen.indexable &&= f.indexable;
    }
  }
  return [...byKey.values()];
}

/** Each finding with its scope: `page` only where nothing but the page itself shows the text (see the top of this file). */
function scopes(source: string, findings: readonly Raw[], parsed?: Tree): ShownFinding[] {
  // A page with line breaks other than `\n`: nothing is local.
  if (source.includes("\r") || !findings.some((f) => f.indexable)) return findings.map((f) => out(f, "space"));

  const tree = parsed ?? parseMarkdown(source);
  // The frontmatter as SilverBullet's parser takes it: from a first line that is exactly `---` to the next such line.
  const open = /^\uFEFF?---\n/.exec(source);
  let frontmatterEnd = 0;
  if (open) {
    const close = /\n---(?=\n|$)/.exec(source.slice(open[0].length - 1));
    frontmatterEnd = close ? open[0].length - 1 + close.index + 4 : source.length;
  }

  // What is not running text: code, and every directive (also those that pass), by the longest end either release takes.
  const skip: Array<[number, number]> = [];
  tree.iterate({
    enter: (n) => {
      if (n.name === "InlineCode" || n.name === "FencedCode" || n.name === "CodeBlock") skip.push([n.from, n.to]);
    },
  });
  const budget: Budget = { left: 64 * source.length + 1_000_000 };
  for (let pos = source.indexOf("${"); pos !== -1 && budget.left >= 0; pos = source.indexOf("${", pos + 2)) {
    const { bodies } = scanDirective(source, pos, budget);
    if (bodies.length) skip.push([pos, Math.max(...bodies.map((b) => b.to))]);
  }
  if (budget.left < 0) return findings.map((f) => out(f, "space"));
  skip.sort((a, b) => a[0] - b[0]);
  const running = (from: number, to: number) => {
    let text = "";
    let at = from;
    for (const [a, b] of skip) {
      if (b <= at || a >= to) continue;
      if (a > at) text += source.slice(at, a);
      at = Math.max(at, b);
    }
    if (at < to) text += source.slice(at, to);
    return text;
  };

  const starts = [0];
  for (let i = 0; i < source.length; i++) if (source[i] === "\n") starts.push(i + 1);
  const lineAt = (pos: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const lineEnd = (k: number) => (k + 1 < starts.length ? starts[k + 1] - 1 : source.length);
  const indentOf = (k: number) => /^ */.exec(source.slice(starts[k], lineEnd(k)))![0].length;

  // The first top-level paragraph: the index keeps it as a snippet of the page on some pages (relations).
  let firstParagraph: SyntaxNode | null = null;
  for (let c = tree.topNode.firstChild; c && !firstParagraph; c = c.nextSibling) if (c.name === "Paragraph" && c.to > frontmatterEnd) firstParagraph = c;

  const isLocal = (f: Violation): boolean => {
    if (f.from < frontmatterEnd) return false;
    if (source.startsWith("<!--#lua", f.from)) return false;
    // The block the finding stands in, and what holds that block.
    let block: SyntaxNode | null = null;
    for (let n: SyntaxNode | null = tree.resolveInner(f.from, 1); n; n = n.parent) {
      if (!block) {
        if (LOCAL_BLOCKS.has(n.name)) block = n;
        else if (n.name !== "InlineCode" && !n.type.isTop && !isInline(n.name)) return false;
        continue;
      }
      if (!LOCAL_ANCESTORS.has(n.name)) return false;
    }
    if (!block || f.to > block.to) return false;
    if (firstParagraph && block.from <= firstParagraph.to && firstParagraph.from <= block.to) return false;
    if (block.name === "FencedCode") {
      const info = block.getChild("CodeInfo");
      const lang = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (isDataFence(lang)) return false;
    }
    // An indexed paragraph is indexed whole; a table is a paragraph to this parser.
    if (block.name === "Paragraph" && REACHABLE.test(running(block.from, block.to))) return false;
    // A link's snippet is its line and the lines after it that are indented deeper, up to a blank line
    // (plugs/index/snippet.ts): no link may stand on the finding's lines, nor on a line above that reaches them.
    const first = lineAt(f.from);
    const last = lineAt(Math.max(f.from, f.to - 1));
    for (let k = first; k <= last; k++) if (LINKISH.test(running(starts[k], lineEnd(k)))) return false;
    let deepest = Number.POSITIVE_INFINITY; // the least indentation of the lines from the one below `l` to `first`
    for (let l = first - 1; l >= 0 && starts[l] >= frontmatterEnd; l--) {
      deepest = Math.min(deepest, indentOf(l + 1));
      const line = source.slice(starts[l], lineEnd(l));
      if (line.trim() === "") break;
      if (deepest > indentOf(l) && LINKISH.test(running(starts[l], lineEnd(l)))) return false;
    }
    return true;
  };
  /**
   * Whether other pages reach the text only through the index: an expression in the page's body,
   * outside the frontmatter, a data block (whose tag the transform may not cover) and a block that
   * is not Markdown text (HTML, comments).
   */
  const indexOnly = (f: Violation): boolean => {
    if (f.from < frontmatterEnd || source.startsWith("<!--#lua", f.from)) return false;
    for (let n: SyntaxNode | null = tree.resolveInner(f.from, 1); n; n = n.parent) {
      if (NOT_TEXT.has(n.name)) return false;
      if (n.name === "FencedCode") {
        const info = n.getChild("CodeInfo");
        const lang = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
        if (isDataFence(lang)) return false;
      }
    }
    return true;
  };
  return findings.map((f) => out(f, f.local && isLocal(f) ? "page" : f.indexable && indexOnly(f) ? "index" : "space"));
}

/** Blocks that are not Markdown text: a finding in one stays of scope `space`. */
const NOT_TEXT = new Set(["HTMLBlock", "CommentBlock", "ProcessingInstructionBlock", "FrontMatter", "LinkReference"]);

/** Whether a finding leaves only its passage out of a render (`page`, or `index` where the runtime's index is verified escaped). */
export const leftOut = (scope: Scope | undefined, indexEscaped: boolean): boolean => scope === "page" || (indexEscaped && scope === "index");

/** A directive that SilverBullet 3 reads as a page variable (`ASSIGNMENT_RE` of its client, read wider). */
const VARIABLE = /^\$\{\s*(?:local\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/;

/** Whether a page may define a page variable anywhere (VARIABLE, wherever a `${` stands). */
export const definesVariables = (source: string): boolean => /\$\{\s*(?:local\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.test(source);

/** Inline nodes of the CommonMark tree a finding may stand in within a paragraph. */
const isInline = (name: string) => ["Emphasis", "StrongEmphasis", "Escape", "Entity", "HardBreak", "EmphasisMark", "CodeMark", "CodeText"].includes(name);

/** A refusal's place, for a message: the line and what stands there, shortened. */
export function describeAt(source: string, f: Violation): string {
  const lineOf = lineIndex(source);
  const excerpt = source.slice(f.from, Math.min(f.to, f.from + 60)).replace(/\s+/g, " ");
  return `line ${f.line || lineOf(f.from)}: ${excerpt}`;
}

/**
 * What render-note shows in place of a refused expression, or of a transclusion that leads to one: a
 * fixed text that holds nothing SilverBullet reads as anything but text; the dashes keep what stands
 * before it from forming anything with it.
 */
export const WITHHELD = "\u2014 not shown \u2014";

/** A range of the page that render-note does not show. */
export type AsText = { from: number; to: number };

/**
 * The page's source with each range replaced by `WITHHELD`. Each range is first widened to every
 * directive it touches, by the longest end either release takes (an unclosed start counts as its two
 * characters), so that no directive is cut; ranges that touch are taken as one. Nothing of what a
 * range held is kept. The caller checks the result again before it is expanded (tools.ts).
 */
export function showAsText(source: string, ranges: readonly AsText[]): string {
  const directives: Array<[number, number]> = [];
  const budget: Budget = { left: 64 * source.length + 1_000_000 };
  for (let pos = source.indexOf("${"); pos !== -1; pos = source.indexOf("${", pos + 2)) {
    const { bodies } = scanDirective(source, pos, budget);
    directives.push([pos, bodies.length ? Math.max(...bodies.map((b) => b.to)) : pos + 2]);
  }
  // Without a complete scan, the whole page from the first range on is withheld.
  if (budget.left < 0 && ranges.length) return source.slice(0, Math.min(...ranges.map((r) => r.from))) + WITHHELD;
  let merged = [...ranges].map((r) => ({ ...r })).sort((a, b) => a.from - b.from);
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of merged) {
      for (const [a, b] of directives) {
        if (a < r.to && b > r.from && (a < r.from || b > r.to)) {
          r.from = Math.min(r.from, a);
          r.to = Math.max(r.to, b);
          changed = true;
        }
      }
    }
    merged.sort((a, b) => a.from - b.from);
    const joined: AsText[] = [];
    for (const r of merged) {
      const last = joined[joined.length - 1];
      if (last && r.from <= last.to) {
        if (r.to > last.to) {
          last.to = r.to;
          changed = true;
        }
      } else joined.push(r);
    }
    if (joined.length !== merged.length) changed = true;
    merged = joined;
  }
  let text = "";
  let at = 0;
  for (const r of merged) {
    text += source.slice(at, r.from) + WITHHELD;
    at = r.to;
  }
  return text + source.slice(at);
}
