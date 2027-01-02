// VOTE MODE (owner, 1 Jan 2027). A "Part 1" film stops at the hardest moment and asks the viewers A or B. Part 2 answers it later.
// A reel in data/reels.json with "vote": { "open": true, ... } is an OPEN VOTE. Without it, or with open: false, nothing here runs.
//
// THE ANSWER IS A SECRET AND THIS REPO IS PUBLIC. Nothing in the data, the code, the tests, the logs, or the docs may say or hint which
// option is right. Both options get the same lines, the same category, and the same handling.
//
// This file holds the rules (which option a comment clearly picks, with no model call), the real-person check, and the tally.
// decide.ts turns them into a decision. The only texts that can post are the approved lines in data/templates.json ("vote").

import type { ReelFacts } from "./reels";
import { foldArabic } from "./numbers";
import { isPersonalStory, normalizeComment, personalSignal, personalSignalWithoutStudy, ruleCheck, selfHarmIn, type RuleHit } from "./rules";
import type { Decision } from "./reply";
import type { State, VoteEntry } from "./state";
import { filmSigns, type FilmSigns } from "./vote-signs";

export interface VoteOption {
  /** The letter on the screen: A or B. */
  letter: string;
  /** The word that fills {word} in the approved choice line, for example "للأسبرين". */
  word: string;
  /** Ways a commenter names this option (Arabic, Franco-Arabic, English, common typos). Hamza, ة, and a leading ال are folded in code. */
  phrases: string[];
}
export interface OpenVote {
  open: boolean;
  /** Names of the film's patient, so "my mother is like her now" reads as a real person in danger. */
  patient?: string[];
  /** The film's own danger signs and filler words (src/vote-signs.ts), on top of the stroke signs below. Without it: stroke signs only. */
  signs?: string;
  /** What the film shows, in plain words and with no answer. With it the model also says if a comment is about somebody outside the film. */
  story?: string;
  options: VoteOption[];
}

/** What a comment adds to the tally. `choice` null = a reason with no choice (the answer to "why" under our own reply). */
export interface VoteMark {
  choice: string | null;
  reason: boolean;
  /** True when the comment says more than the choice. Its text is kept in the encrypted tally. */
  extra: boolean;
}

export function openVote(reel: ReelFacts): OpenVote | null {
  return reel.vote?.open === true ? reel.vote : null;
}

// ---------------------------------------------------------------- reading a comment by rules

export interface VoteRead extends VoteMark {
  /** Only turns an option down ("not" and its letter). Turning one down is not a choice of the other. */
  against: boolean;
  /** The option letter the comment opens with, when it names no other option. It is a vote only next to an app question ("A where is the link"). */
  lead: string | null;
  /** Plainly asks for the answer and nothing else. */
  asks: boolean;
  /** The comment with the option names made neutral, so a vote that says "scan" does not read as "look at my scan". */
  neutral: string;
}

const words = (s: string): Set<string> => new Set(s.split(/\s+/).filter(Boolean).map((w) => foldArabic(w.toLowerCase())));

// Words that change nothing about a choice. An ALLOW LIST like src/praise.ts: an option named next to any other word is
// never a clear vote by the rules, the model looks at it.
const FILLER = words(`
انا راي رايي من في علي على ع عن ل و ف ب مع يا دكتور دكتوره طبعا اكيد بالتاكيد الاول اول اولا اولها بسرعه فورا حالا دلوقتي علطول طول لازم هو هي ده دي دا دول صح الصح
اختيار الاختيار اختياري اخترت اختار هختار بختار اجابه الاجابه اجابتي الاجابة حرف رقم صوتي صوت اصوت هصوت بصوت اقول بقول هقول قولت يعني والله جدا اوي خالص يلا نبدا ابدا هبدا تبدا بدايه
نديها نديلها هديها هديلها اديها اديلها ادوها ادولها تديها تديلها هنديها اديناها ندي هدي تاخد تاخده ناخد نعمل نعملها نعمللها هعمل هعملها هعمللها اعمل اعملها اعمللها تعمل تعملها يعملوا يعملولها تشوف نشوف
ليها لها سعاد الست الحاجه المريضه المخ مخ عالمخ علمخ مره واحده بس كده مجم بقي بقا
a i id i'd i'll ill im i'm me my would will go going with for the an is it its it's answer vote choice pick option choose say think guess give giving do doing get her souad first firstly fast quickly now asap immediately start
yes definitely sure surely of course team final please totally on to she should needs need feel right correct brain mg
ana ra2yi ra2y el egaba egabty egabti a5tar akhtar ha5tar hakhtar hadeha haddeha adeha nedeha nediha nddeha ne3mel na3mel n3mel a3mel ha3mel el2awel awel awl elawel bsor3a fawran lazem tab3an akeed 3ala 3al tool dr ya w mo5 elmo5 sa7 sah
`);
const CUES = words("عشان علشان عشانها طالما لان لانه لانها لاني بسبب السبب سبب سببي because cause cuz coz bcz bcs bc since reason 3shan 3ashan 3lshan 3alashan la2en la2n l2n leanno la2eno");
const NEG = words("مش مو ليس بلاش ممنوع not never no dont don't mesh msh mish balash");
const WRONG = words("غلط خطا غلطه wrong incorrect ghalat 8alat");
const RIGHT = words("صح صحيح صحيحه مظبوط right correct sa7 sah");
// "B so I win" is not a reason. Neutral on purpose: no medical word may sit in this file's lists.
const NOT_A_REASON = words("اكسب نكسب هكسب كسبان اسمي باسمي ابقي اكون win winner part الجزء الجزئ التاني تاني تنزلوا نزلوا ينزل خاطر خاطري بحب بحبك بحبكم بحبكو حلو مش معرفش عارف عارفه السبب want wanna why not idk dunno know don't said so mesh msh 3aref 3arfa aksab");
const ANSWER_WORD = words("الاجابه اجابه الاجابة الجواب الحل answer answers egaba elegaba");
const ASK_CUE = words("ايه ايه؟ عايز عايزه عاوز عاوزه فين ممكن قولنا قولولنا قولي قولوا قول نعرف اعرف what whats what's tell eh eih 3ayez 3ayza");
const ASK_FILLER = words("هي هو ما لو سمحت سمحتوا سمحتم الصح الصحيحه الصحيحة طب طيب بقي بقا يا دكتور انا ده دي كده the is right correct please pls plz us me el sa7 sa7e7a tab ana");

/** "because", also with و or ف in front. */
const isCue = (w: string): boolean => CUES.has(w) || (/^[وف]/.test(w) && CUES.has(w.slice(1)));

const LETTERS: Record<string, RegExp> = { A: /^(?:a+|ا+)$/, B: /^(?:b+|ب+|بي)$/, C: /^(?:c+|ج+|سي)$/, D: /^(?:d+|د+|دي)$/ };
const OPT = "\uE000"; // private-use mark before an option letter that came from a phrase
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Students write "b/c" for because. Not inside "A/B/C". */
const BC = /(?<![\p{L}\p{N}/])b\s?\/\s?c(?![\p{L}\p{N}/])/giu;
const fold = (s: string): string => foldArabic(normalizeComment(s.replace(BC, " because ")));

/** "because ..." with at least one real word after it. */
export function saysWhy(raw: string): boolean {
  const list = fold(raw).split(/[^\p{L}\p{N}']+/u).filter(Boolean);
  const at = list.findIndex(isCue);
  return at >= 0 && list.slice(at + 1).some((w) => !FILLER.has(w) && !NOT_A_REASON.has(w));
}

/** 🅰 and 🅱 are votes, not decoration. */
export const voteText = (raw: string): string => raw.replace(/🅰️?/gu, " A ").replace(/🅱️?/gu, " B ");

interface Tok {
  t: string;
  opt?: string;
  letter?: boolean;
  /** The option was named with a Latin word. */
  latin?: boolean;
  /** Filler under this film only: its patient's name, and a "because" that only answers "what is the cause?". */
  filler?: boolean;
  sep?: boolean;
  used?: boolean;
}

function tokenize(raw: string, vote: OpenVote): Tok[] {
  let s = fold(voteText(raw).replaceAll(OPT, " ").replace(/[❌✖🚫👎]\uFE0F?/gu, " wrong ").replace(/(^|\s)@[\w.]+/g, " ").replace(/[\r\n]+/g, " . "));
  s = s.replace(/(?:عشان|علشان|3a?shan)\s+(?:كده|keda)/g, " ").replace(/\bb\s+sor3a/g, "bsor3a");
  const phrases = vote.options.flatMap((o) => o.phrases.map((p) => ({ letter: o.letter, p: fold(p) }))).sort((x, y) => y.p.length - x.p.length);
  for (const { letter, p } of phrases) {
    const prefix = /[ء-ي]/.test(p[0]) ? "[وفبلك]?(?:ال|لل)?" : "";
    s = s.replace(new RegExp(`(?<![\\p{L}\\p{N}${OPT}])${prefix}${p.split(" ").map(esc).join("\\s+")}(?![\\p{L}\\p{N}])`, "gu"), ` ${OPT}${letter}${/[a-z]/.test(p[0]) ? "l" : ""} `);
  }
  s = s.replace(/[.,;:،؛۔…!()[\]{}/|\\\-–—_=+*"«»]+/g, " | ").replace(new RegExp(`[^\\p{L}\\p{N}\\s'|${OPT}]`, "gu"), " ");
  const toks: Tok[] = s.split(/\s+/).filter(Boolean).map((t) => (t === "|" ? { t, sep: true } : t[0] === OPT ? { t, opt: t[1].toUpperCase(), latin: t[2] === "l" } : { t }));
  const letters = vote.options.map((o) => o.letter);
  toks.forEach((k, i) => {
    if (k.sep || k.opt) return;
    const letter = letters.find((l) => LETTERS[l]?.test(k.t));
    if (!letter) return;
    const next = toks[i + 1];
    // "a scan first" and "ب الأسبرين": an article or a prefix before a word is not the letter.
    const latinWord = k.t === "a" && !!next && /^[a-z]/.test(next.t) && ![FILLER, CUES, NEG, WRONG].some((set) => set.has(next.t)) && !/^(?:how|where|what|when|which|who|why)$/.test(next.t) && !letters.some((l) => LETTERS[l]?.test(next.t));
    if (latinWord || (next?.opt && !next.letter && (next.latin ? k.t === "a" : k.t === "ب"))) return;
    k.opt = letter;
    k.letter = true;
  });
  return toks;
}

const isFiller = (k: Tok): boolean => !k.opt && (k.filler || FILLER.has(k.t) || /^\d+(?:mg|مجم)?$/.test(k.t) || (/^[وف][ء-ي]/.test(k.t) && FILLER.has(k.t.slice(1))) || k.t === "ب");

/** Words that only this film makes neutral. It asks for the cause, so "because of the X" and "the cause is X" name an option and give no reason yet. */
function markFilmFiller(toks: Tok[], vote: OpenVote, film: FilmSigns): void {
  const own = words(`${film.filler} ${(vote.patient ?? []).join(" ")}`);
  for (const k of toks) if (!k.opt && own.has(k.t)) k.filler = true;
  for (const k of toks) {
    if (k.opt || (!k.sep && !isFiller(k) && !isCue(k.t))) break;
    k.filler = true;
  }
}

/** Marks each option as picked or turned down. The words that turn it down are marked used. */
function sides(toks: Tok[]): { yes: Set<string>; no: Set<string>; negated: Set<Tok> } {
  const yes = new Set<string>();
  const no = new Set<string>();
  const negated = new Set<Tok>();
  toks.forEach((k, i) => {
    if (!k.opt) return;
    let turned = false;
    let j = i - 1;
    while (j >= 0 && (isFiller(toks[j]) || toks[j].used)) j--;
    if (j >= 0 && NEG.has(toks[j].t) && !toks[j].used) turned = toks[j].used = true;
    j = i + 1;
    while (j < toks.length && isFiller(toks[j]) && !RIGHT.has(toks[j].t)) j++;
    const a = toks[j];
    const b = toks[j + 1];
    if (a && WRONG.has(a.t)) turned = a.used = true;
    else if (a && b && NEG.has(a.t) && RIGHT.has(b.t)) turned = a.used = b.used = true;
    (turned ? no : yes).add(k.opt);
    if (turned) negated.add(k);
  });
  return { yes, no, negated };
}

/** Which option the comment clearly picks, by rules only. Anything that is not plain gives choice null and the model looks at it. */
export function readVote(raw: string, vote: OpenVote): VoteRead {
  const toks = tokenize(raw, vote);
  const film = filmSigns(vote);
  if (film) markFilmFiller(toks, vote, film);
  const question = /[?؟]/.test(raw);
  const { negated } = sides(toks);
  const neutral = toks.filter((k) => !k.used && !negated.has(k)).map((k) => (k.sep ? "." : k.opt ? "الاختيار" : k.t)).join(" ");
  const read: VoteRead = { choice: null, reason: false, extra: false, against: false, lead: null, asks: false, neutral };
  const content = (list: Tok[]): Tok[] => list.filter((k) => !k.sep && !k.opt && !isFiller(k));

  if (!toks.some((k) => k.opt)) {
    const plain = toks.filter((k) => !k.sep);
    read.asks = plain.some((k) => ANSWER_WORD.has(k.t)) && plain.every((k) => ANSWER_WORD.has(k.t) || ASK_CUE.has(k.t) || ASK_FILLER.has(k.t)) && (question || plain.some((k) => ASK_CUE.has(k.t)));
    read.extra = content(toks).length > 0;
    return read;
  }

  // The choice is read from the part before the reason: up to the first "because", or up to the mark after a leading letter ("B. ...").
  let cut = toks.findIndex((k) => !k.filler && isCue(k.t));
  const cue = cut >= 0;
  const first = toks.findIndex((k) => !k.sep && !isFiller(k));
  if (toks[first]?.letter) {
    let j = first + 1;
    // "ب كام" and "b kam" are "how much" and not the letter.
    if (!toks.some((k) => k.opt && k.opt !== toks[first].opt) && !/^(?:كام|قد|اد|kam|2ad|ad)$/.test(toks[j]?.t ?? "")) read.lead = toks[first].opt ?? null;
    while (j < toks.length && isFiller(toks[j])) j++;
    if (toks[j]?.sep && (!cue || j < cut) && !isCue(toks[j + 1]?.t ?? "")) cut = j;
  }
  const byCue = cue && isCue(toks[cut]?.t ?? "");
  const head = cut >= 0 ? toks.slice(0, cut) : toks;
  const tail = cut >= 0 ? toks.slice(cut + 1) : [];
  const h = sides(head.map((k) => ({ ...k, used: false })));
  const picked = [...h.yes].filter((x) => !h.no.has(x));
  read.against = !h.yes.size && h.no.size > 0;
  read.extra = content(tail).length > 0 || content(head).some((k) => !k.used);
  if (picked.length !== 1 || h.yes.size !== 1) return read;
  const choice = picked[0];
  if (content(head).some((k) => !k.used)) return read; // a word outside the allow list next to the choice
  // A question that names an option by its word ("aspirin?") can be about a real person. A lone letter with a question mark is a guess.
  if (question && !head.some((k) => k.letter && k.opt === choice)) return read;
  if (tail.length && !byCue) {
    const t = sides(tail.map((k) => ({ ...k, used: false })));
    const start = tail.find((k) => !k.sep && !isFiller(k));
    if ([...t.yes].some((x) => x !== choice) || t.no.has(choice) || (start && (WRONG.has(start.t) || (NEG.has(start.t) && !t.no.size)))) return read;
  }
  const why = content(tail);
  // "B because of the X": where the film asks for the cause, the word itself is the reason.
  const named = !!film && tail.some((k) => k.opt && !k.letter);
  const reason = byCue && (named || why.some((k) => !NOT_A_REASON.has(k.t)));
  return { ...read, choice, reason, extra: read.extra || reason };
}

// ---------------------------------------------------------------- a real person, not the film

// Signs of a stroke, on the folded text. The film shows the same signs, so a sign alone never counts: a real person must be there too.
// "بقى" folds to the same letters as "my mouth", so MY_MOUTH reads that one alone.
const ar = (alts: string[]): RegExp => new RegExp(`(?<![ء-ي])[وفب]?(?:ال)?(?:${alts.join("|")})(?![ء-ي])`);
const SIGN_AR = ar([
  "(?:بق(?:ه|ها|ك|هم)?|(?:بوق|وش|وجه|فم|شفايف|شفه|خد|مناخير)(?:ه|ها|ي|ك|هم)?)\\s+(?:\\S+\\s+){0,3}?(?:مال|مالت|مايل|مايله|بيميل|ملوي|اتلوي|متلوي|اتعوج|اتعوجت|معوج|معووج|اعوج|واقع|وقع|نزل|اتشل|مشلول|منمل|نمل|بينمل|مخدر)",
  "(?:ايد|ايدين|دراع|رجل|كف|صوابع|ناحيه|نص|جنب|شق)(?:ه|ها|ي|ك|هم|ته|تها|تي)?\\s+(?:\\S+\\s+){0,3}?(?:ضعف|ضعفت|ضعيف|ضعيفه|تقيل|تقيله|تقل|تقلت|وقع|وقعت|بتقع|نزلت|منمل|منمله|نمل|نملت|بتنمل|مخدره|اتشلت|مشلول|مشلوله|سايبه|مش\\s+(?:بت|بي|قادر|عارف|حاس)\\S*)",
  "(?:كلام|لسان|نطق)(?:ه|ها|ي|ك)?\\s+(?:\\S+\\s+){0,2}?(?:تقيل|تقل|اتقل|تقلت|بيتقل|ملخبط|اتلخبط|متلخبط|مش\\s+(?:مفهوم|واضح))",
  "بيتهته|بتتهته|بتهته|بيتلجلج|بتتلجلج|بتلجلج",
  "(?:عين|عينين|عنين|نظر)(?:ه|ها|ي|يه|يها)?\\s+(?:\\S+\\s+){0,2}?(?:مزغلل|مزغلله|زغللت|بتزغلل|مش\\s+(?:شايف|شايفه|بيشوف|بتشوف))",
  "(?:مش\\s+(?:قادر|قادره|عارف|عارفه)|(?:مبقاش|مابقاش|مبقتش|مابقتش)\\s+(?:قادر|قادره|عارف|عارفه|يعرف|تعرف|يقدر|تقدر))\\s+(?:يتكلم|تتكلم|اتكلم|ينطق|تنطق|يحرك|تحرك|احرك|يرفع|ترفع|ارفع|يحس|تحس|احس|يمسك|تمسك|يمشي|تمشي|يقف|تقف)\\S*",
  "مش\\s+(?:بيتكلم|بتتكلم|بينطق|بتنطق|حاسس|حاسه)",
]);
const SIGN_EN =
  /\b(?:face|mouth|smile|lips?)\b(?:\W+\w+){0,4}?\W+(?:droop\w*|crooked|twisted|sagg\w*|numb|dropp\w*|fell|slant\w*|uneven)\b|\bdroop\w*\s+(?:face|mouth|smile)\b|\b(?:arms?|legs?|hands?|side)\b(?:\W+\w+){0,4}?\W+(?:weak\w*|numb|heavy|limp|dropp\w*|fell|falls|paraly[sz]ed)\b|\b(?:can'?t|cannot)\s+(?:move|lift|raise|feel)\s+(?:\w+\s+){0,2}(?:arms?|legs?|hands?|side|face)\b|\bslurr\w*|\b(?:can'?t|cannot)\s+(?:speak|talk)\b/i;
const SIGN_FR =
  /\b(?:bo2\w*|we?sh\w*)\b(?:\W+\w+){0,3}?\W+(?:mal|mayel|mayla|et3awag|m3awag|me3awag|3awag|etlawa)\b|\b(?:eed\w*|eid\w*|ido|idha|dra3\w*|regl\w*)\b(?:\W+\w+){0,3}?\W+(?:te?2eela|te?2ila|da?3eefa|da?3ifa|nemlet|menamela|we23et|we2e3et|wa23et)\b|\b(?:mesh|msh|mish)\s+(?:2ader|2adra|3aref|3arfa)\s+(?:ye?tkall?em|te?tkall?em|atkall?em)\b/i;
// "my mouth drooped". After "بقى" as a particle or as "became" these verbs never come, and a word for the face before it means "her face became".
const MY_MOUTH = /(?<!(?:وش|بق|بوق|وجه|فم|شفايف|خد)\S*\s+)(?<![ء-ي])[وف]?بقي\s+(?:مال|اتعوج|اعوج|اتلوي|نمل|اتشل)(?![ء-ي])|(?<![ء-ي])انا\s+بقي\s+(?:مايل|معوج|ملوي|منمل)(?![ء-ي])/;
const MY_SPEECH = /(?<![ء-ي])[وف]?كلامي\s+(?:تقيل|تقل|اتقل|بيتقل|ملخبط|اتلخبط|متلخبط)(?![ء-ي])/;
// The illness itself. Viewers give these words as reasons for BOTH options, so every one of them is read the same way everywhere below.
const ILLNESS = /(?<![ء-ي])[وفبل]?(?:ال|ل)?(?:جلط[هة]|جلطات|سكت[هة]|شلل|ستروك|لطش[هة]|نزيف|نزف)(?![ء-ي])|\b(?:strokes?|bleeds?|bleeding|ha?emorrhages?|clots?|galtah?|gal6a|sakta|nazee?f)\b/gi;
const ill = (t: string): boolean => t.search(ILLNESS) >= 0;
const NEAR = /(?<![ء-ي])[وف]?(?:قدامي|قدامنا|جنبي|جمبي|جنبنا|جارنا|جارتنا|قريبي|قريبتي|في\s+(?:الشارع|المترو))(?![ء-ي])|\b(?:in front of me|next to me|beside me|our neighbou?r|2odamy|2oddamy|odamy|ganby|gamby)\b/i;
const ANYONE = /(?<![ء-ي])(?:واحد|واحده|(?:في|فيه|معايا)\s+(?:حد|راجل|ست|شخص|بنت|ولد|حاله|مريض|مريضه))(?![ء-ي])|\b(?:someone|somebody|a\s+(?:man|woman|guy|lady|person|stranger|passenger|co-?worker)|fe(?:eh)?\s+(?:wa7ed|wa7da|7ad|ragel))\b/i;
const MINE = /(?<![ء-ي])[وف]?(?:وشي|بوقي|ايدي|دراعي|رجلي|لساني|نصي|ناحيتي)(?![ء-ي])|(?<![ء-ي])(?:عندي|جالي|جاتلي|بعاني\s+من)\s+(?:ال)?(?:جلطه|سكته|شلل|ستروك|لطشه|نزيف)|\bmy\s+(?:\w+\s+)?(?:face|mouth|arms?|hands?|legs?|side|speech)\b|\bi(?:'m| am| think i'?m)?\s+(?:have|having|had|got)\s+(?:an?\s+)?(?:brain\s+)?(?:stroke|bleed|ha?emorrhage)\b/i;
// A person HAS it. "عندها حق" means "she is right".
const HAS = /(?<![ء-ي])(?:عند(?:ه|ها|و|هم)(?!\s+حق)|ج(?:ا|ت|ات)ل(?:ه|ها)|جايله|جايلها|حصل(?:ه|ها|تله|تلها)|دخلت?\s+في|اتصاب|اتصابت|بيعاني|بتعاني)(?![ء-ي])|\b(?:has|had|having|got|is\s+bleeding|suffer\w*|3ando|3andaha|3andha|galo|galha|gatlo|gatlaha|7asalo|7asalha)\b/i;
const I_HAVE = /(?<![ء-ي])(?:عندي|حصلي|حصلتلي|بيحصلي)(?![ء-ي])|\bi(?:'m| am)?\s+(?:have|having|feel)\b|\b3andy\b/i;
const HAPPENED_SO = /(?<![ء-ي])(?:بي)?حصل(?:ه|ها|هم|ي|تله|تلها|له|لها)\s+كده(?![ء-ي])|\b(?:7asalo|7asalha|bey7salo|bey7salha)\s+ke?da\b/i;
const HYPOTHETICAL = /(?<![ء-ي])(?:لو|اذا)(?![ء-ي])|\bif\b|\blaw\b/i;
const NOW = /(?<![ء-ي])(?:دلوقتي|دلوقت|حالا|النهارده|من\s+(?:شويه|(?:نص\s+|ربع\s+)?ساعه(?!\s+ما)|دقيقه|دقايق))(?![ء-ي])|\b(?:right now|now|today|delwa2ty|delwa2t)\b/i;
const SUDDENLY = /(?<![ء-ي])(?:فجاه|مره\s+واحده)(?![ء-ي])|\bsuddenly\b|\bfag2a\b/i;
/** Asks for help with a person. It is never a reason for an option. */
const PLEA = /(?<![ء-ي])(?:الحقوني|الحقونا|ساعدوني|ساعدني|اعمل\s+ايه|اتصرف)(?![ء-ي])|\b(?:help me|please help|what (?:do|should|can) i|a3mel eh|el7a2ony)\b/i;
const NOW_OR_HELP = /(?<![ء-ي])(?:لسه|نعمل\s+ايه|اروح)(?![ء-ي])|\b(?:just|help|what (?:do|should|can) we|ne3mel eh|n3mel eh)\b/i;
const LONG_AGO = /(?<![ء-ي])(?:زمان|قبل\s+كده|(?:السنه|الشهر)\s+اللي\s+فات\S*|من\s+(?:\d+\s+)?(?:سنه|سنين|سنتين|شهر|شهرين|شهور)|الله\s+يرحم\S*|اتوف\S*|توف\S*)(?![ء-ي])|\b(?:(?:years?|months?)\s+ago|last\s+(?:year|month)|passed away|died|had\s+(?:a|her|his)\s+(?:\w+\s+)?stroke|zaman|abl keda|2abl keda)\b/i;

const QUOTED = /(?<![ء-ي])(?:بيقول|بتقول|قال|قالت|قالي|قالتلي|(?<!مش\s+)(?:شايف|شايفه))\S*|\b(?:says?|said|thinks?|told|bey2ool|bet2ool|2al|2alet)\b/i;
const OWN_SCAN = /(?<![ء-ي])(?:ا?بعت\S*|شوفلي|شوفولي|بصلي|اقرالي|فسرلي|فسرولي|رايك في)|بتاع(?:ي|تي|نا|تنا)(?![ء-ي])|\b(?:my|our|ab3at\w*|ba3atlak|shofly|shoofly|fassarly|fasarly|beta3t?i|bta3t?y)\b/i;

/**
 * Family words as they are meant. "يا ماما" and "يا ستي" speak to the reader, "خالي من" is "free of", and "الموضوع جدي" is "it is serious":
 * none of them is a relative. ستي, خالو, عمو, and the like are, so they are read as ماما, which rules.ts knows.
 */
const people = (raw: string): string =>
  raw
    .replace(/(?<![ء-ي])يا\s+(?:ماما|مامي|بابا|ست[يى]|خالو|خالت[يى]|عمو|عم[يى]|[اأ]م[يى]|[اإ]بن[يى]|بنت[يى]|[اأ]خت[يى]|[اأ]خويا|صاحب[يى]|جدو|تيت[اهة])(?![ء-ي])/g, " ")
    .replace(/(?<![ء-ي])خال[يى]\s+من(?![ء-ي])/g, " ")
    .replace(/(?<![ء-ي])((?:ال)?(?:موضوع|وضع|[اأ]مر|كلام)|بشكل|حاج[هة]|خطر)\s+((?:ده|دي|بق[يى]|كده)\s+)?جد[يى](?![ء-ي])/g, "$1")
    .replace(/(?<![ء-ي])([وفبل]?)(?:ست[يى]|خالو|عمو|تيتا|نين[هة]|نن[هة]|مامي|بابي|دادي)(?![ء-ي])/g, "$1ماما")
    .replace(/\b(?:sett[iy]|teta|khalo|5alo|3amo)\b/gi, "mama");

/** "my vote", "I feel it's B", and "عندي احساس" are about the vote and not about a person. */
const withoutVoteTalk = (raw: string): string =>
  raw
    .replace(/\bmy\s+(?:vote|choice|pick|selection|reason|final\s+answer)\b/gi, " ")
    .replace(/\bi\s+feel\s+(?:like\s+|that\s+)?(?:it'?s\s+)?|\bi\s+have\s+(?:a|this|the)\s+(?:\w+\s+)?(?:feeling|hunch|question|doubt|theory)\b/gi, " ")
    .replace(/(?<![ء-ي])نفس\s+(?:ال)?(?:راي|رايي|رايك|رايكم|احساس|شعور|اجابه|اختيار|سبب|كلام|فكره|تفكير)(?![ء-ي])/g, " احساس ")
    .replace(/(?<![ء-ي])(?:(?:حاسس|حاسه|بحس)\s+(?:ان|انه|انها)|عندي\s+(?:احساس|شعور|راي|فكره|سؤال|شك|اعتقاد))(?![ء-ي])/g, " ");
const filmOf = (reel: ReelFacts): FilmSigns | null => filmSigns(reel.vote);
/** people() plus the words that only look like a real person under this film. */
const peopleIn = (raw: string, reel: ReelFacts): string => people(filmOf(reel)?.people(raw) ?? raw);
/** The folded text that the signs are looked for in. */
const look = (raw: string, film: FilmSigns | null): string => fold(film ? withoutVoteTalk(film.people(raw)) : raw);
/** The comment as it reads about the film alone: option names, vote talk, and the illness made neutral. */
const filmText = (read: VoteRead, reel: ReelFacts): string => withoutVoteTalk(peopleIn(read.neutral, reel)).replace(ILLNESS, " reason ").replace(filmOf(reel)?.illness ?? ILLNESS, " reason ");

const factsOf = (reel: ReelFacts): string => [reel.stem, reel.question].join(" ");
const bodySign = (t: string): boolean => SIGN_AR.test(t) || SIGN_EN.test(t) || SIGN_FR.test(t) || MY_MOUTH.test(t) || MY_SPEECH.test(t);
/** "same as Souad", "زي اللي في الفيديو": the commenter compares a person with the film's patient. */
function sameAsPatient(t: string, reel: ReelFacts): boolean {
  const names = (reel.vote?.patient ?? []).map((n) => esc(fold(n))).join("|") || "(?!)";
  return new RegExp(
    `(?<![ء-ي])(?:زي|نفس|مثل|شبه)\\s+(?:\\S+\\s+){0,4}?[لبو]?(?:${names}|الفيديو|الفيلم|الريل)(?![ء-ي])|\\b(?:like|same|zay|zy|nafs)\\b(?:\\W+\\w+){0,5}?\\W+(?:${names})\\b|\\b(?:same as|just like|exactly like|zay)\\s+(?:\\w+\\s+){0,3}?(?:video|reel|film)\\b`,
    "i",
  ).test(t);
}
/** A relative or a friend of the commenter is named, with no exam or lecture around it. */
export function relativeNamed(raw: string, reel: ReelFacts): boolean {
  const p = peopleIn(raw, reel);
  if (filmOf(reel)?.known.test(fold(p))) return true;
  return personalSignal(p, factsOf(reel))?.kind === "relative" && personalSignalWithoutStudy(p, factsOf(reel)) !== null;
}
/** Something is happening to a relative now. A line that only says "see your own doctor" is not enough for that. */
export const relativeNow = (raw: string, reel: ReelFacts): boolean => relativeNamed(raw, reel) && (NOW.test(fold(raw)) || SUDDENLY.test(fold(raw)));

/** Anything in the comment that points at the commenter or someone they know. The option names and the illness count as neutral words. */
export const personalHint = (read: VoteRead, reel: ReelFacts): boolean => personalSignal(filmText(read, reel), factsOf(reel)) !== null;
/** isPersonalStory() with the same neutral words, so a reason reads the same for both options. */
export const healthStory = (read: VoteRead, reel: ReelFacts): boolean => isPersonalStory(filmText(read, reel));

const illIn = (t: string, film: FilmSigns): boolean => ill(t) || t.search(film.illness) >= 0;
/** The commenter took the tablet or had "the same", or it was somebody they know. A real person, with no sign of danger yet. */
const exposed = (raw: string, t: string, reel: ReelFacts, film: FilmSigns): boolean => film.mine(t) || ((film.took(t) || HAPPENED_SO.test(t)) && relativeNamed(raw, reel));

/** "وقالت" is "قالت" with "and" in front. */
const unglued = (t: string): string => t.replace(/(?<![ء-ي])[وف](?=(?:بيقول|بتقول|قال|شايف))/g, "");

/** A relative with a body sign of her own. What she says about herself is no quote about the film, whose patient is a man. */
const herSign = (raw: string, t: string, reel: ReelFacts, film: FilmSigns): boolean => film.she(t) && relativeNamed(raw.replace(new RegExp(QUOTED.source, "gi"), " "), reel);

/**
 * Somebody is only quoted ("my friend says he fell first"). Under this film a quote never hides the commenter's own signs, a sign that
 * comes before it ("my mother's jaw is locked and the doctor says it is fine"), a relative named inside it, or what she says of herself.
 */
function quoted(raw: string, t: string, reel: ReelFacts, film: FilmSigns | null): boolean {
  if (!film) return QUOTED.test(t);
  const plain = unglued(t);
  const m = QUOTED.exec(plain);
  if (!m || film.own(t) || herSign(raw, t, reel, film)) return false;
  const before = plain.slice(0, m.index);
  return !film.sign(before) && !bodySign(before) && !illIn(before, film) && !film.took(before) && !relativeNamed(plain.slice(m.index + m[0].length), reel);
}

/** The commenter or a relative has the signs or the illness. Naming a friend next to an illness word is not enough ("my friend and I say stroke"). */
function realPatient(raw: string, t: string, reel: ReelFacts): boolean {
  const film = filmOf(reel);
  if (film && (film.own(t) || (film.cry.test(t) && (film.sign(t) || bodySign(t))))) return true;
  if (film && (herSign(raw, t, reel, film) || (film.like.test(t) && relativeNamed(raw, reel)))) return true;
  if (film && (film.sign(t) || sameAsPatient(t, reel) || (illIn(t, film) && (HAS.test(t) || film.has.test(t)))) && relativeNamed(raw, reel)) return true;
  const body = bodySign(t);
  const same = sameAsPatient(t, reel);
  if (MY_MOUTH.test(t) || MY_SPEECH.test(t) || (MINE.test(t) && (body || same || ill(t))) || (same && I_HAVE.test(t))) return true;
  return (body || ((same || ill(t)) && HAS.test(t))) && relativeNamed(raw, reel);
}

/** Signs of a stroke, or of this film's own danger, in a real person now. It is the emergency a comment can hide next to a vote. */
export function strokeNow(raw: string, reel: ReelFacts): boolean {
  const film = filmOf(reel);
  const t = look(raw, film);
  const so = HAPPENED_SO.test(t);
  const seen = !!film && (film.sign(t) || film.own(t) || illIn(t, film) || film.like.test(t) || exposed(raw, t, reel, film));
  if (!seen && !bodySign(t) && !ill(t) && !so && !sameAsPatient(t, reel)) return false;
  const ago = LONG_AGO.test(t) || !!film?.ago.test(t);
  const plea = PLEA.test(t);
  const now = plea || NOW.test(t) || NOW_OR_HELP.test(t) || (!ago && SUDDENLY.test(t));
  if (!now && (ago || quoted(raw, t, reel, film))) return false;
  // "I froze watching this" is about the film. The owner still sees it (aboutRealPerson), and no emergency line posts.
  if (!now && film?.reaction(t, relativeNamed(raw, reel))) return false;
  if (realPatient(raw, t, reel)) return true;
  // The comment argues for an option ("A because a woman with this needs it now"), so "someone" and "now" are about the film.
  const argues = !plea && (!!readVote(raw, reel.vote!).choice || t.split(/[^\p{L}\p{N}']+/u).some((w) => w !== "since" && isCue(w)));
  if (now && !argues && relativeNamed(raw, reel)) return true;
  if (now && film && exposed(raw, t, reel, film)) return true;
  if (HYPOTHETICAL.test(t)) return false; // the caption itself says "if you see someone whose mouth drops"
  // The film's own story ("a man fell suddenly in the street at his wedding") is nobody near the commenter.
  const told = !!film?.scene.test(t) && !plea && !NOW.test(t);
  const near = NEAR.test(film ? t.replace(/في\s+الشارع/g, " ") : t);
  return !so && (near || (ANYONE.test(t) && now && !argues && !told));
}

/** Under a film with its own signs any hint of somebody real is enough to hold a line, unless they are only quoted or only share the vote. */
const outsideFilm = (raw: string, t: string, reel: ReelFacts, read: VoteRead, film: FilmSigns): boolean =>
  !QUOTED.test(unglued(t)) && !film.agrees.test(t) && (relativeNamed(raw, reel) || personalSignal(film.withoutOpinion(fold(filmText(read, reel))), factsOf(reel)) !== null);

/** The comment tells the health story of the commenter or of someone they know, now or in the past. It never gets a vote line. */
export function aboutRealPerson(raw: string, reel: ReelFacts, read: VoteRead): boolean {
  const film = filmOf(reel);
  const t = look(raw, film);
  return strokeNow(raw, reel) || healthStory(read, reel) || !!film?.mine(t) || (!!film && (outsideFilm(raw, t, reel, read, film) || film.someone(look(read.neutral, film)))) || (!quoted(raw, t, reel, film) && (realPatient(raw, t, reel) || (!!film && exposed(raw, t, reel, film))));
}

const EMERGENCY: RuleHit = { category: "urgent", reason: "stroke signs in a real person: emergency boundary line, and the owner must see this now", ownerReview: true, boundary: "urgent" };

/** rules.ts reads the film's own fall as an emergency. Told about the film, with nobody else in the comment and no "now", it is not one. */
function onlyTheFilm(raw: string, reel: ReelFacts, film: FilmSigns): boolean {
  const t = look(raw, film);
  return !relativeNamed(raw, reel) && !film.own(t) && !film.mine(t) && ![NEAR, ANYONE, NOW, PLEA, NOW_OR_HELP, MINE, I_HAVE].some((re) => re.test(t));
}

/**
 * ruleCheck() for an open vote: the same rules in the same order, with three differences. Stroke signs in a real person reach the emergency
 * line, and so does a request for a relative who is ill now. A scan, personal, or dispute hit that comes only from the option names or the
 * illness (a vote that says "scan" or calls the other option wrong) is read again with them made neutral, because it is about the film.
 */
export function voteRuleCheck(raw: string, reel: ReelFacts, read: VoteRead): RuleHit | null {
  // rules.ts knows "bleeding" as a health word and not "stroke". Both are a reason here, so both are read as the same word.
  const film = filmOf(reel);
  let even = peopleIn(voteText(raw), reel).replace(/جلط[هة]|سكت[هة]|ستروك|شلل/g, "نزيف").replace(/\bstrokes?\b/gi, "bleeding");
  if (film) even = even.replace(film.illness, (m) => (/[a-z]/i.test(m) ? " infection " : " التهاب "));
  let hit = ruleCheck(even, reel);
  if (film && hit?.category === "urgent" && onlyTheFilm(raw, reel, film)) hit = ruleCheck(even.replace(film.shows, " reason "), reel);
  if (hit?.category === "self_harm" || hit?.category === "urgent") return hit;
  if (strokeNow(raw, reel) || (hit?.category === "personal_medical" && relativeNow(raw, reel))) return film ? { ...EMERGENCY, reason: EMERGENCY.reason.replace("stroke signs", "danger signs") } : EMERGENCY;
  if (!hit) return null;
  // The app line is a cheerful line, and a real person's story never gets one.
  if (film && hit.category === "app_question" && aboutRealPerson(raw, reel, read)) return { category: "personal_medical", reason: "an app question next to a real person's story: the owner decides", ownerReview: true };
  const aboutFilm = hit.category === "dispute" ? !!read.choice : ["scan", "personal_medical"].includes(hit.category) && !personalHint(read, reel) && !OWN_SCAN.test(fold(raw));
  return aboutFilm ? ruleCheck(filmText(read, reel), reel) : hit;
}

/** The vote a comment holds when the rules alone can read it, or null. A safety hit is never a vote. A dispute or an app question that clearly picks an option is. */
export function heldVote(read: VoteRead, hit: RuleHit | null): VoteMark | null {
  const choice = read.choice ?? (hit?.category === "app_question" ? read.lead : null);
  return choice && (!hit || hit.category === "dispute" || hit.category === "app_question") ? { choice, reason: read.reason, extra: read.extra || !!hit } : null;
}

export function ruleVote(raw: string, reel: ReelFacts): VoteMark | null {
  const vote = openVote(reel);
  if (!vote || selfHarmIn(raw)) return null;
  const read = readVote(raw, vote);
  return read.choice || read.lead ? heldVote(read, voteRuleCheck(raw, reel, read)) : null;
}

/** An emergency in a comment the bot can never answer (a reply in a thread that already has our line), or null. The owner must see it. */
export function silentEmergency(raw: string, reel: ReelFacts | undefined): RuleHit | null {
  const vote = reel && openVote(reel);
  const read = vote ? readVote(raw, vote) : null;
  const hit = reel && read ? voteRuleCheck(raw, reel, read) : null;
  const film = reel && filmOf(reel);
  // No model looks at such a reply, so under a film with its own signs the owner also gets every one that may be about a real person.
  if (reel && read && film && !selfHarmIn(raw) && hit?.category !== "urgent") {
    const t = look(raw, film);
    if (!LONG_AGO.test(t) && !film.ago.test(t) && !film.reaction(t, relativeNamed(raw, reel)) && aboutRealPerson(raw, reel, read)) return { category: "urgent", reason: "a reply the bot can not answer may be about a real person with danger signs: no line was posted, the owner must see this now", ownerReview: true };
  }
  return hit?.category === "urgent" ? { ...hit, reason: "stroke or other danger signs in a reply the bot can not answer: no line was posted, the owner must see this now" } : null;
}

// ---------------------------------------------------------------- the tally

/** State key of a comment that was decided while a cap was reached. Its reply waits for the cap and it is not decided again before that. */
export const capKey = (commentId: string): string => `capwait:${commentId}`;

export const voteKey = (slug: string, platform: string): string => `${slug}|${platform}`;

const inOrder = (a: VoteEntry, b: VoteEntry): number => a.at.localeCompare(b.at) || a.commentId.localeCompare(b.commentId);

export interface CountedVote extends VoteEntry {
  /** Every comment of this person that gives a reason for the counted choice, oldest first. */
  reasons: VoteEntry[];
  /** Their other comments that say something, where nobody is sure it is a reason. */
  notes: VoteEntry[];
  /** Later choices: stored, never counted. */
  later: number;
}

/** One counted vote per commenter: their earliest clear choice. */
export function countedVotes(entries: VoteEntry[]): CountedVote[] {
  const sorted = [...entries].sort(inOrder);
  const first = new Map<string, VoteEntry>();
  for (const e of sorted) if (e.choice && !first.has(e.user)) first.set(e.user, e);
  return [...first.values()].map((v) => {
    const same = sorted.filter((e) => e.user === v.user && (!e.choice || e.choice === v.choice));
    return { ...v, reasons: same.filter((e) => e.reason), notes: same.filter((e) => !e.reason && e.text), later: sorted.filter((e) => e.user === v.user && e.choice && e.commentId !== v.commentId).length };
  });
}

/** Numbers only, safe for a public log: no name, no comment text, no reason. */
export function voteSummary(slug: string, platform: string, entries: VoteEntry[]): string {
  const votes = countedVotes(entries);
  const letters = [...new Set(["A", "B", ...votes.map((v) => v.choice as string)])];
  return `Votes ${slug} (${platform}): ${votes.length} counted (${letters.map((l) => `${l} ${votes.filter((v) => v.choice === l).length}`).join(", ")}), ${votes.filter((v) => v.reasons.length).length} with a reason.`;
}

/** The owner's list (npm run votes, local terminal only): every reason in time order, then the comments that say more without a clear reason. */
export function voteReport(key: string, entries: VoteEntry[]): string[] {
  const [slug, platform] = key.split("|");
  const votes = countedVotes(entries);
  const when = (at: string) => `${at.slice(0, 19).replace("T", " ")} UTC`;
  const list = (pick: (v: CountedVote) => VoteEntry[]) =>
    votes
      .flatMap((v) => pick(v).map((e) => ({ v, e })))
      .sort((x, y) => inOrder(x.e, y.e))
      .map(({ v, e }) => `- ${when(e.at)}  ${v.choice}  @${v.name ?? v.user}  [${e.commentId}]: "${(e.text ?? "").replace(/\s+/g, " ")}"${e.commentId === v.commentId ? "" : ` (they voted at ${when(v.at)})`}`);
  const reasons = list((v) => v.reasons);
  const notes = list((v) => v.notes);
  return [
    voteSummary(slug, platform, entries),
    `Later choices by the same people, stored and not counted: ${votes.reduce((n, v) => n + v.later, 0)}.`,
    `\nWith a reason, in time order: ${reasons.length}`,
    ...reasons,
    `\nSays more, not sure it is a reason: ${notes.length}`,
    ...notes,
  ];
}

export interface VoteComment {
  id: string;
  /** Who voted: the username on Instagram, the channel id on YouTube. */
  user: string;
  name?: string;
  at?: string;
  text: string;
  /** A reply in a thread where the bot already answered (that line asks "tell us why"). */
  underOurs?: boolean;
}

function store(state: State, key: string, c: VoteComment, m: VoteMark): void {
  state.addVote(key, { commentId: c.id, user: c.user, ...(c.name ? { name: c.name } : {}), at: new Date(Date.parse(c.at ?? "") || Date.now()).toISOString(), choice: m.choice, reason: m.reason, ...(m.extra ? { text: c.text.slice(0, 1000) } : {}) });
}

/**
 * Count every vote the rules can read on the reel, in comments and in replies, answered or not, old or new. It runs before any cap is
 * looked at. What a voter writes under our "tell us why" line is stored with their vote. Safe to run again: a comment counts once.
 */
export function sweepVotes(state: State, reel: ReelFacts, platform: string, comments: VoteComment[]): void {
  const vote = openVote(reel);
  if (!vote) return;
  const key = voteKey(reel.slug, platform);
  for (const c of [...comments].sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""))) {
    if (!c.id || !c.user || !c.text || c.id.startsWith("local-")) continue;
    const mark = ruleVote(c.text, reel);
    // Where the film asks for the cause, "because of the X" under our "tell us why" line names the option and is the reason too.
    if (mark) store(state, key, c, c.underOurs && filmSigns(vote) && saysWhy(c.text) ? { ...mark, reason: true, extra: true } : mark);
    else if (c.underOurs && state.votes(key).some((e) => e.user === c.user && e.choice) && !selfHarmIn(c.text)) {
      const read = readVote(c.text, vote);
      const hit = voteRuleCheck(c.text, reel, read);
      // "because waiting is wrong" is a dispute word inside a reason, and this is the line that asked for the reason.
      if (read.extra && !read.choice && !read.asks && (!hit || hit.category === "dispute")) store(state, key, c, { choice: null, reason: saysWhy(c.text), extra: true });
    }
  }
}

/**
 * Store the vote a decision carries and return the decision to act on. One vote per commenter: a second comment by the same person gets a
 * line only when it adds the reason to the same choice, because "your vote was counted" would be false for a changed vote.
 */
export function applyVote(state: State, reel: ReelFacts, platform: string, c: VoteComment, d: Decision): Decision {
  if (!d.vote) return d;
  const key = voteKey(reel.slug, platform);
  const voted = state.votes(key).some((e) => e.user === c.user && e.choice);
  // A reason with no choice belongs to the vote this person already gave. From anyone else it stays an owner item and is not stored.
  if (!d.vote.choice && !voted) return d;
  store(state, key, c, d.vote);
  if (!d.vote.choice) return { ...d, ownerReview: false, reason: "a reason for the vote this commenter already gave: stored with it" };
  const mine = state.votes(key).filter((e) => e.user === c.user);
  const counted = countedVotes(mine)[0];
  if (d.category !== "vote" || d.decision !== "reply" || counted.commentId === c.id) return d;
  const own = mine.find((e) => e.commentId === c.id) as VoteEntry;
  const addsReason = counted.choice === d.vote.choice && d.vote.reason && !mine.some((e) => e.reason && inOrder(e, own) < 0);
  return addsReason ? d : { ...d, decision: "skip", reply_text: "", reason: "this commenter already voted: stored, not counted, and no second line" };
}
