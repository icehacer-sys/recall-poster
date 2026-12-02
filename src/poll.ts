// Instagram reel poll (caption add-on "poll_attachment"). Side-effect free: no env, no network, no file IO,
// so the publisher, the dry run, and the offline tests all share one set of rules.
//
// Meta rules (caption add-ons guide): 2 to 4 options, each 1 to 25 characters (emoji count as one), the
// serialized poll_attachment at most 200 characters, a non-empty caption that becomes the poll question,
// REELS only, Instagram API with Facebook Login only, not changeable after publishing.
// A poll problem is always a WARNING that drops the poll for that run. It never blocks the reel.

import type { ReelPoll } from "./types.js";

export const POLL_MIN_OPTIONS = 2;
export const POLL_MAX_OPTIONS = 4;
export const POLL_MAX_OPTION_CHARS = 25;
export const POLL_MAX_ATTACHMENT_CHARS = 200;
const MAX_CAPTION = 2200;

const TASHKEEL = /[\u064B-\u0652\u0670]/;
const EM_DASH = /\u2014/;

/** Length in user-perceived characters (grapheme clusters), so one emoji counts as one. */
export function graphemeLength(s: string): number {
  const SegmenterCtor = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(x: string): Iterable<unknown> } }).Segmenter;
  if (!SegmenterCtor) return [...s].length;
  let n = 0;
  for (const _ of new SegmenterCtor(undefined, { granularity: "grapheme" }).segment(s)) n++;
  return n;
}

export interface PollPlan {
  /** True when the poll will be sent. False means no poll this run (see warnings). */
  valid: boolean;
  /** Warnings to print. Empty when the reel has no poll or the poll is fine. */
  warnings: string[];
  question: string;
  options: string[];
  extended: boolean;
  /** The exact JSON string sent as poll_attachment (only when valid). */
  attachment?: string;
}

/** Validate a reel's optional poll. Never throws. `undefined` or `null` means the reel has no poll. */
export function planPoll(poll: ReelPoll | undefined | null, caption = ""): PollPlan | null {
  if (poll === undefined || poll === null) return null;
  const w: string[] = [];
  const raw = poll as unknown as Record<string, unknown>;
  const isObj = typeof raw === "object" && !Array.isArray(raw);
  const question = isObj && typeof raw.question === "string" ? raw.question : "";
  const options = isObj && Array.isArray(raw.options) ? (raw.options as unknown[]) : [];
  const extended = isObj && raw.extended === true;

  if (!isObj) w.push("poll is not an object");
  if (isObj && typeof raw.question !== "string") w.push("poll.question is missing or not text");
  else if (isObj && !question.trim()) w.push("poll.question is empty");
  if (/[\r\n]/.test(question)) w.push("poll.question must be one line");
  if (TASHKEEL.test(question)) w.push("poll.question has Arabic diacritics (house rule: none)");
  if (EM_DASH.test(question)) w.push("poll.question has an em dash (house rule: none)");
  if (isObj && raw.extended !== undefined && typeof raw.extended !== "boolean") w.push("poll.extended must be true or false");

  if (isObj && !Array.isArray(raw.options)) w.push("poll.options is missing or not a list");
  else if (isObj) {
    if (options.length < POLL_MIN_OPTIONS || options.length > POLL_MAX_OPTIONS) {
      w.push(`poll has ${options.length} options (need ${POLL_MIN_OPTIONS} to ${POLL_MAX_OPTIONS})`);
    }
    options.forEach((o, i) => {
      if (typeof o !== "string") {
        w.push(`poll option ${i + 1} is not text`);
        return;
      }
      const n = graphemeLength(o.trim());
      if (!o.trim()) w.push(`poll option ${i + 1} is empty`);
      else if (n > POLL_MAX_OPTION_CHARS) w.push(`poll option ${i + 1} is ${n} characters (max ${POLL_MAX_OPTION_CHARS})`);
      if (EM_DASH.test(o)) w.push(`poll option ${i + 1} has an em dash (house rule: none)`);
      if (TASHKEEL.test(o)) w.push(`poll option ${i + 1} has Arabic diacritics (house rule: none)`);
    });
  }

  let attachment: string | undefined;
  if (!w.length) {
    const obj: Record<string, string> = {};
    ["option_a", "option_b", "option_c", "option_d"].forEach((k, i) => {
      if (i < options.length) obj[k] = (options[i] as string).trim();
    });
    attachment = JSON.stringify(obj);
    const len = [...attachment].length;
    if (len > POLL_MAX_ATTACHMENT_CHARS) {
      w.push(`poll_attachment is ${len} characters (max ${POLL_MAX_ATTACHMENT_CHARS})`);
      attachment = undefined;
    }
  }

  if (!w.length) {
    // The caption sent with a poll is question + blank line + caption, so the combined text must still fit.
    const combined = [...`${question.trim()}\n\n${caption}`].length;
    if (combined > MAX_CAPTION) w.push(`poll question plus caption is ${combined} characters (max ${MAX_CAPTION})`);
  }

  if (w.length) {
    return { valid: false, warnings: w.map((x) => `${x}. The poll is dropped for this run; the reel posts without it.`), question, options: options.filter((o): o is string => typeof o === "string"), extended };
  }
  return { valid: true, warnings: [], question: question.trim(), options: (options as string[]).map((o) => o.trim()), extended, attachment };
}

/** The caption Instagram receives. With a valid poll the question is the first line (Instagram uses the caption as the poll question). */
export function captionFor(caption: string, plan: PollPlan | null): string {
  return plan?.valid ? `${plan.question}\n\n${caption}` : caption;
}
