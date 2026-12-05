// What the space's libraries add to SilverBullet's Markdown (docs/security.md, section 5, *Code
// is code*): the fence languages a code widget renders (`codeWidget.define`, the `codeWidgets`
// configuration) and the custom syntax they register (`syntax.define`, the `syntaxExtensions`
// configuration). The write filter treats code as code only where it knows both; a fence in such a
// language, or text such a syntax reads, is refused in agent writes (exotic.ts).
//
// Read from the `space-lua` of the pages in `Library/`, with the filter's Lua grammar, by the
// documented APIs (API/codeWidget, API/syntax, API/config). Anything the reader cannot read for
// certain leaves both unknown: a definition whose language or markers are no string literal, a
// configuration write to either key that it cannot follow, a use of `codeWidget`, `syntax` or
// `config` other than through their functions, a plug that is not one SilverBullet ships and that the
// operator has not declared (`MCP_DECLARED_PLUGS`). A local of the same name (`local config = …`) and
// a function defined on another table (`function X.config()`) are no use of these APIs. This module
// reads; it never evaluates.

import { parser as luaParser } from "./vendor/silverbullet/parse-lua.js";
import type { SyntaxNode } from "@lezer/common";
import { calleePath } from "./filter.ts";
import { parseMarkdown } from "./markdown.ts";
import { decodeLuaString } from "./rule.ts";
import { localNames } from "./variables.ts";

/** Custom syntax as `syntax.define` registers it; the start marker is a regular expression. */
export type CustomSyntax = { name: string; startMarker: string; mode: string };

/** What the libraries of a space add; null fields are not known. */
export type LibrarySyntax = { codeWidgets: string[]; customSyntax: CustomSyntax[] };

const WIDGET_KEY = "codeWidgets";
const SYNTAX_KEY = "syntaxExtensions";
/** Functions of `config` that write the configuration (API/config). */
const CONFIG_WRITES = new Set(["set", "merge", "insert", "define", "persist", "setLuaValue"]);
/** Functions of `codeWidget` that define nothing. */
const WIDGET_READS = new Set(["render", "refreshAll"]);
/** The functions of the APIs whose own body writes the configuration. */
const WRAPPER_KEY: Record<string, string> = { "codeWidget.define": "codeWidgets", "syntax.define": "syntaxExtensions" };
const WRAPPERS = new Set(Object.keys(WRAPPER_KEY));

/** Whether a file of the listing is a plug SilverBullet ships (read-only, under `Library/Std/`). */
export function isShippedPlug(file: { name: string; perm?: string }): boolean {
  return file.name.startsWith("Library/Std/") && file.perm === "ro";
}

/**
 * The code widgets and custom syntax a page of `Library/` defines, or why they cannot be read for
 * certain. `shipped`: a page SilverBullet ships read-only (`Library/Std/`); its own writes of the
 * configuration are its APIs and are not followed, its definitions are read like any other.
 */
export function librarySyntax(source: string, shipped = false): LibrarySyntax | { error: string } {
  const text = source.replace(/\r\n?/g, "\n");
  const out: LibrarySyntax = { codeWidgets: [], customSyntax: [] };
  let error: string | null = null;
  parseMarkdown(text).iterate({
    enter: (n) => {
      if (error || n.name !== "FencedCode") return;
      const info = n.node.getChild("CodeInfo");
      const lang = info ? text.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (lang !== "space-lua") return false;
      const open = text.indexOf("\n", n.from);
      const close = text.lastIndexOf("\n", n.to - 1);
      const code = open !== -1 && close > open ? text.slice(open + 1, close) : "";
      error = readChunk(code, out, shipped);
      return false;
    },
  });
  return error ? { error } : out;
}

function readChunk(code: string, out: LibrarySyntax, shipped: boolean): string | null {
  const tree = luaParser.parse(code);
  let why: string | null = null;
  const fail = (w: string) => {
    why ??= w;
  };
  const textOf = (n: SyntaxNode) => code.slice(n.from, n.to);
  const literal = (n: SyntaxNode | null | undefined): string | null => (n?.name === "LiteralString" ? decodeLuaString(textOf(n)) : null);
  /** Literal strings already read as a configuration path or a definition. */
  const read = new Set<number>();

  /** The fields of a table constructor, by name: only `name = value` fields; null when another kind is there. */
  const fieldsOf = (table: SyntaxNode): Map<string, SyntaxNode> | null => {
    const fields = new Map<string, SyntaxNode>();
    for (let f = table.firstChild; f; f = f.nextSibling) {
      if (f.name === "{" || f.name === "}" || f.name === "," || f.name === ";") continue;
      if (f.name !== "FieldProp" || f.firstChild?.name !== "Name") return null;
      const value = f.firstChild.nextSibling;
      if (!value) return null;
      fields.set(textOf(f.firstChild), value);
    }
    return fields;
  };

  /** The single table argument of a call: `f { … }` or `f({ … })`. */
  const tableArgument = (call: SyntaxNode): SyntaxNode | null => {
    const args: SyntaxNode[] = [];
    for (let c = call.firstChild!.nextSibling; c; c = c.nextSibling) if (!["(", ")", ","].includes(c.name)) args.push(c);
    return args.length === 1 && args[0].name === "TableConstructor" ? args[0] : null;
  };

  /** Whether a write to `key` stands in the API function that writes it. */
  const inWrapper = (n: SyntaxNode, key: string): boolean => {
    for (let p = n.parent; p; p = p.parent) {
      if (p.name === "Function") {
        const name = p.getChild("FuncName");
        const defined = name ? textOf(name).replace(/\s+/g, "") : "";
        if (WRAPPERS.has(defined)) return WRAPPER_KEY[defined] === key;
      }
    }
    return false;
  };

  const widgetDefinition = (call: SyntaxNode) => {
    const table = tableArgument(call);
    const fields = table && fieldsOf(table);
    const language = literal(fields?.get("language"));
    if (language === null) return fail("a code widget is defined with a language that is no string literal");
    read.add(fields!.get("language")!.from);
    out.codeWidgets.push(language);
  };

  const syntaxDefinition = (call: SyntaxNode) => {
    const table = tableArgument(call);
    const fields = table && fieldsOf(table);
    const name = literal(fields?.get("name"));
    const startMarker = literal(fields?.get("startMarker"));
    const mode = literal(fields?.get("mode"));
    if (name === null || startMarker === null || mode === null) return fail("custom syntax is defined with a name, start marker or mode that is no string literal");
    for (const key of ["name", "startMarker", "mode"]) read.add(fields!.get(key)!.from);
    out.customSyntax.push({ name, startMarker, mode });
  };

  /** A write to the configuration: its path, as a literal string or a table of them, must not reach the two keys unless the reader can follow it. */
  const configWrite = (call: SyntaxNode, fn: string) => {
    const args: SyntaxNode[] = [];
    for (let c = call.firstChild!.nextSibling; c; c = c.nextSibling) if (!["(", ")", ","].includes(c.name)) args.push(c);
    const path = args[0];
    if (!path) return;
    let segments: Array<string | null> | null = null;
    const single = literal(path);
    if (single !== null) {
      read.add(path.from);
      segments = single.split(".");
    } else if (path.name === "TableConstructor") {
      const fields = fieldsOf(path);
      if (fields && fields.size > 0 && args.length === 1 && (fn === "set" || fn === "setLuaValue")) {
        // `config.set { key = value, … }`: the keys are the roots.
        if (fields.has(WIDGET_KEY) || fields.has(SYNTAX_KEY)) fail("a library sets code widgets or custom syntax in a way the filter does not read");
        return;
      }
      segments = [];
      for (let f = path.firstChild; f; f = f.nextSibling) {
        if (f.name === "{" || f.name === "}" || f.name === "," || f.name === ";") continue;
        const v = f.name === "FieldExp" ? literal(f.firstChild) : null;
        if (v !== null) read.add(f.firstChild!.from);
        segments.push(v);
      }
    }
    if (segments === null || segments.length === 0 || segments[0] === null) return fail(`a library writes the configuration by a path the filter cannot read (config.${fn})`);
    if (segments[0] !== WIDGET_KEY && segments[0] !== SYNTAX_KEY) return;
    if (inWrapper(call, segments[0])) return; // the API's own function
    if (segments[0] === WIDGET_KEY && segments.length >= 2 && segments[1] !== null) {
      out.codeWidgets.push(segments[1]);
      return;
    }
    fail(`a library writes ${segments[0]} in a way the filter does not read`);
  };

  /** The node a name or chain stands in for, up the chain of members whose object it is. */
  const chainTop = (n: SyntaxNode): SyntaxNode => {
    let top = n;
    while (top.parent && (top.parent.name === "Property" || top.parent.name === "MemberExpression") && top.parent.firstChild!.from === top.from) top = top.parent;
    return top;
  };

  /** Names that stand for a local of the chunk (`local config = …`): no use of the API. */
  const locals = localNames(tree.topNode, code);
  const cursor = tree.topNode.cursor();
  do {
    if (cursor.type.isError) {
      fail("a space-lua block does not parse");
      break;
    }
    if (cursor.name !== "Name") continue;
    const n = cursor.node;
    const name = textOf(n);
    if (name !== "codeWidget" && name !== "syntax" && name !== "config") continue;
    const p = n.parent;
    const prev = n.prevSibling;
    // A member's name, a method's name, a key or a label is no variable; nor is a function's name after its first (`function X.config()`).
    if (p && ((p.name === "Property" && prev) || (p.name === "FunctionCall" && prev?.name === ":") || (p.name === "FieldProp" && !prev) || (p.name === "FuncName" && prev) || p.name === "Label" || p.name === "Goto")) continue;
    // A local of the same name (`local config = {…}`) and its uses.
    if (locals.has(n.from)) continue;
    if (p?.name === "FuncName") {
      // `function codeWidget.define(…)`: the API itself; any other function defined on these tables is not read.
      const defined = textOf(p).replace(/\s+/g, "");
      if (!WRAPPERS.has(defined)) fail(`a library defines ${defined}`);
      continue;
    }
    const top = chainTop(n);
    const path = calleePath(top, code);
    const holder = top.parent;
    const called = holder?.name === "FunctionCall" && holder.firstChild!.from === top.from && holder.firstChild!.to === top.to;
    const fn = path.length === 2 ? path[1] : null;
    if (name === "config") {
      if (shipped) continue;
      // Reads (`config.get`, `config.unset`, …) are fine; a write is followed, or refused when it cannot be.
      if (fn !== null && !CONFIG_WRITES.has(fn) && path.length === 2) continue;
      if (fn !== null && called) {
        configWrite(holder!, fn);
        continue;
      }
      fail("a library uses config other than through its functions");
      continue;
    }
    // `codeWidget` or `syntax`
    if (shipped && !(fn === "define" && called)) continue;
    if (path.length === 1) {
      // `X = X or {}`, and `X and …` as a test: the table itself never reaches anything else.
      const assign = p?.parent?.parent;
      const assignSelf =
        p?.name === "VarList" ||
        (p?.name === "BinaryExpression" && p.firstChild!.from === n.from && p.getChild("or") !== null && p.parent?.name === "ExpList" && assign?.name === "Assign" && textOf(assign.getChild("VarList")!).trim() === name);
      const test = p?.name === "BinaryExpression" && p.firstChild!.from === n.from && p.getChild("and") !== null;
      if (assignSelf || test) continue;
      fail(`a library uses ${name} as a value`);
      continue;
    }
    if (name === "codeWidget" && fn !== null && WIDGET_READS.has(fn)) continue;
    if (fn === "define" && called) {
      if (name === "codeWidget") widgetDefinition(holder!);
      else syntaxDefinition(holder!);
      continue;
    }
    fail(`a library uses ${path.join(".")} in a way the filter does not read`);
  } while (cursor.next());

  // A string that names either key anywhere else could reach the configuration by a way the reader does not follow.
  if (!why && !shipped) {
    tree.iterate({
      enter: (m) => {
        if (why || m.name !== "LiteralString" || read.has(m.from)) return;
        const s = decodeLuaString(code.slice(m.from, m.to));
        if (s.includes(WIDGET_KEY) || s.includes(SYNTAX_KEY)) fail(`a library names ${s.includes(WIDGET_KEY) ? WIDGET_KEY : SYNTAX_KEY} in a way the filter does not read`);
      },
    });
  }
  return why;
}
