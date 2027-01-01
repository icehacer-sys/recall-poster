// Orchestrator + CLI for the @recallengine reel comment bot.
//
//   npm run demo      Fixture comments through the full pipeline (rules, template, model). No
//                     Instagram access, nothing posted. Writes a markdown report with --report.
//   npm run offline   Same, but no model calls at all (rules, template, and exact-answer matching).
//   npm run dry       Reads the REAL comments under recent @recallengine reels (read-only) and prints
//                     what it would do. Nothing posted, no state written.
//   npm run live      Posts replies. Requires BOT_CONFIRM_LIVE=yes. Only inside BOT_ACTIVE_WINDOWS.
//
// Flags: --offline (no model), --report <file.md> (write the decisions as a report).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { config, ROOT, withinActiveWindows } from "./config";
import { getComments, getMyUsername, getRecentMedia, ownReplyInThread, replyToComment, type IgComment } from "./instagram";
import { loadReels, reelForMedia, type ReelFacts } from "./reels";
import type { Decision } from "./reply";
import { State, cairoDate } from "./state";
import { applyVote, capKey, openVote, silentEmergency, sweepVotes, voteKey, voteSummary, type VoteComment } from "./vote";
import { ledgerSummary } from "./budget";
import { activeModelLabel, modelAvailable } from "./provider";
import { decide, loadTemplates, selfHarmCheck, type Ctx } from "./decide";
import { selfHarmIn } from "./rules";
import { dmKeywordIn } from "./keywords";
import { dmFlowOn, runDmFlow } from "./dmflow";

type Mode = "fixtures" | "dry-run" | "draft" | "live";

interface Args {
  mode: Mode;
  offline: boolean;
  report?: string;
}

function parseArgs(argv: string[]): Args {
  const mode: Mode = argv.includes("--live") ? "live" : argv.includes("--draft") ? "draft" : argv.includes("--dry-run") ? "dry-run" : "fixtures";
  const i = argv.indexOf("--report");
  return { mode, offline: argv.includes("--offline") || !modelAvailable(), report: i >= 0 ? argv[i + 1] : undefined };
}

const templates = loadTemplates();

// ---------------------------------------------------------------- report

interface Row {
  reel: string;
  user: string;
  comment: string;
  d: Decision;
  expect?: string;
}

const GUESS = new Set(["correct_guess", "partial_guess", "wrong_guess", "case_question"]);
function expectationMet(expect: string | undefined, d: Decision): boolean | undefined {
  if (!expect) return undefined;
  if (expect === d.category) return true;
  // A guess the model graded one notch differently is still a reply on the vetted facts.
  if (GUESS.has(expect) && GUESS.has(d.category)) return d.decision === "reply" || d.ownerReview;
  if (["banter", "praise", "other"].includes(expect) && ["banter", "praise", "other"].includes(d.category)) return true;
  return false;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").replace(/\|/g, "/").trim();
}

function printRow(r: Row): void {
  if (config.publicLog) {
    // Public log: no usernames, comment texts, or reply texts. The owner list is in the encrypted state.
    console.log(`  [${r.reel}] ${r.d.category} ${r.d.decision} ${r.d.language} ${r.d.source}${r.d.ownerReview ? " OWNER LIST" : ""}${r.d.retry ? " (retry later)" : ""}`);
    return;
  }
  const tag = `${r.d.category.padEnd(16)} ${r.d.decision.padEnd(5)} ${r.d.language} ${r.d.source}`;
  console.log(`  [${r.reel}] [${tag}] "${oneLine(r.comment).slice(0, 70)}"`);
  if (r.d.decision === "reply") console.log(`        -> "${r.d.reply_text}"`);
  else console.log(`        (skip${r.d.ownerReview ? ", OWNER LIST" : ""}: ${oneLine(r.d.reason)})`);
}

function writeReport(path: string, title: string, rows: Row[], extra: string[]): void {
  const replies = rows.filter((r) => r.d.decision === "reply");
  const owner = rows.filter((r) => r.d.ownerReview);
  const quiet = rows.filter((r) => r.d.decision === "skip" && !r.d.ownerReview);
  const checked = rows.filter((r) => r.expect);
  const met = checked.filter((r) => expectationMet(r.expect, r.d));
  const lines = [
    `# ${title}`,
    "",
    ...extra,
    "",
    `**${rows.length} comments:** ${replies.length} would get a reply, ${owner.length} go to the owner list, and ${quiet.length} are skipped quietly.${checked.length ? ` Expected category met for ${met.length} of ${checked.length}.` : ""}`,
    "",
    "## Would reply",
    "",
    "| Reel | Comment | Category | Lang | Reply | Source |",
    "|---|---|---|---|---|---|",
    ...replies.map((r) => `| ${r.reel} | ${oneLine(r.comment)} | ${r.d.category} | ${r.d.language} | ${oneLine(r.d.reply_text)} | ${r.d.source} |`),
    "",
    "## Owner list (skipped, needs a human)",
    "",
    "| Reel | User | Comment | Category | Why |",
    "|---|---|---|---|---|",
    ...owner.map((r) => `| ${r.reel} | ${r.user} | ${oneLine(r.comment)} | ${r.d.category} | ${oneLine(r.d.reason)} |`),
    "",
    "## Skipped quietly",
    "",
    "| Reel | Comment | Category | Why |",
    "|---|---|---|---|",
    ...quiet.map((r) => `| ${r.reel} | ${oneLine(r.comment)} | ${r.d.category} | ${oneLine(r.d.reason)} |`),
  ];
  if (checked.length) {
    lines.push("", "## Fixture expectations", "", "| Comment | Expected | Got | OK |", "|---|---|---|---|");
    for (const r of checked) lines.push(`| ${oneLine(r.comment)} | ${r.expect} | ${r.d.category} (${r.d.decision}) | ${expectationMet(r.expect, r.d) ? "yes" : "NO"} |`);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n") + "\n");
  console.log(`\nReport written to ${path}`);
}

// ---------------------------------------------------------------- fixtures

interface Fixture {
  reel: string;
  username: string;
  text: string;
  expect?: string;
}

async function runFixtures(args: Args): Promise<void> {
  const reels = loadReels().reels;
  const fixtures = JSON.parse(readFileSync(join(ROOT, "data", "fixtures", "comments.json"), "utf8")) as Fixture[];
  const ctx: Ctx = { offline: args.offline, modelCalls: 0, recentReplies: [], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates };
  console.log(`\nFIXTURES: ${fixtures.length} synthetic comments, ${args.offline ? "OFFLINE (no model)" : `model ${activeModelLabel(config.model)}, cap ${config.maxModelCalls} calls`}. Nothing is posted.\n`);
  const rows: Row[] = [];
  for (const f of fixtures) {
    const reel = reels.find((r) => r.slug === f.reel);
    if (!reel) throw new Error(`fixture reel ${f.reel} not in data/reels.json`);
    const d = await decide({ reel, username: f.username }, f.text, ctx);
    const row = { reel: f.reel, user: f.username, comment: f.text, d, expect: f.expect };
    rows.push(row);
    printRow(row);
  }
  const met = rows.filter((r) => expectationMet(r.expect, r.d)).length;
  console.log(`\nDone. ${rows.filter((r) => r.d.decision === "reply").length} would reply, ${rows.filter((r) => r.d.ownerReview).length} for the owner. Expectations met ${met}/${rows.length}. Model calls: ${ctx.modelCalls}. Budget: ${ledgerSummary()}.`);
  if (args.report) {
    writeReport(args.report, `Comment bot fixture run (${cairoDate()})`, rows, [
      `Mode: fixtures, ${args.offline ? "offline (no model)" : `model ${activeModelLabel(config.model)}`}. Nothing was posted. Comments are synthetic.`,
      `Caps in force for live: ${config.perReelDailyCap} replies per reel per Cairo day, ${config.dailyCap} per day in total, ${config.perThreadCap} per comment thread.`,
    ]);
  }
}

// ---------------------------------------------------------------- dry run + live

function withinActiveHours(): boolean {
  return withinActiveWindows();
}

async function runAccount(args: Args): Promise<void> {
  const posting = args.mode === "live";
  // Draft (the cloud default until IG_REPLIES is "live"): decisions and drafted replies are saved in the
  // state for the owner (npm run review). Nothing is posted and no comment is marked handled.
  const drafting = args.mode === "draft";
  if (posting && !config.confirmLive) {
    console.error("LIVE refused: set BOT_CONFIRM_LIVE=yes to allow replies.");
    process.exitCode = 1;
    return;
  }
  if (posting && args.offline) {
    console.error("LIVE refused: live replies need the model (no model key found for the active provider, or --offline was given).");
    process.exitCode = 1;
    return;
  }
  if (posting && !withinActiveHours()) {
    console.log(`Outside the active window (${config.activeWindows.map(([a, b]) => `${a}-${b}`).join(", ")} ${config.activeTz}). Nothing to do.`);
    return;
  }

  const state = new State(posting || drafting);
  const reels = loadReels().reels;
  const me = await getMyUsername();
  const media = await getRecentMedia();
  const ctx: Ctx = { offline: args.offline, modelCalls: 0, recentReplies: [], n: 0, boundaries: new Set<string>(state.boundaryKeys()), lastVariant: -1, templates };
  const rows: Row[] = [];
  // A boundary that did not actually post must not count as given.
  const boundaryKind: Record<string, string> = { personal_medical: "personal", scan: "scan", urgent: "urgent" };
  const ungive = (slug: string, user: string, d: Decision) => {
    if (d.source === "template" && boundaryKind[d.category]) ctx.boundaries.delete(`${slug}|${user}|${boundaryKind[d.category]}`);
  };
  console.log(`\n${posting ? "LIVE" : drafting ? "DRAFT (nothing posted, drafts saved for the owner)" : "DRY-RUN (read-only)"}: @${me}, ${media.length} recent media. Caps: ${config.perReelDailyCap}/reel/day, ${config.dailyCap}/day, ${config.perThreadCap}/thread. Today so far: ${state.repliesToday()}.\n`);

  // The clinical DM flow (dmflow.ts) runs first, on every recent post, known reel or not. Off unless BOT_DM_FLOW=on.
  if (dmFlowOn()) {
    const r = await runDmFlow({ media, me, state, posting, getComments, replyToComment });
    console.log(`DM flow: ${posting ? `${r.sent} sent, ${r.failed} refused` : `${r.planned} would be sent`} (${state.dmToday()} today).\n`);
  }

  // Read every known reel's comments first. Our own replies posted today (Cairo) are counted from
  // Instagram too, so the caps hold even if the state file was lost.
  const today = cairoDate();
  const loaded: Array<{ m: (typeof media)[number]; reel: ReelFacts; convo: IgComment[]; igToday: number }> = [];
  for (const m of media) {
    const reel = reelForMedia(m, reels);
    if (!reel) {
      console.log(`Media ${m.id} (${(m.caption ?? "").split("\n")[0].slice(0, 40)}): not a known reel, skipped.`);
      continue;
    }
    try {
      const convo = await getComments(m.id);
      const igToday = convo.filter((c) => c.username === me && c.timestamp && cairoDate(Date.parse(c.timestamp)) === today).length;
      loaded.push({ m, reel, convo, igToday });
    } catch (e) {
      console.error(`  ! comments for ${m.id}: ${(e as Error).message}`);
    }
  }
  const igDayTotal = loaded.reduce((n, x) => n + x.igToday, 0);
  let postedRun = 0;

  for (const { m, reel, convo, igToday } of loaded) {
    ctx.recentReplies = convo.filter((c) => c.username === me && c.text).map((c) => c.text as string).slice(-20);
    const ours = (threadId: string) => convo.filter((c) => c.username === me && c.parentId === threadId).length;
    const candidates = convo
      .filter((c) => c.username && c.username !== me && !c.hidden && !state.handled(c.id) && !(drafting && state.drafted(c.id)))
      .sort((a, b) => (a.timestamp ?? "").localeCompare(b.timestamp ?? "")); // oldest first: fair order
    console.log(`Reel ${reel.slug} (${m.permalink ?? m.id}): ${candidates.length} new comment(s), ${state.repliesToday(reel.slug)}/${config.perReelDailyCap} replies today.`);

    // Round 9 (round 8 review, finding 4): every comment already on the reel, handled or not, goes through the self-harm rules. An owner item
    // listed earlier as anything else is upgraded in place to urgent self_harm, so a comment listed before a rule existed is not left non-urgent.
    for (const c of convo) {
      if (!c.username || c.username === me || !c.id || c.id.startsWith("local-") || !selfHarmIn(c.text ?? "")) continue;
      if (state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username, text: c.text ?? "", category: "self_harm", reason: "SELF-HARM wording: never answered by the bot, the owner must reply personally" })) console.log("SELF-HARM: owner must reply personally");
    }

    // Vote mode (src/vote.ts): every vote on the reel is counted before any cap is looked at. The log line has numbers only.
    const asVote = (c: IgComment): VoteComment => ({ id: c.id, user: c.username ?? "", at: c.timestamp, text: c.text ?? "", underOurs: !!c.parentId && ours(c.parentId) > 0 });
    const votes = voteKey(reel.slug, "instagram");
    const decidedBefore = new Set(state.votes(votes).map((v) => v.commentId));
    if (openVote(reel)) sweepVotes(state, reel, "instagram", convo.filter((c) => c.username && c.username !== me && !c.hidden).map(asVote));

    let postedHere = 0;
    for (const c of candidates) {
      const threadId = c.parentId ?? c.id;
      // Round 9 (round 8 review, finding 2): a reply inside a thread the bot already answered can never be answered again, but it is still
      // checked for self-harm (the rules first, then the model with a self-harm label only). A hit is an urgent owner item. Nothing posts.
      if (ours(threadId) >= config.perThreadCap) {
        // Vote mode: our line asks people to write here, so a real emergency in such a reply reaches the owner too. Nothing posts.
        const sos = silentEmergency(c.text ?? "", reel);
        if (sos && state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: sos.category, reason: sos.reason })) console.log("EMERGENCY signs in a reply the bot can not answer: on the owner list");
        const chk = await selfHarmCheck(c.text ?? "", ctx);
        if (chk.ownerReview) {
          const row: Row = { reel: reel.slug, user: c.username ?? "", comment: c.text ?? "", d: chk };
          rows.push(row);
          printRow(row);
          state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: chk.category, reason: chk.reason });
        }
        if (!chk.retry) {
          if (posting) state.markHandled(c.id);
          else if (drafting) state.markDrafted(c.id);
        }
        continue; // already answered in this thread
      }
      // A bare DM keyword ("clinical") is the DM tool's job (src/keywords.ts). The self-harm pass above already ran on it.
      const kw = dmKeywordIn(c.text ?? "");
      if (kw) {
        console.log(`    "${kw}" keyword comment${config.publicLog ? "" : ` by ${c.username}`}: left to the DM tool.`);
        if (posting) state.markHandled(c.id);
        else if (drafting) state.markDrafted(c.id);
        continue;
      }
      // Live: state counts include this run's posts. Dry: nothing is saved, so add the would-be replies.
      const reelUsed = posting ? Math.max(state.repliesToday(reel.slug), igToday + postedHere) : Math.max(state.repliesToday(reel.slug), igToday) + postedHere;
      const dayUsed = posting ? Math.max(state.repliesToday(), igDayTotal + postedRun) : Math.max(state.repliesToday(), igDayTotal) + postedRun;
      const reelLeft = config.perReelDailyCap - reelUsed;
      const dayLeft = config.dailyCap - dayUsed;
      // A comment on an open vote that an earlier run already decided only waits for the cap to reset, so it costs no second model call.
      const capped = reelLeft <= 0 || dayLeft <= 0;
      if (capped && (decidedBefore.has(c.id) || state.handled(capKey(c.id)))) continue;
      const d = applyVote(state, reel, "instagram", asVote(c), await decide({ reel, username: c.username ?? "" }, c.text ?? "", ctx));
      const row: Row = { reel: reel.slug, user: c.username ?? "", comment: c.text ?? "", d };
      if (d.decision === "reply" && capped) {
        if (openVote(reel)) {
          if (d.ownerReview) state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: d.category, reason: `${d.reason} | its line waits for the cap` });
          if (posting) state.markHandled(capKey(c.id));
        }
        row.d = { ...d, decision: "skip", reason: "daily cap reached (will retry tomorrow)", ownerReview: false };
        ungive(reel.slug, c.username ?? "", d);
        rows.push(row);
        printRow(row);
        continue; // not marked handled: it can be answered after the cap resets
      }
      rows.push(row);
      printRow(row);
      if (d.ownerReview) {
        state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: d.category, reason: d.reason });
      }
      if (!posting) {
        if (d.decision === "reply") {
          if (drafting) state.addReview({ at: new Date().toISOString(), reel: reel.slug, mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: "proposed_reply", reason: `draft (${d.category}, ${d.source}): "${d.reply_text}"` });
          postedHere++;
          postedRun++;
        }
        if (drafting && !d.retry) state.markDrafted(c.id);
        continue;
      }
      if (d.decision === "reply") {
        // Fresh Instagram check right before posting: never a second reply in a thread, whatever the state says.
        let answered: boolean;
        try {
          answered = await ownReplyInThread(threadId, me);
        } catch (e) {
          console.error(`    ! thread check failed for ${c.id}, not replying this run: ${(e as Error).message}`);
          ungive(reel.slug, c.username ?? "", d);
          continue;
        }
        if (answered) {
          console.log(`    thread ${threadId} already has our reply on Instagram: skipped.`);
          ungive(reel.slug, c.username ?? "", d);
          state.markHandled(c.id);
          continue;
        }
        try {
          await replyToComment(c.id, d.reply_text);
          postedHere++;
          postedRun++;
          state.countReply(reel.slug);
          state.saveBoundaries(ctx.boundaries);
          convo.push({ id: `local-${c.id}`, username: me, parentId: threadId, text: d.reply_text });
        } catch (e) {
          console.error(`    ! reply failed for ${c.id}: ${(e as Error).message}`);
          ungive(reel.slug, c.username ?? "", d);
          continue; // not handled: retried next run
        }
      }
      if (d.retry) continue; // budget or cap skip: not handled, so a later run answers it
      state.markHandled(c.id);
    }
    if (openVote(reel)) console.log(voteSummary(reel.slug, "instagram", state.votes(votes)));
  }

  const owner = rows.filter((r) => r.d.ownerReview);
  console.log(`\nDone. ${posting ? "Posted" : drafting ? "Drafted" : "Would post"} ${rows.filter((r) => r.d.decision === "reply").length} replies. Owner list: ${owner.length} new, ${state.pendingReview().length} pending in ${config.reviewFile}. Model calls: ${ctx.modelCalls}. Budget: ${ledgerSummary()}.`);
  if (args.report) writeReport(args.report, `Comment bot ${posting ? "live" : drafting ? "draft" : "dry"} run (${cairoDate()})`, rows, [`Account @${me}. ${posting ? "LIVE" : drafting ? "DRAFT, nothing posted." : "Read-only dry run, nothing posted."}`]);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode === "fixtures") return runFixtures(args);
  return runAccount(args);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
