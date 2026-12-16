// Offline tests for the clinical DM flow (dmflow.ts). No network: sends and replies are fakes.
import { buildDmText, classifySendError, dmCandidates, dmFlowOn, publicReplyText, runDmFlow, type SendResult } from "./dmflow";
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

  console.log(fails ? `\n${fails} DM check(s) FAILED` : "\nall DM checks passed");
  process.exitCode = fails ? 1 : 0;
})();
