// Names that hold `${`: a page name, and a link target a page writes (which SilverBullet indexes as a
// link, and as an aspiring page when no page has that name). SilverBullet keeps names as they are in
// its index, also where the index-time transform escapes values (src/escape.ts), and a list of names
// that a page shows is Markdown again. Agents may not write such a name (src/tools.ts); on pages people
// wrote, the scan reports them (docs/security.md, sections 5 and 8).

import { lineIndex } from "./filter.ts";
import { parseMarkdown } from "./markdown.ts";

/** `wikiLinkRegex` of client/markdown_parser at tag 3.0.0: the target is what comes before `|`. */
const WIKILINK = /!?\[\[(.*?)(?:\|(.*?))?\]\]/g;

export type NameUse = { line: number; from: number; to: number; name: string };

/** Whether a name holds the opener of an expression. */
export const holdsExpression = (name: string): boolean => name.includes("${");

/**
 * Whether a name holds `$`: agents may not write one (src/tools.ts). The index-time transform keeps
 * names as they are, so two names that each hold half of an expression could be joined by a query.
 */
export const holdsDollar = (name: string): boolean => name.includes("$");

/**
 * The link targets of a page that hold `${`, outside code as the filter's parser reads it: wiki links
 * and transclusions (`[[…]]`, `![[…]]`), and the targets of Markdown links and images (`[…](…)`).
 * The frontmatter is included: SilverBullet reads links in it too.
 */
export function namesWithExpression(source: string): NameUse[] {
  return namesHolding(source, "${");
}

/** The link targets of a page that hold `$` (as `namesWithExpression`): what agents may not write. */
export function namesWithDollar(source: string): NameUse[] {
  return namesHolding(source, "$");
}

function namesHolding(source: string, needle: string): NameUse[] {
  if (!source.includes(needle)) return [];
  const holds = (name: string) => name.includes(needle);
  const code: Array<[number, number]> = [];
  parseMarkdown(source).iterate({
    enter: (n) => {
      if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "InlineCode") {
        code.push([n.from, n.to]);
        return false;
      }
      return undefined;
    },
  });
  // The ranges come in document order and do not overlap.
  const inCode = (pos: number) => {
    let lo = 0;
    let hi = code.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (code[mid][0] > pos) hi = mid - 1;
      else if (code[mid][1] <= pos) lo = mid + 1;
      else return true;
    }
    return false;
  };
  const lineOf = lineIndex(source);
  const out: NameUse[] = [];
  for (const m of source.matchAll(WIKILINK)) {
    if (holds(m[1]) && !inCode(m.index!)) out.push({ line: lineOf(m.index!), from: m.index!, to: m.index! + m[0].length, name: m[1] });
  }
  for (let pos = source.indexOf("]("); pos !== -1; pos = source.indexOf("](", pos + 2)) {
    const close = source.indexOf(")", pos + 2);
    const end = close === -1 ? source.length : close;
    const target = source.slice(pos + 2, Math.min(end, pos + 2 + 2048));
    if (holds(target) && !inCode(pos)) out.push({ line: lineOf(pos), from: pos, to: end + 1, name: target });
  }
  return out.sort((a, b) => a.from - b.from);
}

/** The names of `after` that `before` does not hold as often: what an edit adds. */
export function addedNames(after: readonly NameUse[], before: readonly NameUse[]): NameUse[] {
  const left = new Map<string, number>();
  for (const n of before) left.set(n.name, (left.get(n.name) ?? 0) + 1);
  return after.filter((n) => {
    const k = left.get(n.name) ?? 0;
    if (k > 0) left.set(n.name, k - 1);
    return k === 0;
  });
}
