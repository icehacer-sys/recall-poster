// Offline tests for the clinical DM flow (dmflow.ts). No network: sends and replies are fakes.
import { createHmac } from "node:crypto";
import { buildDmText, classifySendError, dmCandidates, dmFlowOn, dmRoute, engineProblem, publicReplyText, runDmFlow, userHash, type SendResult, type TriggerBody } from "./dmflow";
import type { IgComment, IgMedia } from "./instagram";
import { State } from "./state";

let fails = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}

const now = Date.now();
const iso = (hoursAgo: number) => new Date(now - hoursAgo * 3_600_000).toISOString();
const c = (id: string, username: string, text: string, hoursAgo = 1, extra: Partial<IgComment> = {}): IgComment => ({ id, username, text, timestamp: iso(hoursAgo), ...extra });

// ---- switch
delete process.env.BOT_DM_FLOW;
process.env.IG_FB_DM_TOKEN = "t";
check("off by default", !dmFlowOn());
process.env.BOT_DM_FLOW = "on";
check("on with the switch and a token", dmFlowOn());
process.env.IG_FB_DM_TOKEN = "";
check("off without the DM token", !dmFlowOn());
process.env.IG_FB_DM_TOKEN = "t";

// ---- BOT_DM_ROUTE (direct by default; engine forwards to the DM engine's /trigger)
delete process.env.BOT_DM_ROUTE;
check("route: direct by default", dmRoute() === "direct");
process.env.BOT_DM_ROUTE = "something-else";
check("route: an unknown value stays direct", dmRoute() === "direct");
process.env.BOT_DM_ROUTE = "Engine";
delete process.env.ENGINE_URL;
delete process.env.ENGINE_TRIGGER_KEY;
check("engine route: off without ENGINE_URL and ENGINE_TRIGGER_KEY", dmRoute() === "engine" && !dmFlowOn());
const errLines: string[] = [];
const realError = console.error;
console.error = (...a: unknown[]) => void errLines.push(a.join(" "));
check("engine route: a missing ENGINE_URL and key are logged by name", !dmFlowOn() && errLines.some((l) => l.includes("ENGINE_URL") && l.includes("ENGINE_TRIGGER_KEY") && l.includes("off this run")), errLines.join(" | "));
process.env.ENGINE_URL = "http://example.test/fn";
process.env.ENGINE_TRIGGER_KEY = "k";
errLines.length = 0;
check("engine route: off unless ENGINE_URL is https. The log names it without the value", !dmFlowOn() && errLines.length === 1 && errLines[0].includes("ENGINE_URL (an https URL) missing") && !errLines[0].includes("example.test"));
console.error = realError;
process.env.ENGINE_URL = "https://example.test/functions/v1/ig-dm-webhook/";
process.env.IG_FB_DM_TOKEN = "";
check("engine route: on with the URL and key, no DM token needed", dmFlowOn() && engineProblem() === null);
process.env.IG_FB_DM_TOKEN = "t";
delete process.env.BOT_DM_ROUTE;

// ---- the DM text
delete process.env.BOT_DM_CODE_LINE;
const t1 = buildDmText();
check("DM carries the tracked link", t1.includes("https://www.recallengine.app/l/clinical"));
check("DM asks them to follow and asks their year", t1.includes("تابع @recallengine") && t1.includes("في سنة كام"));
check("no code line unless the owner sets one", !t1.includes("كود"));
process.env.BOT_DM_CODE_LINE = "ولو حبيت تشترك استخدم كود TEST10";
check("the owner's code line is added", buildDmText().includes("كود TEST10"));
delete process.env.BOT_DM_CODE_LINE;
check("DM has no em or en dash", !/[–—]/.test(t1));
check("public replies rotate and stay short", publicReplyText(0) !== publicReplyText(1) && publicReplyText(3) === publicReplyText(0) && publicReplyText(-1).length < 30);

// ---- who gets a DM
const st = new State(false);
const list = [
  c("1", "ali", "clinical"),
  c("2", "ali", "Clinical!!"), // same person, same post: one DM only
  c("3", "sara", "clinical diagnosis first"), // a sentence, not the keyword
  c("4", "recallengine", "clinical"), // our own account
  c("5", "omar", "clinical", 1, { hidden: true }),
  c("6", "mona", "clinical", 24 * 8), // older than 7 days: Meta refuses private replies
  c("7", "nour", "كلينيكال"),
];
const picked = dmCandidates(list, "m1", "recallengine", st, now).map((x) => x.id);
check("candidates: keyword only, not ours, not hidden, inside 7 days, one per person", JSON.stringify(picked) === JSON.stringify(["1", "7"]), JSON.stringify(picked));

// ---- errors
check("rate limit is retried", (classifySendError(400, { code: 613 }) as { retry: boolean }).retry);
check("server error is retried", (classifySendError(503, undefined) as { retry: boolean }).retry);
check("outside-window refusal is final", !(classifySendError(400, { code: 10, error_subcode: 2534022 }) as { retry: boolean }).retry);

// ---- the pass
const media: IgMedia[] = [{ id: "m1" }, { id: "m2" }];
const comments: Record<string, IgComment[]> = { m1: [c("10", "a", "clinical"), c("11", "b", "clinical")], m2: [c("12", "a", "clinical")] };

async function pass(opts: { posting: boolean; send?: (id: string) => SendResult; state?: State }) {
  const state = opts.state ?? new State(false);
  const sentIds: string[] = [];
  const replied: string[] = [];
  const r = await runDmFlow({
    media,
    me: "recallengine",
    state,
    posting: opts.posting,
    getComments: async (id) => comments[id] ?? [],
    replyToComment: async (id) => void replied.push(id),
    send: async (id) => {
      sentIds.push(id);
      return opts.send ? opts.send(id) : { ok: true };
    },
  });
  return { r, sentIds, replied, state };
}

(async () => {
  const dry = await pass({ posting: false });
  check("dry run sends nothing and plans 3", dry.sentIds.length === 0 && dry.replied.length === 0 && dry.r.planned === 3);

  const live = await pass({ posting: true });
  check("live sends 3 DMs (one per person per post) and 3 public replies", live.r.sent === 3 && live.sentIds.length === 3 && live.replied.length === 3, JSON.stringify(live));
  check("sent comments are handled and counted", live.state.handled("10") && live.state.dmDone("12") && live.state.dmToday() === 3);
  const again = await pass({ posting: true, state: live.state });
  check("a second run sends nothing new", again.sentIds.length === 0);

  const refused = await pass({ posting: true, send: () => ({ ok: false, retry: false, why: "HTTP 400 (#10/2534022)" }) });
  check("a final refusal posts no public reply and goes to the owner list", refused.replied.length === 0 && refused.r.failed === 3 && refused.state.pendingReview().filter((x) => x.category === "dm_failed").length === 3);
  check("a refused comment is not retried", (await pass({ posting: true, state: refused.state })).sentIds.length === 0);

  const limited = await pass({ posting: true, send: () => ({ ok: false, retry: true, why: "HTTP 400 (#613)" }) });
  check("a rate limit stops the pass and marks nothing", limited.sentIds.length === 1 && !limited.state.dmDone("10") && limited.replied.length === 0);

  process.env.BOT_DM_RUN_CAP = "2";
  const capped = await pass({ posting: true });
  check("the run cap holds", capped.r.sent === 2);
  delete process.env.BOT_DM_RUN_CAP;

  // ---- engine route: forward, send nothing here
  process.env.BOT_DM_ROUTE = "engine";
  async function engine(opts: { posting: boolean; status?: (n: number) => number; answer?: (n: number) => string; state?: State; throws?: boolean; media?: IgMedia[] }) {
    const state = opts.state ?? new State(false);
    const bodies: TriggerBody[] = [];
    const sentIds: string[] = [];
    const replied: string[] = [];
    const r = await runDmFlow({
      media: opts.media ?? media,
      me: "recallengine",
      state,
      posting: opts.posting,
      getComments: async (id) => comments[id] ?? [],
      replyToComment: async (id) => void replied.push(id),
      send: async (id) => {
        sentIds.push(id);
        return { ok: true };
      },
      forward: async (b) => {
        bodies.push(b);
        if (opts.throws) throw new Error("fetch failed");
        return { status: opts.status ? opts.status(bodies.length) : 200, json: { status: opts.answer ? opts.answer(bodies.length) : "sent" } };
      },
    });
    return { r, bodies, sentIds, replied, state };
  }
  const fwd = await engine({ posting: true });
  check("engine: forwards 3 comments (one per person per post) and sends nothing itself", fwd.bodies.length === 3 && fwd.sentIds.length === 0 && fwd.replied.length === 0 && fwd.r.sent === 3);
  check("engine: the body has ids, the keyword, the time, and the username HMAC, never a username or text", JSON.stringify(Object.keys(fwd.bodies[0]).sort()) === JSON.stringify(["comment_at", "comment_id", "keyword", "media_id", "user_hash"]) && fwd.bodies[0].keyword === "clinical" && fwd.bodies[0].comment_id === "10" && !JSON.stringify(fwd.bodies).includes('"a"'));
  check("engine: user_hash is the HMAC the engine computes (key ENGINE_TRIGGER_KEY, lower case, no @)", fwd.bodies[0].user_hash === createHmac("sha256", "k").update("a").digest("hex") && userHash("@A ") === fwd.bodies[0].user_hash);
  const withLink = await engine({ posting: true, media: [{ id: "m1", permalink: "https://www.instagram.com/reel/DEx1y2z3abc/" }] });
  check("engine: the post's shortcode is sent for campaigns scoped by shortcode", withLink.bodies[0]?.shortcode === "DEx1y2z3abc");
  for (const answer of ["no_campaign", "failed", "expired"]) {
    const refused = await engine({ posting: true, answer: (n) => (n === 1 ? answer : "sent") });
    check(`engine: a 200 "${answer}" goes to the owner list and is not retried`, refused.r.failed === 1 && refused.r.sent === 2 && refused.state.pendingReview().filter((x) => x.category === "dm_failed").length === 1 && refused.state.dmDone("10") && !refused.state.handled("10"));
  }
  const paused = await engine({ posting: true, status: () => 503, answer: () => "paused" });
  check("engine: 503 paused (a token fault) stops the pass and marks nothing", paused.bodies.length === 1 && !paused.state.dmDone("10"));
  check("engine: a 2xx marks the comment handled without counting a DM", fwd.state.handled("10") && fwd.state.dmDone("12") && fwd.state.dmToday() === 0);
  check("engine: a second run forwards nothing new", (await engine({ posting: true, state: fwd.state })).bodies.length === 0);
  const dryFwd = await engine({ posting: false });
  check("engine: a dry run forwards nothing", dryFwd.bodies.length === 0 && dryFwd.r.planned === 3);
  const off = await engine({ posting: true, status: () => 503 });
  check("engine: 503 (engine off) stops the pass and marks nothing", off.bodies.length === 1 && !off.state.dmDone("10") && !off.state.handled("10"));
  const badKey = await engine({ posting: true, status: () => 401 });
  check("engine: 401 (wrong key) stops the pass and marks nothing", badKey.bodies.length === 1 && !badKey.state.dmDone("10"));
  const down = await engine({ posting: true, throws: true });
  check("engine: unreachable stops the pass and marks nothing", down.bodies.length === 1 && !down.state.dmDone("10"));
  const refusedEngine = await engine({ posting: true, status: (n) => (n === 1 ? 400 : 200) });
  check("engine: 400 goes to the owner list and the pass goes on", refusedEngine.r.failed === 1 && refusedEngine.r.sent === 2 && refusedEngine.state.pendingReview().filter((x) => x.category === "dm_failed").length === 1);
  process.env.BOT_DM_RUN_CAP = "2";
  check("engine: the run cap holds", (await engine({ posting: true })).bodies.length === 2);
  delete process.env.BOT_DM_RUN_CAP;
  delete process.env.BOT_DM_ROUTE;
  const direct = await pass({ posting: true });
  check("direct route again: today's behaviour", direct.r.sent === 3 && direct.sentIds.length === 3 && direct.replied.length === 3);

  console.log(fails ? `\n${fails} DM check(s) FAILED` : "\nall DM checks passed");
  process.exitCode = fails ? 1 : 0;
})();
