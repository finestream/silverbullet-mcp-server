// The index transform of SilverBullet 3 (docs/security.md, section 10): a `space-lua` block in
// `Library/` that stores `$` escaped as `&#36;` in what the index holds of a page, so that a query,
// a table or Linked Mentions that shows an indexed value shows text and runs no `${…}` in it. The
// page itself is not changed. The scan checks that the page holds the block verbatim; the server
// turns `&#36;` back into `$` in what it hands to agents from a render.

/** The page the operator installs the block on (from library/IndexEscape.md). */
export const ESCAPE_PAGE = "Library/Finestream/IndexEscape";

/**
 * The block, verbatim as in docs/security.md, section 10 and library/IndexEscape.md (the tests
 * assert both). Documented SilverBullet API only: `tag.define` with `transform`, a boot block so
 * that it is in place for a client's first index, the lowest priority so that it wraps the
 * transforms the space's own libraries define for the same tags.
 */
export const SHIPPED_ESCAPE = `-- Shipped with the MCP server. Keep verbatim; the server checks for it at start.
-- boot: true
-- priority: -1000
-- Stores \`$\` as \`&#36;\` in what the index holds of a page, so that a query,
-- a table or Linked Mentions that shows it shows text and runs nothing. The
-- page itself is not changed. Kept as they are: what objects are found by
-- (refs, root tags, page names, link ends), the objects of pages in Library/,
-- and the frontmatter of template pages. A transform defined before this
-- block runs first.
-- Whether the value of \`k\` names the object or its page, and stays as it is.
local function kept(o, k, home)
  if k == "ref" or k == "tag" or k == "tableref" then return true end
  if k == "name" then return o.tag == "page" end
  if k == "from" or k == "to" then return o.tag == "relation" end
  if k == "page" then return home ~= nil and o.page == home end
  return false
end
local function escaped(s)
  return (string.gsub(s, "%$", "&#36;"))
end
local function hasDollar(s)
  return type(s) == "string" and string.find(s, "$", 1, true) ~= nil
end
-- A value with \`$\` escaped, and whether it changed. Changed tables are new
-- tables: an array read from the index is not written in place.
local function clean(v)
  if type(v) == "string" then
    if hasDollar(v) then return escaped(v), true end
    return v, false
  end
  if type(v) ~= "table" then return v, false end
  local out, changed = {}, false
  local n = 0
  if v[1] ~= nil then n = #v end
  if n > 0 then
    for i = 1, n do
      local x, c = clean(v[i])
      out[i] = x
      changed = changed or c
    end
  else
    for k, x in pairs(v) do
      local y, c = clean(x)
      local key = k
      if hasDollar(k) then key, c = escaped(k), true end
      out[key] = y
      changed = changed or c
    end
  end
  if changed then return out, true end
  return v, false
end
local function template(o)
  if o.tag ~= "page" or type(o.tags) ~= "table" or o.tags[1] == nil then return false end
  for i = 1, #o.tags do
    local t = o.tags[i]
    if t == "meta/template" or (type(t) == "string" and string.startsWith(t, "meta/template/")) then
      return true
    end
  end
  return false
end
local function escape(o)
  local home = nil
  if o.tag == "page" then home = o.ref else home = string.match(o.ref, "^(.*)@%d+$") end
  if home and string.startsWith(home, "Library/") then return o end
  if template(o) then return o end
  if o.tag == "page" then home = nil end
  local out, changed = {}, false
  for k, v in pairs(o) do
    if kept(o, k, home) then
      out[k] = v
    else
      local y, c = clean(v)
      local key = k
      if hasDollar(k) then key, c = escaped(k), true end
      out[key] = y
      changed = changed or c
    end
  end
  if changed then return out end
  return o
end
-- What is left of an object whose values cannot be read: what it is found by.
local function bare(o)
  local out = { ref = o.ref, tag = o.tag, pos = o.pos, range = o.range }
  if o.tag == "page" then out.name = o.name end
  return out
end
local function stored(o)
  if type(o) ~= "table" or type(o.ref) ~= "string" then return o end
  local ok, out = pcall(escape, o)
  if ok then return out end
  return bare(o)
end
for _, name in ipairs({ "page", "data", "item", "task", "header", "paragraph", "table", "relation", "anchor", "identity", "tag" }) do
  local def = config.get({ "tags", name })
  local prior = def and def.transform
  tag.define {
    name = name,
    transform = function(o)
      local r = o
      if prior then r = prior(o) end
      if r == nil then r = o end
      if type(r) ~= "table" then return r end
      if r.ref ~= nil then return stored(r) end
      local list = {}
      for i = 1, #r do list[i] = stored(r[i]) end
      if #list == 0 then return r end
      return list
    end,
  }
end`;

/** How the block writes `$` in the index. */
export const ESCAPED_DOLLAR = "&#36;";

/**
 * A render's text as agents get it: `&#36;` turned back into `$`. The render's text is SilverBullet's
 * expansion of the page, in which values from the index appear escaped; an agent gets the text, which
 * never runs. A `&#36;` that a person wrote in the page itself comes back as `$` too: Markdown shows
 * both as `$`, and the page as written is what read-note returns, untouched.
 */
export function unescapeIndexed(text: string): string {
  return text.replaceAll(ESCAPED_DOLLAR, "$");
}
