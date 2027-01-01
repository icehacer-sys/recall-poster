// Comment replies under the Recall Engine YouTube Shorts (owner, 28 Oct 2026). Same pipeline as the
// Instagram bot: rules, approved templates, the model on the reel's vetted facts, and the guards.
//
//   npm run yt:dry     Read-only: prints what it would do. Writes nothing. Needs the YouTube secrets.
//   npm run yt:draft   The cloud default: drafts replies and saves them, with the owner list, in the
//                      encrypted state (npm run yt:review on the laptop). Posts nothing.
//   npm run yt:live    Posts replies. Needs BOT_CONFIRM_LIVE=yes, which youtube-comments.yml sets only
//                      while the repository variables YT_BOTS is "on" AND YT_REPLIES is "live".
//
// YouTube rules that differ from Instagram (developers.google.com/youtube/terms/developer-policies and
// the spam policy): replies only under the channel's own videos, never a link (Shorts comment links are
// dead text and repeated link replies are comment spam), never "subscribe" asks or comment-for-reward
// prompts, held and likely-spam comments are never approved by the bot. At most one reply per thread,
// BOT_MAX_REPLIES_PER_RUN per run, the daily caps, and the same spend guard.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { config, ROOT, withinActiveWindows } from "./config";
import { loadReels, type ReelFacts } from "./reels";
import type { Decision } from "./reply";
import { State, cairoDate } from "./state";
import { ledgerSummary } from "./budget";
import { modelAvailable } from "./provider";
import { cleanReply } from "./clean";
import { decide, loadTemplates, selfHarmCheck, type Ctx } from "./decide";
import { selfHarmIn } from "./rules";
import { applyVote, capKey, openVote, silentEmergency, sweepVotes, voteKey, voteSummary, type VoteComment } from "./vote";
import { channelThreads, myChannel, ownReplyInThread, quotaUsed, QuotaError, replyToComment, ytSecretsMissing, type YtThread } from "./youtube";

type Mode = "dry-run" | "draft" | "live";

const POSTER_DIR = process.env.BOT_POSTER_REELS_DIR ?? join(ROOT, "..", "reels");
const YT_STATE = process.env.BOT_YT_STATE ?? join(POSTER_DIR, "youtube-state.json");
const MAX_PER_RUN = Number(process.env.BOT_MAX_REPLIES_PER_RUN) || 5;
/** App template replies ("the link is on our channel page") per Cairo day: more reads as channel spam. */
const APP_DAILY = Number(process.env.BOT_APP_DAILY_CAP) || 5;
// YouTube comment data is kept at most 30 days (API Developer Policies III.E.4). State reads it lazily.
process.env.BOT_RETENTION_DAYS ||= "30";
/** Our replies come back with the right-to-left wrap: compare without it. */
const unwrap = (s: string) => s.replace(/[\u202A-\u202E\u2066-\u2069]/g, "").trim();

/** videoId -> reel slug, from the uploader's public state file. */
function videoSlugs(): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(YT_STATE)) return out;
  const s = JSON.parse(readFileSync(YT_STATE, "utf8")) as Record<string, { videoId?: string }>;
  for (const [k, v] of Object.entries(s)) if (k.startsWith("yt:") && v.videoId) out.set(v.videoId, k.slice(3));
  return out;
}

/** The vetted facts for a reel slug: same slug, else the one facts entry with the reel's story day. */
function factsFor(slug: string, facts: ReelFacts[]): ReelFacts | undefined {
  const exact = facts.find((f) => f.slug === slug);
  if (exact) return exact;
  const f = join(POSTER_DIR, slug, "reel.json");
  if (!existsSync(f)) return undefined;
  const day = (JSON.parse(readFileSync(f, "utf8")) as { storyDay?: string }).storyDay;
  const same = facts.filter((x) => day && x.storyDay === day);
  return same.length === 1 ? same[0] : undefined;
}

function withinActiveHours(): boolean {
  return withinActiveWindows();
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function printRow(slug: string, t: YtThread, d: Decision): void {
  if (config.publicLog) {
    // Public run log: no names, comment texts, or reply texts. They are in the encrypted state.
    console.log(`  [${slug}] ${d.category} ${d.decision} ${d.language} ${d.source}${d.ownerReview ? " OWNER LIST" : ""}${d.retry ? " (retry later)" : ""}`);
    return;
  }
  console.log(`  [${slug}] [${d.category.padEnd(16)} ${d.decision.padEnd(5)} ${d.language} ${d.source}] "${oneLine(t.text).slice(0, 70)}"`);
  if (d.decision === "reply") console.log(`        -> "${d.reply_text}"`);
  else console.log(`        (skip${d.ownerReview ? ", OWNER LIST" : ""}: ${oneLine(d.reason)})`);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const mode: Mode = argv.includes("--live") ? "live" : argv.includes("--draft") ? "draft" : "dry-run";
  const offline = argv.includes("--offline") || !modelAvailable();
  const channelId = (process.env.YT_CHANNEL_ID ?? "").trim();
  if (mode === "live" && !config.confirmLive) throw new Error("LIVE refused: set BOT_CONFIRM_LIVE=yes to allow replies (the workflow does this only with YT_REPLIES=live).");
  if (mode === "live" && offline) throw new Error("LIVE refused: live replies need the model (no model key found for the active provider, or --offline was given).");
  if (ytSecretsMissing().length) throw new Error(`missing ${ytSecretsMissing().join(", ")}: the owner runs node scripts/youtube-auth.mjs. Nothing read.`);
  if (!channelId) throw new Error("YT_CHANNEL_ID is not set. Nothing read.");
  if (mode === "live" && !withinActiveHours()) {
    console.log(`Outside the active window (${config.activeWindows.map(([a, b]) => `${a}-${b}`).join(", ")} ${config.activeTz}). Nothing to do.`);
    return;
  }

  const me = await myChannel();
  if (me.id !== channelId) throw new Error(`the token belongs to channel ${me.id}, not YT_CHANNEL_ID ${channelId}. Nothing read or posted.`);
  const state = new State(mode !== "dry-run");
  const templates = loadTemplates();
  const facts = loadReels().reels;
  const slugs = videoSlugs();
  const ctx: Ctx = { offline, modelCalls: 0, recentReplies: [], n: 0, boundaries: new Set<string>(state.boundaryKeys()), lastVariant: -1, platform: "youtube", templates };
  if (mode !== "dry-run") state.prune();
  // App template lines, to recount app replies from YouTube itself (lost state stays safe).
  const appLines = new Set(
    (["en", "ar"] as const).flatMap((l) => {
      const t = templates.youtube_app_question?.[l];
      return t ? [...t.price, ...t.where].map((x) => unwrap(cleanReply(x).text)) : [];
    }),
  );

  const threads = (await channelThreads(channelId)).filter((t) => !t.publishedAt || Date.now() - Date.parse(t.publishedAt) <= config.windowHours * 3_600_000);
  // Round 9 (round 8 review, findings 2, 4, and 5): the self-harm check for every comment the main loop below never decides: a reply, a comment in
  // an answered thread, a comment the bot cannot reply to, and every held or likely-spam comment. The rules look at each one every run (an owner
  // item listed earlier as anything else is upgraded in place to urgent self_harm). When the rules miss, the model checks it ONCE (the result is
  // remembered per comment id) and only a self_harm label counts. Nothing is ever answered. The log line never carries the comment text.
  const shKey = (id: string) => `shcheck:${id}`;
  const shDone = (id: string) => state.handled(shKey(id)) || state.drafted(shKey(id));
  const shMark = (id: string) => {
    if (mode === "live") state.markHandled(shKey(id));
    else if (mode === "draft") state.markDrafted(shKey(id));
  };
  async function selfHarmFor(c: { id: string; text: string; author: string; videoId: string }): Promise<void> {
    if (!c.id || c.id.startsWith("local-")) return;
    const item = (category: string, reason: string) => ({ at: new Date().toISOString(), reel: slugs.get(c.videoId) ?? c.videoId, mediaId: c.videoId, commentId: c.id, username: c.author, text: c.text, category, reason });
    if (selfHarmIn(c.text ?? "")) {
      const changed = mode === "dry-run" ? true : state.addReview(item("self_harm", "SELF-HARM wording: never answered by the bot, the owner must reply personally"));
      if (changed) console.log("SELF-HARM: owner must reply personally");
      return;
    }
    // Vote mode: our line asks people to write in the thread, so a real emergency there reaches the owner too. Nothing posts.
    const slug = slugs.get(c.videoId);
    const sos = silentEmergency(c.text ?? "", slug ? factsFor(slug, facts) : undefined);
    if (sos && mode !== "dry-run" && state.addReview(item(sos.category, sos.reason))) console.log("EMERGENCY signs in a comment the bot can not answer: on the owner list");
    if (shDone(c.id)) return;
    const chk = await selfHarmCheck(c.text ?? "", ctx);
    if (chk.ownerReview && mode !== "dry-run") state.addReview(item(chk.category, chk.reason));
    if (!chk.retry) shMark(c.id);
  }

  // Held and likely-spam comments: listed for the owner (Studio > Comments), never approved or answered by the bot.
  let held = 0;
  for (const status of ["heldForReview", "likelySpam"]) {
    try {
      for (const t of await channelThreads(channelId, status)) {
        held++;
        if (mode !== "dry-run") state.addReview({ at: new Date().toISOString(), reel: slugs.get(t.videoId) ?? t.videoId, mediaId: t.videoId, commentId: t.id, username: t.author, text: t.text, category: status, reason: "held by YouTube: review it in YouTube Studio > Comments. The bot never approves held comments." });
        await selfHarmFor({ id: t.id, text: t.text, author: t.author, videoId: t.videoId }); // round 9, finding 5: held and likely-spam comments are checked too
      }
    } catch (e) {
      console.log(`  (could not count ${status} comments: ${(e as Error).message})`);
    }
  }

  const ours = (c: { authorChannelId?: string }) => c.authorChannelId === me.id;
  const today = cairoDate();
  const ytToday = (slug?: string) =>
    threads.filter((t) => !slug || slugs.get(t.videoId) === slug).reduce((n, t) => n + t.replies.filter((r) => ours(r) && r.publishedAt && cairoDate(Date.parse(r.publishedAt)) === today).length, 0);
  console.log(`\n${mode === "live" ? "LIVE" : mode === "draft" ? "DRAFT (nothing posted, drafts saved for the owner)" : "DRY-RUN (read-only)"}: ${me.title}${me.customUrl ? ` ${me.customUrl}` : ""}, ${threads.length} recent thread(s), ${held} held for review. Caps: ${MAX_PER_RUN}/run, ${config.perReelDailyCap}/video/day, ${config.dailyCap}/day, 1/thread. Today so far: ${Math.max(state.repliesToday(), ytToday())}.\n`);

  let replies = 0;
  const postedHere = new Map<string, number>();
  let appHere = 0;
  const appGivenHere = new Set<string>();
  const isApp = (r: { text: string; authorChannelId?: string }) => ours(r) && appLines.has(unwrap(r.text));
  const appToday = () => threads.reduce((n, t) => n + t.replies.filter((r) => isApp(r) && r.publishedAt && cairoDate(Date.parse(r.publishedAt)) === today).length, 0);
  const appAlreadyFor = (videoId: string, who: string) => appGivenHere.has(`${videoId}|${who}`) || threads.some((x) => x.videoId === videoId && (x.authorChannelId ?? x.author) === who && x.replies.some(isApp));
  // A boundary line that did not actually post must not count as given.
  const boundaryKind: Record<string, string> = { personal_medical: "personal", scan: "scan", urgent: "urgent" };
  const ungive = (slug: string, who: string, d: Decision) => {
    if (d.source === "template" && boundaryKind[d.category]) ctx.boundaries.delete(`${slug}|${who}|${boundaryKind[d.category]}`);
  };
  // Every comment the main loop below never decides goes through the self-harm check first (see selfHarmFor): all replies, and a top-level
  // comment that is already answered, cannot be replied to, or sits under a video with no vetted facts. The main loop decides the rest itself
  // (decide() runs the rules and then the model, and a self_harm result there is an urgent owner item too).
  for (const t of threads) {
    const slug = slugs.get(t.videoId);
    const decidedBelow = !!slug && !!factsFor(slug, facts) && !ours(t) && !t.replies.some(ours) && t.canReply;
    if (!ours(t) && (!decidedBelow || selfHarmIn(t.text ?? ""))) await selfHarmFor({ id: t.id, text: t.text, author: t.author, videoId: t.videoId });
    for (const r of t.replies) if (!ours(r)) await selfHarmFor({ id: r.id, text: r.text, author: r.author, videoId: t.videoId });
  }
  // Vote mode (src/vote.ts): every vote in a comment or a reply is counted before any cap is looked at.
  const asVote = (c: { id: string; text: string; author: string; authorChannelId?: string; publishedAt?: string }, underOurs = false): VoteComment => ({ id: c.id, user: c.authorChannelId ?? c.author, name: c.author, at: c.publishedAt, text: c.text, underOurs });
  const voteSlugs = new Set<string>();
  for (const reel of facts.filter(openVote)) {
    const on = threads.filter((t) => slugs.get(t.videoId) === reel.slug);
    if (on.length) voteSlugs.add(reel.slug);
    sweepVotes(state, reel, "youtube", on.flatMap((t) => [t, ...t.replies].filter((c) => !ours(c)).map((c) => asVote(c, c !== t && t.replies.some(ours)))));
  }
  let capLogged = false;
  for (const t of [...threads].sort((a, b) => (a.publishedAt ?? "").localeCompare(b.publishedAt ?? ""))) {
    const slug = slugs.get(t.videoId);
    const reel = slug ? factsFor(slug, facts) : undefined;
    if (!slug || !reel) {
      if (!config.publicLog) console.log(`  video ${t.videoId}: ${slug ? `no vetted facts for ${slug}` : "not one of our uploaded Shorts"}, skipped.`);
      continue;
    }
    if (ours(t) || state.handled(t.id) || (mode === "draft" && state.drafted(t.id))) continue;
    if (t.replies.some(ours)) {
      if (mode === "live") state.markHandled(t.id);
      continue; // already answered in this thread
    }
    if (!t.canReply) {
      if (mode === "live") state.markHandled(t.id);
      continue;
    }
    // Caps first: a comment that could not be answered anyway is left for a later run before any paid model call.
    const usedVideo = Math.max(state.repliesToday(slug), ytToday(slug)) + (mode === "live" ? 0 : postedHere.get(slug) ?? 0);
    const usedDay = Math.max(state.repliesToday(), ytToday()) + (mode === "live" ? 0 : replies);
    // A comment on an open vote that is not in the tally yet is still read, so a cap never loses a vote. Its reply waits.
    // It is read once: when it holds no vote, capKey remembers that until the cap resets, so waiting costs no second model call.
    const looked = state.handled(capKey(t.id)) || state.drafted(capKey(t.id));
    const countOnly = !!openVote(reel) && !looked && !state.hasVote(voteKey(reel.slug, "youtube"), t.id);
    const capped = replies >= MAX_PER_RUN || usedDay >= config.dailyCap;
    if (capped) {
      if (!capLogged) console.log(`  ${replies >= MAX_PER_RUN ? "run" : "daily"} cap reached: the rest waits for a later run (retry later).`);
      capLogged = true;
      if (!voteSlugs.size) break;
      if (!countOnly) continue;
    }
    if (usedVideo >= config.perReelDailyCap && !countOnly) continue;
    const who = t.authorChannelId ?? t.author;
    ctx.recentReplies = threads.filter((x) => x.videoId === t.videoId).flatMap((x) => x.replies.filter(ours).map((r) => r.text)).slice(-20);
    const d = applyVote(state, reel, "youtube", asVote(t), await decide({ reel, username: who }, t.text, ctx));
    if (d.decision === "reply" && (capped || usedVideo >= config.perReelDailyCap)) {
      if (d.ownerReview && mode !== "dry-run") state.addReview({ at: new Date().toISOString(), reel: slug, mediaId: t.videoId, commentId: t.id, username: t.author, text: t.text, category: d.category, reason: `${d.reason} | its line waits for the cap` });
      ungive(reel.slug, who, d);
      if (mode === "live") state.markHandled(capKey(t.id));
      else if (mode === "draft") state.markDrafted(capKey(t.id));
      continue;
    }
    let row = d;
    if (d.decision === "reply" && d.category === "app_question") {
      const appUsed = appToday() + (mode === "live" ? 0 : appHere);
      if (appAlreadyFor(t.videoId, who) || appUsed >= APP_DAILY) {
        row = { ...d, decision: "skip", reply_text: "", reason: appUsed >= APP_DAILY ? `app reply limit: ${APP_DAILY} a day (more reads as channel spam)` : "app reply limit: this commenter already got one under this Short", ownerReview: true };
      }
    }
    printRow(slug, t, row);
    if (row.ownerReview && mode !== "dry-run") {
      state.addReview({ at: new Date().toISOString(), reel: slug, mediaId: t.videoId, commentId: t.id, username: t.author, text: t.text, category: row.category, reason: row.reason });
    }
    if (row.decision !== "reply") {
      if (!row.retry && mode === "live") state.markHandled(t.id);
      if (!row.retry && mode === "draft") state.markDrafted(t.id);
      continue;
    }
    if (mode !== "live") {
      if (mode === "draft") {
        state.addReview({ at: new Date().toISOString(), reel: slug, mediaId: t.videoId, commentId: t.id, username: t.author, text: t.text, category: "proposed_reply", reason: `draft (${row.category}, ${row.source}): "${row.reply_text}"` });
        state.markDrafted(t.id);
      }
      replies++;
      postedHere.set(slug, (postedHere.get(slug) ?? 0) + 1);
      if (row.category === "app_question") {
        appHere++;
        appGivenHere.add(`${t.videoId}|${who}`);
      }
      continue;
    }
    try {
      if (await ownReplyInThread(t.id, me.id)) {
        console.log(`    thread already has our reply on YouTube: skipped.`);
        ungive(reel.slug, t.authorChannelId ?? t.author, row);
        state.markHandled(t.id);
        continue;
      }
      await replyToComment(t.id, row.reply_text);
      if (row.category === "app_question") appGivenHere.add(`${t.videoId}|${who}`);
      replies++;
      state.countReply(slug);
      state.saveBoundaries(ctx.boundaries);
      state.markHandled(t.id);
      t.replies.push({ id: `local-${t.id}`, text: row.reply_text, author: me.title, authorChannelId: me.id, publishedAt: new Date().toISOString() });
    } catch (e) {
      console.error(`    ! reply failed (retried next run): ${(e as Error).message}`);
      ungive(reel.slug, t.authorChannelId ?? t.author, row);
      if (e instanceof QuotaError) break;
    }
  }
  for (const slug of voteSlugs) console.log(voteSummary(slug, "youtube", state.votes(voteKey(slug, "youtube"))));
  const q = quotaUsed();
  console.log(`\nDone. ${mode === "live" ? "Posted" : mode === "draft" ? "Drafted" : "Would post"} ${replies} replies. Owner list pending: ${state.pendingReview().length}. Model calls: ${ctx.modelCalls}. Budget: ${ledgerSummary()}. YouTube quota (Pacific ${q.day}): ${q.units} units.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
