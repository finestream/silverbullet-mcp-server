// Entry point. `node src/main.ts` runs the server; `--scan` runs one scan and
// exits (installation, docs/security.md section 7); `--hash` prints the
// SHA-256 of a client bearer read from stdin, for the credentials file.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { loadConfig, validateFileTypes, WatchedFile, DEFAULT_CHECK_TIMEOUT, DEFAULT_FILE_TYPES, DEFAULT_SCAN_INTERVAL, DEFAULT_SCAN_INTERVAL_NO_HISTORY, MAX_SHIPPED_CHECK_INTERVAL, type Config } from "./config.ts";
import { parseCredentials, sha256hex, type Credentials } from "./credentials.ts";
import { compileAccessList, parseAccessList, rendersWithDenials, type AccessList, type Subject } from "./access.ts";
import { compileAllowlist, parseAllowlist, validateAllowlist, SHIPPED_ALLOWLIST, type Allowlist } from "./filter/allowlist.ts";
import { parseAllowedFiles, Scanner, type AllowedFile } from "./scan.ts";
import { SilverBullet } from "./sb.ts";
import { State } from "./state.ts";
import { log } from "./log.ts";
import { accessOr, bearerOrOAuth, createHttpServer, staticBearerAuth } from "./server.ts";
import { OAuthVerifier } from "./oauth.ts";
import { CfAccessVerifier } from "./cf-access.ts";
import { Renderer } from "./render.ts";
import { Changes } from "./changes.ts";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

export type App = ReturnType<typeof buildApp>;

/** Loads the configuration files and wires the parts; used by the server and by the CLI modes. */
export function buildApp(config: Config) {
  log.setLevel(config.logLevel);
  const state = new State(config.reportPage, config.scanUser);
  const sb = new SilverBullet(config.sbUrl);

  const credentials = new WatchedFile<Credentials>(config.credentialsFile, (t) => {
    const r = parseCredentials(t);
    return { value: r.credentials, problems: r.problems };
  });
  const accessList = new WatchedFile<AccessList>(config.accessListFile, (t) => {
    const r = parseAccessList(t);
    return { value: compileAccessList(r.entries), problems: r.problems };
  });
  const allowlist = new WatchedFile<Allowlist>(config.allowlistFile, (t) => {
    const entries = parseAllowlist(t);
    return { value: compileAllowlist(entries), problems: validateAllowlist(entries) };
  });
  const allowedFiles = new WatchedFile<AllowedFile[]>(config.allowedFilesFile, parseAllowedFiles, false);
  const files = [credentials, accessList, allowlist, allowedFiles];

  const refresh = () => {
    state.credentials = { ok: credentials.present && credentials.problems.length === 0, problems: credentials.problems };
    state.accessList = { ok: accessList.present && accessList.problems.length === 0, problems: accessList.problems };
    state.allowlist = { ok: allowlist.present && allowlist.problems.length === 0, problems: allowlist.problems };
    state.fileTypes = { ok: validateFileTypes(config.fileTypes).length === 0, problems: validateFileTypes(config.fileTypes) };
    state.relaxed = relaxedSettings(config, allowlist.value, accessList.value, subjectsOf(credentials.value));
    for (const f of files) if (f.problems.length) log.warn("config.problems", { file: f.path, problems: f.problems });
  };
  for (const f of files) f.load().onChange(() => {
    log.info("config.reloaded", { file: f.path });
    refresh();
  });
  refresh();

  const scanner = new Scanner({
    sb,
    state,
    config,
    log,
    scanToken: () => credentials.value?.users.get(config.scanUser)?.token ?? null,
    seedSpaces: () => [...new Set([...(credentials.value?.users.values() ?? [])].map((u) => u.defaultSpace).filter((s): s is string => !!s))],
    allowlist: () => (state.allowlist.ok ? allowlist.value : null),
    allowedFiles: () => allowedFiles.value ?? [],
    accessList: () => (state.accessList.ok ? accessList.value : null),
    subjects: () => subjectsOf(credentials.value),
    version,
  });

  const renderer = new Renderer({ sb, state, config, log });
  const changes = new Changes({ scanner, state, config, log });

  return { config, state, sb, credentials, accessList, allowlist, allowedFiles, scanner, renderer, changes, refresh, files, version };
}

/** The users of the credentials file as the access list sees them. */
const subjectsOf = (credentials: Credentials | null): Subject[] => [...(credentials?.users.values() ?? [])].map((u) => ({ user: u.user, groups: u.groups }));

/** Settings weaker than the shipped defaults (docs/security.md, section 11), reported once. */
function relaxedSettings(config: Config, allow: Allowlist | null, acl: AccessList | null, subjects: readonly Subject[]): string[] {
  const out: string[] = [];
  if (allow) {
    const extra = allow.entries.filter((e) => !SHIPPED_ALLOWLIST.includes(e));
    const reviewed = extra.filter((e) => allow.excepts(e.split(".")));
    const other = extra.filter((e) => !reviewed.includes(e));
    if (other.length) out.push(`allowlist entries beyond the shipped list: ${other.join(", ")}`);
    if (reviewed.length) out.push(`allowlist entries naming reviewed members of never-allowed namespaces: ${reviewed.join(", ")}`);
  }
  const extraTypes = config.fileTypes.filter((t) => !DEFAULT_FILE_TYPES.includes(t));
  if (extraTypes.length) out.push(`file types beyond .md: ${extraTypes.join(", ")}`);
  if (config.scanInterval === 0) out.push("no scheduled full scan (MCP_SCAN_INTERVAL=0): a change that the check on change does not see is found at start, after a configuration change and on SIGHUP only");
  else if (config.scanInterval > DEFAULT_SCAN_INTERVAL) out.push(`full scan every ${Math.round(config.scanInterval / 60000)} min (MCP_SCAN_INTERVAL), above the shipped ${DEFAULT_SCAN_INTERVAL / 60000} min`);
  if (config.scanIntervalNoHistory === 0 || config.scanIntervalNoHistory > DEFAULT_SCAN_INTERVAL_NO_HISTORY) out.push(`full scan of a space without revision history ${config.scanIntervalNoHistory === 0 ? "at the general interval only" : `every ${Math.round(config.scanIntervalNoHistory / 60000)} min`} (MCP_SCAN_INTERVAL_NO_HISTORY), above the shipped ${DEFAULT_SCAN_INTERVAL_NO_HISTORY / 60000} min`);
  if (config.checkInterval === 0) out.push("no scheduled check on change (MCP_CHECK_INTERVAL=0): pages changed outside the server are checked before a render and by the full scan only");
  else if (config.checkInterval > MAX_SHIPPED_CHECK_INTERVAL) out.push(`check on change every ${Math.round(config.checkInterval / 1000)} s (MCP_CHECK_INTERVAL), above ${MAX_SHIPPED_CHECK_INTERVAL / 1000} s`);
  if (config.declaredPlugs.size) out.push(`plugs declared by the operator (MCP_DECLARED_PLUGS), whose code widgets and syntax the filter takes as declared: ${[...config.declaredPlugs].map(([p, l]) => (l.length ? `${p} (code widgets: ${l.join(" ")})` : p)).join(", ")}`);
  if (config.harmlessWidgets.length) out.push(`fence languages declared harmless by the operator (MCP_HARMLESS_WIDGETS), whose code widgets the write filter lets pass: ${config.harmlessWidgets.join(" ")}`);
  if (config.scanMode === "quarantine") out.push("scan in quarantine mode: the scan edits pages that hold code");
  if (config.checkTimeout > DEFAULT_CHECK_TIMEOUT) out.push(`check time limit of ${config.checkTimeout / 1000} s (MCP_CHECK_TIMEOUT), above the shipped ${DEFAULT_CHECK_TIMEOUT / 1000} s: every write, scan and render waits longer for a slow page`);
  if (acl) {
    for (const e of acl.entries) {
      if (e.path === "Library/" || e.path.startsWith("Library/") || e.path === "CONFIG" || e.path === "SETTINGS") {
        if (e.rights.has("w") || e.rights.has("d")) out.push(`write access for ${e.subject} on ${e.path} (access list line ${e.line}): the write filter does not apply there`);
      }
    }
    out.push(...rendersWithDenials(acl, subjects));
  }
  return out;
}

async function serve(config: Config) {
  const app = buildApp(config);
  const { state } = app;
  log.info("start", { version, sbUrl: config.sbUrl, port: config.port, scanMode: config.scanMode, scanInterval: config.scanInterval, scanIntervalNoHistory: config.scanIntervalNoHistory, checkInterval: config.checkInterval, scanUser: config.scanUser, fileTypes: config.fileTypes, renderParallel: config.renderParallel, renderTimeout: config.renderTimeout, indexWait: config.indexWait, checkTimeout: config.checkTimeout });
  for (const r of state.relaxed) log.warn("config.relaxed", { setting: r });
  for (const f of app.files) f.watch();

  // The start scan runs before the server listens, so that the state is known from the first request.
  await app.scanner.run().catch((e) => log.error("scan.failed", { error: (e as Error).message }));

  const credentials = () => (state.credentials.ok ? app.credentials.value : null);
  const oauth = config.oauth ? new OAuthVerifier(config.oauth) : null;
  if (oauth) log.info("oauth", { issuer: oauth.config.issuer, resource: oauth.config.resource, userClaim: oauth.config.userClaim, scopes: oauth.config.scopes, metadata: oauth.metadataUrl() });
  const cfAccess = config.cfAccess ? new CfAccessVerifier(config.cfAccess) : null;
  if (cfAccess) log.info("cf-access", { teamDomain: cfAccess.config.issuer, aud: cfAccess.config.audience, certs: cfAccess.certsUrl() });
  const bearers = oauth ? bearerOrOAuth(credentials, oauth, config.scanUser) : staticBearerAuth(credentials);
  const server = createHttpServer({
    auth: cfAccess ? accessOr(credentials, cfAccess, config.scanUser, bearers, log) : bearers,
    oauth,
    cfAccess: cfAccess !== null,
    context: (user) => ({ user, sb: app.sb, acl: app.accessList.value!, subjects: subjectsOf(app.credentials.value), allow: app.allowlist.value ?? compileAllowlist([]), config, state, log, renderer: app.renderer, changes: app.changes }),
    state,
    log,
    rateLimit: config.rateLimit,
    version,
    configured: () => ({ ok: state.credentials.ok && state.accessList.ok, problems: [...state.credentials.problems, ...state.accessList.problems] }),
  });
  server.listen(config.port, () => {
    const address = server.address();
    log.info("listening", { port: typeof address === "object" && address ? address.port : config.port });
  });

  // The tools ask for the roots to be read again when the pages they were read from changed (State.currentVariableContext).
  state.requestScan = (space) => {
    void app.scanner.rereadRoots(space).catch((e) => log.error("scan.roots.failed", { space, error: (e as Error).message }));
  };
  // The check on change and the schedule of the full scan (src/changes.ts); a changed configuration file asks for a full scan.
  app.changes.start();
  for (const f of app.files) f.onChange(() => app.changes.fullScan());
  process.on("SIGHUP", () => {
    log.info("sighup");
    for (const f of app.files) f.load();
    app.refresh();
    app.changes.fullScan();
  });
  const shutdown = () => {
    log.info("stop");
    app.changes.stop();
    for (const f of app.files) f.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

async function scanOnce(config: Config) {
  const app = buildApp(config);
  const { state } = app;
  for (const r of state.relaxed) log.warn("config.relaxed", { setting: r });
  const summary = await app.scanner.run();
  const lines: string[] = [];
  lines.push(`Scan of ${summary.spaces.length} space(s) in ${summary.ms} ms: ${summary.findings} finding(s), ${summary.blocking} of them blocking rendering, ${summary.files} file(s) that are not pages.`);
  for (const s of state.spaces.values()) {
    lines.push(`- ${s.space}: ${s.guarded ? `guarded, transform ${s.transform}, ${s.findings.length} finding(s), ${s.files.length} non-page file(s)` : `NOT guarded: ${s.unguardedReason}`}`);
    for (const f of s.findings) lines.push(`    ${f.page}:${f.line} ${f.rule}: ${f.detail}${f.scope === "page" ? " (left out of renders, does not block rendering)" : ""}`);
    for (const f of s.files) lines.push(`    file ${f.file} (${f.contentType})`);
  }
  const refusal = state.globalRefusal();
  if (refusal) lines.push(refusal);
  console.error(lines.join("\n"));
  // 2: the server could not serve at all; 1: the scan found something that blocks rendering or
  // serving; 0: nothing does (findings left out of renders, which do not block, are listed but leave it 0).
  if (refusal || !state.credentials.ok) process.exit(2);
  const found = summary.blocking + summary.files + summary.unguarded.length + summary.missingTransform.length;
  process.exit(found > 0 ? 1 : 0);
}

/** The configuration, or exit 2 with the one line that says what is wrong: a misconfigured server does not start. */
function configOrExit(): Config {
  try {
    return loadConfig();
  } catch (e) {
    console.error(`Not started: ${(e as Error).message}`);
    process.exit(2);
  }
}

const mode = process.argv[2];
if (mode === "--hash") {
  const secret = readFileSync(0, "utf8").replace(/\r?\n$/, "");
  process.stdout.write(sha256hex(secret) + "\n");
} else if (mode === "--scan") {
  await scanOnce(configOrExit());
} else if (mode === undefined) {
  await serve(configOrExit());
} else {
  console.error(`usage: node src/main.ts [--scan | --hash]`);
  process.exit(2);
}
