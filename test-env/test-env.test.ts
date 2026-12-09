// Checks of the test environment (test-env/): the compose file is valid with sample values, and the seed holds
// only synthetic pages. Part of `npm run test:unit`; the compose check is skipped where Docker Compose is missing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ACCESS_LIST, MEMBERS, SEED, configPage, DENIED_TEXT, walk } from "./init.ts";

const COMPOSE = fileURLToPath(new URL("./compose.yaml", import.meta.url));
const compose = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("docker", ["compose", "-f", COMPOSE, ...args], { encoding: "utf8", env: { ...isolated(), ...env } });
/** The caller's environment without the settings of the compose file, so an exported TEST_HOST cannot change the result. */
const isolated = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !["MCP_VERSION", "TEST_HOST", "PROXY_NETWORK", "SB_IMAGE", "LIBRARIES_REF", "MCP_EXPECT_RENDER"].includes(k)));
const hasCompose = (() => { try { return compose(["version"]).status === 0; } catch { return false; } })();
/** `down` asks the daemon for the project's containers; `config` needs none. */
const hasDaemon = hasCompose && spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8", env: isolated(), timeout: 10_000 }).status === 0;

test("compose file: valid with sample values; stop and wipe work without the release", { skip: hasCompose ? false : "docker compose is not available" }, () => {
  const ok = compose(["--profile", "acceptance", "config", "--format", "json"], { MCP_VERSION: "0.0.0-sample" });
  assert.equal(ok.status, 0, ok.stderr);
  const cfg = JSON.parse(ok.stdout) as { name: string; services: Record<string, any>; networks: Record<string, any> };
  assert.equal(cfg.name, "silverbullet-mcp-test", "a fixed project name, so any run can stop it");
  assert.equal(cfg.services["silverbullet-mcp"].image, "ghcr.io/finestream/silverbullet-mcp-server:0.0.0-sample");
  // The tools are pulled at the same version (a release publishes them), or built from a working copy with --build.
  for (const name of ["secrets", "init", "acceptance"]) {
    const svc = cfg.services[name];
    assert.equal(svc.image, "ghcr.io/finestream/silverbullet-mcp-server-test-tools:0.0.0-sample", `${name}: the published tools image of the release`);
    assert.equal(svc.build?.dockerfile, "test-env/Dockerfile", `${name}: --build still builds it`);
    assert.match(svc.build?.args?.LIBRARIES_REF ?? "", /^[0-9a-f]{40}$/, `${name}: LIBRARIES_REF is one commit (ci.yml reads it from here)`);
  }
  for (const [name, svc] of Object.entries(cfg.services)) {
    for (const v of svc.volumes ?? []) assert.equal(v.type, "volume", `${name}: no bind mounts (the daemon may be on another machine)`);
    assert.equal(svc.ports, undefined, `${name}: no published ports`);
  }
  const labels = cfg.services.silverbullet.labels as Record<string, string>;
  assert.equal(labels["traefik.http.routers.silverbullet-mcp-test.rule"], "Host(`notes.lab.example`)");
  assert.equal(labels["traefik.http.routers.silverbullet-mcp-test.middlewares"], "forward-auth@docker", "behind the lab's sign-in");
  assert.equal(cfg.services["silverbullet-mcp"].labels, undefined, "the MCP server gets no route");
  assert.deepEqual(Object.keys(cfg.services["silverbullet-mcp"].networks), ["default"], "the MCP server stays on the project's network");
  assert.equal(cfg.networks.proxy.name, "back");

  // `down -v` in a new shell, without MCP_VERSION, must still find the project (where a daemon answers); `up` without it names the variable.
  if (hasDaemon) {
    const down = compose(["down", "-v", "--dry-run"]);
    assert.equal(down.status, 0, down.stderr);
  }
  const unset = JSON.parse(compose(["config", "--format", "json"]).stdout) as { services: Record<string, any> };
  assert.match(unset.services["silverbullet-mcp"].image, /:set-MCP_VERSION-/);
  assert.match(unset.services.secrets.image, /-test-tools:set-MCP_VERSION-/);
});

test("seed: synthetic pages only", () => {
  const pages = [...walk(SEED)];
  assert.ok(pages.length > 0);
  for (const { path, file } of pages) {
    assert.match(path, /\.md$/, `${path}: pages only`);
    const text = readFileSync(file, "utf8");
    assert.match(text, /^---\nsynthetic: true\n/, `${path}: starts with the frontmatter synthetic: true`);
    assert.doesNotMatch(text, /uiz\.ch|torrisi|kanban\.|@[a-z0-9-]+\.[a-z]{2,}/i, `${path}: no real host, name or address`);
    assert.doesNotMatch(text, /```(space-lua|space-style)/, `${path}: no code outside Library/`);
  }
  for (const page of ["index.md", "README.md", "Agent/Welcome.md", "Agent/Proposals.md", "Context/06 Finance/Budget.md", "Personal/Diary.md"]) {
    assert.ok(pages.some((p) => p.path === page), `the seed has ${page}`);
  }
});

test("access list and configuration: built like Personal's, the denied text only in Library/Config", () => {
  assert.match(ACCESS_LIST, /^@agents\s+personal\s+\/\s+-$/m, "deny by default");
  assert.match(ACCESS_LIST, /^@agents\s+personal\s+Library\/Config\s+-$/m);
  assert.match(ACCESS_LIST, /^claude-code\s+personal\s+Agent\/ZZ internal\/Claude code\/\s+rwdx$/m, "the acceptance test's write area");
  assert.ok(configPage().includes(DENIED_TEXT));
  for (const { file } of walk(SEED)) assert.ok(!readFileSync(file, "utf8").includes(DENIED_TEXT));
  assert.deepEqual(Object.keys(MEMBERS).sort(), ["Cloude", "claude-code", "silverbullet-mcp", "test-person"]);
});
