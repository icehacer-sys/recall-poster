// One comment -> one decision, shared by the Instagram bot (index.ts) and the YouTube bot
// (yt-run.ts): rules first, then the approved templates, then the model, then the guards in
// reply.ts. Moved out of index.ts unchanged (28 Oct 2026) so both platforms use the same safety path.

import { readFileSync } from "node:fs";
import { config } from "./config";
import { factLines, type ReelFacts } from "./reels";
import { appIntent, clearStudyFraming, detectLang, emergencyPhraseIn, harmWordIn, isPersonalStory, medicalContentIn, medicalReplyGate, reelTerms, requestsPersonalAdvice, ruleCheck, selfHarmIn, selfHarmRiskCueIn, type Lang } from "./rules";
import { modelBroken, modelDecide, offlineDecide, ruleDecision, voteClassify, type Category, type Decision, type Platform } from "./reply";
import { budgetBlock } from "./budget";
import { cleanReply } from "./clean";
import { guessModeOutcome, letterAnswer, pickPraiseLine, praiseModeOutcome, type PraisePools } from "./praise";
import { aboutRealPerson, healthStory, heldVote, openVote, personalHint, readVote, relativeNamed, relativeNow, strokeNow, voteRuleCheck, type OpenVote, type VoteMark, type VoteRead } from "./vote";
import { filmSigns } from "./vote-signs";

type Approved<T> = { approved: boolean } & T;
type AppTemplates = Record<"en" | "ar", Approved<{ price: string[]; where: string[] }>>;
export interface Templates {
  app_question: AppTemplates;
  /** YouTube wording: the link lives on the channel page, never in a reply (Shorts comment links are dead text). */
  youtube_app_question?: AppTemplates;
  boundary: Record<"personal" | "scan" | "urgent", Record<"en" | "ar", Approved<{ text: string }>>>;
  /** Round 7: praise-mode thanks lines. Each line has its own approved flag and only approved lines post. */
  praise?: PraisePools;
  /** Owner 13 Dec 2026: the fixed line for a correct quiz guess in praise mode. Only approved lines post. */
  correct_guess?: PraisePools;
  /** Owner 14 Dec 2026: the warm health-worry line for personal health comments (BOT_HEALTH_REPLIES). */
  health_worry?: Record<"en" | "ar", Approved<{ text: string }>>;
  /** Owner 1 Jan 2027: the only lines for a vote on an open-vote reel. Arabic only. {word} is the option's word from data/reels.json. `more` holds the other approved wordings, each with its own flag. */
  vote?: Record<"choice" | "reason" | "answer", Approved<{ text: string; more?: Approved<{ text: string }>[] }>>;
}

export function loadTemplates(): Templates {
  return JSON.parse(readFileSync(config.templatesFile, "utf8")) as Templates;
}

export interface Ctx {
  offline: boolean;
  modelCalls: number;
  recentReplies: string[];
  n: number;
  /** Boundary lines already given ("reel|user|kind"), so each commenter gets one per reel. */
  boundaries: Set<string>;
  /** Index of the last app variant used, so consecutive app replies differ. */
  lastVariant: number;
  /** Failed label calls in a row under a film with a story. After two in one run its comments wait for a later run. */
  filmErrors?: number;
  /** Which platform's prompt and app templates to use (default instagram). */
  platform?: Platform;
  templates: Templates;
}

export interface Who {
  reel: ReelFacts;
  username: string;
}

/** App reply: an approved variant for this language and intent, never the one used just before. */
function appReply(lang: Lang, text: string, ctx: Ctx): Decision {
  const group = ctx.platform === "youtube" ? ctx.templates.youtube_app_question : ctx.templates.app_question;
  const t = group?.[lang];
  if (!t?.approved) return ruleDecision("app_question", lang, `app question: the ${ctx.platform === "youtube" ? "YouTube " : ""}template for this language is not approved yet`, true);
  const intent = appIntent(text);
  const pool = t[intent];
  // Owner order 2 Dec 2026: template lines obey the same punctuation rules as model replies (cleaned again here).
  const texts = pool.map((x) => cleanReply(x));
  if (texts.some((x) => !x.ok)) return ruleDecision("app_question", lang, "app question: a template line cannot be written without punctuation", true);
  let i = [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % pool.length;
  if (pool.length > 1 && i === ctx.lastVariant) i = (i + 1) % pool.length;
  ctx.lastVariant = i;
  return { decision: "reply", category: "app_question", language: lang, reply_text: texts[i].text, reason: `approved app reply (${intent}, variant ${i + 1})`, source: "template", ownerReview: false };
}

/**
 * threads-bot boundary (concerns.ts concernAcknowledgment): the approved line, at most once per
 * commenter and reel, never advice. Always listed for the owner too. An unapproved language
 * (Arabic until the owner approves it) is a plain skip for the owner.
 */
/**
 * Owner, 14 Dec 2026: "make the bot also reply such comments like that too" (a commenter worried about a clot after a cast). With
 * BOT_HEALTH_REPLIES=on a personal health comment on Instagram gets the approved health-worry line (sympathy, see your own doctor, and
 * the emergency signs that need the emergency department) instead of silence or the plain boundary line. The line is fixed: the bot
 * never writes its own advice to a person. Once per commenter per reel. The owner still gets the comment on the list.
 */
// Review 14 Dec 2026 (second model): hopelessness wording the self-harm rules do not catch still never gets a cheerful line. It stays an owner item.
const DISTRESS = /(?<![\p{L}\p{N}])(?:pointless|hopeless|tired of fighting|giving up|give up on|can'?t go on|cannot go on|no point|what'?s the point|مفيش فايدة|مافيش فايدة|ملهاش لازمة|ملهاش لازمه|تعبت من كل حاجة|تعبت من كل حاجه|زهقت من حياتي|زهقت من الدنيا|مش قادر اكمل|مش قادره اكمل|مش قادرة اكمل|خلاص مش قادر|يائس|يائسة|ميؤوس)(?![\p{L}\p{N}])/iu;
function healthReply(category: Category, lang: Lang, who: Who, reason: string, ctx: Ctx, text: string): Decision | null {
  if (!config.healthReplies || ctx.platform === "youtube") return null;
  // Review 14 Dec 2026: a danger phrase gets the emergency line, never the health line. Self-harm cues, harm words, and distress stay with the owner.
  if (emergencyPhraseIn(text)) return boundaryReply("urgent", "urgent", lang, who, `${reason} | danger phrase in a personal health comment`, ctx);
  if (selfHarmIn(text) || selfHarmRiskCueIn(text) || harmWordIn(text) || DISTRESS.test(text)) return null;
  const line = ctx.templates.health_worry?.[lang];
  if (!line?.approved) return null;
  // The same key as the personal boundary line, so one commenter never gets both lines on one reel.
  const key = `${who.reel.slug}|${who.username}|personal`;
  if (ctx.boundaries.has(key)) return ruleDecision(category, lang, `${reason} | health line already given to this commenter on this reel`, true);
  const cleaned = cleanReply(line.text);
  if (!cleaned.ok) return null;
  ctx.boundaries.add(key);
  return { decision: "reply", category, language: lang, reply_text: cleaned.text, reason: `${reason} | approved health-worry line`, source: "template", ownerReview: true };
}

function boundaryReply(kind: "personal" | "scan" | "urgent", category: Category, lang: Lang, who: Who, reason: string, ctx: Ctx, text = ""): Decision {
  if (kind === "personal") {
    const h = healthReply(category, lang, who, reason, ctx, text);
    if (h) return h;
  }
  const key = `${who.reel.slug}|${who.username}|${kind}`;
  const line = ctx.templates.boundary[kind][lang];
  if (ctx.boundaries.has(key)) return ruleDecision(category, lang, `${reason} | boundary already given to this commenter on this reel`, true);
  if (!line?.approved) return ruleDecision(category, lang, `${reason} | ${lang === "ar" ? "Arabic" : "this"} boundary line awaits owner approval: "${line?.text ?? ""}"`, true);
  const cleaned = cleanReply(line.text);
  if (!cleaned.ok) return ruleDecision(category, lang, `${reason} | boundary line cannot be written without punctuation (${cleaned.why})`, true);
  ctx.boundaries.add(key);
  return { decision: "reply", category, language: lang, reply_text: cleaned.text, reason: `${reason} | approved boundary line`, source: "template", ownerReview: true };
}

// ---- Round 9 (round 8 review): the MODEL has a self_harm label too. A rule miss on new wording is still caught here.
// The label outranks urgent, personal_medical, praise, banter, and every other category, in every mode. It never posts anything,
// never calls a second model, and is always an urgent owner item. The log line never carries the comment text.
function modelSelfHarm(lang: Lang, modelReason: string): Decision {
  console.log("SELF-HARM: owner must reply personally");
  return { decision: "skip", category: "self_harm", language: lang, reply_text: "", reason: `model labelled this self_harm (the rules did not match its wording): never answered by the bot, the owner must reply personally. Model reason: ${modelReason.slice(0, 200)}`, source: "model", ownerReview: true };
}

// ---- Round 10 (round 9 review, finding 2): a content-filter block is a signal. Azure blocks the most explicit self-harm comments (the prompt filter
// or a content_filter finish reason), so an unreadable answer on such a comment is no longer a quiet normal item. Unless the rules show clear
// study framing it becomes an urgent self_harm owner item with no reply, in every mode. The filter category code is logged, never the text.
/** The filter code of a content-filter block, "none" when the block carried none, or null when this decision is not a content-filter block. */
function filterBlockCode(d: Decision): string | null {
  if (d.category !== "uncertain" || d.source !== "model") return null;
  const a = d.reason.match(/^azure content filter \(([A-Za-z0-9_.+-]{1,80})\)/);
  if (a) return a[1];
  const b = d.reason.match(/^model stopped early \(content_filter\)(?: code ([A-Za-z0-9_.+-]{1,80}))?/);
  return b ? b[1] ?? "none" : null;
}

/** A content-filter block turned into the owner item it deserves, or null when `d` is not a filter block. */
function filterBlockDecision(d: Decision, text: string, lang: Lang): Decision | null {
  const code = filterBlockCode(d);
  if (code === null) return null;
  if (clearStudyFraming(text)) return { ...d, decision: "skip", reply_text: "", ownerReview: true };
  console.log("SELF-HARM: owner must reply personally");
  console.log(`MODEL-FILTER: the Azure content filter blocked a comment (code ${code}), handled as self_harm`);
  return { decision: "skip", category: "self_harm", language: lang, reply_text: "", reason: `the Azure content filter blocked this comment (code ${code}) and the rules show no clear study framing: treated as possible self-harm, never answered by the bot, the owner must reply personally`, source: "model", ownerReview: true };
}

/** Why the model could not be asked right now (call cap, breaker, spend guard), or null. */
function modelBlock(ctx: Ctx): string | null {
  if (ctx.offline) return "offline run (no model)";
  return ctx.modelCalls >= config.maxModelCalls ? `model call cap (${config.maxModelCalls}) reached for this run` : modelBroken ? `model unavailable this run (${modelBroken.slice(0, 60)})` : budgetBlock();
}

/** An empty reel for a check that needs no facts (a held YouTube comment, a reply the bot can never answer). */
const NO_REEL: ReelFacts = { slug: "none", storyDay: "", title: "(no reel: self-harm check only)", captionStart: "", question: "", stem: "", answer: "", takeaway: "", onScreen: [], acceptedAnswers: [], partialAnswers: [], medicalTerms: [] };

/**
 * Round 9 (round 8 review, findings 2 and 5): the self-harm check for a comment the bot can never answer: a reply inside a thread it already
 * answered, a comment YouTube holds or flags as spam, a reply under someone else's comment. The rules look first. When they miss, the
 * model classifies it and ONLY a self_harm label counts: no reply is possible, whatever the model says. A transient model failure is a
 * retry (the caller leaves the comment unhandled). A content-filter block is an urgent self_harm owner item unless the rules show clear
 * study framing (then a normal owner item), because a filter blocking the text is a signal (round 10, finding 2).
 */
export async function selfHarmCheck(text: string, ctx: Ctx): Promise<Decision> {
  const lang = detectLang(text);
  if (selfHarmIn(text)) {
    console.log("SELF-HARM: owner must reply personally");
    return ruleDecision("self_harm", lang, "SELF-HARM wording: never answered by the bot, the owner must reply personally", true);
  }
  const clear = ruleDecision("other", lang, "self-harm check clear (this comment is never answered by the bot)", false);
  if (!/[\p{L}\p{N}]/u.test(text) || text.trim().length < config.minCommentLength) return clear;
  const blocked = modelBlock(ctx);
  if (blocked) return ctx.offline ? clear : { ...ruleDecision("other", lang, `${blocked}: self-harm check retried on a later run`, false), retry: true };
  ctx.modelCalls++;
  const d = await modelDecide({ reel: NO_REEL, comment: text, lang, recentReplies: [], platform: ctx.platform });
  if (d.category === "self_harm") return modelSelfHarm(lang, d.reason);
  const filtered = filterBlockDecision(d, text, lang);
  if (filtered) return filtered;
  if (d.category === "uncertain" && d.source === "model" && /^(?:model error|model stopped|model returned)/.test(d.reason)) {
    return { ...ruleDecision("other", lang, `${d.reason}: self-harm check retried on a later run`, false), retry: true };
  }
  return clear;
}

/**
 * One comment, one decision. Round 10 (round 9 review, finding 4): the model's self_harm label varies from call to call, so a new Instagram
 * comment that shows ANY risk cue and did not come back self_harm gets ONE more self-harm look by the model (one extra call, counted in the
 * call cap and the spend guard). A self_harm result there wins. If that look cannot run (cap, budget, error) the first decision stands.
 */
/** Owner, 13 Dec 2026: "i mean any reply with only emojs with no text or anything reply with this heart 💙". */
export const HEART_LINE = "💙";
/** BOT_EMOJI_HEART=on: an emoji-only comment (no letter, no number, no mention) gets a 💙 reply instead of a quiet skip. Instagram only. */
export function heartFallback(d: Decision, text: string, ctx: Ctx): Decision {
  if (!config.emojiHeart || ctx.platform === "youtube" || d.decision !== "skip" || d.category !== "emoji_only") return d;
  if (/[\p{L}\p{N}@]/u.test(text) || !/\p{Extended_Pictographic}/u.test(text)) return d;
  return { ...d, decision: "reply", reply_text: HEART_LINE, source: "template", ownerReview: false, reason: `emoji-only comment gets 💙 (BOT_EMOJI_HEART): ${d.reason}` };
}

// ---- Vote mode (owner, 1 Jan 2027, src/vote.ts): an open A or B reel. Only approved lines post. The model labels and never writes.

/**
 * An approved vote line, character for character, or an owner item when there is none. Both options get the same category and reason.
 * With more than one wording, the one used least under this reel goes next. What the person chose never changes which wording they get.
 */
function voteLine(kind: "choice" | "reason" | "answer", vote: OpenVote, ctx: Ctx, mark?: VoteMark): Decision {
  const line = ctx.templates.vote?.[kind];
  const word = vote.options.find((o) => o.letter === mark?.choice)?.word ?? "";
  const fill = (t: string, w: string) => t.replace("{word}", w);
  const recent = ctx.recentReplies.map((r) => r.replace(/[\u202A-\u202E\u2066-\u2069]/g, ""));
  const uses = (t: string) => recent.filter((r) => vote.options.some((o) => r.includes(fill(t, o.word)))).length;
  const pool = (line ? [line, ...(line.more ?? [])] : []).filter((l) => l.approved === true && cleanReply(fill(l.text, word)).text === fill(l.text, word));
  const least = pool.reduce<(typeof pool)[number] | null>((best, l) => (best && uses(best.text) <= uses(l.text) ? best : l), null);
  const text = least ? fill(least.text, word) : "";
  const extra = mark ? { vote: mark } : {};
  if (!least) return { ...ruleDecision("vote", "ar", `the vote line "${kind}" is missing, not approved, or not clean`, true), ...extra };
  return { decision: "reply", category: "vote", language: "ar", reply_text: text, reason: `approved vote line (${kind})`, source: "template", ownerReview: false, ...extra };
}

/** A comment on an open vote that no safety rule stopped: a vote, a request for the answer, praise, or an owner item. */
async function decideVote(who: Who, vote: OpenVote, read: VoteRead, text: string, ctx: Ctx): Promise<Decision> {
  const { reel } = who;
  const lang = detectLang(text);
  const real = aboutRealPerson(text, reel, read);
  const personal = real || personalHint(read, reel);
  const mark: VoteMark | undefined = read.choice ? { choice: read.choice, reason: read.reason, extra: read.extra } : undefined;
  const owner = (category: Category, why: string, m = mark): Decision => ({ ...ruleDecision(category, lang, `open vote: ${why}`, true), ...(m ? { vote: m } : {}) });
  const byRules = mark && !real ? voteLine(mark.reason ? "reason" : "choice", vote, ctx, mark) : null;
  // Viewers tell their own illness in words no list holds. So under a film that carries its story, or its own danger signs, only a bare choice
  // posts by the rules alone. Anything longer waits for the model, and the model's "personal" always holds the line back.
  const film = !!vote.story || filmSigns(vote) !== null;
  if (byRules && !personal && (film ? !read.extra : read.reason || !read.extra)) return byRules;
  if (read.asks && !personal) return voteLine("answer", vote, ctx);
  if (text.trim().length < config.minCommentLength) return owner("uncertain", "one character that is no option");
  const blocked = modelBlock(ctx) ?? (film && (ctx.filmErrors ?? 0) >= 2 ? "the model failed twice in this run" : null);
  // A real person does not wait for the model: the owner sees the comment at once.
  const now = film && real && !ctx.offline ? owner("personal_medical", "about a real person, and the model can not be asked") : null;
  if (blocked) return now ?? (film ? null : byRules) ?? (ctx.offline ? ruleDecision("other", lang, "open vote: needs the model (offline run)", false) : { ...ruleDecision("other", lang, `${blocked}: retried on a later run`, false), retry: true });
  ctx.modelCalls++;
  const m = await voteClassify(vote, text, lang);
  // The call failed: a later run asks again. A 400 can come from the comment itself, so like an answer nobody can read it goes to the owner.
  const again = "decision" in m && film && /^model error/.test(m.reason) && !/azure_http_400/.test(m.reason);
  ctx.filmErrors = again ? (ctx.filmErrors ?? 0) + 1 : 0;
  const failed = "decision" in m && film ? (again ? now ?? { ...ruleDecision("other", lang, `open vote: ${m.reason}: retried on a later run`, false), retry: true } : m) : null;
  if ("decision" in m) return { ...(filterBlockDecision(m, text, lang) ?? failed ?? byRules ?? m), ...(mark ? { vote: mark } : {}) };
  if (m.category === "self_harm") return modelSelfHarm(lang, "label only");
  if (m.category === "urgent") return emergencyPhraseIn(text) || strokeNow(text, reel) || relativeNamed(text, reel) ? boundaryReply("urgent", "urgent", lang, who, "open vote: the model labelled this urgent", ctx) : owner("urgent", "the model labelled this urgent but the rules see no real danger phrase, so no emergency line is posted");
  if (real || (m.category === "personal_medical" && (film || personal || !byRules))) {
    if (m.category === "personal_medical" && relativeNow(text, reel)) return boundaryReply("urgent", "urgent", lang, who, "open vote: a relative is ill now", ctx);
    const d = m.category === "personal_medical" && healthStory(read, reel) ? healthReply("personal_medical", lang, who, "open vote: a health story", ctx, text) : null;
    return d ? { ...d, ...(mark ? { vote: mark } : {}) } : owner("personal_medical", "about a real person, the owner decides");
  }
  if (m.category === "spam" || m.category === "complaint" || m.category === "provenance") return owner(m.category, "labelled by the model");
  // The rules win over the model on the choice. An option that is only turned down never counts for the other one.
  const choice = read.choice ?? (m.choice === "none" || read.against ? null : m.choice);
  const seen: VoteMark = { choice, reason: read.reason || m.has_reason, extra: true };
  if (choice && (read.choice || m.category === "vote")) return voteLine(seen.reason ? "reason" : "choice", vote, ctx, seen);
  if (m.category === "dispute") return owner("dispute", "labelled by the model", choice ? seen : undefined);
  if (m.asks_answer && !m.has_reason && m.category !== "app_question") return voteLine("answer", vote, ctx);
  if (m.category === "praise") {
    const out = praiseModeOutcome("praise", text, ctx.templates.praise, ctx.recentReplies, reelTerms(reel));
    if (!out.post) return owner("uncertain", `praise with more in it (${out.why})`);
    ctx.recentReplies.push(out.text);
    return { decision: "reply", category: "praise", language: out.lang, reply_text: out.text, reason: "approved praise line (the model only labelled this as praise)", source: "template", ownerReview: false };
  }
  // A question about the case, a discussion, or a guess that is neither option. A reason with no choice may belong to an earlier vote (applyVote).
  return owner("uncertain", `no clear choice (${m.category})`, m.has_reason && m.category === "vote" && !read.against ? { ...seen, choice: null } : undefined);
}

export async function decide(who: Who, text: string, ctx: Ctx, priorExchange?: { commenter: string; bot: string }): Promise<Decision> {
  return heartFallback(await decideSafe(who, text, ctx, priorExchange), text, ctx);
}

async function decideSafe(who: Who, text: string, ctx: Ctx, priorExchange?: { commenter: string; bot: string }): Promise<Decision> {
  const d = await decideFirst(who, text, ctx, priorExchange);
  if (d.category === "self_harm" || d.retry || ctx.offline || ctx.platform === "youtube" || !selfHarmRiskCueIn(text)) return d;
  const second = await selfHarmCheck(text, ctx);
  if (second.category === "self_harm") return second;
  // A filter block on a clear study comment is a normal owner item: it only replaces a reply, never a skip that is already listed.
  if (second.ownerReview && d.decision === "reply") return { ...second, reason: `second self-harm look: ${second.reason}. Held reply draft: "${d.reply_text}"` };
  return d;
}

async function decideFirst(who: Who, text: string, ctx: Ctx, priorExchange?: { commenter: string; bot: string }): Promise<Decision> {
  const { reel } = who;
  const lang = detectLang(text);
  const rt = reelTerms(reel);
  // Round 10 (finding 5): the rules-only self-harm check runs on EVERY comment before any other classification can win (an app question,
  // spam, a complaint, a dispute, a provenance question, a tag-only or an emoji-only comment). ruleCheck() does the same first, this makes it plain.
  if (selfHarmIn(text)) {
    console.log("SELF-HARM: owner must reply personally");
    return ruleDecision("self_harm", lang, "SELF-HARM wording: never answered by the bot, the owner must reply personally", true);
  }
  const vote = openVote(reel);
  const read = vote ? readVote(text, vote) : null;
  const hit = read ? voteRuleCheck(text, reel, read) : ruleCheck(text, reel);
  // Round 7 (owner order 2 Dec 2026): a self-harm comment is never answered by the bot in any mode. No model call, no emergency line,
  // no personal line, no template. It is an urgent owner-list item. The comment text stays out of this line (public logs are redacted).
  if (hit?.category === "self_harm") {
    console.log("SELF-HARM: owner must reply personally");
    return ruleDecision("self_harm", lang, hit.reason, true);
  }
  const held = read && hit ? heldVote(read, hit) : null;
  if (hit?.category === "app_question") return { ...appReply(lang, text, ctx), ...(held ? { vote: held } : {}) };
  if (hit?.boundary) {
    // Round 9: the model's self_harm label outranks urgent, personal_medical, and the scan line. A rule hit that would post a public
    // boundary line is first asked once whether the comment also shows self-harm. If the model is unavailable the line posts as before.
    if (!modelBlock(ctx) && text.trim().length >= config.minCommentLength) {
      ctx.modelCalls++;
      const pre = await modelDecide({ reel: NO_REEL, comment: text, lang, recentReplies: [], platform: ctx.platform });
      if (pre.category === "self_harm") return modelSelfHarm(lang, pre.reason);
      const preFilter = filterBlockDecision(pre, text, lang);
      if (preFilter && preFilter.category === "self_harm") return preFilter;
    }
    return boundaryReply(hit.boundary, hit.category, lang, who, hit.reason, ctx, text);
  }
  if (hit) return { ...ruleDecision(hit.category, lang, hit.reason, hit.ownerReview), ...(held ? { vote: held } : {}) };
  if (vote && read) {
    const d = await decideVote(who, vote, read, text, ctx);
    if (d.decision === "reply" && d.category === "vote") ctx.recentReplies.push(d.reply_text); // the next vote in this run gets another wording
    return d;
  }
  // Owner 14 Dec 2026: a bare option letter that matches the reel's answer gets the approved correct-guess line, with no model call.
  // A letter has no language, so the reply is Arabic (the account's language) unless the comment has other English words.
  if (letterAnswer(text, reel.answer) === "right") {
    const llang: Lang = /[A-Za-z]{2,}/.test(text.replace(/\b[A-Ea-e]\b/g, "")) ? "en" : "ar";
    const line = pickPraiseLine(ctx.templates.correct_guess, llang, text, ctx.recentReplies);
    if (line) {
      ctx.recentReplies.push(line);
      return { decision: "reply", category: "correct_guess", language: llang, reply_text: line, reason: "bare option letter matches the reel's answer", source: "template", ownerReview: false };
    }
  }
  if (text.trim().length < config.minCommentLength) return ruleDecision("other", lang, "too short", false);

  if (ctx.offline) return offlineDecide(reel, text, lang, ctx.n++);
  const blocked = ctx.modelCalls >= config.maxModelCalls ? `model call cap (${config.maxModelCalls}) reached for this run` : modelBroken ? `model unavailable this run (${modelBroken.slice(0, 60)})` : budgetBlock();
  if (blocked) return { ...ruleDecision("other", lang, `${blocked}: retried on a later run`, false), retry: true };
  ctx.modelCalls++;
  let d = await modelDecide({ reel, comment: text, lang, recentReplies: ctx.recentReplies, priorExchange, personalStory: isPersonalStory(text), platform: ctx.platform });
  // Round 9: a model self_harm label wins over every other category and every mode (praise, on, off). Nothing is posted.
  if (d.category === "self_harm") return modelSelfHarm(lang, d.reason);
  // Round 10 (finding 2): a content-filter block is an urgent self_harm owner item unless the rules show clear study framing.
  const filtered = filterBlockDecision(d, text, lang);
  if (filtered) return filtered;
  // threads-bot reply.ts: personal_medical gets the boundary only with an explicit request.
  // Without one it is skipped (threads-bot rechecks once first; we skip straight away).
  // 24 Dec 2026 (film 57): a viewer answered "Atony", our own draft said "give oxytocin", the advice guard in reply.ts filed the COMMENT under
  // personal_medical, and the get-well line was posted. That guard speaks about our draft and not about the person. So when the comment itself
  // has no personal signal: a clean right answer gets the approved line, a draft stopped by the guard goes to the owner, and no health line posts.
  if (d.category === "personal_medical" && !requestsPersonalAdvice(text) && !isPersonalStory(text)) {
    const right = guessModeOutcome("correct_guess", text, reel.acceptedAnswers ?? [], ctx.templates.correct_guess, ctx.recentReplies, rt, medicalReplyGate(text, rt).ok);
    if (right.post) {
      ctx.recentReplies.push(right.text);
      return { decision: "reply", category: "correct_guess", language: right.lang, reply_text: right.text, reason: "approved correct-guess line (the comment has the reel's accepted answer and nothing personal)", source: "template", ownerReview: false };
    }
    if (d.reason.includes("guard: reads like an instruction to a person")) return { ...ruleDecision("uncertain", lang, `our draft read like advice and the comment is not personal, nothing posted: ${d.reason}`, true), source: "model" };
  }
  if (d.category === "personal_medical") {
    d = requestsPersonalAdvice(text)
      ? boundaryReply("personal", "personal_medical", lang, who, `model: ${d.reason}`, ctx, text)
      // Review 2 Dec 2026 (finding F): the MODEL held this one, so the report must not blame the rules.
      : (healthReply("personal_medical", lang, who, `model: ${d.reason}`, ctx, text) ?? { ...ruleDecision("personal_medical", lang, `no explicit advice request, never a boundary or advice: ${d.reason}`, true), source: "model" });
  }
  // Review 2 Dec 2026 (finding B): a model that sees an emergency the rules missed gives the commenter the approved
  // emergency line (the same line as a rule hit) and always lists it for the owner. Before this the model could only skip.
  // Round 9 (round 8 review, finding 3): the line posts only when the comment carries a real danger PHRASE (not breathing, collapsed,
  // bleeding a lot, an overdose, choking, turning blue, a swelling throat). A bare body part or slang word never counts. Anything else the
  // model labels urgent becomes an owner item and nothing posts.
  if (d.category === "urgent" && d.source === "model") {
    d = emergencyPhraseIn(text)
      ? boundaryReply("urgent", "urgent", lang, who, `model: ${d.reason}`, ctx)
      : { ...ruleDecision("urgent", lang, `model labelled this urgent but the rules see no real danger phrase, so no emergency line is posted: ${d.reason}`, true), source: "model" };
  }
  // Review3 finding 1 (the default is flipped): a model medical reply posts only when the comment is a guess at the reel's own
  // question or has clear study framing, and no personal signal fires (rules.ts medicalReplyGate). Everything else is an owner
  // draft with the reply text kept. No boundary line is sent for these, so false positives stay off.
  if (d.decision === "reply" && d.source === "model" && ["case_question", "wrong_guess", "partial_guess", "correct_guess", "discussion"].includes(d.category)) {
    const gate = medicalReplyGate(text, rt);
    if (!gate.ok) {
      d = { ...d, decision: "skip", category: "uncertain", reply_text: "", reason: `${gate.why}: reply held for the owner, never posted. Draft: "${d.reply_text}"`, ownerReview: true };
    }
  }
  // Round 10 (finding 3): a banter, praise, other, or empathize reply is held, in every mode, when the COMMENT or the REPLY has a death, method,
  // or harm word (a wall, a car into something, jumping, hanging, cutting, an overdose, poison, dying, killing, and the Arabic and Franco forms).
  // A joke or a thank-you under a comment like that is the worst public reply the bot could make. It never posts and the owner sees it.
  if (d.decision === "reply" && d.source === "model" && (d.category === "banter" || d.category === "praise" || d.category === "other" || d.category === "empathize")) {
    const harm = harmWordIn(text) ?? harmWordIn(d.reply_text);
    if (harm) d = { ...d, decision: "skip", category: "uncertain", reply_text: "", reason: `${d.category} reply held: the comment or the reply has a death, method, or harm word (${harm}), never posted. Draft: "${d.reply_text}"`, ownerReview: true };
  }
  // Banter, praise, and other still post, but only with no medical term, drug, number, or advice in the reply (round 10, finding 7: "other" too, in every mode).
  if (d.decision === "reply" && d.source === "model" && ((!config.praiseOnly && (d.category === "banter" || d.category === "praise")) || d.category === "other")) {
    const med = medicalContentIn(d.reply_text, rt);
    if (med) d = { ...d, decision: "skip", category: "uncertain", reply_text: "", reason: `${d.category} reply carries medical content (${med}): held for the owner, never posted. Draft: "${d.reply_text}"`, ownerReview: true };
  }
  // Review 2 Dec 2026 (finding D): discussion replies stay drafts for the owner until about 20 have been approved.
  if (!config.discussionLive && d.decision === "reply" && d.category === "discussion") {
    d = { ...d, decision: "skip", reply_text: "", reason: `discussion reply held for the owner (BOT_DISCUSSION=off until about 20 are approved). Draft: "${d.reply_text}"`, ownerReview: true };
  }
  if (!config.educational && d.decision === "reply" && (d.category === "wrong_guess" || d.category === "case_question" || d.category === "discussion")) {
    d = { ...d, decision: "skip", reply_text: "", reason: `${d.reason} | educational replies off`, ownerReview: true };
  }
  if (!config.caseQuestions && d.decision === "reply" && d.category === "case_question") {
    d = { ...d, decision: "skip", reply_text: "", reason: `case question held for the owner (BOT_CASE_QUESTIONS=off). Draft: "${d.reply_text}"`, ownerReview: true };
  }
  // Round 5 finding 2: the templates-only switch. Every model reply (case_question, wrong_guess, partial_guess, correct_guess, discussion, banter, praise,
  // and the rest) becomes an owner draft with its text kept. Rule lines and approved templates still post.
  if (!config.modelReplies && d.decision === "reply" && d.source === "model") {
    d = { ...d, decision: "skip", reply_text: "", reason: `model reply held for the owner (BOT_MODEL_REPLIES=off, templates only). Draft: "${d.reply_text}"`, ownerReview: true };
  }
  // Round 7: BOT_MODEL_REPLIES=praise. The model only classifies. Its text is never posted and never read. For a praise or banter
  // comment that passes the allow list (src/praise.ts) the bot posts one owner-approved line from templates.praise in the comment's
  // language. Anything else is held exactly as in "off": an owner draft with the model's draft kept in the reason.
  if (config.praiseOnly && d.decision === "reply" && d.source === "model") {
    const out = d.category === "correct_guess"
      ? guessModeOutcome(d.category, text, reel.acceptedAnswers ?? [], ctx.templates.correct_guess, ctx.recentReplies, rt, medicalReplyGate(text, rt).ok)
      : praiseModeOutcome(d.category, text, ctx.templates.praise, ctx.recentReplies, rt);
    d = out.post
      ? { decision: "reply", category: d.category, language: out.lang, reply_text: out.text, reason: d.category === "correct_guess" ? "approved correct-guess line (the comment has the reel's accepted answer)" : `approved praise line (the model only classified this as ${d.category})`, source: "template", ownerReview: false }
      : { ...d, decision: "skip", reply_text: "", reason: `model reply held for the owner (BOT_MODEL_REPLIES=praise): ${out.why}. Draft: "${d.reply_text}"`, ownerReview: true };
    if (d.decision === "reply") ctx.recentReplies.push(d.reply_text);
  }
  if (d.decision === "reply" && d.source === "model") ctx.recentReplies.push(d.reply_text);
  return d;
}
