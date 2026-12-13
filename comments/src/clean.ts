// Reply text rules from the owner (2 Dec 2026): a reply has NO commas, periods, question or exclamation
// marks, colons, semicolons, Arabic punctuation, dashes, brackets, or tashkeel, in Arabic and English.
// Emoji stay (the emoji rule in reply.ts decides which). This file is the one cleaner for model replies,
// app templates, and boundary lines, plus the checks the sanitizer and the eval script share.

/** Arabic diacritics (tashkeel): U+064B to U+0652 and the superscript alef U+0670. */
export const TASHKEEL = /[ً-ْٰ]/g;

// Punctuation that becomes a space: . , ; : ? ! and their Arabic forms, ellipses, quotes and guillemets,
// brackets, every dash (hyphen, en and em dash, minus sign), and / + * (review2 finding 4). A single quote that WRAPS a word
// ('not IV') goes too (WRAP_QUOTE); an apostrophe inside a word stays (it's, that's).
const PUNCT_SRC = "[.,;:?!\\u060C\\u061B\\u061F\\u06D4\\u066B\\u066C\\u2026\\u2025\"\\u201C\\u201D\\u201E\\u201F\\u00AB\\u00BB\\u2039\\u203A()\\[\\]{}\\-\\u2010-\\u2015\\u2212\\uFE58\\uFE63\\uFF0D/+*]";
const PUNCT = new RegExp(PUNCT_SRC, "g");
const PUNCT_ANY = new RegExp(PUNCT_SRC);
/** A single or curly quote at the start or end of a word. In-word apostrophes (it's) never match. */
const WRAP_QUOTE = /(?:^|\s)['\u2018\u2019\u201A\u201B]+(?=\S)|(?<=\S)['\u2018\u2019\u201A\u201B]+(?=\s|$)/g;

export interface CleanResult {
  text: string;
  ok: boolean;
  why?: string;
}

const toLatinDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

export const hasTashkeel = (s: string): boolean => /[ً-ْٰ]/.test(s);

/** Punctuation the owner banned that is still in the text (apostrophes and emoji are fine). */
export const punctuationLeft = (s: string): string[] => [...new Set([...(s.match(new RegExp(PUNCT_SRC, "g")) ?? []), ...(s.match(WRAP_QUOTE) ?? []).map((m) => m.trim())])];

/** Clause-separating marks: a full stop, question or exclamation mark, colon, semicolon, or ellipsis. */
const CLAUSE_MARK = /[.!?\u061F\u061B;:\u06D4\u2026\u2025]/;
const DIGIT = "[\\d\\u0660-\\u0669\\u06F0-\\u06F9]";
const DIGIT_RANGE = new RegExp(`${DIGIT}\\s*[\\-\\u2010-\\u2015\\u2212:/]\\s*${DIGIT}`);

const YES_NO_OPENERS = new Set(["no", "yes", "not", "nope", "yeah", "yep", "never", "none", "نعم", "ايوه", "ايوا", "أيوه", "أيوا", "لا", "لأ", "مش", "لاء"]);
const wordsOf = (s: string): string[] => s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));

/** Why a comma must stay (opening yes or no word, or a clause of 3 words or fewer), or null when all commas can go. */
function shortClauseComma(t: string): string | null {
  const parts = t.split(/[,،]/);
  if (parts.length < 2) return null;
  const first = wordsOf(parts[0])[0]?.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  if (first && YES_NO_OPENERS.has(first)) return "a comma after an opening yes or no word cannot be removed without risking the meaning";
  for (let i = 0; i < parts.length - 1; i++) {
    if (wordsOf(parts[i]).length <= 3) return "a comma after a clause of 3 words or fewer cannot be removed without risking the meaning";
  }
  return null;
}

/**
 * Remove tashkeel and the marks that can go without changing what the reply says. Owner order 2 Dec 2026
 * (no punctuation) plus the review of the same day: the cleaner never reshapes a reply to fit the rule.
 *   - Tashkeel, commas (, and the Arabic comma), and ONE closing . or ! (or ellipsis) are removed.
 *   - A closing question mark is not ok: dropping it turns a question into a statement.
 *   - A full stop, ! ? ; : or ellipsis between two clauses is not ok. Splicing the clauses together can
 *     change the answer ("IV adrenaline first? No. IM is the move" must never become one run-on line).
 *   - A dash, colon, or slash between two digits (a range like 2-4 or a ratio like 120/80) is not ok.
 *   - A decimal number is not ok (it cannot be written without a period).
 *   - A dash or hyphen between words, quotes, guillemets, and brackets become a space.
 * Anything that is not ok goes to the owner list. A thousands comma inside a number is dropped (1,000 is
 * 1000). A result with fewer than 2 words has lost its meaning and is not ok either.
 */
/**
 * Owner, 13 Dec 2026: the bot cannot know a commenter's gender, so an Arabic reply never uses a gendered address
 * (يا دكتور, يا دكتورة, يا باشا ...) or the gendered thanks تسلم / تسلمي. The address goes and the thanks becomes
 * شكرا, which reads the same for anyone. A reply that is left with fewer than 2 words goes to the owner as usual.
 */
const GENDERED_ADDRESS = /\s*(?<![ء-ي])يا\s+(?:دكتور|دكتوره|دكتورة|دكتورنا|دكتورتنا|دوك|باشا|استاذ|أستاذ|استاذه|استاذة|أستاذة|حبيبي|حبيبتي|بطل|بطله|بطلة)(?![ء-ي])/gu;
const GENDERED_THANKS_HAND = /(?<![ء-ي])تسلم[يى]?\s+(?:ايدك|إيدك|ايديك|إيديك|ايدكم|إيدكم)(?![ء-ي])/gu;
const GENDERED_THANKS = /(?<![ء-ي])تسلم[يى]?(?![ء-ي])/gu;
export function neutralAddress(raw: string): string {
  return raw.replace(GENDERED_ADDRESS, "").replace(GENDERED_THANKS_HAND, "شكرا جدا").replace(GENDERED_THANKS, "شكرا").replace(/\s{2,}/g, " ").trim();
}

export function cleanReply(raw: string): CleanResult {
  let t = neutralAddress(raw.replace(TASHKEEL, ""));
  t = t.replace(/(\d)[,\u066C](?=\d{3}(?!\d))/g, "$1");
  if (/\d[.\u066B]\d/.test(toLatinDigits(t))) return { text: "", ok: false, why: "a decimal number cannot be written without a period" };
  if (DIGIT_RANGE.test(t)) return { text: t, ok: false, why: "a range or ratio between digits cannot be written without a dash, colon, or slash" };
  // Review 2 Dec 2026 (finding C): a comma can be the only thing that keeps "No, IV adrenaline is for experts"
  // from reading as a ban, or "Not IV, IM into the thigh" from losing its contrast. A comma right after an opening
  // yes or no word, or one that ends a clause of 3 words or fewer, is not removed: the owner decides.
  const commaWhy = shortClauseComma(t);
  if (commaWhy) return { text: t, ok: false, why: commaWhy };
  t = t.replace(/[,\u060C\u066C]/g, " ");
  // One closing mark may go. Emoji and spaces after it still count as the end of the reply.
  const tail = (t.match(/(?:[\s\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]|\p{Extended_Pictographic})*$/u) ?? [""])[0];
  let body = t.slice(0, t.length - tail.length).trimEnd();
  const closing = body.match(/[.!?\u061F\u2026\u06D4]+$/u)?.[0] ?? "";
  if (closing) {
    if (closing.length > 1) return { text: t, ok: false, why: `more than one closing mark (${closing})` };
    if (closing === "?" || closing === "\u061F") return { text: t, ok: false, why: "a closing question mark cannot be dropped without turning the question into a statement" };
    body = body.slice(0, body.length - 1);
  }
  const clause = body.match(CLAUSE_MARK)?.[0];
  if (clause) return { text: t, ok: false, why: `"${clause}" sits between two clauses and cannot be removed without changing the meaning` };
  t = `${body}${tail}`.replace(PUNCT, " ").replace(WRAP_QUOTE, " ").replace(/\s+/g, " ").trim();
  const words = t.split(" ").filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length < 2) return { text: t, ok: false, why: `only ${words.length} word(s) left after removing punctuation` };
  if (PUNCT_ANY.test(t) || (t.match(WRAP_QUOTE)?.length ?? 0) > 0 || hasTashkeel(t)) return { text: t, ok: false, why: "punctuation or tashkeel still present after cleaning" };
  return { text: t, ok: true };
}

const isNumberToken = (w: string): boolean => /^[\d٠-٩۰-۹]+$/.test(w) || /^[\d٠-٩۰-۹]+[A-Za-z]{2,}$/.test(w);
const isLatinWord = (w: string): boolean => /^[A-Za-z]/.test(w) && !isNumberToken(w);

/**
 * Where English medical terms sit in an Arabic reply (owner rules, 2 Dec 2026): never the first or the last
 * word, never directly next to a number, never inside brackets. Emoji are not words. Empty list = fine.
 */
export function englishPlacementProblems(text: string): string[] {
  const words = text
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((w) => /[\p{L}\p{N}]/u.test(w));
  const out: string[] = [];
  if (!words.length) return out;
  if (isLatinWord(words[0])) out.push(`English word first: ${words[0]}`);
  if (words.length > 1 && isLatinWord(words[words.length - 1])) out.push(`English word last: ${words[words.length - 1]}`);
  words.forEach((w, i) => {
    if (!isLatinWord(w)) return;
    const near = [words[i - 1], words[i + 1]].filter(Boolean) as string[];
    if (near.some(isNumberToken)) out.push(`English word next to a number: ${w}`);
  });
  if (/[(\[{][^)\]}]*[A-Za-z][^)\]}]*[)\]}]/.test(text)) out.push("English word inside brackets");
  return [...new Set(out)];
}
