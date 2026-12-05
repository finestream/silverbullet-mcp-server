// The page's Markdown structure as the filter reads it: @lezer/markdown, the parser SilverBullet
// builds on, with the frontmatter taken out first as SilverBullet's own parser takes it
// (client/markdown_parser/parser.ts, `FrontMatter`, at tag 3.0.0). The plain parser does not know
// frontmatter: it would read the YAML as Markdown, and a fence it found there could run on into the
// page. Positions stay those of the page.

import { parser as mdParser } from "@lezer/markdown";
import type { Tree } from "@lezer/common";

/**
 * The frontmatter as SilverBullet 3 reads it: the page's first line is exactly `---`, and it ends
 * with the next line that is exactly `---`, looked for from the second line of the YAML on (the
 * first line of the YAML is taken whatever it holds). `to` is the end of the closing line, without
 * its line break. null when the page has none, also when no closing line follows.
 */
export function sbFrontmatter(text: string): { from: number; to: number } | null {
  if (!text.startsWith("---\n")) return null;
  const firstYaml = 4;
  const afterFirst = text.indexOf("\n", firstYaml);
  if (afterFirst === -1) return null;
  for (let at = afterFirst + 1; at <= text.length; ) {
    const end = text.indexOf("\n", at);
    const line = text.slice(at, end === -1 ? text.length : end);
    if (line === "---") return { from: 0, to: at + 3 };
    if (end === -1) return null;
    at = end + 1;
  }
  return null;
}

/** The text with the frontmatter's characters replaced by spaces, line breaks kept. */
export function withoutFrontmatter(text: string): string {
  const fm = sbFrontmatter(text);
  if (!fm) return text;
  return text.slice(0, fm.to).replace(/[^\n]/g, " ") + text.slice(fm.to);
}

/** The page's Markdown tree, the frontmatter left out as SilverBullet leaves it out. */
export function parseMarkdown(text: string): Tree {
  return mdParser.parse(withoutFrontmatter(text));
}

/** The language of a fence as the filter reads it (the first word of its info) and as SilverBullet's editor does (what follows the fence marker directly). */
export function fenceLanguages(text: string, from: number, infoFrom: number | null, infoTo: number | null): string[] {
  const out = new Set<string>();
  if (infoFrom !== null && infoTo !== null) {
    const word = text.slice(infoFrom, infoTo).trim().split(/\s+/)[0];
    if (word) out.add(word);
  }
  const lineEnd = text.indexOf("\n", from);
  const m = /^(?:```+|~~~+)(\S+)?/.exec(text.slice(from, lineEnd === -1 ? text.length : lineEnd));
  if (m?.[1]) out.add(m[1]);
  return [...out];
}
