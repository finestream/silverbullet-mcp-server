import { test } from "node:test";
import assert from "node:assert/strict";
import { highestCandidate, promote, type Run } from "./promote-release.ts";

const D = (c: string) => `sha256:${c.repeat(64)}`;
const REPO = "finestream/silverbullet-mcp-server";

/** A registry that holds the given `image:tag` references, each with its digest; records the commands. */
function fake(existing: Record<string, string>) {
  const calls: string[][] = [];
  const run: Run = (_cmd, args) => {
    calls.push(args);
    if (args[2] === "inspect") {
      const d = existing[args[3]];
      if (!d) throw new Error("not found");
      return d;
    }
    return "";
  };
  return { run, calls, created: () => calls.filter((a) => a[2] === "create") };
}

test("highestCandidate: the highest rc of the same version, numerically", () => {
  assert.equal(highestCandidate("0.10.1", ["v0.10.1", "v0.10.1-rc.2", "v0.10.1-rc.10", "v0.10.1-rc.9", "v0.10.2-rc.1", "v0.10.11-rc.1"]), "v0.10.1-rc.10");
  assert.equal(highestCandidate("0.10.1", ["v0.10.1", "v0.10.2-rc.1", "v0.10.1-rc.1-x"]), undefined);
});

test("candidate found: both images get the release tags at the candidate's digests, without a build", () => {
  const f = fake({
    [`ghcr.io/${REPO}:0.10.1-rc.1`]: D("a"),
    [`ghcr.io/${REPO}:0.10.1-rc.2`]: D("b"),
    [`ghcr.io/${REPO}-test-tools:0.10.1-rc.2`]: D("c"),
  });
  const r = promote("0.10.1", REPO, ["v0.10.1", "v0.10.1-rc.1", "v0.10.1-rc.2"], f.run);
  assert.equal(r.candidate, "v0.10.1-rc.2");
  assert.deepEqual(r.digests, { server: D("b"), tools: D("c") });
  assert.deepEqual(f.created(), [
    ["buildx", "imagetools", "create", "-t", `ghcr.io/${REPO}:0.10.1`, "-t", `ghcr.io/${REPO}:0.10`, "-t", `ghcr.io/${REPO}:latest`, `ghcr.io/${REPO}@${D("b")}`],
    ["buildx", "imagetools", "create", "-t", `ghcr.io/${REPO}-test-tools:0.10.1`, `ghcr.io/${REPO}-test-tools@${D("c")}`],
  ]);
  assert.ok(f.calls.every((a) => a[0] === "buildx" && a[1] === "imagetools"), "no build");
});

test("no candidate on the commit: fails and tags nothing", () => {
  const f = fake({ [`ghcr.io/${REPO}:0.10.1-rc.1`]: D("a"), [`ghcr.io/${REPO}-test-tools:0.10.1-rc.1`]: D("c") });
  assert.throws(() => promote("0.10.1", REPO, ["v0.10.1", "v0.10.0-rc.1"], f.run), /No release candidate v0\.10\.1-rc\.N/);
  assert.equal(f.calls.length, 0);
});

test("a candidate image is missing: fails and tags nothing", () => {
  const onlyServer = fake({ [`ghcr.io/${REPO}:0.10.1-rc.1`]: D("a") });
  assert.throws(() => promote("0.10.1", REPO, ["v0.10.1-rc.1"], onlyServer.run), /test-tools:0\.10\.1-rc\.1.*does not exist/);
  assert.equal(onlyServer.created().length, 0);
  const none = fake({});
  assert.throws(() => promote("0.10.1", REPO, ["v0.10.1-rc.1"], none.run), /does not exist/);
  assert.equal(none.created().length, 0);
});
