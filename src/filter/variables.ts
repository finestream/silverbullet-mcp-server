// Page variables (SilverBullet 3): `${NAME = expr}` and `${local NAME = expr}` in a page's text
// define a variable of that page, which every directive the page shows can read
// (docs/security.md, section 5, *Page variables*). The filter allows one where it can judge it
// completely:
//
// * the release is known to be SilverBullet 3; on 2, or while the release is not known, every
//   definition is refused;
// * its name means nothing yet: no global of the release, no root the space's libraries define, no
//   Lua keyword or query word, nothing that starts with `_`, and defined once on the page;
// * its value is data: literals, tables of values, arithmetic, joins, queries and the `index.*`,
//   `string.*` and `os.date` calls of the allowlist, the two page names of `_CTX`, and other
//   variables. Never a function, never `_CTX` itself, never a call that may return a widget or a
//   function;
// * it stands in the page's text (code counts as text), not in data, a name or a string, and not on
//   a template page.
//
// A reference is judged as the expression it stands for: before the rules judge a directive, every
// variable in it is replaced by its value in parentheses (circles are refused, not followed). So a
// value is judged as text the page shows wherever it is used, and whether or not it is shown. A
// variable is never called and never passed where a function or a literal is required.
//
// What the filter needs from outside the page, the release and the libraries' roots, comes from the
// last scan of the space (`VariableContext`, src/state.ts). This module reads; it never evaluates.

import { parser as luaParser } from "./vendor/silverbullet/parse-lua.js";
import type { SyntaxNode } from "@lezer/common";
import { HARMLESS_GLOBALS, NEVER_ALLOWED, type Allowlist } from "./allowlist.ts";
import { argumentsOf, calleePath, checkExpression, scanDirective, type Budget } from "./filter.ts";
import { parseMarkdown } from "./markdown.ts";
import type { CustomSyntax } from "./syntax.ts";

/** The major release since which SilverBullet has page variables. */
export const PAGE_VARIABLES_SINCE = 3;

/** What the filter needs to know about the space to allow a page variable; from the last scan. */
export type VariableContext = {
  /** The major release of SilverBullet, as the scan last named it; null when it is not known. */
  major: number | null;
  /** The roots that `space-lua` in the space's `Library/` assigns at top level; null when they are not known. */
  libraryRoots: readonly string[] | null;
  /** Why the roots are not known, for the refusal. */
  rootsUnknown?: string;
  /** The fence languages the code widgets of the space's libraries render (syntax.ts); null or absent when they are not known. */
  codeWidgets?: readonly string[] | null;
  /** The custom syntax the space's libraries register (syntax.ts); null or absent when it is not known. */
  customSyntax?: readonly CustomSyntax[] | null;
  /** The files that a page of the space transcludes by position or line (exotic.ts), as the scan last found them; their code is judged. */
  cutPages?: readonly string[];
};

/** A definition as SilverBullet 3 reads a directive body (`ASSIGNMENT_RE` of client/space_lua/assignment_directive.ts at tag 3.0.0). */
const DEFINITION = /^\s*(?:(local)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/;
/** A definition anywhere in a page: the quick test before the pages without one are walked. */
const ANY_DEFINITION = /\$\{\s*(?:local\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/;

export type Definition = { name: string; local: boolean; expr: string };

/** The definition a directive body holds, or null. */
export function definitionOf(body: string): Definition | null {
  const m = DEFINITION.exec(body);
  return m ? { name: m[2], local: m[1] !== undefined, expr: body.slice(m[0].length) } : null;
}

export type PageVariables = {
  /** The variables the page may define: the value as written, and with every variable in it replaced by its value. */
  allowed: ReadonlyMap<string, { expr: string; substituted: string }>;
  /** The definitions the filter refuses, by name, with why. */
  refused: ReadonlyMap<string, string>;
  /** The time limit ran out while the definitions were judged. */
  timedOut: boolean;
};

export const NO_VARIABLES: PageVariables = { allowed: new Map(), refused: new Map(), timedOut: false };

const LUA_KEYWORDS = ["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "goto", "if", "in", "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"];
/** The words of a query, and the names a query binds by itself (`key`, `group`). */
const QUERY_WORDS = ["query", "from", "where", "select", "order", "by", "limit", "offset", "group", "having", "using", "desc", "asc", "nulls", "first", "last", "filter", "key", "self"];
const FIXED = new Set([...LUA_KEYWORDS, ...QUERY_WORDS]);

/** Every global of the release, as the release check `08-api` classifies them, and the roots of the allowlist. */
export function releaseGlobals(allow: Allowlist): Set<string> {
  const out = new Set<string>([...NEVER_ALLOWED.map((n) => n.split(".")[0]), ...HARMLESS_GLOBALS]);
  for (const e of allow.entries) if (!e.startsWith("*.")) out.add(e.split(".")[0]);
  return out;
}

/**
 * The names something defines in a space: every global of the release (`releaseGlobals`), the roots
 * the space's libraries assign, the page variables known, and the words of Lua and of a query. A name
 * that starts with `_` counts as defined too (`isDefined`). null when the roots are not known.
 */
export function definedNames(allow: Allowlist, libraryRoots: readonly string[] | null | undefined, variables: Iterable<string> = []): DefinedNames | null {
  if (!libraryRoots) return null;
  const space = new Set([...libraryRoots, ...variables]);
  return { all: new Set([...releaseGlobals(allow), ...space, ...FIXED]), space };
}

/** `all`: every name something defines; `space`: those the space defines (its libraries' roots, the page variables). */
export type DefinedNames = { all: ReadonlySet<string>; space: ReadonlySet<string> };

/** Whether `name` is one something defines (`definedNames`). */
export const isDefined = (defined: DefinedNames, name: string): boolean => name.startsWith("_") || defined.all.has(name);

/** Calls a value may hold: the readers of the index, the string functions, the clock. Anything else may return a widget or a function. */
const VALUE_CALL_ROOTS = new Set(["index", "string"]);
const VALUE_CALLS = new Set(["os.date"]);
/** Query aggregates, the query engine's own. */
const AGGREGATES = new Set(["count", "sum", "min", "max", "avg", "array_agg"]);
/** Functions whose arguments must stand written: a variable there is refused. */
const LITERAL_ARGUMENTS = new Set(["ImageGallery.imageGallery", "imageGallery", "ITAM.views.types", "os.date"]);
/** Functions whose argument at the position is a function: a variable there is refused. */
const FUNCTION_ARGUMENT: Record<string, number> = { "template.each": 1 };

type Tick = () => boolean;
const never: Tick = () => false;

/**
 * The page variables of a page and the verdict on each. `ctx` undefined: nothing is known about the
 * space, and every definition is refused. `tick` says that the time limit is over.
 */
/** Never throws: definitions it cannot follow to their end count as not judged in time, which refuses the page. */
export function pageVariables(source: string, allow: Allowlist, ctx: VariableContext | undefined, tick: Tick = never): PageVariables {
  try {
    return pageVariablesOrThrow(source, allow, ctx, tick);
  } catch {
    return { allowed: new Map(), refused: new Map(), timedOut: true };
  }
}

function pageVariablesOrThrow(source: string, allow: Allowlist, ctx: VariableContext | undefined, tick: Tick): PageVariables {
  if (!ANY_DEFINITION.test(source)) return NO_VARIABLES;
  const found = findDefinitions(source, tick);
  if (found === "time") return { allowed: new Map(), refused: new Map(), timedOut: true };
  if (found.length === 0) return NO_VARIABLES;
  const refused = new Map<string, string>();
  const names = new Set(found.map((d) => d.name));

  // What refuses every definition on the page.
  const whole = pageWide(source, ctx);
  if (whole) {
    for (const n of names) refused.set(n, whole);
    return { allowed: new Map(), refused, timedOut: false };
  }

  // The names.
  const globals = releaseGlobals(allow);
  const roots = new Set(ctx!.libraryRoots!);
  const count = new Map<string, number>();
  for (const d of found) count.set(d.name, (count.get(d.name) ?? 0) + 1);
  const candidates = new Map<string, string>();
  for (const d of found) {
    if (refused.has(d.name)) continue;
    const why =
      d.ambiguous ? "the directive can be read in more than one way" :
      (count.get(d.name)! > 1) ? "the name is defined more than once on the page" :
      nameProblem(d.name, globals, roots);
    if (why) refused.set(d.name, why);
    else candidates.set(d.name, d.expr);
  }

  // The values: judged with every variable replaced by its value, until no more are refused.
  for (;;) {
    if (tick()) return { allowed: new Map(), refused, timedOut: true };
    const allowed = new Map<string, { expr: string; substituted: string }>();
    const memo = new Map<string, Substituted>();
    let changed = false;
    for (const [name, expr] of candidates) {
      const s = resolve(name, candidates, names, memo, [], tick);
      const why = "error" in s ? s.error : (referenceProblem(expr, new Set(candidates.keys())) ?? valueProblem(s.text, allow));
      if (why) {
        refused.set(name, why);
        candidates.delete(name);
        changed = true;
        break;
      }
      allowed.set(name, { expr, substituted: (s as { text: string }).text });
    }
    if (!changed) return { allowed, refused, timedOut: false };
  }
}

/** Why no definition on the page can be allowed, or null. */
function pageWide(source: string, ctx: VariableContext | undefined): string | null {
  if (!ctx || ctx.major === null) return "the release of SilverBullet is not known; page variables exist since SilverBullet 3";
  if (ctx.major !== PAGE_VARIABLES_SINCE) return `SilverBullet ${ctx.major} has no page variables`;
  if (ctx.libraryRoots === null) return `the names the libraries of the space define are not known (${ctx.rootsUnknown ?? "no scan has read them"})`;
  // A page variable requires a page whose line breaks are `\n`.
  if (source.includes("\r")) return "line breaks must be `\\n`";
  // A template defines nothing; its directives belong to the pages it makes. The filter does not
  // tell a template from a page that names one: any mention refuses.
  if (source.includes("meta/template")) return "a template page defines no variables";
  return null;
}

/** Why a name may not be a page variable, or null. */
function nameProblem(name: string, globals: Set<string>, roots: Set<string>): string | null {
  if (name.startsWith("_")) return "the name starts with _";
  if (FIXED.has(name)) return "the name is a Lua keyword or a query word";
  if (globals.has(name)) return "the name is a global of the release";
  if (roots.has(name)) return "the name is defined by a library of the space";
  return null;
}

type Found = { name: string; expr: string; ambiguous: boolean };

/**
 * The definitions on a page: every `${` outside the frontmatter and the data blocks (code counts as
 * text), as either release ends it, whose body is a definition. A directive both releases do not read
 * with the same body, or that defines with one reading only, is ambiguous.
 */
function findDefinitions(source: string, tick: Tick): Found[] | "time" {
  const data: Array<[number, number]> = [];
  const fm = /^\uFEFF?---\n/.exec(source);
  if (fm) {
    const close = /\n---(?=\n|$)/.exec(source.slice(fm[0].length - 1));
    data.push([0, close ? fm[0].length - 1 + close.index + 4 : source.length]);
  }
  parseMarkdown(source).iterate({
    enter: (n) => {
      if (n.name !== "FencedCode") return;
      const info = n.node.getChild("CodeInfo");
      const lang = info ? source.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (lang === "data" || lang.startsWith("#")) data.push([n.from, n.to]);
    },
  });
  const out: Found[] = [];
  const budget: Budget = { left: 64 * source.length + 1_000_000 };
  for (let pos = source.indexOf("${"), steps = 0; pos !== -1; pos = source.indexOf("${", pos + 2)) {
    if (++steps % 256 === 0 && tick()) return "time";
    if (data.some(([a, b]) => pos >= a && pos < b)) continue;
    const { bodies } = scanDirective(source, pos, budget);
    if (budget.left < 0) return "time";
    const defs = bodies.map((b) => definitionOf(b.body));
    const first = defs.find((d) => d !== null);
    if (!first) continue;
    const ambiguous = defs.some((d) => d === null || d.name !== first.name || d.expr !== first.expr);
    out.push({ name: first.name, expr: first.expr, ambiguous });
  }
  return out;
}

type Substituted = { text: string } | { error: string };

/** The value of a candidate with every variable in it replaced; circles are refused. */
function resolve(name: string, candidates: Map<string, string>, names: Set<string>, memo: Map<string, Substituted>, stack: string[], tick: Tick): Substituted {
  const known = memo.get(name);
  if (known) return known;
  if (stack.includes(name)) return { error: `the variable refers to itself (${[...stack, name].join(" → ")})` };
  if (tick()) return { error: "the check did not end within the time limit" };
  const expr = candidates.get(name)!;
  const result = replaceIn(expr, names, (ref) => {
    if (!candidates.has(ref)) return null; // a refused or unknown name stays: the rules refuse the reference
    return resolve(ref, candidates, names, memo, [...stack, name], tick);
  });
  memo.set(name, result);
  return result;
}

/**
 * `body` with each reference to a variable replaced by `value(name)` in parentheses. `names` are the
 * names the page defines; a query that binds a row by one of them is refused, since the filter would
 * not tell the row from the variable. A body that does not parse is returned as it is: the rules
 * refuse it.
 */
function replaceIn(body: string, names: ReadonlySet<string>, value: (name: string) => Substituted | null): Substituted {
  const src = `_(${body})`;
  const tree = luaParser.parse(src);
  let errors = false;
  tree.iterate({ enter: (n) => { if (n.type.isError) errors = true; } });
  if (errors) return { text: body };
  const edits: Array<{ from: number; to: number; text: string }> = [];
  let problem: string | null = null;
  tree.iterate({
    enter: (ref) => {
      if (problem) return false;
      const n = ref.node;
      if (n.name === "FromClause" || n.name === "GroupByClause") {
        const list = n.getChild("FieldList");
        for (let f = list?.firstChild; f; f = f.nextSibling) {
          if (f.name !== "FieldProp") continue;
          const row = src.slice(f.firstChild!.from, f.firstChild!.to);
          if (names.has(row)) problem = `a query binds a row by the name of the page variable ${row}`;
        }
      }
      if (n.name !== "Name" || !isReference(n)) return;
      const name = src.slice(n.from, n.to);
      if (!names.has(name)) return;
      const v = value(name);
      if (v === null) return;
      if ("error" in v) problem = v.error;
      else edits.push({ from: n.from, to: n.to, text: `(${v.text.trim()})` });
    },
  });
  if (problem) return { error: problem };
  let out = src;
  for (const e of edits.sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return { text: out.slice(2, -1) };
}

/**
 * Why a directive body uses a variable in a way the filter refuses, or null: called (`v(…)`,
 * `v.x(…)`, `v[…](…)`, `v:m(…)`), or passed where a function (`template.each`, `using`) or a literal
 * (the argument of `ImageGallery` and `ITAM.views.types`, the format of `os.date`) is required.
 */
export function referenceProblem(body: string, names: ReadonlySet<string>): string | null {
  if (names.size === 0) return null;
  const src = `_(${body})`;
  const tree = luaParser.parse(src);
  const uses = (n: SyntaxNode): string | null => {
    if (n.name === "Name" && isReference(n) && names.has(src.slice(n.from, n.to))) return src.slice(n.from, n.to);
    for (let c = n.firstChild; c; c = c.nextSibling) {
      const u = uses(c);
      if (u) return u;
    }
    return null;
  };
  let problem: string | null = null;
  tree.iterate({
    enter: (ref) => {
      if (problem) return false;
      const n = ref.node;
      if (n.type.isError) return false;
      if (n.name === "OrderBy") {
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (c.name === "Name" && c.prevSibling?.name === "using" && names.has(src.slice(c.from, c.to))) problem = `the page variable ${src.slice(c.from, c.to)} is passed where a function is required`;
        }
        return;
      }
      if (n.name !== "FunctionCall" || (n.from === 0 && n.parent?.name === "Block")) return;
      const path = calleePath(n.firstChild!, src);
      if (names.has(path[0])) {
        problem = `the page variable ${path[0]} is called`;
        return false;
      }
      const joined = path.join(".");
      const args = argumentsOf(n);
      if (LITERAL_ARGUMENTS.has(joined)) {
        for (const a of args) {
          const u = uses(a);
          if (u) problem = `the page variable ${u} is passed to ${joined}, which takes what is written`;
        }
      }
      const at = FUNCTION_ARGUMENT[joined];
      if (at !== undefined && args[at]) {
        const u = uses(args[at]);
        if (u) problem = `the page variable ${u} is passed where a function is required`;
      }
    },
  });
  return problem;
}

/**
 * Why a value (every variable in it replaced) is not data, or null: what the write filter refuses,
 * a reference to a global that is not called (a function, or a table of functions), `_CTX` beyond the
 * names of the current and the source page, a call that may return a widget or a function, a method.
 */
export function valueProblem(value: string, allow: Allowlist): string | null {
  const violations = checkExpression(value, allow);
  if (violations.length) return `${violations[0].rule}: ${violations[0].detail}`;
  const src = `_(${value})`;
  const tree = luaParser.parse(src);
  const short = (n: SyntaxNode) => src.slice(n.from, n.to).slice(0, 40);
  let problem: string | null = null;
  const walk = (n: SyntaxNode, bound: ReadonlySet<string>, inClause: boolean) => {
    if (problem) return;
    switch (n.name) {
      case "Query": {
        const rows = new Set(bound);
        const clauses: SyntaxNode[] = [];
        for (let c = n.firstChild; c; c = c.nextSibling) {
          const clause = c.name === "QueryClause" ? c.firstChild! : c;
          if (!clause.name.endsWith("Clause")) continue;
          clauses.push(clause);
          if (clause.name === "FromClause" || clause.name === "GroupByClause") {
            for (let f = clause.getChild("FieldList")?.firstChild; f; f = f.nextSibling) if (f.name === "FieldProp") rows.add(src.slice(f.firstChild!.from, f.firstChild!.to));
            if (clause.name === "GroupByClause") rows.add("key").add("group");
          }
        }
        for (const clause of clauses) walk(clause, rows, clause.name !== "FromClause");
        return;
      }
      case "OrderBy":
        for (let c = n.firstChild; c; c = c.nextSibling) {
          if (c.name === "Name" && c.prevSibling?.name === "using") problem = `a comparator: ${short(n)}`;
          else walk(c, bound, inClause);
        }
        return;
      case "FunctionCall": {
        const callee = n.firstChild!;
        if (n.from === 0 && n.parent?.name === "Block") {
          // The wrapper `_( … )`: only its argument is the value.
          for (let c = callee.nextSibling; c; c = c.nextSibling) walk(c, bound, inClause);
          return;
        }
        const path = calleePath(callee, src);
        const method = [...childrenOf(n)].some((c) => c.name === ":");
        const joined = path.join(".");
        const fine = !method && !path.includes("<dynamic>") && !bound.has(path[0]) && (VALUE_CALL_ROOTS.has(path[0]) || VALUE_CALLS.has(joined) || (inClause && path.length === 1 && AGGREGATES.has(path[0])));
        if (!fine) {
          problem = `a call that may return a widget or a function: ${short(n)}`;
          return;
        }
        for (let c = callee.nextSibling; c; c = c.nextSibling) if (c.name !== "Name" || c.prevSibling?.name !== ":") walk(c, bound, inClause);
        // The callee's own index expressions (`a[x](…)`) are refused above as dynamic.
        return;
      }
      case "Name":
      case "Property":
      case "MemberExpression": {
        if (n.name === "Name" && !isReference(n)) return;
        const path = calleePath(n, src);
        if (bound.has(path[0])) break; // a row of a query: data
        if (path[0] === "_CTX") {
          const ok = path.length === 3 && (path[1] === "currentPage" || path[1] === "sourcePage") && path[2] === "name";
          if (!ok) problem = `_CTX beyond the names of the current and the source page: ${short(n)}`;
          return;
        }
        problem = `a reference to a global, which is a function or a table of functions: ${short(n)}`;
        return;
      }
    }
    for (let c = n.firstChild; c; c = c.nextSibling) walk(c, bound, inClause);
  };
  walk(tree.topNode, new Set(), false);
  return problem;
}

function* childrenOf(n: SyntaxNode) {
  for (let c = n.firstChild; c; c = c.nextSibling) yield c;
}

/** A Name that stands for a variable, not a member name, key, parameter or label (as filter.ts reads it). */
function isReference(n: SyntaxNode): boolean {
  const p = n.parent;
  if (!p) return true;
  const prev = n.prevSibling;
  if (p.name === "Property" && prev) return false;
  if (p.name === "FunctionCall" && prev?.name === ":") return false;
  if (p.name === "FieldProp") return prev !== null;
  return !["AttName", "FuncName", "Label", "Goto", "ForNumeric", "NameList", "ArgList"].includes(p.name);
}

/** What a directive body is to the rules, given the page's variables. */
export type Prepared =
  /** A definition the filter allows: the rules judge its value, every variable replaced, as text the page shows. */
  | { kind: "definition"; name: string; body: string }
  /** A definition the filter refuses, with why. */
  | { kind: "refused"; name: string; why: string }
  /** Any other body: with every variable replaced by its value; `problem` when a variable is used in a way that is refused. */
  | { kind: "body"; body: string; problem: string | null };

/**
 * Where a directive body stands, for `prepare`: in the page's text or code, where a definition defines;
 * in a string an expression on the page shows, which is evaluated on the page but defines nothing; or
 * elsewhere (data, a name, a URL, an attribute), which the page's variables do not reach.
 */
export type Place = "text" | "string" | "elsewhere";

/**
 * A directive body as the rules judge it on a page with `vars`. A definition is allowed when the page
 * defines that name with that value in its text and the filter allows it; anywhere else it is refused.
 */
export function prepare(body: string, vars: PageVariables, where: Place): Prepared {
  const def = definitionOf(body);
  if (def) {
    const allowed = vars.allowed.get(def.name);
    if (where === "text" && allowed && allowed.expr === def.expr) return { kind: "definition", name: def.name, body: allowed.substituted };
    const why = where !== "text" ? "a page variable is defined only in the page's text" : (vars.refused.get(def.name) ?? "a page variable is defined only in the page's text");
    return { kind: "refused", name: def.name, why };
  }
  if (vars.allowed.size === 0 || where === "elsewhere") return { kind: "body", body, problem: null };
  const names = new Set(vars.allowed.keys());
  const problem = referenceProblem(body, names);
  const replaced = replaceIn(body, names, (name) => ({ text: vars.allowed.get(name)!.substituted }));
  if ("error" in replaced) return { kind: "body", body, problem: replaced.error };
  return { kind: "body", body: replaced.text, problem };
}

/**
 * The names a chunk assigns that are not locals where they are assigned (`X = …`, `X.y = …`,
 * `function X…`, `function X.y…`), at top level or inside `do`, `if`, loops and functions: a name
 * is a local where a `local` statement, a `local function`, a parameter or a loop variable of an
 * enclosing block declared it before.
 */
function globalAssignments(top: SyntaxNode, code: string, locals?: Set<number>): Set<string> {
  const roots = new Set<string>();
  const scopes: Array<Set<string>> = [new Set()];
  const local = (name: string) => scopes.some((s) => s.has(name));
  const declare = (name: string) => scopes[scopes.length - 1].add(name);
  /** The names a list declares; their positions are locals. */
  const names = (n: SyntaxNode | null, first = Number.POSITIVE_INFINITY) => {
    const out: string[] = [];
    for (let c = n?.firstChild; c && out.length < first; c = c.nextSibling) {
      const named = c.name === "Name" ? c : c.name === "AttName" && c.firstChild?.name === "Name" ? c.firstChild : null;
      if (!named) continue;
      out.push(code.slice(named.from, named.to));
      locals?.add(named.from);
    }
    return out;
  };
  const children = (n: SyntaxNode) => {
    for (let c = n.firstChild; c; c = c.nextSibling) visit(c);
  };
  const scoped = (declared: string[], body: () => void) => {
    scopes.push(new Set(declared));
    body();
    scopes.pop();
  };
  function visit(n: SyntaxNode): void {
    switch (n.name) {
      case "Block":
        return scoped([], () => children(n));
      case "Local":
        // The values are evaluated before the names are declared.
        for (let c = n.firstChild; c; c = c.nextSibling) if (c.name !== "AttNameList") visit(c);
        for (const name of names(n.getChild("AttNameList"))) declare(name);
        return;
      case "LocalFunction": {
        const name = n.getChild("Name");
        if (name) declare(code.slice(name.from, name.to));
        return children(n);
      }
      case "FuncBody":
        return scoped(names(n.getChild("ArgList")), () => children(n));
      case "ForStatement": {
        const head = n.getChild("ForNumeric") ?? n.getChild("ForGeneric");
        const declared = head?.name === "ForNumeric" ? names(head, 1) : names(head?.getChild("NameList") ?? null);
        if (head) for (let c = head.firstChild; c; c = c.nextSibling) if (c.name !== "Name" && c.name !== "NameList") visit(c);
        const block = n.getChild("Block");
        if (block) scoped(declared, () => visit(block));
        return;
      }
      case "Assign":
        for (let v = n.getChild("VarList")?.firstChild; v; v = v.nextSibling) {
          if (v.name === ",") continue;
          const root = calleePath(v, code)[0];
          if (!local(root)) roots.add(root);
        }
        return children(n);
      case "Function": {
        const fn = n.getChild("FuncName")?.firstChild;
        if (fn) {
          const root = code.slice(fn.from, fn.to);
          if (!local(root)) roots.add(root);
        }
        return children(n);
      }
      case "Name":
        // A use of a name: a local where an enclosing block declared it before.
        if (local(code.slice(n.from, n.to))) locals?.add(n.from);
        return;
      default:
        return children(n);
    }
  }
  visit(top);
  return roots;
}

/**
 * The positions of the names in a chunk that stand for a local (`globalAssignments`): its declaration
 * (`local X`, `local function X`, a parameter, a loop variable) and every use of it in its scope. A
 * member's or a key's name is included only when it is spelled like a local in scope; callers skip
 * those first.
 */
export function localNames(top: SyntaxNode, code: string): Set<number> {
  const locals = new Set<number>();
  globalAssignments(top, code, locals);
  return locals;
}

/** Names whose use leaves the roots unknown: they reach globals by a way the reader does not follow. */
const OPAQUE = new Set(["rawset", "rawget", "load", "loadstring", "loadfile", "dofile", "require", "getfenv", "setfenv", "debug"]);

/**
 * Why a use of the global table in a chunk cannot be read for certain, or null: every `_G` and
 * `_ENV` must be the root of an assignment target with a static name (`_G.X = …`, `_ENV.X.y = …`).
 */
function opaqueUse(top: SyntaxNode, code: string): string | null {
  let why: string | null = null;
  const cursor = top.cursor();
  do {
    if (cursor.name !== "Name") continue;
    const n = cursor.node;
    const name = code.slice(n.from, n.to);
    const p = n.parent;
    const prev = n.prevSibling;
    // A member's name, a method's name, a key or a label is no variable.
    if (p && ((p.name === "Property" && prev) || (p.name === "FunctionCall" && prev?.name === ":") || (p.name === "FieldProp" && !prev) || (p.name === "FuncName" && prev) || p.name === "Label" || p.name === "Goto")) continue;
    if (OPAQUE.has(name)) why = `a space-lua block uses ${name}`;
    else if (name === "_G" || name === "_ENV") {
      // Up the chain of members whose object this is, to the assignment target it must be.
      let top: SyntaxNode = n;
      while (top.parent && (top.parent.name === "Property" || top.parent.name === "MemberExpression") && top.parent.firstChild!.from === top.from && top.parent.firstChild!.to === top.to) top = top.parent;
      const path = calleePath(top, code);
      const target = top.parent?.name === "VarList" && top.parent.parent?.name === "Assign";
      if (top === n && readOnlyUse(n, code)) continue;
      if (!target || path.length < 2 || path[0] !== name) why = `a space-lua block uses ${name} other than to assign a global by its name`;
      else if (path[1] === "<dynamic>") why = "a space-lua block assigns a global by a computed name";
    }
  } while (!why && cursor.next());
  return why;
}

/**
 * Whether a bare `_G` or `_ENV` is only looked at: compared with `nil` (`_G ~= nil`), or the one
 * argument of `table.keys`, which returns its keys. Neither assigns anything nor hands the table on.
 */
function readOnlyUse(n: SyntaxNode, code: string): boolean {
  const p = n.parent;
  if (!p) return false;
  if (p.name === "BinaryExpression" && p.getChild("CompareOp")) {
    const operands = [p.firstChild, p.lastChild];
    const other = operands[0]?.from === n.from ? operands[1] : operands[0];
    return other?.name === "nil" && /^[~=]=$/.test(code.slice(p.getChild("CompareOp")!.from, p.getChild("CompareOp")!.to).trim());
  }
  if (p.name === "FunctionCall") {
    const args: SyntaxNode[] = [];
    for (let c = p.firstChild!.nextSibling; c; c = c.nextSibling) if (!["(", ")", ","].includes(c.name)) args.push(c);
    return args.length === 1 && args[0].from === n.from && calleePath(p.firstChild!, code).join(".") === "table.keys";
  }
  return false;
}

/**
 * The roots that `space-lua` on a page of `Library/` may assign: every name assigned anywhere in a
 * block that is not a local there (`globalAssignments`), at top level or inside `do`, `if`, loops
 * and functions, and what it assigns through `_G` or `_ENV` by a static name. Read with the filter's
 * Lua grammar; an error when a block does not parse, or holds anything the reader cannot read for
 * certain (`opaqueUse`, `OPAQUE`): then the filter cannot know the names, and the space's variables,
 * and the names in code, are refused.
 */
export function libraryRoots(source: string): { roots: string[] } | { error: string } {
  const roots = new Set<string>();
  const text = source.replace(/\r\n?/g, "\n");
  let error: string | null = null;
  parseMarkdown(text).iterate({
    enter: (n) => {
      if (error || n.name !== "FencedCode") return;
      const info = n.node.getChild("CodeInfo");
      const lang = info ? text.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
      if (lang !== "space-lua") return;
      const open = text.indexOf("\n", n.from);
      const close = text.lastIndexOf("\n", n.to - 1);
      const code = open !== -1 && close > open ? text.slice(open + 1, close) : "";
      const tree = luaParser.parse(code);
      tree.iterate({ enter: (m) => { if (m.type.isError) error = "a space-lua block does not parse"; } });
      if (error) return false;
      for (const root of globalAssignments(tree.topNode, code)) roots.add(root);
      // Through _G or _ENV: a static name is a root; any other use cannot be read for certain.
      error = opaqueUse(tree.topNode, code);
      if (error) return false;
      tree.iterate({
        enter: (m) => {
          if (m.name !== "Assign") return;
          for (let v = m.node.getChild("VarList")?.firstChild; v; v = v.nextSibling) {
            const path = calleePath(v, code);
            if ((path[0] === "_G" || path[0] === "_ENV") && path.length >= 2) roots.add(path[1]);
          }
        },
      });
      return false;
    },
  });
  return error ? { error } : { roots: [...roots].filter((r) => r !== "<dynamic>" && r !== "_G" && r !== "_ENV").sort() };
}
