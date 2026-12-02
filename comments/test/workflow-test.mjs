// npm test: offline checks of the two comment workflows (text checks, no YAML library, no network).
// Proves: the Instagram schedule only posts live when the repository variable IG_REPLIES is "live", a
// manual run with mode live needs IG_REPLIES live too (like YouTube), both workflows pass the provider switch and the Azure secrets to
// the bot, and the public-log redaction and the caps are still in place.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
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
check("IG manual run offers draft, dry, and live (default draft)", /options: \[draft, dry, live\]\n\s+default: draft/.test(ig));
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
check("IG caps unchanged", caps(ig) === "BOT_WINDOW_HOURS=168 BOT_MAX_POSTS=10 BOT_DAILY_MODEL_CALLS=40 BOT_MONTHLY_USD=5 BOT_PER_REEL_DAILY_CAP=20 BOT_DAILY_CAP=40", caps(ig));
check("YouTube caps unchanged", caps(yt) === "BOT_RETENTION_DAYS=30 BOT_WINDOW_HOURS=72 BOT_MAX_REPLIES_PER_RUN=5 BOT_MAX_MODEL_CALLS=20 BOT_DAILY_MODEL_CALLS=30 BOT_MONTHLY_USD=3 BOT_PER_REEL_DAILY_CAP=15 BOT_DAILY_CAP=30 YT_COMMENT_UNIT_BUDGET=3000", caps(yt));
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
check("no Facebook secret is echoed", !/echo[^\n]*(\$FB_TOKEN|\$\{FB_TOKEN\}|secrets\.IG_FB)/.test(ig));

console.log(fails ? `\n${fails} workflow check(s) FAILED` : "\nall workflow checks passed");
process.exitCode = fails ? 1 : 0;
