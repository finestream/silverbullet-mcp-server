// The init of the test environment (test-env/compose.yaml), run in the image `tools`:
//
//   node test-env/init.ts secrets     generates the passwords and the bearer into /state, once
//   node test-env/init.ts bootstrap   users, the space `personal`, tokens, the seed, the libraries,
//                                     and the MCP server's configuration in /config; idempotent
//   node test-env/init.ts password    prints the SilverBullet password of test-person (for the hand-over)
//
// Everything here is synthetic: the seed (test-env/seed/), test accounts and secrets that are
// generated inside the environment and wiped with it (`docker compose down -v`).

import { createHash, randomBytes } from "node:crypto";
import { chownSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { client } from "../test/lib/sb.ts";
import { SHIPPED_TRANSFORM, escapePage } from "../test/lib/transform.ts";
import { ESCAPE_PAGE } from "../src/escape.ts";
import { buildLibrary, LIBRARY_PAGE } from "../scripts/build-library.ts";

export const SPACE = "personal";
export const STATE = process.env.STATE_DIR ?? "/state";
export const CONFIG = process.env.CONFIG_DIR ?? "/config";
export const SEED = fileURLToPath(new URL("./seed/personal/", import.meta.url));
export const LIBRARIES = ["ITAM", "Kanboard", "Utilities", "ImageGallery"];
/** The text of Library/Config that the acceptance test must never find (MCP_DENIED_TEXT). */
export const DENIED_TEXT = "LAB-DENIED-4711";
/** The uid of the server's container (`user: 1000:1000`), which reads /config. */
const SERVER_UID = 1000;

/** Users of the space, as on Personal: two agents, the scan's technical user, and a person to sign in as. */
export const MEMBERS: Record<string, { role: "read" | "write"; runtimeApi?: boolean }> = {
  Cloude: { role: "write", runtimeApi: true },
  "claude-code": { role: "write", runtimeApi: true },
  "silverbullet-mcp": { role: "write", runtimeApi: false },
  "test-person": { role: "write", runtimeApi: true },
};

/** The access list, built like Personal's (silverbullet-mcp page): deny by default, one line per area. */
export const ACCESS_LIST = `# Test environment: built like Personal's access list, over the synthetic seed.
@agents      personal /                                     -
@agents      personal Agent/                                rwx
@agents      personal Agent/ZZ internal/                    r
claude-code  personal Agent/ZZ internal/Claude code         rwx
claude-code  personal Agent/ZZ internal/Claude code/        rwdx
Cloude       personal Agent/ZZ internal/Claude desktop      rwx
Cloude       personal Agent/ZZ internal/Claude desktop/     rwdx
@agents      personal Agent/ZZ internal/shared              rwx
@agents      personal CONFIG                                -
@agents      personal Context/                              rx
@agents      personal Context/06 Finance/                   -
@agents      personal Decision/                             r
@agents      personal Inbox/                                r
@agents      personal index                                 rx
@agents      personal Library/                              r
@agents      personal Library/Config                        -
@agents      personal Personal/                             -
@agents      personal README                                r
@agents      personal Reference/                            r
@agents      personal Space/                                rx
`;

/** Library/Config of the space: a denied text and the shipped transform. */
export function configPage(): string {
  return `Configuration of the test environment's space. Agents may not read it (access list).

\`\`\`space-lua
config.set("labTest.denied", "${DENIED_TEXT}")
config.set("proposals", { proposalPrefix = "Agent/Proposals/" })
config.set("itam.dr.workflow", "default")
${SHIPPED_TRANSFORM}
\`\`\`
`;
}

const secret = () => randomBytes(24).toString("base64url");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const log = (line: string) => console.log(`init: ${line}`);

function readState(name: string): string {
  return readFileSync(join(STATE, name), "utf8").trim();
}

export function secrets() {
  mkdirSync(STATE, { recursive: true });
  for (const name of ["admin.password", "user.password", "test-person.password", "bearer-claude-code"]) {
    const file = join(STATE, name);
    if (existsSync(file)) { log(`${name} kept`); continue; }
    writeFileSync(file, secret() + "\n", { mode: 0o600 });
    log(`${name} generated`);
  }
  // setup (SilverBullet's image) reads the admin password, the acceptance test the bearer; both as root.
}

/** Every file below dir, with its path relative to dir. */
export function* walk(dir: string, base = dir): Generator<{ path: string; file: string }> {
  for (const entry of readdirSync(dir).sort()) {
    const file = join(dir, entry);
    if (statSync(file).isDirectory()) yield* walk(file, base);
    else yield { path: relative(base, file).split("\\").join("/"), file };
  }
}

/** The pages of a library release: the library page under its `name`, and the files its frontmatter lists beside it. */
export function libraryFiles(dir: string, name: string): Array<{ path: string; body: Buffer }> {
  const page = readFileSync(join(dir, `${name}.md`));
  const front = page.toString("utf8").match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const target = front.match(/^name:\s*"?([^"\n]+)"?\s*$/m)?.[1];
  if (!target || !target.startsWith("Library/")) throw new Error(`${name}.md names no page under Library/`);
  const folder = target.slice(0, target.lastIndexOf("/") + 1);
  const out = [{ path: `${target}.md`, body: page }];
  const list = front.match(/^files:\n((?:- .*\n?)*)/m)?.[1] ?? "";
  for (const line of list.split("\n")) {
    const f = line.replace(/^- /, "").trim();
    if (f) out.push({ path: `${folder}${f}`, body: readFileSync(join(dir, f)) });
  }
  return out;
}

export async function bootstrap() {
  const url = process.env.SB_URL ?? "http://silverbullet:3000";
  const sb = client(url);
  const userPassword = readState("user.password");
  const admin = { cookie: await sb.admin.login("admin", readState("admin.password")) };
  const expect = (what: string, r: { status: number; text: string }, ok: number[] = [200]) => {
    if (!ok.includes(r.status)) throw new Error(`${what} failed with ${r.status}: ${r.text}`);
    log(`${what} (${r.status})`);
  };

  expect("runtime API on", await sb.admin.api(admin, "PUT", "/admin/server-config", { runtimeApi: true }));

  const users = JSON.stringify((await sb.admin.api(admin, "GET", "/admin/users")).json);
  for (const user of Object.keys(MEMBERS)) {
    if (users.includes(`"${user}"`)) { log(`user ${user} exists`); continue; }
    const password = user === "test-person" ? readState("test-person.password") : userPassword;
    expect(`user ${user}`, await sb.admin.api(admin, "POST", "/admin/users", { username: user, password }));
  }

  type Spaces = Record<string, { name: string; revisions?: string }> | null;
  const findSpace = async () => Object.entries(((await sb.admin.api(admin, "GET", "/admin/spaces")).json as Spaces) ?? {}).find(([, s]) => s.name === SPACE);
  let space = await findSpace();
  if (space) log(`space ${SPACE} exists`);
  else {
    expect(`space ${SPACE}`, await sb.admin.api(admin, "POST", "/admin/spaces", { name: SPACE, folder: `spaces/${SPACE}`, binding: { prefix: `/${SPACE}` }, members: MEMBERS }));
    space = await findSpace();
  }
  // Personal keeps a revision history, which the server's check on change compares with. Changed only when it
  // differs: `compose run acceptance` starts this init again, and a change of the space must not land under the test.
  if (!space) throw new Error(`space ${SPACE} not found after creating it`);
  if (space[1].revisions === "managed") log(`revision history of ${SPACE} on`);
  else expect(`revision history of ${SPACE}`, await sb.admin.api(admin, "PATCH", `/admin/spaces/${space[0]}`, { revisions: "managed" }));

  // One token per user, kept in /state while SilverBullet accepts it: `compose run` starts this init again,
  // and a new token would cut off the server in the middle of a test.
  const tokens: Record<string, string> = {};
  for (const user of ["admin", "Cloude", "claude-code", "silverbullet-mcp", "test-person"]) {
    const file = join(STATE, `token-${user}`);
    const stored = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    if (stored && (await sb.config(stored, SPACE)).status === 200) {
      tokens[user] = stored;
      log(`token for ${user} still valid`);
      continue;
    }
    await sb.admin.api(admin, "DELETE", `/admin/users/${user}/tokens/test-env`);
    const r = await sb.admin.api(admin, "POST", `/admin/users/${user}/tokens`, { name: "test-env" });
    const token = (r.json as { token?: string } | null)?.token;
    if (r.status !== 200 || !token) throw new Error(`token for ${user} failed with ${r.status}: ${r.text}`);
    writeFileSync(file, token + "\n", { mode: 0o600 });
    tokens[user] = token;
    log(`token for ${user}`);
  }

  // The seed: create-only, so what a tester changed survives another `up`. SilverBullet creates a stock index
  // page first, whose calls the server's scan would report: index is replaced once, on the first seed (marked in
  // /state), and create-only after that like every other page.
  const seeded = join(STATE, "index-seeded");
  for (const { path, file } of walk(SEED)) {
    const replace = path === "index.md" && !existsSync(seeded);
    const r = await sb.write(tokens.admin, SPACE, path, readFileSync(file), replace ? {} : { "If-None-Match": "*" });
    if (r.status === 412) continue;
    expect(`seeded ${path}`, r, [200, 201, 204]);
    if (replace) writeFileSync(seeded, new Date().toISOString() + "\n");
  }
  // Configuration, index escape and libraries: what this working copy says, but written only when they differ.
  // `compose run acceptance` starts this init again; an unchanged rewrite would start a full scan under the test.
  // Compared as bytes, so a binary file a library ships counts as unchanged too.
  const ensure = async (path: string, body: string | Buffer) => {
    const r = await sb.fs(tokens.admin, SPACE, path);
    const current = Buffer.from(await r.arrayBuffer());
    if (r.status === 200 && current.equals(Buffer.from(body))) { log(`${path} unchanged`); return; }
    expect(path.replace(/\.md$/, ""), await sb.write(tokens.admin, SPACE, path, body), [200, 201, 204]);
  };
  if ((await sb.read(tokens.admin, SPACE, "CONFIG.md")).status === 200) await sb.remove(tokens.admin, SPACE, "CONFIG.md");
  await ensure("Library/Config.md", configPage());
  await ensure(`${ESCAPE_PAGE}.md`, escapePage());
  await ensure(`${LIBRARY_PAGE}.md`, buildLibrary());
  const libraries = process.env.LIBRARIES_DIR ?? "/opt/libraries/releases";
  for (const name of LIBRARIES) {
    for (const { path, body } of libraryFiles(libraries, name)) await ensure(path, body);
  }

  // The MCP server's configuration (README, "Configuration"), readable by its user only.
  mkdirSync(CONFIG, { recursive: true });
  const credentials = [
    "# Test environment: generated by test-env/init.ts on every start; wiped with the environment.",
    `Cloude            ${tokens.Cloude}  ${SPACE}  agents  -`,
    `claude-code       ${tokens["claude-code"]}  ${SPACE}  agents  ${sha256(readState("bearer-claude-code"))}`,
    `silverbullet-mcp  ${tokens["silverbullet-mcp"]}  -  -  -`,
    "",
  ].join("\n");
  const allowlist = readFileSync(fileURLToPath(new URL("../config/allowlist", import.meta.url)), "utf8") + "\n# Test environment: the Proposals library's list\nproposals.list\n";
  const files: Record<string, string> = {
    credentials,
    "access-list": ACCESS_LIST,
    allowlist,
    "allowed-files": "# Test environment: no files that are not pages.\n",
  };
  // Written only when they differ (a change makes the server reload and scan), and by rename, so the server's
  // poll never reads a half-written file.
  for (const [name, body] of Object.entries(files)) {
    const file = join(CONFIG, name);
    if (existsSync(file) && readFileSync(file, "utf8") === body) { log(`${name} unchanged`); continue; }
    const tmp = join(CONFIG, `.${name}.tmp`);
    writeFileSync(tmp, body, { mode: 0o400 });
    if (process.getuid?.() === 0) chownSync(tmp, SERVER_UID, SERVER_UID);
    renameSync(tmp, file);
    log(`${name} written`);
  }
  log("done");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv[2];
  const run = command === "secrets" ? async () => secrets()
    : command === "bootstrap" ? bootstrap
    : command === "password" ? async () => console.log(readState("test-person.password"))
    : undefined;
  if (!run) { console.error("usage: node test-env/init.ts secrets|bootstrap|password"); process.exit(2); }
  run().catch((e) => { console.error(`init: ${(e as Error).message}`); process.exit(1); });
}
