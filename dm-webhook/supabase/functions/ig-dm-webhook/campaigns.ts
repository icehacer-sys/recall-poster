// Campaigns: which comment or DM keyword starts which DM flow (dm-webhook/campaigns.json, SPEC.md section 2).
// loadCampaigns() validates the file. If it finds any error the engine refuses to act.
// No Deno APIs here: Node tests import this file directly.

export type Mode = "link" | "gate";

export interface Opener {
  text: string;
  quick_reply: string;
  style: "text" | "quick_reply";
}
export interface ExtraButton {
  title: string;
  url: string;
}
export interface LinkSpec {
  url: string;
  /** What {link} becomes in every message: a clean link with no scheme (DMs never carry the tracked /go link). */
  display: string;
  button: string;
  text: string;
  /** Optional further link buttons after the first (the validator keeps the total at MAX_BUTTONS). */
  extra_buttons?: ExtraButton[];
}
export interface Texts {
  follow_retry: string;
  soft_follow_ask: string;
  opt_out_confirm: string;
  year_question: string;
}
export interface Variant {
  id: string;
  weight: number;
  opener?: Opener;
  private_reply?: string;
  link_text?: string;
}
export interface Campaign {
  id: string;
  active: boolean;
  keywords: string[];
  match: "bare" | "contains";
  /** How a DM or story reply must hold the keyword. Optional in the file, "contains" when missing. A brand word such as
   * "recall" uses "bare" so a message that only mentions the brand (a support question) does not start the flow. */
  dm_match: "bare" | "contains";
  scope: { media: "all" | string[] };
  mode: Mode;
  /** When one comment holds the keywords of several active campaigns the higher number wins. Optional in the file, 0 when missing. */
  priority: number;
  public_replies: string[];
  /** The link-mode first message. Must hold {link} once: it becomes link.display. */
  private_reply: string;
  opener: Opener;
  link: LinkSpec;
  voice_note_url: string;
  followup: { delay_minutes: number; text: string; only_if_not_clicked: boolean };
  ask_year: boolean;
  texts: Texts;
  variants: Variant[];
}

export const MAX_MESSAGE_BYTES = 1000; // Meta's limit for one text message
export const MAX_FIRST_MESSAGE_CHARS = 120;
export const MAX_TITLE_CHARS = 20; // button and quick-reply titles
export const MAX_BUTTONS = 2;
export const MAX_FOLLOWUP_MINUTES = 22 * 60; // later than this the follow-up would miss the 23-hour window

/** Year quick replies (gate mode with ask_year). Payload YEAR:<n>, YEAR:0 for "not a medical student". */
export const YEAR_CHOICES: Array<{ title: string; payload: string }> = [
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ title: `سنة ${n}`, payload: `YEAR:${n}` })),
  { title: "مش طالب طب", payload: "YEAR:0" },
];

const enc = new TextEncoder();
export const bytes = (s: string) => enc.encode(s).length;
export const chars = (s: string) => Array.from(s).length;
export const emojiCount = (s: string) => (s.match(/\p{Extended_Pictographic}/gu) ?? []).length;
export const questionCount = (s: string) => (s.match(/[?؟]/g) ?? []).length;

/** Arabic-Indic and Persian digits become Latin digits (٣٠ك is 30ك). */
function latinDigits(t: string): string {
  return t.replace(/[\u0660-\u0669]/g, (d) => String(d.codePointAt(0)! - 0x660)).replace(/[\u06F0-\u06F9]/g, (d) => String(d.codePointAt(0)! - 0x6f0));
}

/** Same normalisation as comments/src/keywords.ts (NFKC, lower case, letters and digits only), plus Latin digits. */
export function bare(text: string): string {
  return latinDigits(text.normalize("NFKC"))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Words for "contains" matching: the same normalisation, split on anything that is not a letter or digit. */
function words(text: string): string[] {
  return latinDigits(text.normalize("NFKC"))
    .toLowerCase()
    .replace(/\p{M}+/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

// ---- keyword matching. The same rules live in comments/src/keywords.ts (keep them in step: both run
// dm-webhook/test/keyword-cases.json). A keyword hit is one word that is a campaign keyword, or a Latin keyword
// of 6+ letters with one typo (an edit distance of 1).

/** Words a short "keyword only" comment may hold besides the keyword (owner list, 16 Dec 2026). Folded like foldAr(). */
const FILLER_WORDS = ["عايز", "عاوز", "ابعت", "ابعتلي", "ابعتهولي", "ممكن", "اللينك", "لينك", "link", "please", "pls", "plz", "send", "me", "the", "تم", "done"];
/** Our own @handle (a mention or tag). "@recallengine_x" and other accounts are not removed. */
const OWN_HANDLE = /@recallengine\b/gi;
const FILLER_PHRASES = ["لو سمحت"];
const MAX_FILLER_TOKENS = 8;
const MIN_TYPO_LENGTH = 6; // "clinic" must not match a typo of a 5-letter word

/** Arabic for word compare: no marks or tatweel, one alef, one ya. */
function foldAr(t: string): string {
  return latinDigits(t.normalize("NFKC"))
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي");
}
const FILLERS = new Set(FILLER_WORDS.map(foldAr));

/** Words of a text: lower case, marks removed, split on anything that is not a letter or digit (emoji and punctuation drop out). */
function tokens(text: string): string[] {
  const raw = foldAr(text)
    .replace(/\p{M}+/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  // "30 K" is the word 30k: a number followed by a one-letter word joins into one.
  // "recall engine" is the brand name recallengine: the two words join into one (owner, 17 Dec 2026).
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "recall" && raw[i + 1] === "engine") {
      out.push("recallengine");
      i++;
      continue;
    }
    if (/^\p{N}+$/u.test(raw[i]) && i + 1 < raw.length && /^\p{L}$/u.test(raw[i + 1])) out.push(raw[i++ ] + raw[i]);
    else out.push(raw[i]);
  }
  return out;
}

/** True when a and b are one insert, one delete, or one substitution apart (never equal). */
export function oneEditApart(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  return s.slice(i) === l.slice(i + 1);
}

const isLatinWord = (t: string) => /^[a-z]+$/.test(t);

/** One word against one keyword: the same word, or (Latin keyword of 6+ letters) one typo away. */
function tokenIsKeyword(token: string, keyword: string): boolean {
  const k = foldAr(bare(keyword));
  if (!k) return false;
  if (token === k) return true;
  return isLatinWord(k) && k.length >= MIN_TYPO_LENGTH && isLatinWord(token) && oneEditApart(token, k);
}

/** "bare": the text is only the keyword (plus emoji, punctuation, or the filler words). "contains": a keyword appears as a whole word. */
export function keywordMatches(text: string, keyword: string, how: "bare" | "contains", allowed: string[] = []): boolean {
  // A mention or tag of our own account ("@recallengine") is not a keyword: with the handle removed a bare
  // "@recallengine" is empty and matches nothing, while "Recall Engine" (the brand written out) still does.
  text = text.replace(OWN_HANDLE, " ");
  if (how === "bare") {
    const b = bare(text);
    if (!b) return false;
    if (b === bare(keyword)) return true;
    if (words(keyword).length !== 1) return false;
    let t = tokens(text).join(" ");
    for (const ph of FILLER_PHRASES) t = ` ${t} `.split(` ${tokens(ph).join(" ")} `).join(" ").trim();
    const parts = t.split(" ").filter(Boolean);
    if (!parts.length || parts.length > MAX_FILLER_TOKENS) return false;
    const hit = parts.some((p) => tokenIsKeyword(p, keyword));
    // allowed: keywords of the other campaigns (one comment may name two, for example "clinical 30K").
    const other = allowed.filter((a) => words(a).length === 1);
    return hit && parts.every((p) => tokenIsKeyword(p, keyword) || FILLERS.has(p) || other.some((a) => tokenIsKeyword(p, a)));
  }
  const k = words(keyword);
  if (!k.length) return false;
  const t = tokens(text);
  if (k.length === 1) return t.some((w) => tokenIsKeyword(w, keyword));
  const kt = tokens(keyword);
  for (let i = 0; i + kt.length <= t.length; i++) if (kt.every((w, j) => t[i + j] === w)) return true;
  return false;
}

export function inScope(c: Campaign, mediaId: string | null, shortcode?: string | null): boolean {
  if (c.scope.media === "all") return true;
  if (!mediaId && !shortcode) return false;
  return c.scope.media.some((m) => m === mediaId || (!!shortcode && m === shortcode));
}

/** Higher priority first, then campaigns scoped to the post before "all" campaigns. The sort is stable. */
function ranked(live: Campaign[]): Campaign[] {
  return [...live].sort((a, b) => b.priority - a.priority || Number(b.scope.media !== "all") - Number(a.scope.media !== "all"));
}

/** Every keyword of the other campaigns, active or not: one comment may name two ("clinical 30K"). */
const othersKeywords = (list: Campaign[], c: Campaign) => list.filter((o) => o !== c).flatMap((o) => o.keywords);

/**
 * A comment: the highest priority wins, then campaigns scoped to this post win over "all" campaigns. The campaign's
 * own match rule applies. The keywords of the other campaigns (even inactive ones) count as allowed words for a bare
 * match, so "clinical 30K" reaches clinical while 30k is off and 30k once it is on. One comment never gets two replies.
 */
export function matchComment(list: Campaign[], text: string, mediaId: string | null, shortcode?: string | null): Campaign | null {
  const live = ranked(list.filter((c) => c.active && inScope(c, mediaId, shortcode)));
  return live.find((c) => c.keywords.some((k) => keywordMatches(text, k, c.match, othersKeywords(list, c)))) ?? null;
}

/** The bot forwards the keyword it matched (bare) and the post's shortcode. Find the campaign that owns it for this post. */
export function matchKeyword(list: Campaign[], keyword: string, mediaId: string | null, shortcode?: string | null): Campaign | null {
  const live = ranked(list.filter((c) => c.active && inScope(c, mediaId, shortcode)));
  return live.find((c) => c.keywords.some((k) => bare(k) === bare(keyword))) ?? null;
}

/** A DM or story reply (for example "ابعتلي clinical"): whole-word match against every active campaign. The highest priority wins. */
export function matchDm(list: Campaign[], text: string): Campaign | null {
  const live = list.filter((c) => c.active);
  const allowed = list.flatMap((c) => c.keywords);
  return ranked(live).find((c) => c.keywords.some((k) => keywordMatches(text, k, c.dm_match ?? "contains", allowed))) ?? null;
}

/** Stable A/B pick: the same key always gets the same variant. Null when the campaign has none. */
export function pickVariant(c: Campaign, key: string): Variant | null {
  if (!c.variants.length) return null;
  const total = c.variants.reduce((s, v) => s + v.weight, 0);
  let h = 0x811c9dc5;
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  let slot = h % total;
  for (const v of c.variants) {
    if (slot < v.weight) return v;
    slot -= v.weight;
  }
  return c.variants[c.variants.length - 1];
}

/** Public replies that may be used. Gate mode drops any that says the link is already in the messages. */
export function usablePublicReplies(c: Campaign): string[] {
  return c.mode === "gate" ? c.public_replies.filter((r) => !r.includes("لينك")) : c.public_replies;
}

/** The link button template's buttons: the main one, then link.extra_buttons. The validator holds the total to MAX_BUTTONS. */
export function linkButtons(c: Campaign, url: string): Array<{ type: "web_url"; url: string; title: string }> {
  return [{ type: "web_url", url, title: c.link.button }, ...(c.link.extra_buttons ?? []).map((b) => ({ type: "web_url" as const, url: b.url, title: b.title }))];
}

/** The extra buttons' links as shown in a text message (no scheme), for the text-only fallback. */
export function extraLinkDisplays(c: Campaign): string[] {
  return (c.link.extra_buttons ?? []).map((b) => b.url.replace(/^https:\/\//, ""));
}

// ---------------------------------------------------------------- validation

const ID = /^[a-z0-9_-]{1,40}$/;
const VARIANT_ID = /^[A-Za-z0-9_-]{1,20}$/;
const MEDIA = /^([0-9]{5,40}|[A-Za-z0-9_-]{5,40})$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isHttps = (v: unknown) => typeof v === "string" && /^https:\/\/[^\s]+$/.test(v);
/** Instagram sends audio attachments only as aac, m4a, wav, or mp4 (Meta's messaging docs). The file itself is checked by Meta. */
const AUDIO_URL = /^https:\/\/[^\s?#]+\.(aac|m4a|wav|mp4)([?#][^\s]*)?$/i;

function allowKeys(o: Record<string, unknown>, keys: string[], where: string, errors: string[]) {
  for (const k of Object.keys(o)) if (!k.startsWith("_") && !keys.includes(k)) errors.push(`${where}: unknown key "${k}"`);
}

/** Owner style rules (16 Dec 2026) for one message with {link} already filled. Returns the problems found. */
export function styleProblems(text: string): string[] {
  const out: string[] = [];
  if (/[,،]/.test(text)) out.push("has a comma");
  // A period is fine only inside a URL, a domain like recallengine.app, or an @handle.
  const noDots = text
    .replace(/https?:\/\/\S+/gi, " ")
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:app|com|net|org|io|co|me|ly)\b(?:\/\S*)?/gi, " ")
    .replace(/@[A-Za-z0-9_.]+/g, " ");
  if (noDots.includes(".")) out.push("has a period outside a URL, domain, or @handle");
  // An emoji ends its line: nothing but more emoji may follow it.
  for (const line of text.split("\n")) {
    const rest = line.replace(/[\p{Extended_Pictographic}\uFE0F\u200D\p{Emoji_Modifier}\s]+$/u, "");
    if (/\p{Extended_Pictographic}/u.test(rest)) {
      out.push("has text after an emoji on the same line");
      break;
    }
  }
  const folded = foldAr(text);
  if (folded.includes("دكتور")) out.push("says «دكتور»");
  if (/انا\s+مصطفي|انا\s+مصطفى/.test(folded)) out.push("says «أنا مصطفى» (only the voice note says who he is)");
  return out;
}

function message(v: unknown, where: string, errors: string[], opts: { allowEmpty?: boolean; extraBytes?: number; display?: string } = {}): string {
  if (typeof v !== "string") {
    errors.push(`${where}: must be text`);
    return "";
  }
  if (!v.trim() && !opts.allowEmpty) errors.push(`${where}: must not be empty`);
  const size = bytes(v) + (opts.extraBytes ?? 0);
  if (size > MAX_MESSAGE_BYTES) errors.push(`${where}: ${size} bytes, over the ${MAX_MESSAGE_BYTES}-byte limit`);
  for (const p of styleProblems(v.split("{link}").join(opts.display ?? "recallengine.app/x"))) errors.push(`${where}: style rule: ${p}`);
  return v;
}

function title(v: unknown, where: string, errors: string[]): string {
  if (typeof v !== "string" || !v.trim()) {
    errors.push(`${where}: must be a non-empty title`);
    return "";
  }
  if (chars(v) > MAX_TITLE_CHARS) errors.push(`${where}: ${chars(v)} characters, over the ${MAX_TITLE_CHARS}-character title limit`);
  return v;
}

function privateReply(v: unknown, where: string, errors: string[], display: string): string {
  const s = message(v, where, errors, { extraBytes: bytes(display) - bytes("{link}"), display });
  if (s && s.split("{link}").length !== 2) errors.push(`${where}: must contain {link} exactly once`);
  return s;
}

function opener(v: unknown, where: string, errors: string[], display: string): Opener {
  if (!isObj(v)) {
    errors.push(`${where}: must be an object`);
    return { text: "", quick_reply: "", style: "text" };
  }
  allowKeys(v, ["text", "quick_reply", "style"], where, errors);
  const text = message(v.text, `${where}.text`, errors, { display });
  if (chars(text) > MAX_FIRST_MESSAGE_CHARS) errors.push(`${where}.text: ${chars(text)} characters, over the ${MAX_FIRST_MESSAGE_CHARS}-character first-message limit`);
  if (emojiCount(text) > 1) errors.push(`${where}.text: ${emojiCount(text)} emoji, at most 1`);
  if (questionCount(text) > 1) errors.push(`${where}.text: ${questionCount(text)} questions, at most 1`);
  if (/https?:|www\.|\{link\}/i.test(text)) errors.push(`${where}.text: the first message must not carry a link`);
  const quick = title(v.quick_reply, `${where}.quick_reply`, errors);
  if (v.style !== "text" && v.style !== "quick_reply") errors.push(`${where}.style: must be "text" or "quick_reply"`);
  return { text, quick_reply: quick, style: v.style === "quick_reply" ? "quick_reply" : "text" };
}

function campaign(raw: unknown, i: number, errors: string[]): Campaign | null {
  const at = `campaigns[${i}]`;
  if (!isObj(raw)) {
    errors.push(`${at}: must be an object`);
    return null;
  }
  const where = typeof raw.id === "string" ? `campaign "${raw.id}"` : at;
  allowKeys(raw, ["id", "active", "priority", "keywords", "match", "dm_match", "scope", "mode", "public_replies", "private_reply", "opener", "link", "voice_note_url", "followup", "ask_year", "texts", "variants"], where, errors);
  const e0 = errors.length;

  if (typeof raw.id !== "string" || !ID.test(raw.id)) errors.push(`${where}: id must match ${ID}`);
  if (typeof raw.active !== "boolean") errors.push(`${where}: active must be true or false`);
  const keywords = Array.isArray(raw.keywords) ? raw.keywords : [];
  if (!keywords.length || !keywords.every((k) => typeof k === "string" && bare(k))) errors.push(`${where}: keywords must be a non-empty list of words`);
  const bares = keywords.map((k) => bare(String(k)));
  if (new Set(bares).size !== bares.length) errors.push(`${where}: two keywords normalise to the same word`);
  if (raw.priority !== undefined && !(Number.isInteger(raw.priority) && Math.abs(raw.priority as number) <= 1000)) errors.push(`${where}: priority must be a whole number from -1000 to 1000 (or left out for 0)`);
  if (raw.match !== "bare" && raw.match !== "contains") errors.push(`${where}: match must be "bare" or "contains"`);
  if (raw.dm_match !== undefined && raw.dm_match !== "bare" && raw.dm_match !== "contains") errors.push(`${where}: dm_match must be "bare" or "contains" (or left out)`);
  const scope = isObj(raw.scope) ? raw.scope : null;
  if (scope) allowKeys(scope, ["media"], `${where}.scope`, errors);
  const media = scope?.media;
  if (!(media === "all" || (Array.isArray(media) && media.length > 0 && media.every((m) => typeof m === "string" && MEDIA.test(m))))) errors.push(`${where}: scope.media must be "all" or a list of media ids or shortcodes`);
  if (raw.mode !== "link" && raw.mode !== "gate") errors.push(`${where}: mode must be "link" or "gate"`);

  const replies = Array.isArray(raw.public_replies) ? raw.public_replies : [];
  if (replies.length < 3 || replies.length > 5) errors.push(`${where}: public_replies needs 3 to 5 lines`);
  const link = isObj(raw.link) ? raw.link : null;
  const display = typeof link?.display === "string" ? link.display : "";
  replies.forEach((r, j) => message(r, `${where}.public_replies[${j}]`, errors, { display }));
  if (raw.mode === "gate" && !replies.some((r) => typeof r === "string" && !r.includes("لينك"))) errors.push(`${where}: gate mode needs a public reply that does not say the link is in the messages`);

  privateReply(raw.private_reply, `${where}.private_reply`, errors, display);
  const op = opener(raw.opener, `${where}.opener`, errors, display);

  if (!link) errors.push(`${where}.link: must be an object`);
  else {
    allowKeys(link, ["url", "display", "button", "text", "extra_buttons"], `${where}.link`, errors);
    if (!isHttps(link.url)) errors.push(`${where}.link.url: must be an https URL`);
    if (typeof link.display !== "string" || !/^[A-Za-z0-9.-]+\.[a-z]{2,}(\/[A-Za-z0-9_\-./]*)?$/.test(link.display)) errors.push(`${where}.link.display: must be the link as shown in a message (a domain and path with no https://)`);
    title(link.button, `${where}.link.button`, errors);
    if (link.extra_buttons !== undefined) {
      if (!Array.isArray(link.extra_buttons)) errors.push(`${where}.link.extra_buttons: must be a list`);
      else {
        link.extra_buttons.forEach((b, j) => {
          const bw = `${where}.link.extra_buttons[${j}]`;
          if (!isObj(b)) return void errors.push(`${bw}: must be an object`);
          allowKeys(b, ["title", "url"], bw, errors);
          title(b.title, `${bw}.title`, errors);
          if (!isHttps(b.url)) errors.push(`${bw}.url: must be an https URL`);
        });
        if (1 + link.extra_buttons.length > MAX_BUTTONS) errors.push(`${where}.link: ${1 + link.extra_buttons.length} buttons, at most ${MAX_BUTTONS}`);
      }
    }
    message(link.text, `${where}.link.text`, errors, { display });
    if (typeof link.text === "string" && link.text.split("{link}").length > 2) errors.push(`${where}.link.text: {link} at most once`);
  }
  if (!(raw.voice_note_url === "" || (isHttps(raw.voice_note_url) && AUDIO_URL.test(raw.voice_note_url as string)))) errors.push(`${where}.voice_note_url: must be empty or an https URL to an .aac, .m4a, .wav, or .mp4 file (Instagram's audio formats, 25 MB at most)`);

  const f = isObj(raw.followup) ? raw.followup : null;
  if (!f) errors.push(`${where}.followup: must be an object`);
  else {
    allowKeys(f, ["delay_minutes", "text", "only_if_not_clicked"], `${where}.followup`, errors);
    if (!(Number.isInteger(f.delay_minutes) && (f.delay_minutes as number) >= 1 && (f.delay_minutes as number) <= MAX_FOLLOWUP_MINUTES)) errors.push(`${where}.followup.delay_minutes: must be a whole number from 1 to ${MAX_FOLLOWUP_MINUTES}`);
    message(f.text, `${where}.followup.text`, errors, { allowEmpty: true, display });
    if (typeof f.only_if_not_clicked !== "boolean") errors.push(`${where}.followup.only_if_not_clicked: must be true or false`);
  }
  if (typeof raw.ask_year !== "boolean") errors.push(`${where}.ask_year: must be true or false`);

  const t = isObj(raw.texts) ? raw.texts : null;
  if (!t) errors.push(`${where}.texts: must be an object`);
  else {
    allowKeys(t, ["follow_retry", "soft_follow_ask", "opt_out_confirm", "year_question"], `${where}.texts`, errors);
    for (const k of ["follow_retry", "soft_follow_ask", "opt_out_confirm", "year_question"]) message(t[k], `${where}.texts.${k}`, errors, { display });
    if (link && typeof link.text === "string" && typeof t.soft_follow_ask === "string") message(`${link.text}\n${t.soft_follow_ask}`, `${where}.link.text plus texts.soft_follow_ask`, errors, { display });
    // Owner, 17 Dec 2026: the link message carries one emoji, even with the soft follow line added.
    if (link && typeof link.text === "string" && typeof t.soft_follow_ask === "string" && emojiCount(`${link.text}\n${t.soft_follow_ask}`) > 1) errors.push(`${where}.link.text plus texts.soft_follow_ask: ${emojiCount(`${link.text}\n${t.soft_follow_ask}`)} emoji, at most 1`);
  }

  const variants = Array.isArray(raw.variants) ? raw.variants : null;
  if (!variants) errors.push(`${where}.variants: must be a list (empty for none)`);
  const vids = new Set<string>();
  (variants ?? []).forEach((v, j) => {
    const vw = `${where}.variants[${j}]`;
    if (!isObj(v)) return void errors.push(`${vw}: must be an object`);
    allowKeys(v, ["id", "weight", "opener", "private_reply", "link_text"], vw, errors);
    if (typeof v.id !== "string" || !VARIANT_ID.test(v.id) || vids.has(v.id)) errors.push(`${vw}.id: must be a unique short id`);
    else vids.add(v.id);
    if (!(Number.isInteger(v.weight) && (v.weight as number) >= 1 && (v.weight as number) <= 100)) errors.push(`${vw}.weight: must be a whole number from 1 to 100`);
    if (v.opener !== undefined) opener(v.opener, `${vw}.opener`, errors, display);
    if (v.private_reply !== undefined) privateReply(v.private_reply, `${vw}.private_reply`, errors, display);
    if (v.link_text !== undefined) message(v.link_text, `${vw}.link_text`, errors, { display });
  });

  if (errors.length > e0) return null;
  const c = raw as unknown as Campaign;
  if (linkButtons(c, String(link?.url ?? "")).length > MAX_BUTTONS) errors.push(`${where}: more than ${MAX_BUTTONS} buttons`);
  return { ...c, opener: op, priority: typeof raw.priority === "number" ? raw.priority : 0, dm_match: raw.dm_match === "bare" ? "bare" : "contains" };
}

/** Parse and check campaigns.json. Any error means no campaigns: the engine then does nothing. */
export function loadCampaigns(raw: unknown): { campaigns: Campaign[]; errors: string[] } {
  const errors: string[] = [];
  if (!isObj(raw) || !Array.isArray(raw.campaigns)) return { campaigns: [], errors: ['campaigns.json must be { "campaigns": [ ... ] }'] };
  allowKeys(raw, ["campaigns"], "campaigns.json", errors);
  const list: Campaign[] = [];
  raw.campaigns.forEach((r, i) => {
    const c = campaign(r, i, errors);
    if (c) list.push(c);
  });
  const ids = new Set<string>();
  for (const c of list) {
    if (ids.has(c.id)) errors.push(`campaign "${c.id}": the id is used twice`);
    ids.add(c.id);
  }
  // Two active campaigns may not claim the same keyword on the same posts.
  const live = list.filter((c) => c.active);
  for (let a = 0; a < live.length; a++)
    for (let b = a + 1; b < live.length; b++) {
      const A = live[a];
      const B = live[b];
      const overlap = A.scope.media === "all" || B.scope.media === "all" || A.scope.media.some((m) => (B.scope.media as string[]).includes(m));
      const shared = A.keywords.map(bare).filter((k) => B.keywords.map(bare).includes(k));
      if (overlap && shared.length) errors.push(`campaigns "${A.id}" and "${B.id}" both claim "${shared[0]}" on the same posts`);
    }
  return errors.length ? { campaigns: [], errors } : { campaigns: list, errors };
}
