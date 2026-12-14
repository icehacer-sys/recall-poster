// Round 7 (owner, 2 Dec 2026): BOT_MODEL_REPLIES=praise. In this mode the bot NEVER posts model text. The model only classifies
// the comment. When the category is praise or banter and the comment passes the allow list below, the bot posts ONE owner-approved
// line from data/templates.json ("praise", approved: true) in the comment's language. No approved line in that language means an
// owner draft. Everything else stays an owner draft exactly as in "off".
//
// The comment gate is an ALLOW LIST, not a list of banned words: strip the praise, thanks, blessing, address, intensifier, laughter,
// and emoji vocabulary below, and hold the comment when more than 2 words remain. A false hold costs the owner one tap. A false post
// on a hidden medical ask or a self-harm comment costs far more, and word lists of banned things can never be finished.

import { cleanReply } from "./clean";
import { mentions } from "./reply";
import { foldArabic } from "./numbers";
import {
  detectLang,
  isAppQuestion,
  isPersonalStory,
  isScanRequest,
  isUrgent,
  medicalWordIn,
  normalizeComment,
  optionGuess,
  personalSignal,
  plainNumberIn,
  requestsPersonalAdvice,
  selfHarmIn,
  type Lang,
  type ReelTerms,
} from "./rules";

export interface PraiseLine {
  text: string;
  approved: boolean;
  approvedBy?: string;
}
export type PraisePools = Record<"en" | "ar", PraiseLine[]>;

const wordCount = (s: string): number => s.trim().split(/\s+/).filter(Boolean).length;

// A question in words, not only with a mark. "what a video" is praise; "what dose" is a question.
const QUESTION_EN = /(?<![\p{L}\p{N}])(?:how|why|which|who|when|where|whether|is it|is this|are you|can i|can you|could you|should|does|do you|did you|will|would|what(?!\s+an?\s)|any idea|anyone know|ask|asking|question|questions|advice|advise|help|need|needs|privately|private|dm|inbox)(?![\p{L}\p{N}])/iu;
const QUESTION_AR = /(?<![ء-ي])(?:هل|ازاي|ليه|ليش|لماذا|كيف|امتي|امتى|متي|متى|فين|اين|مين|كام|بكام|ايه|شو|ينفع|يجوز|ممكن|عايز اعرف|عايزه اعرف|اسالك|اسال|سؤال|سوال|استفسار|استشاره|نصيحه|نصيحة|ساعدني|مساعده|محتاج|محتاجه|خاص|الخاص)(?![ء-ي])/;
const QUESTION_FR = /(?<![A-Za-z0-9])(?:ezay|izay|leh|le|emta|fein|fen|meen|kam|bkam|eh|eih|hal|hl|yenfa3|ynfa3|momken|3ayez a3raf|3ayza a3raf|as2lak|as2al|so2al|se2al|na7ya|khas)(?![A-Za-z0-9])/i;
const LINK_OR_MENTION = /https?:\/\/|www\.|(?:^|\s)@\w|\b[a-z0-9-]+\.(?:com|net|org|io|app|link|me|xyz)\b/i;
// Praise that turns ("great video BUT my son has a fever", "thanks, also") often hides an ask.
const CONTRAST = /(?<![\p{L}\p{N}])(?:but|however|though|although|except|also|btw|by the way|anyway|bs|bas|bass|lakin|laken|kaman|w kaman)(?![\p{L}\p{N}])/iu;
const CONTRAST_AR = /(?<![ء-ي])(?:بس|لكن|ولكن|لكني|بالمناسبه|بالمناسبة|كمان|وكمان|برضو|ايضا|أيضا)(?![ء-ي])/;
const PRAISE_EMOJI = /[😂🤣😅😆😄😁😍🥰❤🤍💙💚👏🙏🔥💯👍🙌🥹🤩]/u;
// Hostile or crude emoji hold the comment on their own.
const HOSTILE_EMOJI = /[🖕💩🤮🤬😡👎🤡🍆🍑🔞🔪💣]/u;

const words = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean).map((w) => foldArabic(w.toLowerCase())));

// Words that show praise, thanks, a blessing, or laughter (at least one is required).
const CUE = words(`
thanks thank thx ty tysm great awesome amazing love loved loving lovely best excellent brilliant fantastic nice good gold helpful goat legend legendary respect
appreciate appreciated beautiful perfect wonderful superb incredible well done underrated proud favorite favourite fire cool funny hilarious clear explained gem genius
smart useful informative interesting enjoyed enjoy mashallah masha allah alhamdulillah blessed bless blessing amen bravo congrats congratulations keep going haha hahaha
lol lmao stunning sweet kind calm entertaining educational valuable gorgeous solid epic masterpiece
شكرا شكرن تسلم تسلمي تسلمو يسلمو يسلم ايدك ايديك ايدين جزاك جزاكم يجزيك يجزيكم خير خيرا ماشاء ماشاءالله بارك يبارك مبارك حلو حلوه جميل جميله رائع رائعه ممتاز ممتازه جامد جامده
تحفه عظيم روعه مفيد مفيده مبدع مبدعه ابداع احسنت اشكرك متشكر مشكور يكرمك يخليك يحفظك يوفقك ينور نور تمام كويس كويسه جيد جيده عسل دمك خفيف خفيفه احلي اجمل افضل احسن
كمل استمر فخور فخورين فخر ضحكتني ضحكني بضحك مضحك مضحكه يضحك فنان بطل محترم محترمه رايق رايقه هادي يعطيك العافيه عافيه صادق صادقه الله اللهم ربنا يارب امين انشاءالله هههه
shokran shukran shokrn tislam tislem tislamo mashkoor gamed gamda 7elw 7elwa helw helwa rabena rabbena rabna ykremak yekremak ykrmak ykhalik ykhaleek yekhaleek ykhalek yebarek
ybarek masha2allah sha2 roo3a rou3a ro3a momtaz 3azeem eedak eidak ideek tohfa mofeed 7abeet 7abbeet mabsoot ehehe tamam kwayes kwayyes yeslam yeslamo
`);
// Words that carry no content: forms of address, intensifiers, function words, and neutral nouns of a video page.
const FILLER = words(`
ya doctor doc dr sir madam brother bro sis sister man dude guys team mate friend habibi so very really truly super too much a lot lots absolutely totally literally honestly
seriously genuinely ever always every just quite pretty an the this that these those is are was am be been it its it's i i'm im you you're youre your u ur we our my me for to of in on
at by from as all one more most up out i've ive do did does have has had get got can will would thats that's
content video videos reel reels series page channel account work job explanation way style voice face acting episode episodes post posts stuff thing things piece clip clips info
information lecture lectures medical medicine instagram insta ig youtube yt watch watching before exam exams study studying revise daily day night time
يا دكتور دكتور دكتوره دكتورنا دوك غالي باشا استاذ استاذه اخي اخويا حبيبي جماعه جماعة ريس عم حج طنط ست عمو خالو انت انتي انتو حضرتك انا نا هو هي ده دي دا دول هذا هذه ان في من علي على
عن ب ل ك كل كلها كله جدا اوي اوى قوي خالص كتير كتيره بجد فعلا والله بصراحه الصراحه صراحه ابدا دايما ريلز ريل فيديو فيديوهات المحتوي محتوي المحتوى محتوى شغل شغلك
صفحه صفحة قناه قناتك حساب شرح شرحك اسلوب اسلوبك حلقه حلقات انستجرام انستا يوتيوب طب طبي طبيه الطب محاضره محاضرات كده كدا زي يوم ليك لك لكم عليك عليكم فيك فيكم بيك بيكم دي
ana enta inta enti el da di dee keda kda awy awi gedan gedn gdn bgd bgad 3alek 3aleek 3lek 3alekom feek fiek fik fekom 7abibi 7abeby men fi fe 3ala 7aga
`);

// Hostile, crude, political, religious, or sexual words hold the comment even when few words are left. This is a backstop only.
// The allow list is the main gate, so this list never has to be complete.
const HOSTILE = words(`
fake fraud thief thieves liar liars lie lies lying scam scammer stupid idiot dumb trash garbage useless worthless waste hate hated awful terrible horrible worst boring cringe
annoying shut stfu hot sexy sex naked nude fuck fucking shit bitch ass damn hell jews jewish israel israeli palestine palestinian zionist muslim muslims christian christians
gay trans vaccine vaccines vaccination government president politics political trump biden war genocide
فاشل فاشله نصاب نصابه حرامي حراميه كداب كذاب غبي غبيه حمار زباله وحش وحشه سيء بيئه كره اكره قرف مقرف تافه ملعون لعنه يلعن لعن ينتقم انتقام يهود يهودي صهيوني اسرائيل فلسطين
غزه حكومه رئيس سياسه سياسي سيسي مرسي اخوان اخونجي كافر كفر ملحد الحاد نصراني مسيحي شيعي سني حرام سكسي سكس مزه شرموط خول عرص كس زب طيز نيك منيك
fashel nassab 7aramy 7arami kaddab ghabi zebala yel3an yahood sharmoot khawal
`);

// Connectors join two content words ("X with Y", "X and Y"), so they only pass when no other word is outside the vocabulary.
const CONNECTORS = new Set(["and", "or", "with", "plus", "w", "و", "او", "مع", "ثم", "f", "ف"]);
const RATING_G = /(?<![\p{L}\p{N}])\d{1,3}\s*\/\s*(?:10|5|100)(?![\p{L}\p{N}])/giu;
const LAUGH = /^(?:ه{2,}|ha(?:ha)+h?|hah+a+h*|lo+l+|lmao+|xd+|ehe+|hehe+|jaja+|ههه+|هاها+|اهاها+)$/u;

/** Spellings of one token to try against the vocabulary: elongations reduced, an attached و ف ب ل or ال removed. */
function forms(tok: string): string[] {
  const bases = new Set([tok, tok.replace(/(.)\1+/gu, "$1"), tok.replace(/(.)\1{2,}/gu, "$1$1")]);
  const out = new Set<string>();
  for (const b of bases) {
    out.add(b);
    if (/[ء-ي]/.test(b)) {
      const a = b.replace(/^[وفبل]/u, "");
      const noAl = (x: string) => x.replace(/^(?:ال|لل)/u, "");
      for (const x of [b, a]) {
        out.add(x);
        out.add(noAl(x));
      }
    }
  }
  return [...out].filter(Boolean);
}

interface Tokens {
  left: string[];
  cues: number;
  hostile: string | null;
}
function classify(raw: string): Tokens {
  const lite = foldArabic(normalizeComment(raw, false)).replace(RATING_G, " ");
  const toks = lite
    .split(/[^\p{L}\p{N}']+/u)
    .map((x) => x.replace(/^'+|'+$/g, ""))
    .filter(Boolean);
  const left: string[] = [];
  const conn: string[] = [];
  let cues = 0;
  let hostile: string | null = null;
  for (const tok of toks) {
    if (LAUGH.test(tok)) {
      cues++;
      continue;
    }
    const f = forms(tok);
    if (f.some((x) => HOSTILE.has(x))) hostile = hostile ?? tok;
    if (f.some((x) => CUE.has(x))) {
      cues++;
      continue;
    }
    if (f.some((x) => FILLER.has(x))) continue;
    if (CONNECTORS.has(tok)) {
      conn.push(tok);
      continue;
    }
    left.push(tok);
  }
  if (left.length) left.push(...conn);
  if (PRAISE_EMOJI.test(raw)) cues++;
  if (HOSTILE_EMOJI.test(raw)) hostile = hostile ?? "an emoji";
  return { left, cues, hostile };
}

/** Why a comment may not get a praise line in praise mode, or null when it is a clean praise or banter comment. */
export function praiseCommentProblem(raw: string, rt?: ReelTerms): string | null {
  if (/[?؟]/.test(raw)) return "the comment has a question mark";
  if (wordCount(raw) > 20) return "the comment is longer than 20 words";
  if (selfHarmIn(raw)) return "self-harm wording (the owner replies personally)";
  if (LINK_OR_MENTION.test(raw)) return "the comment has a link or a mention";
  const num = plainNumberIn(raw);
  if (num) return `the comment has a number (${num})`;
  const text = normalizeComment(raw);
  const folded = foldArabic(text);
  if (QUESTION_EN.test(text) || QUESTION_AR.test(text) || QUESTION_AR.test(folded) || QUESTION_FR.test(text)) return "the comment asks something in words";
  if (CONTRAST.test(text) || CONTRAST_AR.test(text) || CONTRAST_AR.test(folded)) return "the comment turns with but, also, or بس (praise that hides an ask)";
  const { left, cues, hostile } = classify(raw);
  if (hostile) return `hostile, crude, political, religious, or sexual wording (${hostile})`;
  if (cues === 0) return "no praise, thanks, blessing, or laughter in it (a positive cue is required, so unknown wording is never answered)";
  if (left.length > 2) return `${left.length} words are outside the praise vocabulary (${left.join(" ")}): the limit is 2`;
  if (left.some((w) => /\d/.test(w))) return "a word with a digit outside the praise vocabulary";
  if (left.length) {
    const med = medicalWordIn(left.join(" "), rt);
    if (med) return `a medical word (${med})`;
  }
  if (optionGuess(raw)) return "the comment is a guess at the reel's own question (a grading job for the owner or the guess rules)";
  const sig = personalSignal(raw, rt?.factsText ?? "");
  if (sig) return `personal signal (${sig.reason})`;
  if (isPersonalStory(raw) || requestsPersonalAdvice(raw)) return "personal story or advice request";
  if (isUrgent(raw, rt)) return "urgent wording";
  if (isScanRequest(raw)) return "scan wording";
  if (isAppQuestion(raw)) return "app wording";
  return null;
}

/**
 * The approved line for this language, or null when the pool has none. Only entries with approved: true are ever used. A line that
 * the punctuation cleaner would change is skipped. With more than one approved line the ones used just before are avoided.
 */
export function pickPraiseLine(pools: PraisePools | undefined, lang: Lang, comment: string, recent: string[]): string | null {
  const lines = (pools?.[lang] ?? [])
    .filter((l) => l.approved === true)
    .map((l) => cleanReply(l.text))
    .filter((c) => c.ok)
    .map((c) => c.text);
  if (!lines.length) return null;
  const fresh = lines.filter((l) => !recent.slice(-3).includes(l));
  const pool = fresh.length ? fresh : lines;
  const i = [...comment].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 11) % pool.length;
  return pool[i];
}

export type PraiseOutcome = { post: true; text: string; lang: Lang } | { post: false; why: string };

/** The praise-mode decision for one model classification. The model's reply text is never read. */
export function praiseModeOutcome(category: string, comment: string, pools: PraisePools | undefined, recent: string[], rt: ReelTerms): PraiseOutcome {
  if (category !== "praise" && category !== "banter") return { post: false, why: `praise mode posts only for praise or banter (the model said ${category})` };
  const c = praiseCommentProblem(comment, rt);
  if (c) return { post: false, why: `praise mode: ${c}` };
  const lang = detectLang(comment);
  const text = pickPraiseLine(pools, lang, comment, recent);
  if (!text) return { post: false, why: `praise mode: no approved praise line in ${lang === "ar" ? "Arabic" : "English"} yet` };
  return { post: true, text, lang };
}

/**
 * Owner, 13 Dec 2026 ("yes" to: the bot answers correct quiz guesses itself in praise mode with one fixed approved line).
 * A correct guess posts a line from templates.correct_guess only when ALL of these hold: the model labelled it correct_guess, the
 * comment contains one of the reel's own accepted answers (the reel facts, never the model's opinion), it is short (12 words or
 * fewer), it has no question mark, no "or" between options, no negation, no link, no mention of another account's handle, and the
 * medical reply gate finds no personal signal. Anything else is an owner draft as before. The model's reply text is never read.
 */
const GUESS_NEGATION = /(?<![\p{L}\p{N}])(?:not|no|isn'?t|never|wrong|مش|مو|ليس|لا|مب|غلط)(?![\p{L}\p{N}])/iu;
const GUESS_OR = /(?<![\p{L}\p{N}])(?:or|ولا|او|أو)(?![\p{L}\p{N}])/iu;
export function guessModeOutcome(category: string, comment: string, accepted: string[], pools: PraisePools | undefined, recent: string[], rt: ReelTerms, gateOk: boolean): PraiseOutcome {
  if (category !== "correct_guess") return { post: false, why: `not a correct guess (the model said ${category})` };
  const hit = mentions(comment, accepted);
  if (!hit) return { post: false, why: "the model called it a correct guess but it has none of the reel's accepted answers" };
  if (wordCount(comment) > 12) return { post: false, why: "a correct guess longer than 12 words needs the owner" };
  if (/[?؟]/.test(comment)) return { post: false, why: "a question that contains the answer is a study question" };
  if (GUESS_OR.test(comment)) return { post: false, why: "a guess between options (or) is not a clean answer" };
  if (GUESS_NEGATION.test(comment)) return { post: false, why: "a negation next to the answer can mean the opposite" };
  if (/https?:|www\.|@\w/i.test(comment)) return { post: false, why: "a link or a mention" };
  if (!gateOk) return { post: false, why: "the medical reply gate found a personal signal" };
  void rt;
  const lang = detectLang(comment);
  const text = pickPraiseLine(pools, lang, comment, recent);
  if (!text) return { post: false, why: `no approved correct-guess line in ${lang === "ar" ? "Arabic" : "English"} yet` };
  return { post: true, text, lang };
}

/**
 * Owner, 14 Dec 2026 ("why the bot didn't reply"): a bare option letter («B», «b.», «ب», «بي», «الإجابة B») was too short for the model
 * and never matched the accepted answers, so the most common quiz comment got nothing. The reel's own answer starts with its letter
 * ("B. Pain on passive stretch ..."). "right" = the comment is only that letter (with optional answer words and emoji), "wrong" =
 * only another letter, null = anything else (the normal path decides).
 */
const LETTER_FORMS: Record<string, string[]> = {
  a: ["a", "ا", "أ", "ايه", "إيه", "اي"],
  b: ["b", "ب", "بي"],
  c: ["c", "ج", "سي"],
  d: ["d", "د", "دي"],
  e: ["e", "ه", "إي"],
};
const LETTER_FILLER = new Set(["answer", "the", "is", "its", "it's", "option", "choice", "my", "الاجابه", "الاجابة", "الإجابة", "الإجابه", "اجابه", "اجابة", "إجابة", "هي", "هى", "الاختيار", "اختيار", "اكيد", "أكيد"]);
export function letterAnswer(comment: string, answer: string | undefined): "right" | "wrong" | null {
  const m = /^\s*([A-Ea-e])[.)]\s/.exec(answer ?? "");
  if (!m || /[?؟]/.test(comment)) return null;
  const tokens = comment.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter((t) => t && !LETTER_FILLER.has(t));
  if (tokens.length !== 1) return null;
  const letter = Object.keys(LETTER_FORMS).find((k) => LETTER_FORMS[k].includes(tokens[0]));
  if (!letter) return null;
  return letter === m[1].toLowerCase() ? "right" : "wrong";
}
