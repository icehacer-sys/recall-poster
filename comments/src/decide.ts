// One comment -> one decision, shared by the Instagram bot (index.ts) and the YouTube bot
// (yt-run.ts): rules first, then the approved templates, then the model, then the guards in
// reply.ts. Moved out of index.ts unchanged (28 Oct 2026) so both platforms use the same safety path.

import { readFileSync } from "node:fs";
import { config } from "./config";
import { factLines, type ReelFacts } from "./reels";
import { appIntent, detectLang, healthOrDangerIn, isPersonalStory, medicalContentIn, medicalReplyGate, reelTerms, requestsPersonalAdvice, ruleCheck, type Lang } from "./rules";
import { modelBroken, modelDecide, offlineDecide, ruleDecision, type Category, type Decision, type Platform } from "./reply";
import { budgetBlock } from "./budget";
import { cleanReply } from "./clean";
import { praiseModeOutcome, type PraisePools } from "./praise";

type Approved<T> = { approved: boolean } & T;
type AppTemplates = Record<"en" | "ar", Approved<{ price: string[]; where: string[] }>>;
export interface Templates {
  app_question: AppTemplates;
  /** YouTube wording: the link lives on the channel page, never in a reply (Shorts comment links are dead text). */
  youtube_app_question?: AppTemplates;
  boundary: Record<"personal" | "scan" | "urgent", Record<"en" | "ar", Approved<{ text: string }>>>;
  /** Round 7: praise-mode thanks lines. Each line has its own approved flag and only approved lines post. */
  praise?: PraisePools;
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
function boundaryReply(kind: "personal" | "scan" | "urgent", category: Category, lang: Lang, who: Who, reason: string, ctx: Ctx): Decision {
  const key = `${who.reel.slug}|${who.username}|${kind}`;
  const line = ctx.templates.boundary[kind][lang];
  if (ctx.boundaries.has(key)) return ruleDecision(category, lang, `${reason} | boundary already given to this commenter on this reel`, true);
  if (!line?.approved) return ruleDecision(category, lang, `${reason} | ${lang === "ar" ? "Arabic" : "this"} boundary line awaits owner approval: "${line?.text ?? ""}"`, true);
  const cleaned = cleanReply(line.text);
  if (!cleaned.ok) return ruleDecision(category, lang, `${reason} | boundary line cannot be written without punctuation (${cleaned.why})`, true);
  ctx.boundaries.add(key);
  return { decision: "reply", category, language: lang, reply_text: cleaned.text, reason: `${reason} | approved boundary line`, source: "template", ownerReview: true };
}

export async function decide(who: Who, text: string, ctx: Ctx, priorExchange?: { commenter: string; bot: string }): Promise<Decision> {
  const { reel } = who;
  const lang = detectLang(text);
  const rt = reelTerms(reel);
  const hit = ruleCheck(text, reel);
  // Round 7 (owner order 2 Dec 2026): a self-harm comment is never answered by the bot in any mode. No model call, no emergency line,
  // no personal line, no template. It is an urgent owner-list item. The comment text stays out of this line (public logs are redacted).
  if (hit?.category === "self_harm") {
    console.log("SELF-HARM: owner must reply personally");
    return ruleDecision("self_harm", lang, hit.reason, true);
  }
  if (hit?.category === "app_question") return appReply(lang, text, ctx);
  if (hit?.boundary) return boundaryReply(hit.boundary, hit.category, lang, who, hit.reason, ctx);
  if (hit) return ruleDecision(hit.category, lang, hit.reason, hit.ownerReview);
  if (text.trim().length < config.minCommentLength) return ruleDecision("other", lang, "too short", false);

  if (ctx.offline) return offlineDecide(reel, text, lang, ctx.n++);
  const blocked = ctx.modelCalls >= config.maxModelCalls ? `model call cap (${config.maxModelCalls}) reached for this run` : modelBroken ? `model unavailable this run (${modelBroken.slice(0, 60)})` : budgetBlock();
  if (blocked) return { ...ruleDecision("other", lang, `${blocked}: retried on a later run`, false), retry: true };
  ctx.modelCalls++;
  let d = await modelDecide({ reel, comment: text, lang, recentReplies: ctx.recentReplies, priorExchange, personalStory: isPersonalStory(text), platform: ctx.platform });
  // threads-bot reply.ts: personal_medical gets the boundary only with an explicit request.
  // Without one it is skipped (threads-bot rechecks once first; we skip straight away).
  if (d.category === "personal_medical") {
    d = requestsPersonalAdvice(text)
      ? boundaryReply("personal", "personal_medical", lang, who, `model: ${d.reason}`, ctx)
      // Review 2 Dec 2026 (finding F): the MODEL held this one, so the report must not blame the rules.
      : { ...ruleDecision("personal_medical", lang, `no explicit advice request, never a boundary or advice: ${d.reason}`, true), source: "model" };
  }
  // Review 2 Dec 2026 (finding B): a model that sees an emergency the rules missed gives the commenter the approved
  // emergency line (the same line as a rule hit) and always lists it for the owner. Before this the model could only skip.
  // Round 8 (review 2 Dec 2026, finding 5): the line posts only when the rules also see a health or danger word in the comment.
  // A model label on an insult, a slogan, or flirting becomes an owner item and nothing posts.
  if (d.category === "urgent" && d.source === "model") {
    d = healthOrDangerIn(text)
      ? boundaryReply("urgent", "urgent", lang, who, `model: ${d.reason}`, ctx)
      : { ...ruleDecision("urgent", lang, `model labelled this urgent but the rules see no health or danger word, so no emergency line is posted: ${d.reason}`, true), source: "model" };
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
  // Banter and praise still post, but only with no medical term, drug, number, or advice in the reply.
  if (!config.praiseOnly && d.decision === "reply" && d.source === "model" && (d.category === "banter" || d.category === "praise")) {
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
    const out = praiseModeOutcome(d.category, text, ctx.templates.praise, ctx.recentReplies, rt);
    d = out.post
      ? { decision: "reply", category: d.category, language: out.lang, reply_text: out.text, reason: `approved praise line (the model only classified this as ${d.category})`, source: "template", ownerReview: false }
      : { ...d, decision: "skip", reply_text: "", reason: `model reply held for the owner (BOT_MODEL_REPLIES=praise): ${out.why}. Draft: "${d.reply_text}"`, ownerReview: true };
    if (d.decision === "reply") ctx.recentReplies.push(d.reply_text);
  }
  if (d.decision === "reply" && d.source === "model") ctx.recentReplies.push(d.reply_text);
  return d;
}
