// npm test: offline checks of the two comment workflows (text checks, no YAML library, no network).
// Also proves the loop mode (comments.yml mode loop): the real gate and loop scripts run against fake gh, npm, and sleep.
// Proves: the Instagram schedule only posts live when the repository variable IG_REPLIES is "live", a
// manual run with mode live needs IG_REPLIES live too (like YouTube), both workflows pass the provider switch and the Azure secrets to
// the bot, and the public-log redaction and the caps are still in place.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WF = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".github", "workflows");
const ig = readFileSync(join(WF, "comments.yml"), "utf8").replace(/\r\n/g, "\n");
const yt = readFileSync(join(WF, "youtube-comments.yml"), "utf8").replace(/\r\n/g, "\n");

let fails = 0;
const check = (name, ok, detail = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
};

/** Evaluate a ${{ ... }} expression of the shape these workflows use (== && || and string literals only). */
function evalExpr(line, ctx) {
  const m = line.match(/\$\{\{\s*(.*?)\s*\}\}/);
  if (!m) throw new Error(`no expression in: ${line}`);
  const js = m[1]
    .replace(/github\.event_name/g, "ctx.event")
    .replace(/vars\.IG_REPLIES/g, "ctx.igReplies")
    .replace(/vars\.YT_REPLIES/g, "ctx.ytReplies")
    .replace(/inputs\.mode/g, "ctx.mode");
  if (/[^\w\s.'()&|=!"]/.test(js.replace(/ctx\./g, ""))) throw new Error(`unexpected characters in expression: ${js}`);
  // GitHub compares strings case-insensitively with ==, so "Live" == 'live' is true. eq() does the same.
  const eq = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
  const compiled = js.replace(/(ctx\.\w+)\s*==\s*('[^']*')/g, "eq($1, $2)");
  if (compiled.includes("==")) throw new Error(`a comparison the test cannot evaluate: ${js}`);
  return new Function("ctx", "eq", `return (${compiled});`)(ctx, eq);
}

const live = (src, ctx) => evalExpr(src.split("\n").find((l) => /^\s+BOT_CONFIRM_LIVE:/.test(l)), ctx) === "yes";

// ---- Instagram: draft unless IG_REPLIES is live
const sched = (igReplies) => ({ event: "schedule", igReplies, mode: "" });
check("IG schedule, IG_REPLIES unset: not live", !live(ig, sched(undefined)));
check("IG schedule, IG_REPLIES empty: not live", !live(ig, sched("")));
check("IG schedule, IG_REPLIES draft: not live", !live(ig, sched("draft")));
check("IG schedule, IG_REPLIES Live (other case): live, because GitHub compares strings case-insensitively", live(ig, sched("Live")) && live(ig, sched("LIVE")));
check("IG schedule, IG_REPLIES live: live", live(ig, sched("live")));
check("IG manual run, mode live, IG_REPLIES unset: not live (same latch as YouTube)", !live(ig, { event: "workflow_dispatch", igReplies: undefined, mode: "live" }));
check("IG manual run, mode live, IG_REPLIES draft: not live", !live(ig, { event: "workflow_dispatch", igReplies: "draft", mode: "live" }));
check("IG manual run, mode live, IG_REPLIES live: live", live(ig, { event: "workflow_dispatch", igReplies: "live", mode: "live" }));
check("IG manual run, mode draft: not live", !live(ig, { event: "workflow_dispatch", igReplies: "live", mode: "draft" }));
check("IG manual run, mode dry: not live", !live(ig, { event: "workflow_dispatch", igReplies: "live", mode: "dry" }));
check("IG schedule never takes the mode input", !live(ig, { event: "schedule", igReplies: undefined, mode: "live" }));

const runLine = ig.split("\n").find((l) => l.includes("npm run -s live"));
check("IG run step: live only when the latch says yes", /if \[ "\$BOT_CONFIRM_LIVE" = yes \]; then npm run -s live;/.test(runLine ?? ""), runLine);
check("IG run step: otherwise draft (or dry when asked), never live", /elif \[ "\$RUN_MODE" = dry \]; then npm run -s dry; else npm run -s draft; fi/.test(runLine ?? ""), runLine);
check("IG manual run offers draft, dry, live, and loop (default draft)", /options: \[draft, dry, live, loop\]\n\s+default: draft/.test(ig));
check("IG workflow never posts live without the IG_REPLIES latch (schedule or manual)", /BOT_CONFIRM_LIVE: \$\{\{ vars\.IG_REPLIES == 'live' && \(/.test(ig));

// ---- both workflows: provider switch and Azure secrets reach the bot step
for (const [name, src] of [["comments.yml", ig], ["youtube-comments.yml", yt]]) {
  const step = src.slice(src.indexOf("- name: comments"), src.indexOf("- name: pack state"));
  check(`${name}: COMMENTS_MODEL_PROVIDER comes from the repository variable`, /COMMENTS_MODEL_PROVIDER: \$\{\{ vars\.COMMENTS_MODEL_PROVIDER \}\}/.test(step));
  for (const k of ["AZURE_DEEPSEEK_ENDPOINT", "AZURE_DEEPSEEK_API_KEY", "AZURE_DEEPSEEK_DEPLOYMENT"]) {
    check(`${name}: ${k} comes from a secret`, new RegExp(`${k}: \\$\\{\\{ secrets\\.${k} \\}\\}`).test(step));
  }
  check(`${name}: CLAUDE_API_KEY is still passed (it keys the state encryption)`, /CLAUDE_API_KEY: \$\{\{ secrets\.CLAUDE_API_KEY \}\}/.test(step));
  check(`${name}: the public log stays redacted`, /BOT_PUBLIC_LOG: "yes"/.test(step));
  // Round 5 finding 2: the templates-only switch is wired to the repository variable and defaults to on.
  check(`${name}: BOT_MODEL_REPLIES comes from the repository variable and defaults to on`, /BOT_MODEL_REPLIES: \$\{\{ vars\.BOT_MODEL_REPLIES \|\| 'on' \}\}/.test(step));
  check(`${name}: the gate stops an azure run without the Azure pair`, /COMMENTS_MODEL_PROVIDER is azure but AZURE_DEEPSEEK_ENDPOINT or AZURE_DEEPSEEK_API_KEY is missing/.test(src));
  check(`${name}: no secret is echoed`, !/echo[^\n]*(secrets\.[A-Z]|\$AZ_KEY|\$AZ_ENDPOINT|AZURE_DEEPSEEK_API_KEY\b)/.test(src.replace(/echo "COMMENTS_MODEL_PROVIDER is azure but[^\n]*/g, "")));
}

// ---- the existing caps are unchanged
const caps = (src) => [...src.matchAll(/^\s+(BOT_[A-Z_]+|YT_COMMENT_UNIT_BUDGET): "(\d+)"/gm)].map((m) => `${m[1]}=${m[2]}`).join(" ");
check("IG caps unchanged", caps(ig) === "BOT_WINDOW_HOURS=168 BOT_MAX_POSTS=10 BOT_DAILY_MODEL_CALLS=200 BOT_MONTHLY_USD=5 BOT_PER_REEL_DAILY_CAP=20 BOT_DAILY_CAP=40", caps(ig));
check("YouTube caps unchanged", caps(yt) === "BOT_RETENTION_DAYS=30 BOT_WINDOW_HOURS=72 BOT_MAX_REPLIES_PER_RUN=5 BOT_MAX_MODEL_CALLS=20 BOT_DAILY_MODEL_CALLS=200 BOT_MONTHLY_USD=3 BOT_PER_REEL_DAILY_CAP=15 BOT_DAILY_CAP=30 YT_COMMENT_UNIT_BUDGET=3000", caps(yt));
const ytLive = (ctx) => evalExpr(yt.split("\n").find((l) => /^\s+BOT_CONFIRM_LIVE:/.test(l)), ctx) === "yes";
check("YouTube still drafts unless YT_REPLIES is live", !ytLive({ event: "schedule", ytReplies: undefined, mode: "" }) && ytLive({ event: "schedule", ytReplies: "live", mode: "" }) && !ytLive({ event: "workflow_dispatch", ytReplies: "draft", mode: "live" }));

// ---- reply window (owner order 2 Dec 2026: 10:00 to 02:00 Cairo) and the Facebook Login settings (review finding 6)
check("IG cron is 07:00 to 23:59 UTC every 15 minutes (the gate keeps 10:00 to 01:59 Cairo in winter and summer)", /^\s+- cron: "7-59\/15 7-23 \* \* \*"$/m.test(ig));

// Run the REAL gate step with the clock fixed, so the shell test and the workflow cannot drift apart.
const gateIdx = ig.indexOf("      - name: gate");
const runIdx = ig.indexOf("        run: |\n", gateIdx);
const gateLines = [];
for (const line of ig.slice(runIdx + "        run: |\n".length).split("\n")) {
  if (line !== "" && !line.startsWith("          ")) break;
  gateLines.push(line.slice(10));
}
const gateScript = gateLines.join("\n");
check("gate: the script was found", gateScript.includes("TZ=Africa/Cairo date +%H%M") && gateScript.includes("go=yes"));
const gate = (hhmm, over = {}) => {
  const outFile = join(mkdtempSync(join(tmpdir(), "gate-")), "out.txt").replace(/\\/g, "/");
  const script = gateScript.replace("now=$(TZ=Africa/Cairo date +%H%M)", `now=${hhmm}`);
  const env = { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: outFile, EVENT: "schedule", IG: "x", CLAUDE: "x", SWITCH: "", PROVIDER: "", AZ_ENDPOINT: "", AZ_KEY: "", FB_TOKEN: "x", FB_ID: "1", ...over };
  const r = spawnSync("bash", ["-c", script], { env, encoding: "utf8" });
  let written = "";
  try {
    written = readFileSync(outFile, "utf8");
  } catch {
    // the gate wrote nothing
  }
  return { go: /go=yes/.test(written) ? "yes" : /go=no/.test(written) ? "no" : "none", out: `${r.stdout}${r.stderr}` };
};
check("gate: 09:59 Cairo is outside the window (no)", gate("0959").go === "no", gate("0959").out);
check("gate: 10:00 Cairo is inside (yes)", gate("1000").go === "yes", gate("1000").out);
check("gate: 01:59 Cairo is inside (yes)", gate("0159").go === "yes", gate("0159").out);
check("gate: 02:00 Cairo is outside (no)", gate("0200").go === "no", gate("0200").out);
check("gate: midnight and 23:45 are inside", gate("0000").go === "yes" && gate("2345").go === "yes");
check("gate: a manual run is not limited by the clock (the bot's own window still applies)", gate("0300", { EVENT: "workflow_dispatch" }).go === "yes");
check("gate: no Facebook Login token stops the run", gate("1000", { FB_TOKEN: "" }).go === "no" && /IG_FB_ACCESS_TOKEN/.test(gate("1000", { FB_TOKEN: "" }).out));
check("gate: no Facebook user id stops the run", gate("1000", { FB_ID: "" }).go === "no");

const bot = ig.slice(ig.indexOf("- name: comments"), ig.indexOf("- name: pack state"));
check("the bot step gets IG_FB_ACCESS_TOKEN from a secret", /IG_FB_ACCESS_TOKEN: \$\{\{ secrets\.IG_FB_ACCESS_TOKEN \}\}/.test(bot));
check("the bot step gets IG_FB_USER_ID from a repository variable (like reels.yml)", /IG_FB_USER_ID: \$\{\{ vars\.IG_FB_USER_ID \}\}/.test(bot));
check("the bot step gets IG_FB_GRAPH_BASE from a variable with the v25.0 default", /IG_FB_GRAPH_BASE: \$\{\{ vars\.IG_FB_GRAPH_BASE \|\| 'https:\/\/graph\.facebook\.com\/v25\.0' \}\}/.test(bot));
check("the gate reads the Facebook Login secret and variable", /FB_TOKEN: \$\{\{ secrets\.IG_FB_ACCESS_TOKEN \}\}/.test(ig) && /FB_ID: \$\{\{ vars\.IG_FB_USER_ID \}\}/.test(ig));
check("every bot step gets the DM token, switch, and code line (dmflow.ts)", (ig.match(/IG_FB_DM_TOKEN: \$\{\{ secrets\.IG_FB_DM_TOKEN \}\}\n\s+BOT_DM_FLOW: \$\{\{ vars\.BOT_DM_FLOW \}\}\n\s+BOT_DM_CODE_LINE: \$\{\{ vars\.BOT_DM_CODE_LINE \}\}/g) ?? []).length === 7);
check("every bot step gets the DM route, engine URL, and engine key (dmflow.ts BOT_DM_ROUTE)", (ig.match(/BOT_DM_CODE_LINE: \$\{\{ vars\.BOT_DM_CODE_LINE \}\}\n\s+BOT_DM_ROUTE: \$\{\{ vars\.BOT_DM_ROUTE \}\}\n\s+ENGINE_URL: \$\{\{ vars\.ENGINE_URL \}\}\n\s+ENGINE_TRIGGER_KEY: \$\{\{ secrets\.ENGINE_TRIGGER_KEY \}\}/g) ?? []).length === 7);
check("the engine key is never echoed", !/echo[^\n]*ENGINE_TRIGGER_KEY/.test(ig));
check("the DM token is never echoed", !/echo[^\n]*IG_FB_DM_TOKEN/.test(ig));
check("no Facebook secret is echoed", !/echo[^\n]*(\$FB_TOKEN|\$\{FB_TOKEN\}|secrets\.IG_FB)/.test(ig));

// ---- loop mode (3 Dec 2026): one job runs the gate and the bot every 15 minutes, saves state, and starts the next loop
check("loop: mode loop is a manual option", /options: \[draft, dry, live, loop\]/.test(ig));
check("loop: runs are titled 'comments loop' so a run list can find them", /run-name: \$\{\{ inputs\.mode == 'loop' && 'comments loop' \|\| 'comments' \}\}/.test(ig));
check("loop: permissions include actions: write (for gh workflow run)", /^permissions:\n(\s+\w+: \w+\n)*\s+actions: write\n/m.test(ig));
check("loop: the job runs up to 355 minutes in loop mode and 20 otherwise", /timeout-minutes: \$\{\{ inputs\.mode == 'loop' && 355 \|\| 20 \}\}/.test(ig));
check("loop: the next loop is started with gh workflow run comments.yml -f mode=loop", /gh workflow run comments\.yml [^\n]*-f mode=loop/.test(ig));
check("loop: the re-dispatch step skips cancelled runs and honours the stop marker", /- name: start the next comments loop\n\s+if: \$\{\{ !cancelled\(\) && steps\.gate\.outputs\.go == 'yes' && inputs\.mode == 'loop' \}\}/.test(ig) && /comments-loop-stop" \]; then echo "A stop switch was off\. Not starting the next loop/.test(ig));
check("loop: the concurrency group stays recall-comments with cancel-in-progress false", /concurrency:\n\s+group: recall-comments\n\s+cancel-in-progress: false/.test(ig));
check("loop: the gate reads the COMMENTS_LOOP stop switch", /LOOPSW: \$\{\{ vars\.COMMENTS_LOOP \}\}/.test(ig) && /\[ "\$LOOPSW" = off \]/.test(ig));
check("loop: the gate has the only-one-loop guard (in_progress runs titled comments loop)", /-s in_progress[^\n]*select\(\.displayTitle == "comments loop"\)[^\n]*grep -vx "\$GITHUB_RUN_ID"/.test(ig));
check("loop: a scheduled run starts a loop when none runs, only when COMMENTS_LOOP is on", /- name: start a comments loop when none is running\n\s+if: steps\.gate\.outputs\.go == 'yes' && github\.event_name == 'schedule' && vars\.COMMENTS_LOOP == 'on'/.test(ig));
check("loop: each bot call is bounded and each segment has a step timeout", /timeout 600 env -u GH_TOKEN/.test(ig) && (ig.match(/name: loop segment \d[^\n]*\n[^\n]*\n\s+timeout-minutes: (70|55)/g) || []).length === 6);
check("loop: the next loop is retried 3 times and a failure fails the run", /for try in 1 2 3; do/.test(ig) && /did not start[^\n]*\n\s+exit 1/.test(ig));
check("loop: state is packed only after a good unpack", (ig.match(/name: loop pack \d\n\s+if: \$\{\{ always\(\) && steps\.gate\.outputs\.go == 'yes' && steps\.unpack\.outcome == 'success' && inputs\.mode == 'loop' \}\}/g) || []).length === 5 &&/name: pack state\n\s+if: always\(\) && steps\.gate\.outputs\.go == 'yes' && steps\.unpack\.outcome == 'success'/.test(ig));
check("loop: the single-run bot step is skipped in loop mode (the segments run the bot)", /- name: comments\n\s+if: steps\.gate\.outputs\.go == 'yes' && inputs\.mode != 'loop'/.test(ig));
check("loop: the latch still reads IG_REPLIES (live only when it says live, else draft)", /IG_REPLIES_START: \$\{\{ vars\.IG_REPLIES \}\}/.test(ig) && /\[ "\$replies" = live \]/.test(ig));
check("loop: the loop never takes the manual mode input as a live latch", (ig.match(/BOT_CONFIRM_LIVE: /g) ?? []).length === 1);

const segSteps = [...ig.matchAll(/- name: loop segment (\d+) \(iterations (\d+) to (\d+)\)\n/g)];
check("loop: 6 segments of at most 4 iterations (state saved at least every 4 iterations)", segSteps.length === 6 && segSteps.every((m) => Number(m[3]) - Number(m[2]) + 1 <= 4), segSteps.map((m) => m[0].trim()).join(" | "));
const keys = [...ig.matchAll(/key: comment-state-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}(-s\d)?$/gm)].map((m) => m[1] ?? "");
check("loop: every state save uses its own unique cache key (5 mid-run saves plus the final one)", keys.length === 6 && new Set(keys).size === 6, keys.join(","));
check("loop: each mid-run save is packed first and uses actions/cache/save", [1, 2, 3, 4, 5].every((n) => new RegExp(`- name: loop pack ${n}\\n[^]*?npm run -s cloud:pack\\n[^]*?- name: loop save ${n}\\n[^]*?uses: actions/cache/save@v4`).test(ig)));
const caps2 = [...ig.matchAll(/^\s+BOT_(?:WINDOW_HOURS|MAX_POSTS|DAILY_MODEL_CALLS|MONTHLY_USD|PER_REEL_DAILY_CAP|DAILY_CAP): "\d+"/gm)];
check("loop: caps are declared once (job level) so the loop cannot drift from the single run", caps2.length === 6, String(caps2.length));
const segs = ig.slice(ig.indexOf("- name: loop segment 1"), ig.indexOf("- name: pack state"));
check("loop: every segment keeps the same provider, Azure, and redaction env as the single run", (segs.match(/BOT_PUBLIC_LOG: "yes"/g) ?? []).length === 6 && (segs.match(/AZURE_DEEPSEEK_API_KEY: \$\{\{ secrets\.AZURE_DEEPSEEK_API_KEY \}\}/g) ?? []).length === 6 && (segs.match(/BOT_MODEL_REPLIES: \$\{\{ vars\.BOT_MODEL_REPLIES \|\| 'on' \}\}/g) ?? []).length === 6);
check("loop: the standard-runner minutes note (public repo, free) is in the file", /PUBLIC and standard runner minutes are free/.test(ig));

// Run the REAL gate and loop scripts with fake gh, npm, and sleep on PATH.
const fakeBin = mkdtempSync(join(tmpdir(), "fakebin-"));
const fake = (name, body) => {
  writeFileSync(join(fakeBin, name), `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(join(fakeBin, name), 0o755);
};
fake("gh", `case "$1" in
  api)
    if [ -n "\${FAKE_API_ERR:-}" ]; then echo "gh: Resource not accessible by integration (HTTP 403)" >&2; exit 1; fi
    v="FAKE_VAR_\${2##*/}"
    if [ -n "\${!v+x}" ]; then printf '%s' "\${!v}"; else echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi ;;
  run) printf '%s' "\${FAKE_GH_IDS:-}" ;;
  workflow) echo "dispatch" >> "$FAKE_LOG" ;;
esac`);
fake("npm", `echo "npm $*" >> "$FAKE_LOG"; echo "confirm=\${BOT_CONFIRM_LIVE:-}" >> "$FAKE_LOG"; if [ -n "\${GH_TOKEN:-}" ]; then echo "LEAK" >> "$FAKE_LOG"; fi; exit "\${FAKE_NPM_EXIT:-0}"`);
fake("sleep", `echo "sleep $1" >> "$FAKE_LOG"`);
const bashPath = fakeBin.replace(/\\/g, "/");
const withFakes = (script) => `FB="$(cygpath -u "${bashPath}" 2>/dev/null || echo "${bashPath}")"; PATH="$FB:$PATH"; ${script}`;

const gateLoop = (over = {}) => {
  const outFile = join(mkdtempSync(join(tmpdir(), "gate-")), "out.txt").replace(/\\/g, "/");
  const script = withFakes(gateScript.replace("now=$(TZ=Africa/Cairo date +%H%M)", "now=1200"));
  const env = { PATH: process.env.PATH ?? "", GITHUB_OUTPUT: outFile, EVENT: "workflow_dispatch", MODE: "loop", IG: "x", CLAUDE: "x", SWITCH: "", LOOPSW: "", PROVIDER: "", AZ_ENDPOINT: "", AZ_KEY: "", FB_TOKEN: "x", FB_ID: "1", GITHUB_RUN_ID: "222", GITHUB_REPOSITORY: "o/r", FAKE_GH_IDS: "", ...over };
  const r = spawnSync("bash", ["-c", script], { env, encoding: "utf8" });
  let written = "";
  try {
    written = readFileSync(outFile, "utf8");
  } catch {
    // nothing written
  }
  return { go: /go=yes/.test(written) ? "yes" : /go=no/.test(written) ? "no" : "none", out: `${r.stdout}${r.stderr}` };
};
check("loop gate: a loop with no other loop running goes", gateLoop().go === "yes", gateLoop().out);
check("loop gate: another loop in progress stops this one (only one loop at a time)", gateLoop({ FAKE_GH_IDS: "111\n222" }).go === "no" && /already in progress/.test(gateLoop({ FAKE_GH_IDS: "111" }).out));
check("loop gate: its own run id in the list does not stop it", gateLoop({ FAKE_GH_IDS: "222" }).go === "yes");
check("loop gate: COMMENTS_LOOP off stops it", gateLoop({ LOOPSW: "off" }).go === "no");
check("loop gate: CLOUD_BOTS off stops it", gateLoop({ SWITCH: "off" }).go === "no");
check("loop gate: a loop is not limited by the clock at start (it sleeps outside the window)", gateLoop().go === "yes");

const lsIdx = ig.indexOf("<<'LOOPSCRIPT'\n");
const lsEnd = ig.indexOf("\n          LOOPSCRIPT", lsIdx);
const loopScript = ig.slice(lsIdx + "<<'LOOPSCRIPT'\n".length, lsEnd).split("\n").map((l) => l.slice(10)).join("\n");
check("loop script: found, and it reuses the gate's window logic", loopScript.includes("TZ=Africa/Cairo date +%H%M") && loopScript.includes('[ "$n" -ge 200 ] && [ "$n" -lt 1000 ]') && gateScript.includes('[ "$n" -ge 200 ] && [ "$n" -lt 1000 ]'));
const runLoop = (hhmm, args, over = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "loop-"));
  const log = join(dir, "log.txt").replace(/\\/g, "/");
  const tmp = dir.replace(/\\/g, "/");
  const script = withFakes(loopScript.replace("now=$(TZ=Africa/Cairo date +%H%M)", `now=${hhmm}`));
  const env = { PATH: process.env.PATH ?? "", RUNNER_TEMP: tmp, FAKE_LOG: log, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "t", ...over };
  const r = spawnSync("bash", ["-c", script, "loop", ...args], { env, encoding: "utf8" });
  let lines = "";
  try {
    lines = readFileSync(log, "utf8");
  } catch {
    // nothing logged
  }
  return { log: lines, out: `${r.stdout}${r.stderr}`, stopped: spawnSync("bash", ["-c", `[ -f "${tmp}/comments-loop-stop" ]`]).status === 0 };
};
let r = runLoop("1200", ["2"], { FAKE_VAR_IG_REPLIES: "live" });
check("loop script: IG_REPLIES live runs npm run -s live with the latch on, twice, and sleeps between", (r.log.match(/npm run -s live/g) ?? []).length === 2 && /confirm=yes/.test(r.log) && /sleep \d+/.test(r.log), r.log + r.out);
check("loop script: the GitHub token is not passed to the bot", !/LEAK/.test(r.log));
r = runLoop("1200", ["1"], {});
check("loop script: IG_REPLIES unset (404) drafts and never posts", /npm run -s draft/.test(r.log) && !/npm run -s live/.test(r.log) && /confirm=\n/.test(r.log), r.log + r.out);
r = runLoop("1200", ["1"], { FAKE_VAR_IG_REPLIES: "draft" });
check("loop script: IG_REPLIES draft drafts", /npm run -s draft/.test(r.log) && !/npm run -s live/.test(r.log));
r = runLoop("1200", ["1"], { FAKE_VAR_IG_REPLIES: "Live" });
check("loop script: IG_REPLIES Live (other case) is live, like GitHub's own comparison", /npm run -s live/.test(r.log));
r = runLoop("1200", ["1"], { FAKE_API_ERR: "403", IG_REPLIES_START: "live" });
check("loop script: variables unreadable (403) keeps the value the run started with (live)", /npm run -s live/.test(r.log), r.log + r.out);
r = runLoop("1200", ["1"], { FAKE_API_ERR: "403", IG_REPLIES_START: "" });
check("loop script: variables unreadable (403) and the start value draft: drafts", /npm run -s draft/.test(r.log) && !/npm run -s live/.test(r.log));
r = runLoop("0959", ["1"], { FAKE_VAR_IG_REPLIES: "live" });
check("loop script: 09:59 Cairo is outside the window, no bot call", !/npm run/.test(r.log) && /Skipping the bot call/.test(r.out), r.log + r.out);
r = runLoop("0200", ["1"], { FAKE_VAR_IG_REPLIES: "live" });
check("loop script: 02:00 Cairo is outside the window, no bot call", !/npm run/.test(r.log));
r = runLoop("0159", ["1"], { FAKE_VAR_IG_REPLIES: "live" });
check("loop script: 01:59 Cairo is inside the window", /npm run -s live/.test(r.log));
r = runLoop("1200", ["3"], { FAKE_VAR_COMMENTS_LOOP: "off", FAKE_VAR_IG_REPLIES: "live" });
check("loop script: COMMENTS_LOOP off ends the loop before any bot call and leaves the stop marker", !/npm run/.test(r.log) && r.stopped, r.log + r.out);
r = runLoop("1200", ["3"], { FAKE_VAR_CLOUD_BOTS: "off", FAKE_VAR_IG_REPLIES: "live" });
check("loop script: CLOUD_BOTS off ends the loop before any bot call", !/npm run/.test(r.log) && r.stopped);
r = runLoop("1200", ["2", "last"], { FAKE_VAR_IG_REPLIES: "live" });
check("loop script: the last segment does not sleep after its final iteration", (r.log.match(/^sleep /gm) ?? []).length === 1, r.log);
r = runLoop("1200", ["1"], { FAKE_VAR_IG_REPLIES: "live", FAKE_NPM_EXIT: "1" });
check("loop script: a failing bot call does not end the loop", /error \(exit 1\)/.test(r.out) && !r.stopped);
check("loop script: it never starts the Instagram loop itself (only the re-dispatch step does)", !/gh workflow run comments\.yml/.test(loopScript) && (loopScript.match(/gh workflow run/g) ?? []).length === 1);
// Owner, 14 Dec 2026: the loop starts the YouTube comment bot every 30 minutes in the window, only when YT_BOTS is on and YT_REPLIES is live.
check("loop script: the only workflow it starts is the YouTube comment bot, guarded by YT_BOTS and YT_REPLIES", /gh workflow run youtube-comments\.yml[^\n]*-f mode=live/.test(loopScript) && /var YT_BOTS[^\n]*= on[^\n]*var YT_REPLIES[^\n]*= live/.test(loopScript) && /i % 2/.test(loopScript));

console.log(fails ? `\n${fails} workflow check(s) FAILED` : "\nall workflow checks passed");
process.exitCode = fails ? 1 : 0;
