// The worker of check.ts: parses and analyses one page per message, with the allowlist compiled
// from the entries it was sent; a judge request runs the rule (rule.ts), a shown request both
// (shown.ts). Terminated by the main thread when a check takes too long.

import { parentPort } from "node:worker_threads";
import { compileAllowlist } from "./allowlist.ts";
import { analysePage } from "./filter.ts";
import { judgePage } from "./rule.ts";
import { analyseShown } from "./shown.ts";
import type { CheckReply, CheckRequest, JudgeRequest, ShownRequest } from "./check.ts";

parentPort!.on("message", (req: CheckRequest | JudgeRequest | ShownRequest) => {
  const allow = compileAllowlist(req.entries);
  const reply: CheckReply = !("kind" in req)
    ? { id: req.id, analysis: analysePage(req.source, allow) }
    : req.kind === "judge"
      ? { id: req.id, judgement: judgePage(req.source, req.page, allow, { timeLimitMs: req.timeLimitMs }) }
      : { id: req.id, shown: analyseShown(req.source, req.page, allow, req.timeLimitMs, req.variables, req.baseline) };
  parentPort!.postMessage(reply);
});
