// Bootstraps a SilverBullet instance in multi-space mode through its admin API:
// Runtime API on, users alice, bob and scan (the server's technical user),
// spaces alpha, beta and gamma with their grants, one API token per user, and
// the seed pages; and dora with the space delta, where the Proposals library
// is installed as the repository builds it (always rewritten). Idempotent: a second run keeps what exists, except the configuration page (CONFIG, or Library/Config on SilverBullet 3),
// which is always rewritten (the checks change it), and the index pages that
// have a seed (SilverBullet creates a stock index page with code in it).
//
// Writes test/.state/env with SB_URL and the tokens.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { majorOf } from "../../src/sb.ts";
import { client } from "./sb.ts";
import { configPage, escapePage } from "./transform.ts";
import { ESCAPE_PAGE } from "../../src/escape.ts";
import { buildLibrary, LIBRARY_PAGE } from "../../scripts/build-library.ts";
import { DEFAULT_ADMIN_PASSWORD, DEFAULT_URL, DEFAULT_USER_PASSWORD, SEED_DIR, STATE_DIR, SPACES, USERS, SCAN_USER } from "./env.ts";

export type BootstrapOptions = {
  url?: string;
  adminPassword?: string;
  userPassword?: string;
  log?: (line: string) => void;
  /** More KEY=value lines for test/.state/env (test/instance.ts: which instance this is). */
  extraEnv?: Record<string, string>;
};

const GRANTS: Record<string, Record<string, { role: "read" | "write"; runtimeApi?: boolean }>> = {
  alpha: { alice: { role: "write", runtimeApi: true }, bob: { role: "read" }, scan: { role: "write", runtimeApi: false } },
  beta: { bob: { role: "write", runtimeApi: true }, scan: { role: "write", runtimeApi: false } },
  // Clean, for the render tests (docs/security.md, section 12): alice renders, bob is a read member.
  gamma: { alice: { role: "write", runtimeApi: true }, bob: { role: "read" }, scan: { role: "write", runtimeApi: false } },
  // Where the Proposals library is tested (test/library/): dora is the person who reviews. Not one of the server's spaces.
  delta: { dora: { role: "write", runtimeApi: true } },
};

/** The space a user can certainly read, to validate a stored token. */
const PROBE_SPACE: Record<string, string> = { admin: "alpha", alice: "alpha", bob: "beta", dora: "delta", scan: "alpha" };

export async function bootstrap(opts: BootstrapOptions = {}) {
  const url = opts.url ?? process.env.SB_URL ?? DEFAULT_URL;
  const adminPassword = opts.adminPassword ?? process.env.SB_ADMIN_PASSWORD ?? DEFAULT_ADMIN_PASSWORD;
  const userPassword = opts.userPassword ?? process.env.SB_USER_PASSWORD ?? DEFAULT_USER_PASSWORD;
  const log = opts.log ?? ((line: string) => console.log(`bootstrap: ${line}`));
  const sb = client(url);
  const stateDir = fileURLToPath(STATE_DIR);
  mkdirSync(stateDir, { recursive: true });

  const cookie = await sb.admin.login("admin", adminPassword);
  const admin = { cookie };
  const expect = (what: string, r: { status: number; text: string }, ok: number[] = [200]) => {
    if (!ok.includes(r.status)) throw new Error(`${what} failed with ${r.status}: ${r.text}`);
    log(`${what} (${r.status})`);
  };

  expect("runtime API on", await sb.admin.api(admin, "PUT", "/admin/server-config", { runtimeApi: true }));

  const users = JSON.stringify((await sb.admin.api(admin, "GET", "/admin/users")).json);
  for (const user of [...USERS, SCAN_USER]) {
    if (users.includes(`"${user}"`)) log(`user ${user} exists`);
    else expect(`user ${user}`, await sb.admin.api(admin, "POST", "/admin/users", { username: user, password: userPassword }));
  }

  const spaces = JSON.stringify((await sb.admin.api(admin, "GET", "/admin/spaces")).json);
  for (const space of Object.values(SPACES)) {
    if (spaces.includes(`"name":"${space}"`)) log(`space ${space} exists`);
    else {
      expect(
        `space ${space}`,
        await sb.admin.api(admin, "POST", "/admin/spaces", {
          name: space,
          folder: `spaces/${space}`,
          binding: { prefix: `/${space}` },
          members: GRANTS[space],
        }),
      );
    }
  }

  // Spaces created by an earlier bootstrap may lack the scan user: add it.
  const spaceList = (await sb.admin.api(admin, "GET", "/admin/spaces")).json as Record<string, { name: string; members?: Record<string, unknown> }> | null;
  for (const [id, space] of Object.entries(spaceList ?? {})) {
    if (GRANTS[space.name]?.[SCAN_USER] && space.members && !(SCAN_USER in space.members)) {
      expect(`member scan on ${space.name}`, await sb.admin.api(admin, "PATCH", `/admin/spaces/${id}`, { members: { ...space.members, [SCAN_USER]: GRANTS[space.name][SCAN_USER] } }));
    }
  }

  // gamma keeps a revision history, which the server's check on change compares with (src/changes.ts); the others do not.
  for (const [id, space] of Object.entries(spaceList ?? {})) {
    const mode = (space as { revisions?: string }).revisions;
    if (space.name === SPACES.gamma && mode !== undefined && mode !== "managed") {
      expect(`revision history of ${space.name}`, await sb.admin.api(admin, "PATCH", `/admin/spaces/${id}`, { revisions: "managed" }));
    }
  }

  const tokens: Record<string, string> = {};
  for (const user of ["admin", ...USERS, SCAN_USER]) {
    const file = join(stateDir, `${user}.token`);
    const stored = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
    if (stored && (await sb.config(stored, PROBE_SPACE[user])).status === 200) {
      tokens[user] = stored;
      log(`token for ${user} still valid`);
      continue;
    }
    await sb.admin.api(admin, "DELETE", `/admin/users/${user}/tokens/test`);
    const r = await sb.admin.api(admin, "POST", `/admin/users/${user}/tokens`, { name: "test" });
    expect(`token for ${user}`, r);
    const token = (r.json as { token?: string })?.token;
    if (!token) throw new Error(`no token in the response for ${user}: ${r.text}`);
    writeFileSync(file, token + "\n");
    tokens[user] = token;
  }

  // Seed pages: create-only, so edits made by checks survive a re-run. CONFIG is always rewritten.
  const seedRoot = fileURLToPath(SEED_DIR);
  for (const space of readdirSync(seedRoot)) {
    const spaceDir = join(seedRoot, space);
    if (!statSync(spaceDir).isDirectory()) continue;
    for (const file of walk(spaceDir)) {
      const path = relative(spaceDir, file).split("\\").join("/");
      const r = await sb.write(tokens.admin, space, path, readFileSync(file), { "If-None-Match": "*" });
      if (r.status === 412) continue;
      expect(`seeded ${space}/${path}`, r, [200, 201, 204]);
    }
  }
  const release = await sb.release(tokens.admin, SPACES.alpha);
  const v3 = (majorOf(release) ?? 2) >= 3;
  for (const space of Object.values(SPACES)) {
    // On SilverBullet 3 a root CONFIG would be an ordinary page that holds code, a finding of the server's scan.
    if (v3) await sb.remove(tokens.admin, space, "CONFIG.md");
    expect(`configuration of ${space}`, await sb.write(tokens.admin, space, v3 ? "Library/Config.md" : "CONFIG.md", configPage("shipped")), [200, 201, 204]);
    // The index-time transform of SilverBullet 3 (docs/security.md, section 10), as the operator installs it.
    if (v3) expect(`index escape in ${space}`, await sb.write(tokens.admin, space, `${ESCAPE_PAGE}.md`, escapePage()), [200, 201, 204]);
    // SilverBullet's stock index page calls config.get and widgets.*; a space with a seeded index is kept clean for the server's scan.
    const index = join(seedRoot, space, "index.md");
    if (existsSync(index)) expect(`index of ${space}`, await sb.write(tokens.admin, space, "index.md", readFileSync(index)), [200, 201, 204]);
  }

  expect("Proposals library in delta", await sb.write(tokens.admin, SPACES.delta, `${LIBRARY_PAGE}.md`, buildLibrary()), [200, 201, 204]);

  const envText = [
    `SB_URL=${url}`,
    `SB_RELEASE=${release}`,
    `SB_TOKEN_ADMIN=${tokens.admin}`,
    `SB_TOKEN_ALICE=${tokens.alice}`,
    `SB_TOKEN_BOB=${tokens.bob}`,
    `SB_TOKEN_DORA=${tokens.dora}`,
    `SB_TOKEN_SCAN=${tokens.scan}`,
    `SB_USER_PASSWORD=${userPassword}`,
    ...Object.entries(opts.extraEnv ?? {}).map(([k, v]) => `${k}=${v}`),
    "",
  ].join("\n");
  writeFileSync(join(stateDir, "env"), envText);
  log("done; tokens in test/.state/env");
  return { url, tokens };
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}
