// Constructs on which SilverBullet's Markdown parser and the filter's may disagree about what is code
// (docs/security.md, section 5, *Code is code*), and a few that agents may not write for another
// reason: template pages and tags, a `$` in a data block with its own tag (the index-time transform
// does not reach it), and the tags the Library Manager lists as installable. An agent write that holds one is refused, with a
// reason that names it (src/tools.ts). On a page that holds none, and in a space whose code widgets
// and custom syntax are known (syntax.ts), a code block or code span is code for SilverBullet too,
// and the rule treats it as code (rule.ts, `codeIsCode`); on any other page, code is judged like
// text, as before.
//
// The constructs are defined by their shape, wider than what SilverBullet reads differently: a page
// that holds something close to one is refused too. The parser is the filter's (markdown.ts); the
// checks are line and pattern scans, linear in the page except where a scan is bounded by the time
// limit (`tick`).

import type { Tree } from "@lezer/common";
import { faultDetail, findTransclusions, scanDirective, lineIndex, type Budget } from "./filter.ts";
import { fenceLanguages, parseMarkdown, sbFrontmatter } from "./markdown.ts";
import { IndexScan } from "./rule.ts";
import type { CustomSyntax } from "./syntax.ts";

/** Every construct, with the line a refusal gives for it. */
export const EXOTIC = {
  "line-break": { text: "line breaks must be `\\n` (a carriage return is not allowed)" },
  "byte-order-mark": { text: "no byte-order mark at the start of the page" },
  frontmatter: { text: "frontmatter must open with a line `---` and close with the next line `---`, with no other `---` or `...` line" },
  footnote: { text: "a footnote definition must stay on one line, and footnote labels may not hold a backtick" },
  "conflict-marker": { text: "no conflict marker lines" },
  "html-block": { text: "no HTML block inside a list or a quote, and no fence or heading inside an HTML block" },
  "inline-backtick": { text: "no backtick inside a link, transclusion, attribute, tag, mention, footnote, superscript, subscript, task state or expression" },
  "table-backtick": { text: "every backtick in a table cell must close in the same cell" },
  "partial-transclusion": { text: "no transclusion by position or line" },
  "data-ref": { text: "no `$ref` key in a data block" },
  "encoded-target": { text: "no link target that decodes to `$`, `{` or `}`" },
  "code-widget": { text: "no fence in a language a code widget of the space's libraries renders" },
  "custom-syntax": { text: "no text that custom syntax registered in the space's libraries reads" },
  template: { text: "no template page and no template tag" },
  "tagged-data-dollar": { text: "no `$` in a data block with its own tag (```#name```), whose values the index keeps as they are" },
  "library-tag": { text: "no library or repository tag (`meta/library`, `meta/repository`), which the Library Manager lists as installable" },
  "baked-section": { text: "no baked-section marker" },
} as const satisfies Record<string, { text: string }>;

export type ExoticId = keyof typeof EXOTIC;

export type ExoticFinding = { id: ExoticId; line: number; from: number; to: number; detail: string };

/** What the space's libraries add to the Markdown, from the last scan (syntax.ts); a null field is not known. */
export type SyntaxContext = { codeWidgets?: readonly string[] | null; customSyntax?: readonly CustomSyntax[] | null };

export type ExoticResult = {
  found: ExoticFinding[];
  /** Why code cannot be taken for code on this page even without a construct (the space's syntax is not known, the time ran out); null when it can. */
  unknown: string | null;
  /** Every construct was looked for; false when the time ran out first. */
  complete: boolean;
};

type Tick = () => boolean;
const never: Tick = () => false;

/** SilverBullet's HTML block starts (client/markdown_parser/html_block.ts at tag 3.0.0), and how far each block runs. */
const HTML_BLOCK_TAGS = /^\s*<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:\s|\/?>|$)/i;
const HTML_STARTS: Array<{ start: RegExp; end: RegExp | null }> = [
  { start: /^\s*<(?:script|pre|style|textarea)(?:\s|>|$)/i, end: /<\/(?:script|pre|style|textarea)>/i },
  { start: /^\s*<!--/, end: /-->/ },
  { start: /^\s*<\?/, end: /\?>/ },
  { start: /^\s*<![A-Z]/i, end: />/ },
  { start: /^\s*<!\[CDATA\[/, end: /\]\]>/ },
  { start: HTML_BLOCK_TAGS, end: null }, // to the next blank line
];
/** A line that opens or closes a fence, or a heading line (ATX, or a setext underline). */
const FENCE_OR_HEADING = /^[ \t]*(?:`{3,}|~{3,}|#{1,6}(?:[ \t]|$)|=+[ \t]*$|-+[ \t]*$)/;
/** The markers of a list item or a quote at the start of a line. */
const CONTAINER = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$))[ \t]?)+/;

/** `wikiLinkRegex`, `tagRegex`, `atMentionRegex` and the footnote patterns of client/markdown_parser at tag 3.0.0. */
const WIKILINK = /!?\[\[(.*?)(?:\|(.*?))?\]\]/g;
const HASHTAG = /#(?:(?:\d*[^\d\s!@#$%^&*(),.?":{}|<>\\';/–—][^\s!@#$%^&*(),.?":{}|<>\\]*)|(?:<[^>\n]+>))(?<!-)/g;
const MENTION = /@(?:\d*[^\d\s!@#$%^&*(),.?":{}|<>\\/'’][^\s!@#$%^&*(),.?":{}|<>\\/'’]*(?:(?:\.|['’](?![sS](?![^\s!@#$%^&*(),.?":{}|<>\\/'’])))[^\s!@#$%^&*(),.?":{}|<>\\/'’]+)*)/g;
const FOOTNOTE_REF = /\[\^([^\]\s]+)\]/g;
const INLINE_FOOTNOTE = /\^\[([^\]]+)\]/g;
const FOOTNOTE_DEF = /^\[\^([^\]\s]+)\]:/;
/** Superscript and subscript as @lezer/markdown reads them (`parseSubSuper`): a marker, no whitespace, the same marker; looked for at every marker. */
const SUB_SUPER = [/(?=(\^(?:\\[\s\S]|[^\s^\\])*\^))/g, /(?=(~(?:\\[\s\S]|[^\s~\\])*~))/g];
const TASK_STATE = /^[ \t>]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[([^\]:]+)\]/;
/** `delimiterLine` of client/markdown_parser/table_parser.ts. */
const TABLE_DELIMITER = /^\|?(\s*:?-+:?\s*\|)+(\s*:?-+:?\s*)?$/;
const CONFLICT = /<<<<<<< SB sha256:|>>>>>>> SB sha256:|\|\|\|\|\|\|\| SB BASE sha256:/g;
const BAKED = /<!--#lua\b|<!--\/lua-->/g;
/** What decodes to `$`, `{` or `}` in a link target: a percent escape, an HTML entity, a backslash escape. */
/** The tags of the Library Manager (`LIBRARY_TAG`, `REMOTE_LIBRARY_TAG`, `REPOSITORY_TAG` of client/workbench/libraries at tag 3.0.0), and any tag below them. */
const LIBRARY_TAG = /meta\/(?:library|repository)/i;
const ENCODED = /%(?:24|7b|7d)|&(?:#0*36|#x0*24|dollar|#0*123|#x0*7b|lbrace|lcub|#0*125|#x0*7d|rbrace|rcub);|\\[${}]/i;

/**
 * The constructs on a page. `ctx`: the space's code widgets and custom syntax; without them, code
 * cannot be taken for code (`unknown`). `tree`: the page's tree (markdown.ts) when the caller has it.
 */
/** Never throws: a page it cannot follow to its end is not searched completely, which refuses it (shown.ts). */
export function findExotic(source: string, ctx: SyntaxContext | undefined, tree?: Tree, tick: Tick = never): ExoticResult {
  try {
    return findExoticOrThrow(source, ctx, tree ?? parseMarkdown(source), tick);
  } catch (e) {
    return { found: [], unknown: faultDetail(e), complete: false };
  }
}

function findExoticOrThrow(source: string, ctx: SyntaxContext | undefined, tree: Tree = parseMarkdown(source), tick: Tick = never): ExoticResult {
  const found: ExoticFinding[] = [];
  const lineOf = lineIndex(source);
  const add = (id: ExoticId, from: number, to: number) => {
    found.push({ id, line: lineOf(from), from, to, detail: source.slice(from, Math.min(to, from + 60)).replace(/\s+/g, " ") });
  };

  // The block code (fences, indented code) and the code spans, as the filter's parser reads them.
  const blocks: Array<[number, number]> = [];
  const spans: Array<[number, number]> = [];
  const fences: Array<{ from: number; to: number; langs: string[] }> = [];
  tree.iterate({
    enter: (n) => {
      if (n.name === "FencedCode" || n.name === "CodeBlock") blocks.push([n.from, n.to]);
      if (n.name === "InlineCode") spans.push([n.from, n.to]);
      if (n.name === "FencedCode") {
        const info = n.node.getChild("CodeInfo");
        fences.push({ from: n.from, to: n.to, langs: fenceLanguages(source, n.from, info?.from ?? null, info?.to ?? null) });
      }
    },
  });
  /** A lookup in ranges that do not overlap (the fences and indented blocks; the code spans). */
  const within = (ranges: Array<[number, number]>) => {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    return (pos: number) => {
      let lo = 0;
      let hi = sorted.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid][0] > pos) hi = mid - 1;
        else if (sorted[mid][1] <= pos) lo = mid + 1;
        else return true;
      }
      return false;
    };
  };
  const inBlock = within(blocks);
  const inSpan = within(spans);
  const inCode = (pos: number) => inBlock(pos) || inSpan(pos);

  // Line breaks and the byte-order mark.
  for (let i = source.indexOf("\r"); i !== -1; i = source.indexOf("\r", i + 1)) add("line-break", i, i + 1);
  if (source.startsWith("﻿")) add("byte-order-mark", 0, 1);

  // Lines, with their offsets.
  const lines: Array<{ from: number; text: string }> = [];
  for (let at = 0; at <= source.length; ) {
    const end = source.indexOf("\n", at);
    lines.push({ from: at, text: source.slice(at, end === -1 ? source.length : end) });
    if (end === -1) break;
    at = end + 1;
  }

  // Frontmatter: what SilverBullet takes for it and what the filter does must be the same.
  const opener = /^\uFEFF?---[ \t\r]*$/.test(lines[0]?.text ?? "");
  const fm = sbFrontmatter(source);
  let fmEnd = 0;
  if (opener) {
    if (lines[0].text !== "---" || !fm) add("frontmatter", 0, lines[0].text.length);
    else {
      fmEnd = fm.to;
      for (let k = 1; k < lines.length && lines[k].from < fm.to; k++) {
        const t = lines[k].text;
        const closing = lines[k].from + 3 === fm.to;
        if (!closing && /^(?:---|\.\.\.)[ \t]*$/.test(t)) add("frontmatter", lines[k].from, lines[k].from + t.length);
      }
    }
  }

  // Footnote definitions over several lines (SilverBullet takes indented and blank lines after one into it).
  for (let k = 0; k < lines.length; k++) {
    if (tick()) return { found, unknown: "the check did not end within the time limit", complete: false };
    const t = lines[k].text.replace(CONTAINER, "");
    const m = FOOTNOTE_DEF.exec(t);
    if (!m || inBlock(lines[k].from)) continue;
    if (m[1].includes("`")) add("footnote", lines[k].from, lines[k].from + lines[k].text.length);
    for (let j = k + 1; j < lines.length; j++) {
      const next = lines[j].text;
      if (next.trim() === "") continue;
      if (/^(?: {4}|\t)/.test(next)) add("footnote", lines[k].from, lines[j].from + next.length);
      break;
    }
  }

  // Conflict markers and baked-section markers: SilverBullet finds these on the raw text, code included.
  for (const m of source.matchAll(CONFLICT)) add("conflict-marker", m.index!, m.index! + m[0].length);
  for (const m of source.matchAll(BAKED)) add("baked-section", m.index!, m.index! + m[0].length);

  // HTML blocks: inside a list or a quote, or holding a fence or a heading.
  for (let k = 0; k < lines.length; k++) {
    if (tick()) return { found, unknown: "the check did not end within the time limit", complete: false };
    const { from, text } = lines[k];
    if (from < fmEnd || inBlock(from + text.length - text.trimStart().length)) continue;
    const prefix = CONTAINER.exec(text)?.[0] ?? /^[ \t]*/.exec(text)![0];
    const rest = text.slice(prefix.length);
    const kind = HTML_STARTS.find((h) => h.start.test(rest));
    if (!kind) continue;
    if (prefix.length > 0) {
      add("html-block", from, from + text.length);
      continue;
    }
    // A top-level block: up to its end, or to the next blank line.
    let j = k;
    for (; j < lines.length; j++) {
      const t = lines[j].text;
      if (kind.end ? kind.end.test(t) : j > k && t.trim() === "") break;
      if (j > k && FENCE_OR_HEADING.test(t)) {
        add("html-block", from, lines[j].from + t.length);
        break;
      }
    }
    k = Math.max(k, kind.end ? j : j - 1);
  }

  // Backticks inside SilverBullet's own inline syntax that starts outside code: there SilverBullet
  // reads the syntax first, and the backtick opens no code span for it.
  const outside = (pos: number) => !inCode(pos);
  const withBacktick = (re: RegExp, guard: (pos: number) => boolean = () => true) => {
    for (const m of source.matchAll(re)) {
      if (m[0].includes("`") && outside(m.index!) && guard(m.index!)) add("inline-backtick", m.index!, m.index! + m[0].length);
    }
  };
  withBacktick(WIKILINK);
  withBacktick(HASHTAG);
  withBacktick(MENTION, (pos) => pos === 0 || !/[\w.@+-]/.test(source[pos - 1]));
  withBacktick(FOOTNOTE_REF);
  withBacktick(INLINE_FOOTNOTE);
  for (const re of SUB_SUPER) {
    for (const m of source.matchAll(re)) if (m[1].includes("`") && outside(m.index!)) add("inline-backtick", m.index!, m.index! + m[1].length);
  }
  for (const { from, text } of lines) {
    const m = TASK_STATE.exec(text);
    if (m && m[1].includes("`") && outside(from + m.index)) add("inline-backtick", from, from + m[0].length);
  }
  const scan = new IndexScan(source, tick);
  for (let pos = source.indexOf("["); pos !== -1; pos = source.indexOf("[", pos + 1)) {
    if (tick()) return { found, unknown: "the check did not end within the time limit", complete: false };
    const a = scan.attributeEnd(pos);
    if (a && source.slice(pos, a.end).includes("`") && outside(pos)) add("inline-backtick", pos, a.end);
  }
  const budget: Budget = { left: 64 * source.length + 1_000_000 };
  for (let pos = source.indexOf("${"); pos !== -1; pos = source.indexOf("${", pos + 2)) {
    if (!outside(pos)) continue;
    const { bodies } = scanDirective(source, pos, budget);
    if (budget.left < 0) return { found, unknown: "too many ${ for the filter to check", complete: false };
    const to = bodies.length ? Math.max(...bodies.map((b) => b.to)) : pos + 2;
    if (bodies.some((b) => b.body.includes("`"))) add("inline-backtick", pos, to);
  }

  // Tables: every backtick of a cell must close in that cell, as SilverBullet splits the row first.
  for (let k = 0; k < lines.length; k++) {
    if (!TABLE_DELIMITER.test(lines[k].text.replace(CONTAINER, "").trim()) || inBlock(lines[k].from)) continue;
    // The block of non-blank lines around the delimiter line.
    let a = k;
    while (a > 0 && lines[a - 1].text.trim() !== "") a--;
    let b = k;
    while (b + 1 < lines.length && lines[b + 1].text.trim() !== "") b++;
    for (let r = a; r <= b; r++) {
      const { from, text } = lines[r];
      if (!text.includes("`") || inBlock(from)) continue;
      if (cellsOf(text).some((cell) => !balanced(cell))) add("table-backtick", from, from + text.length);
    }
    k = b;
  }

  // Transclusions by position or line, and link targets that decode to `$`, `{` or `}`.
  for (const t of findTransclusions(source)) {
    if (outside(t.from) && /@[Ll]?\d/.test(t.raw)) add("partial-transclusion", t.from, t.to);
  }
  for (const m of source.matchAll(WIKILINK)) {
    if (outside(m.index!) && ENCODED.test(m[1])) add("encoded-target", m.index!, m.index! + m[0].length);
  }
  for (let pos = source.indexOf("]("), close = -1; pos !== -1; pos = source.indexOf("](", pos + 2)) {
    if (!outside(pos)) continue;
    if (close !== -1 && close < pos + 2) close = -1;
    if (close === -1) close = source.indexOf(")", pos + 2);
    const end = close === -1 ? source.length : close;
    if (ENCODED.test(source.slice(pos + 2, Math.min(end, pos + 2 + 2048)))) add("encoded-target", pos, end + 1);
  }
  for (const m of source.matchAll(/<[A-Za-z][A-Za-z0-9+.-]*:[^\s<>]*>/g)) {
    if (outside(m.index!) && ENCODED.test(m[0])) add("encoded-target", m.index!, m.index! + m[0].length);
  }

  // Data blocks with a `$ref` key, and fences in a language a code widget renders.
  for (const f of fences) {
    const body = source.slice(f.from, f.to);
    if (f.langs.some((l) => l === "data" || l.startsWith("#")) && body.includes("$ref")) add("data-ref", f.from, f.to);
    if (ctx?.codeWidgets && f.langs.some((l) => ctx.codeWidgets!.includes(l))) add("code-widget", f.from, f.to);
    // Data blocks with their own tag: the index-time transform does not reach them (src/escape.ts), so a `$` in one stays a `$`.
    if (f.langs.some((l) => l.startsWith("#")) && body.includes("$")) add("tagged-data-dollar", f.from, f.to);
    if (f.langs.some((l) => l.startsWith("#") && LIBRARY_TAG.test(l))) add("library-tag", f.from, f.to);
  }

  // Custom syntax: any text its start marker matches.
  for (const s of ctx?.customSyntax ?? []) {
    let re: RegExp;
    try {
      re = new RegExp(s.startMarker, "gm");
    } catch {
      continue; // SilverBullet cannot use it either
    }
    for (const m of source.matchAll(re)) {
      add("custom-syntax", m.index!, m.index! + Math.max(1, m[0].length));
      break;
    }
    if (tick()) return { found, unknown: "the check did not end within the time limit", complete: false };
  }

  // Template pages and template tags.
  if (fm && source.slice(0, fm.to).includes("meta/template")) add("template", 0, fm.to);
  for (const m of source.matchAll(/#meta\/template/g)) if (outside(m.index!) && m.index! >= fmEnd) add("template", m.index!, m.index! + m[0].length);
  for (let pos = source.indexOf("["); pos !== -1; pos = source.indexOf("[", pos + 1)) {
    const a = scan.attributeEnd(pos);
    if (a && outside(pos) && source.slice(pos, a.end).includes("meta/template")) add("template", pos, a.end);
  }

  // Library and repository tags: on the page, a paragraph, an item or a data block, the Library Manager lists the object.
  if (fm && LIBRARY_TAG.test(source.slice(0, fm.to))) add("library-tag", 0, fm.to);
  for (const m of source.matchAll(/#meta\/(?:library|repository)/gi)) if (outside(m.index!) && m.index! >= fmEnd) add("library-tag", m.index!, m.index! + m[0].length);
  for (let pos = source.indexOf("["); pos !== -1; pos = source.indexOf("[", pos + 1)) {
    const a = scan.attributeEnd(pos);
    if (a && outside(pos) && LIBRARY_TAG.test(source.slice(pos, a.end))) add("library-tag", pos, a.end);
  }

  found.sort((x, y) => x.from - y.from || x.id.localeCompare(y.id));
  const unknown = !ctx || !ctx.codeWidgets || !ctx.customSyntax ? "the code widgets and custom syntax of the space's libraries are not known" : null;
  return { found, unknown, complete: true };
}

/** The cells of a table row as SilverBullet splits it (`parseRow`): at `|` outside brackets, escapes and expressions. */
export function cellsOf(line: string): string[] {
  const cells: string[] = [];
  let start = 0;
  let depth = 0;
  let escaped = false;
  const budget: Budget = { left: 64 * line.length + 10_000 };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "$" && !escaped && line[i + 1] === "{") {
      const { bodies } = scanDirective(line, i, budget);
      const ends = bodies.map((b) => b.to);
      if (ends.length) {
        i = Math.max(...ends) - 1;
        escaped = false;
        continue;
      }
    }
    if (c === "[") depth++;
    else if (c === "]" && depth > 0) depth--;
    if (c === "|" && !escaped && depth === 0) {
      cells.push(line.slice(start, i));
      start = i + 1;
    }
    escaped = !escaped && c === "\\";
  }
  cells.push(line.slice(start));
  return cells;
}

/** Whether every run of backticks in a text closes with a run of the same length, as code spans pair them; an escaped backtick outside a span counts for nothing. */
export function balanced(text: string): boolean {
  const runs: Array<{ at: number; len: number }> = [];
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let j = i;
    while (text[j] === "`") j++;
    runs.push({ at: i, len: j - i });
    i = j;
  }
  for (let r = 0; r < runs.length; r++) {
    const open = runs[r];
    // A backtick after an odd number of backslashes is escaped when it opens.
    let slashes = 0;
    for (let k = open.at - 1; k >= 0 && text[k] === "\\"; k--) slashes++;
    if (slashes % 2 === 1) {
      if (open.len === 1) continue;
      runs[r] = { at: open.at + 1, len: open.len - 1 };
      r--;
      continue;
    }
    const close = runs.findIndex((c, i) => i > r && c.len === open.len);
    if (close === -1) return false;
    r = close;
  }
  return true;
}

/**
 * The constructs of `after` that `before` does not hold as often: what an edit adds. Compared by
 * construct and text, so that an edit elsewhere on a page that already holds one is not refused for it.
 */
export function added(after: readonly ExoticFinding[], before: readonly ExoticFinding[]): ExoticFinding[] {
  const left = new Map<string, number>();
  for (const f of before) left.set(`${f.id}\n${f.detail}`, (left.get(`${f.id}\n${f.detail}`) ?? 0) + 1);
  const out: ExoticFinding[] = [];
  for (const f of after) {
    const key = `${f.id}\n${f.detail}`;
    const n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1);
    else out.push(f);
  }
  return out;
}

/** One line per construct, as a refusal names it. */
export function describeExotic(f: ExoticFinding): string {
  return `line ${f.line}, ${f.id}: ${f.detail} (${EXOTIC[f.id].text})`;
}
