// node scripts/promote-release.ts <M.m.p> <owner/repo> [tag...]
//
// A release vM.m.p publishes the images of its release candidate instead of
// building them again: the highest candidate vM.m.p-rc.N among the tags on the
// release's commit (`git tag --points-at HEAD` unless tags are given) is looked
// up in the registry, and its digests get the release tags, by manifest and
// without a rebuild:
//   server  ghcr.io/<repo>             M.m.p, M.m, latest
//   tools   ghcr.io/<repo>-test-tools  M.m.p
// Without a candidate tag, or when either image of the candidate is missing, it
// exits with 1 before anything is tagged.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** Runs a command and returns its trimmed stdout; throws with its stderr on failure. */
export type Run = (cmd: string, args: string[]) => string;

const NUM = "(0|[1-9][0-9]*)";

/** The highest release candidate of `release` (M.m.p) among `tags`, as a tag name, or undefined. */
export function highestCandidate(release: string, tags: string[]): string | undefined {
  const re = new RegExp(`^v${release.replaceAll(".", "\\.")}-rc\\.${NUM}$`);
  const n = (t: string) => Number(t.slice(t.lastIndexOf(".") + 1));
  return tags.filter((t) => re.test(t)).sort((a, b) => n(a) - n(b)).at(-1);
}

export interface Promotion {
  candidate: string;
  digests: { server: string; tools: string };
}

/** Checks both candidate images, then tags them; nothing is tagged unless both exist. */
export function promote(release: string, repository: string, tags: string[], run: Run): Promotion {
  if (!new RegExp(`^${NUM}\\.${NUM}\\.${NUM}$`).test(release)) throw new Error(`${release} is not a version M.m.p`);
  const candidate = highestCandidate(release, tags);
  if (!candidate) {
    throw new Error(`No release candidate v${release}-rc.N points at this commit; tag and try a candidate first, then tag its commit v${release}.`);
  }
  const rc = candidate.slice(1);
  const server = `ghcr.io/${repository}`;
  const tools = `${server}-test-tools`;
  const digest = (image: string) => {
    let out: string;
    try {
      out = run("docker", ["buildx", "imagetools", "inspect", `${image}:${rc}`, "--format", "{{.Manifest.Digest}}"]);
    } catch (e) {
      throw new Error(`The image ${image}:${rc} of the candidate ${candidate} does not exist; nothing is published (${(e as Error).message}).`, { cause: e });
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(out)) throw new Error(`The image ${image}:${rc} has no digest (got "${out}"); nothing is published.`);
    return out;
  };
  const digests = { server: digest(server), tools: digest(tools) };
  const minor = release.slice(0, release.lastIndexOf("."));
  const point = (image: string, d: string, names: string[]) =>
    run("docker", ["buildx", "imagetools", "create", ...names.flatMap((n) => ["-t", `${image}:${n}`]), `${image}@${d}`]);
  point(server, digests.server, [release, minor, "latest"]);
  point(tools, digests.tools, [release]);
  return { candidate, digests };
}

const system: Run = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || `exit ${r.status}`).trim());
  return r.stdout.trim();
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [release, repository, ...given] = process.argv.slice(2);
  if (!release || !repository) {
    console.error("usage: node scripts/promote-release.ts <M.m.p> <owner/repo> [tag...]");
    process.exit(2);
  }
  try {
    const tags = given.length ? given : system("git", ["tag", "--points-at", "HEAD"]).split("\n").filter(Boolean);
    const { candidate, digests } = promote(release, repository, tags, system);
    console.log(`Release ${release} publishes the images of ${candidate}:`);
    console.log(`  server ${digests.server}`);
    console.log(`  tools  ${digests.tools}`);
  } catch (e) {
    console.error(`::error::${(e as Error).message}`);
    process.exit(1);
  }
}
