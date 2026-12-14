// Central configuration for the @recallengine reel comment bot. Tunables come from env vars
// with deliberately LOW defaults (owner order 24 Oct: start very low). Secrets are read lazily
// via requireEnv() so the offline fixture run needs no keys at all.

import { config as loadEnv } from "dotenv";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
loadEnv({ path: join(ROOT, ".env"), quiet: true });

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw == null || raw.trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function onOff(name: string, fallback: boolean): boolean {
  const raw = (process.env[name] ?? "").trim().toLowerCase();
  if (!raw) return fallback;
  return ["1", "on", "yes", "true"].includes(raw);
}

/** BOT_MODEL_REPLIES: on (default, empty), praise, or off. Any other value fails closed to off. */
export function modelRepliesMode(): "on" | "off" | "praise" {
  const raw = (process.env.BOT_MODEL_REPLIES ?? "").trim().toLowerCase();
  if (!raw || ["1", "on", "yes", "true"].includes(raw)) return "on";
  if (raw === "praise") return "praise";
  return "off";
}

// Active windows as [startHour, endHour) pairs in activeTz, e.g. "10-2" (wraps past midnight). Owner order
// 2 Dec 2026 ("approved the widen hours"): replies go out from 10:00 to 01:59 Cairo time, so the default is 10-2.
function parseActiveWindows(): Array<[number, number]> {
  const raw = (process.env.BOT_ACTIVE_WINDOWS ?? "10-2").trim();
  const out: Array<[number, number]> = [];
  for (const part of raw.split(",")) {
    const m = part.trim().match(/^(\d{1,2})\s*-\s*(\d{1,2})$/);
    if (m) out.push([Number(m[1]), Number(m[2])]);
  }
  return out.length ? out : [[0, 24]];
}

export const config = {
  // Quality model for guess grading and drafting (same family the Threads bot uses).
  model: process.env.BOT_MODEL ?? "claude-sonnet-5-5",
  // Hard ceiling on model calls in one run (dry or live), so a run can never surprise the bill.
  maxModelCalls: num("BOT_MAX_MODEL_CALLS", 40),

  // Which media to scan: the newest N posts from the last windowHours.
  maxPostsScanned: num("BOT_MAX_POSTS", 5),
  windowHours: num("BOT_WINDOW_HOURS", 72),

  // Caps. Owner: start very low.
  perReelDailyCap: num("BOT_PER_REEL_DAILY_CAP", 20), // replies per reel per Cairo day
  dailyCap: num("BOT_DAILY_CAP", 40), // all reels together per Cairo day
  perThreadCap: num("BOT_PER_THREAD_CAP", 1), // replies to one account in one comment thread
  minCommentLength: num("BOT_MIN_COMMENT_LEN", 2),

  // Approved templates only in live mode. A template marked "approved": false is never posted:
  // the comment goes to the owner review list instead.
  templatesFile: process.env.BOT_TEMPLATES_FILE ?? join(ROOT, "data", "templates.json"),
  reelsFile: process.env.BOT_REELS_FILE ?? join(ROOT, "data", "reels.json"),
  // Optional: the poster's state.json, to map reel slugs to published media ids.
  // In the recall-poster repo the reel publisher keeps its state in ../reels/state.json.
  posterStateFile: process.env.BOT_POSTER_STATE ?? join(ROOT, "..", "reels", "state.json"),

  activeTz: process.env.BOT_ACTIVE_TZ ?? "Africa/Cairo",
  activeWindows: parseActiveWindows(),

  graphBase: process.env.IG_GRAPH_BASE ?? "https://graph.instagram.com/v21.0",
  stateFile: process.env.BOT_STATE_FILE ?? join(ROOT, "state.json"),
  reviewFile: process.env.BOT_REVIEW_FILE ?? join(ROOT, "review-queue.json"),

  // Live posting safety latch. Must equal "yes". Nothing else enables posting.
  confirmLive: (process.env.BOT_CONFIRM_LIVE ?? "").toLowerCase() === "yes",
  // Cloud runs log to a PUBLIC GitHub Actions page: hide commenters' names, comment texts, and reply texts.
  publicLog: onOff("BOT_PUBLIC_LOG", false),
  // Educational replies (wrong-guess nudges and case questions). Off = those go to the owner list.
  educational: onOff("BOT_EDUCATIONAL", true),
  // Questions about the case. On by default like threads-bot ("teach": answer a genuine question
  // from the supplied facts, skip for the owner when they do not cover it). Off = every drafted
  // answer goes to the owner list instead.
  caseQuestions: onOff("BOT_CASE_QUESTIONS", true),
  /** Review 2 Dec 2026 (finding D): discussion replies are drafts only until the owner has approved about 20. Set BOT_DISCUSSION=on to post them. */
  discussionLive: onOff("BOT_DISCUSSION", false),
  /** Round 5 finding 2: BOT_MODEL_REPLIES=off holds EVERY reply whose source is the model (all categories) as an owner draft. Only rule and template lines post. */
  modelReplies: modelRepliesMode() !== "off",
  /** Round 6: BOT_MODEL_REPLIES=praise lets a model reply post ONLY when src/praise.ts passes it (a clean praise or banter comment and reply). Everything else is an owner draft. */
  praiseOnly: modelRepliesMode() === "praise",
  /** Owner, 13 Dec 2026: "any reply with only emojs with no text or anything reply with this heart 💙". BOT_EMOJI_HEART=on gives an
   *  emoji-only Instagram comment a 💙 reply. Off by default in code, on in the workflow. */
  emojiHeart: onOff("BOT_EMOJI_HEART", false),
  /** Owner, 14 Dec 2026: "make the bot also reply such comments like that too". BOT_HEALTH_REPLIES=on gives a personal health comment the
   *  approved health-worry line (templates.health_worry). Off by default in code, on in the workflow. */
  healthReplies: onOff("BOT_HEALTH_REPLIES", false),
};

/** True when `hour` (0 to 23) falls in one of the [start, end) windows. A window with end before start wraps past midnight. */
export function hourInWindows(hour: number, windows: Array<[number, number]>): boolean {
  return windows.some(([a, b]) => (a <= b ? hour >= a && hour < b : hour >= a || hour < b));
}

/** The hour (0 to 23) in the active time zone for `date`. Some engines print midnight as 24, hence the modulo. */
export function activeHour(date: Date = new Date(), tz: string = config.activeTz): number {
  return Number(new Intl.DateTimeFormat("en-US", { hour: "2-digit", hour12: false, timeZone: tz }).format(date)) % 24;
}

/** Is `date` inside the active windows (default 10:00 to 01:59 Cairo)? Live replies only go out when it is. */
export function withinActiveWindows(date: Date = new Date(), windows: Array<[number, number]> = config.activeWindows, tz: string = config.activeTz): boolean {
  return hourInWindows(activeHour(date, tz), windows);
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v || v.trim() === "") {
    throw new Error(`Missing required env var ${name}. Copy .env.example to .env and fill it in.`);
  }
  return v;
}
