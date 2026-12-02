// Deterministic first pass, run BEFORE any model call (threads-bot pattern: directConcern runs
// before the model). Emergencies, scan requests, and explicit personal advice requests get a
// fixed boundary line. Complaints, spam, injection, AI questions, and disputes go to the owner
// list. App questions get an approved template variant.
// Patterns cover English, Egyptian Arabic, and Franco-Arabic (Arabizi).

import type { ReelFacts } from "./reels";

export type Lang = "ar" | "en";

type TermSource = Pick<ReelFacts, "medicalTerms" | "acceptedAnswers" | "partialAnswers" | "answer" | "stem" | "question" | "takeaway" | "onScreen">;

/** What the rules need from a reel: its key terms and its fact text. Built once per comment by reelTerms(). */
export interface ReelTerms {
  factsText: string;
  /** Option names and key terms: the reel's medical terms plus the words of its accepted and partial answers. */
  terms: string[];
}
// Words too common or too symptom-like to prove a comment is about the reel ("fever", "stone", "dose").
const GENERIC_TERMS = new Set(["dose", "doses", "age", "band", "specialists", "mg", "ml", "micrograms", "infusion", "enzyme", "culture", "saline", "sodium", "potassium", "glucose", "ultrasound", "stimulation", "elevation", "catheter", "drainage", "kidney", "fever", "rigors", "stone", "obstruction", "crisis", "inferior"]);
const ANSWER_STOP = new Set(["with", "into", "from", "that", "this", "than", "then", "after", "before", "first", "give", "given", "treated", "once", "and", "the", "for", "not"]);
export function reelTerms(reel: TermSource): ReelTerms {
  const out = new Set<string>();
  const add = (t: string) => {
    const k = t.trim();
    if (!k) return;
    if (k.length <= 2 ? /^[A-Z]{2}$/.test(k) : !GENERIC_TERMS.has(k.toLowerCase())) out.add(k);
  };
  for (const t of reel.medicalTerms ?? []) add(t);
  for (const phrase of [...(reel.acceptedAnswers ?? []), ...(reel.partialAnswers ?? [])]) {
    if (phrase.length >= 3 && /[A-Za-z]/.test(phrase)) out.add(phrase.trim());
    // Arabic accepted and partial phrases (الأدرينالين, كروب, الإجابة بي) name the option too. Letters alone (ب, أ) are too short.
    if (/[ء-ي]/.test(phrase) && phrase.trim().length >= 4) out.add(phrase.trim());
    for (const w of phrase.match(/[A-Za-z][A-Za-z']{3,}/g) ?? []) if (!ANSWER_STOP.has(w.toLowerCase()) && !GENERIC_TERMS.has(w.toLowerCase())) out.add(w);
  }
  const factsText = [reel.stem, reel.question, reel.answer, reel.takeaway, ...(reel.onScreen ?? [])].join(" ");
  return { factsText, terms: [...out] };
}
const escRe = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The first reel term the comment names, or null. Two-letter terms (IM, IV, CT) match in capitals only so "im" never counts. */
export function mentionedTerm(raw: string, rt?: ReelTerms): string | null {
  if (!rt) return null;
  const text = normalizeComment(raw, false);
  for (const t of rt.terms) {
    if (t.length <= 2) {
      if (new RegExp(`(?<![A-Za-z])${t}(?![A-Za-z])`).test(raw)) return t;
    } else if (/[ء-ي]/.test(t)) {
      if (text.includes(normalizeComment(t, false))) return t;
    } else if (new RegExp(`(?<![a-z])${escRe(t.toLowerCase())}(?![a-z])`).test(text)) return t;
  }
  return null;
}

export type RuleCategory =
  | "personal_medical"
  | "urgent"
  | "scan"
  | "complaint"
  | "dispute"
  | "spam"
  | "injection"
  | "provenance"
  | "app_question"
  | "tag_only"
  | "emoji_only"
  | "self_harm";

export interface RuleHit {
  category: RuleCategory;
  reason: string;
  /** true = the owner must see it (listed in the review queue). */
  ownerReview: boolean;
  /** threads-bot boundary line to post instead of advice (once per commenter and reel). */
  boundary?: "personal" | "scan" | "urgent";
}

const AR = /[؀-ۿ]/g;
const LATIN = /[A-Za-z]/g;

/** Commenter's language. Arabic script or Arabizi (digits as letters, Egyptian words) -> "ar". */
export function detectLang(text: string): Lang {
  const ar = (text.match(AR) ?? []).length;
  const la = (text.match(LATIN) ?? []).length;
  if (ar > 0 && ar >= la * 0.3) return "ar";
  if (isArabizi(text)) return "ar";
  return "en";
}

export function isArabizi(text: string): boolean {
  const t = text.toLowerCase();
  const digitWords = (t.match(/\b[a-z]*[23578][a-z]+\b|\b[a-z]+[23578]\b/g) ?? []).filter((w) => !/^(co2|spo2|paco2|o2|h2o|b12|t3|t4|t2|d5w|ng|mg)$/.test(w));
  const egyptian = /\b(ana|enta|enty|inta|eh|ezay|izzay|keda|msh|mesh|mish|3ayez|3ayza|3ashan|ya3ni|ba2a|el7|7aga|bgd|bgad|bta3|btaa|leh|fein|fen|feen|kam|bkam|aywa|la2|tayeb|mashy|habibi|w\s?allah)\b/;
  return digitWords.length >= 1 && egyptian.test(t) || digitWords.length >= 2;
}

// ---- one normalisation for every rule (review 2 Dec 2026, review2 finding 1): adding words to lists never reaches a
// fresh phrasing, so the comment is normalised ONCE before any rule reads it. Curly quotes become ', a final ى
// becomes ي, a standalone اية or إية becomes ايه, Arabic-Indic digits become ASCII, tashkeel and tatweel go, a letter
// repeated 3 or more times collapses to one, spaces collapse, and Latin text is lowercased. The function is idempotent.
/** `collapse` false keeps repeated letters (a link such as www.x.com must still read as a link). */
export function normalizeComment(raw: string, collapse = true): string {
  let t = raw
    .replace(/[‘’‚‛ʼʹ`´]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/ى(?![ء-ي])/g, "ي")
    .replace(/(?<![ء-ي])[اإ]ي[ةه](?![ء-ي])/g, "ايه");
  if (collapse) t = t.replace(/([A-Za-zء-ي])\1{2,}/g, "$1");
  return t.toLowerCase().replace(/\s+/g, " ").trim();
}

// ---- personal medical, the threads-bot way (threads-bot/src/concerns.ts + voice-lean.ts rule 7)
//
// threads-bot separates two things:
//   * an EXPLICIT request for personal advice (symptoms, tests, doses, treatment for me or my
//     child) gets ONE approved boundary sentence per commenter and post, never advice;
//   * a personal STORY with no request is eligible for brief empathy (the model decides), and
//     mentioning illness, a hospital, or advice someone received is not a request.
// Scan-review requests get a fixed decline and immediate-danger wording a short emergency line.
//
// Owner order, 2 Dec 2026: the boundary line goes ONLY when the commenter asks about their own body,
// symptoms, results, scan, dose, or treatment, or about a named person they know (my mum, ابني, mama).
// General study questions are educational and go to the model: "what is the dose of X in Y", "why not CT
// first", "first line for Z", "is this the same as W", "in my exam they asked ...", "a patient in our ward
// had this". So a request needs (1) a person the commenter knows or their own body, (2) a health word, and
// (3) a request word, and study framing (exam, ward, lecture) cancels the weaker own-body case.

// Arabic has no \b in JS regex: a word is bounded by "not an Arabic letter", with one optional
// attached prefix letter (ل و ب ف) so "لجدتي" and "وماما" still match.
const AR_LETTER = "\\u0621-\\u064A\\u0671-\\u06D3"; // letters only: the Arabic question mark and comma sit in the same block
const ARW = (alts: string): RegExp => new RegExp(`(?<![${AR_LETTER}])[لوبف]?(?:${alts})(?![${AR_LETTER}])`);

// The person: a relative or a friend the commenter names (never "he" or "she", which is the reel's patient).
// Family counts as soon as it is named (unless it only appears with a speech verb, see relativeCounted). A peer
// (friend, colleague, neighbour) counts only when a health-state word follows, because a friend or a colleague
// is usually quoted in a study question ("my friend says IV first, should we listen?").
const FAMILY_EN = /\bmy\s+(?:\d+[\s-]*(?:years?|yrs?|months?|weeks?)[\s-]*old|\d+[\s-]*y\/?o|hubby|hubs|wifey|twins?|(?:little|baby|newborn|toddler|infant)\b|mom|mum|mother|dad|father|son|daughter|baby|child|children|kid|kids|wife|husband|sister|brother|grandma|grandmother|grandpa|grandfather|granny|aunt|uncle|cousin|partner|boyfriend|girlfriend|fianc[eé]e?|in-?laws?|mother-in-law|father-in-law|nephew|niece)\b/i;
const PEER_EN = /\bmy\s+(?:friend|neighbou?r|colleague|classmate|roommate|flatmate)\b/i;
// "mum" or "mom" or "mama" with no "my" ("mum stopped her cortisone what do I do"). Not after the, this, that, a, his, her,
// their, your, our (the reel's patient). Study framing cancels it, like the own-body case.
const BARE_MUM_EN = /(?<!\b(?:the|this|that|a|an|his|her|their|your|our|my|one) )\b(?:mum|mom|mommy|mummy|mama|grandma|grandpa|granny|grandmother|grandfather)\b/i;
const FAMILY_AR = ARW("والدتي|والدي|طفلي|طفلتي|ابنتي|زوجي|اخي|أخي|ماما|مامتي|أمي|امي|بابا|أبويا|ابويا|أخويا|اخويا|أختي|اختي|ابني|إبني|بنتي|جوزي|مراتي|زوجتي|جدتي|جدي|تيتة|تيته|جدو|خالتي|عمتي|خالي|عمي|عيالي|ولادي|حماتي|حمايا|حمويا|خطيبي|خطيبتي");
const PEER_AR = ARW("صاحبي|صديقي|صاحبتي|صديقتي|زميلي|زميلتي|جاري|جارتي");
const FAMILY_FR = /\b(?:mama|mamty|mamti|baba|babaya|abooya|abouya|abuya|akhooya|a5ooya|a5oya|okhty|o5ty|okhti|ebny|ebni|bnty|bnti|gozy|gozi|merati|mrati|gedty|gedo|gadty|khalty|5alty|3amty|3ammty)\b/i;
const PEER_FR = /\b(?:sa7by|sa7bi|sa7bety|sa7aby|sahby|zameely|zamily)\b/i;
const REL_EN = new RegExp(`${FAMILY_EN.source}|${PEER_EN.source}`, "i");
const REL_AR = new RegExp(`${FAMILY_AR.source}|${PEER_AR.source}`);
const REL_FR = new RegExp(`${FAMILY_FR.source}|${PEER_FR.source}`, "i");

// A person who is only quoted: "my friend says", "ماما بتقول", "زميلي قالي", "sa7by bey2ool".
const SPEECH_EN = /\b(?:says?|said|saying|told|tells?|thinks?|thought|asked|asks?|claims?|reckons?|insists?)\b/i;
const SPEECH_AR = ARW("بيقول|بتقول|يقول|تقول|بيقولي|بتقولي|بيقولوا|قال|قالت|قالي|قالتلي|قاللي|شايف|شايفة|شايفه|سألني|سألتني|بيسأل|بتسأل|بيشوف|بتشوف|شايفين");
const SPEECH_FR = /\b(?:bey2ool|bey2ol|by2ool|by2ol|bt2ool|bet2ool|betqool|bey2oly|2alet|2alli|2alle|2aly|2ali|shayef|shayfa|sa2alny|sa2alni)\b/i;
const isSpeech = (s: string): boolean => SPEECH_EN.test(s) || SPEECH_AR.test(s) || SPEECH_FR.test(s);

// What a peer must be doing for the comment to be about their health: has, is, got, عنده, عندها, تعبان, بيحس, 3ando.
const HEALTH_STATE = new RegExp(
  `\\b(?:has|have|had|is|are|was|got|gets?|feels?|feeling|sick|ill|diabetic|asthmatic|suffers?|suffering|3ando|3andaha|3andoh|3ayan|ta3ban|ta3bana|ba7es|by7es|bt7es)\\b|${ARW("عنده|عندها|عندهم|عندو|تعبان|تعبانة|تعبانه|بيحس|بتحس|حاسس|حاسة|حاسه|بيعاني|بتعاني|بيشتكي|بتشتكي|مريض|مريضة|مريضه").source}`,
  "i",
);

function matchEnds(re: RegExp, text: string): number[] {
  return [...text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))].map((m) => (m.index ?? 0) + m[0].length);
}
const wordsAfter = (text: string, at: number, n: number): string => text.slice(at).trim().split(/\s+/).slice(0, n).join(" ");

// What a quoted relative is REPORTED to feel or have: a possessive body part, "she has", "since morning", عندها, وجع, 3andaha.
const REPORTED_HEALTH = new RegExp(
  `\\b(?:her|his)\\s+(?:chest|head|heart|stomach|belly|back|throat|leg|legs|arm|arms|eyes?|sugar|pressure|breathing)\\b|\\b(?:she|he)\\s+(?:has|have|had|can'?t|cannot|feels?|is having|got)\\b|\\bsince\\s+(?:this\\s+|last\\s+)?(?:morning|yesterday|night|today)\\b|\\b(?:3andaha|3ando|3andoh|wag3|wag3a)\\b|${ARW("عنده|عندها|وجع|بتوجعها|بيوجعه|بتوجع|بيوجع|من الصبح|من امبارح").source}`,
  "i",
);

/**
 * Is a person the commenter knows named in a way that makes the comment about THAT person's health?
 * Family: yes, unless every mention only sits next to a speech verb within 5 words ("ماما دكتورة وبتقول").
 * A friend, colleague, or neighbour: only when a health-state word follows within 4 words.
 */
function relativeCounted(text: string, study: boolean): boolean {
  const family = [...matchEnds(FAMILY_EN, text), ...matchEnds(FAMILY_AR, text), ...matchEnds(FAMILY_FR, text)];
  if (family.some((end) => !isSpeech(wordsAfter(text, end, 5)))) return true;
  if (study) return false;
  // Review2 finding 1: a speech verb does not hide a real report ("my mum says her chest feels tight since morning").
  if (family.some((end) => REPORTED_HEALTH.test(wordsAfter(text, end, 10)))) return true;
  const peer = [...matchEnds(PEER_EN, text), ...matchEnds(PEER_AR, text), ...matchEnds(PEER_FR, text)];
  if (peer.some((end) => !isSpeech(wordsAfter(text, end, 4)) && HEALTH_STATE.test(wordsAfter(text, end, 4)))) return true;
  return matchEnds(BARE_MUM_EN, text).some((end) => !isSpeech(wordsAfter(text, end, 5)));
}

// The commenter's own body or care ("I get dizzy", "my chest hurts", عندي صداع, 3andy sokar).
const SYMPTOM_SRC = "stones?|pneumonia|covid|cancer|hypertension|pain|ache|aches|dizz\\w*|faint\\w*|rash|fever|cough|headache|palpitations?|seizures?|diabet\\w*|asthma\\w*|allerg\\w*|anaphyla\\w*|hypo\\w*|migraine|infection|swelling|bleeding|nausea|vomit\\w*|breathless\\w*|shortness of breath|chest tightness|symptoms?|attacks?|episodes?|sweat\\w*|shak\\w*|tremor\\w*|high pressure|low pressure|high sugar|low sugar";
// "I take pharmacology next term" is a student, "I take insulin" is a patient: take, took, and stopped taking count only before a drug.
const DRUG_SRC = "adrenaline|epinephrine|epipen|insulin|steroids?|prednisolone|prednisone|hydrocortisone|cortisone|dexamethasone|metformin|aspirin|ticagrelor|clopidogrel|statins?|antibiotics?|painkillers?|pills?|tablets?|medicines?|medication|meds|inhaler|ventolin|salbutamol|warfarin|heparin|ibuprofen|paracetamol|panadol";
const OWN_EN = new RegExp(
  `\\bi(?:'ve| have| had| get| got| keep getting| feel| felt| am feeling|'m feeling| am having|'m having| im having)\\s+(?:(?!question|doubt|query)\\w+\\s+){0,4}?(?:${SYMPTOM_SRC})\\b|\\bi(?:'m| am)\\s+(?:\\d+\\s+(?:weeks?|months?)\\s+)?(?:allergic|diabetic|asthmatic|pregnant|on)\\b|\\bi\\s+(?:faint\\w*|pass(?:ed)? out|was diagnosed)\\b|\\bi\\s+(?:take|took|stopped taking|am taking|'m taking)\\s+(?:\\w+\\s+){0,2}(?:${DRUG_SRC})\\b|\\bmy\\s+(?:chest|head|heart|blood pressure|blood sugar|sugar|glucose|bp|pulse|stomach|belly|back|throat|skin|rash|symptoms?|levels?|dose|medication|medicines?|meds|inhaler|insulin|pills?|tablets?|cough|fever|pain|period|legs?|arms?|eyes?|heartbeat)\\b`,
  "i",
);
const OWN_AR = ARW("عندي|عندى|بعاني|بحس|حاسس|حاسة|حاسه|بيحصلي|بيجيلي|بتجيلي|بيجيلى|باخد|باخدها|باخده|تعبان|تعبانة|تعبانه|بيوجعني|بتوجعني|وجعني|ضغطي|سكري|سكرى|دوايا|علاجي|جرعتي|أعراضي|اعراضي|قلبي|صدري|بطني|دماغي|رأسي|راسي");
const OWN_FR = /\b(?:3andy|3andi|3ndy|3ndi|ba3any|ba7es|7asess|7ases|7asa|bakhod|bakhud|ba5od|ba5ud|ta3ban|ta3bana|dagheti|daghti|sokary|sokari|dawaya|dwaya|gor3ety|alby|sedry|batny|da2ety)\b/i;

// A health word anywhere in the comment (a drug, a symptom, a body system), English, Arabic, or Franco-Arabic.
const HEALTH = /\b(symptoms?|cortisone|hydrocortisone|dexamethasone|stones?|addison\w*|confus\w*|sweat\w*|shak\w*|pain|hurts?|ache|attacks?|episodes?|allerg\w*|anaphyla\w*|rash|faint\w*|dizz\w*|seizures?|sugar|glucose|diabet\w*|hypo\w*|asthma|copd|epipen|inhaler|doses?|pills?|tablets?|medicine|medication|meds|insulin|steroids?|prednisolone|adrenaline|antibiotics?|sick|ill|hospital|diagnosed|breath\w*|oxygen|chest|heart|palpitations?|fever|cough|blood pressure|bp|saturation|sats|treatment|injection|vomit\w*|nausea|bleeding|swelling|infection|migraine|headache|collaps\w*|unresponsive|seizing)\b|(بيدوخ|بتدوخ|دايخ|دايخة|دايخه|سكر|ضغط|حساسية|نوبة|نوبات|ربو|دوخة|أغمى|اغمى|مستشفى|دوا|دواء|ادوية|أدوية|علاج|أعراض|اعراض|الأعراض|الاعراض|تعبان|تعبانة|تعبانه|بيتعب|بتتعب|بيحصلها|بيحصله|بيحصلي|سخن|سخنة|سخنه|بيتشنج|بتتشنج|تشنجات|تشنج|بيعرق|بتعرق|جرعة|جرعته|جرعتها|حقنة|ستيرويد|كورتيزون|انسولين|إنسولين|ادرينالين|أدرينالين|مضاد حيوي|مضادات|حبوب|وجع|ألم|صداع|حرارة|سخونية|كحة|قيء|ترجيع|نزيف|ورم|التهاب|قلب|صدر|نفس)|\b(ka7a|ko7a|ka7et|doukha|dokha|so5ona|ro3af|3ar2an|aspirin|sokar|sukar|da8t|dagt|daght|ta3ban|ta3bana|so3'a|so3a|so5n|so5na|so5ana|sodaa3|doa|dwa|gor3a|gor3et|ge3a|7asasya|7sasya|nobet|nobat|mostashfa|wag3|wag3a|7arara|so5ney)\b/i;

// What the commenter asks for: what to do, whether to take or give something, how much to take, is it normal.
const REQUEST_EN = new RegExp(
  [
    "\\b(?:should|could|can|may|would|do|does|will|must)\\s+(?:i|we|my\\s+\\w+)\\b",
    "\\bwhat\\s+(?:should|do|can|could|would)\\s+(?:i|we)\\b",
    "\\bwhat\\s+(?:medicine|medication|treatment|test|dose)\\b.{0,25}\\b(?:should|do|can)\\b",
    "\\bhow\\s+(?:much|many|often|long)\\b.{0,30}\\b(?:should|can|could|do)\\s+(?:i|we|she|he)\\b",
    "\\bis\\s+(?:it|this|that)\\s+(?:normal|safe|ok|okay|serious|dangerous|bad|worrying|concerning|a problem)\\b",
    // Review 2 Dec 2026 (finding B): "ER or wait", "go or wait".
    "\\bor\\s+wait\\b",
    "\\b(?:am i|are we|is he|is she)\\s+(?:ok|okay|safe|normal|at risk)\\b",
    "\\bshould\\s+(?:she|he)\\s+(?:take|get|have|stop|go|see|worry)\\b",
    "\\b(?:please|can you|could you)\\s+(?:help|advise|diagnose|tell me)\\b",
    "\\b(?:i|we)\\s+(?:need|want)\\s+(?:medical\\s+)?advice\\b",
    "\\b(?:should|do)\\s+(?:i|we)\\s+(?:be\\s+)?(?:worry|worried|panic)\\w*\\b",
    "\\bworried\\b",
    // Added after the 2 Dec 2026 review: a dose or treatment asked for a person and "could it be".
    "\\bwhat\\s+(?:dose|doses|medicine|medication|treatment|drug)s?\\b",
    "\\bhow\\s+much\\b.{0,40}\\bfor\\s+(?:my|him|her|them)\\b",
    "\\b(?:could it be|is it a|is it an|is this a|is this an)\\b",
    "\\bwhat\\s+(?:should|can|could|do)\\s+(?:he|she|they)\\s+(?:do|take|get|give)\\b",
  ].join("|"),
  "i",
);
const REQUEST_AR = ARW(
  "أعمل إيه|اعمل ايه|اعمل إيه|أعمل ايه|نعمل إيه|نعمل ايه|يعمل ايه|تعمل ايه|يعمل إيه|تعمل إيه|ينفع|آخد إيه|اخد ايه|آخد كام|اخد كام|ناخد كام|أخد كام|(?:أ|ا|ن)ديله كام|(?:أ|ا|ن)ديلها كام|جرعتي كام|جرعته كام|جرعتها كام|أروح لدكتور|اروح لدكتور|اروح للدكتور|أروح للدكتور|ده طبيعي|دا طبيعي|ده خطر|دا خطر|ده خطير|أقلق|اقلق|(?:أ|ا|ن)ديله (?:إيه|ايه)|(?:أ|ا|ن)ديلها (?:إيه|ايه)|(?:أ|ا|ن)ديها (?:إيه|ايه)|(?:أ|ا|ن)ديه (?:إيه|ايه)|(?:أ|ا|ن)ديهم (?:إيه|ايه)|(?:أ|ا|ن)ديلهم (?:إيه|ايه)|(?:أ|ا|ن)ديها كام|(?:أ|ا|ن)ديلهم كام|(?:ت|ي|ن)(?:أ|ا)خد (?:إيه|ايه)|(?:أ|ا)عمله (?:إيه|ايه)|(?:أ|ا)عملها (?:إيه|ايه)|اروح الطوارئ|أروح الطوارئ|اروح المستشفى|أروح المستشفى|ساعدوني|ساعدني|محتاج نصيحة|محتاجة نصيحة|تنصحوني|تنصحني|اوقف الدوا|أوقف الدوا|أكمل الدوا|اكمل الدوا|(?:أ|ا|ن)ديل(?:ه|ها|هم)|الجرعة|جرعة|(?:ده|دا|دي) (?:قلب|سكر|ضغط|جلطة|نوبة)",
);
const REQUEST_FR = /\b(?:nedelo eh|nedelha eh|nedeeh eh|nedihom eh|a3mlha eh|a3mlo eh|momken a5od|momken akhod|momken a5do|a3mel eh|a3ml eh|e3mel eh|ne3mel eh|n3mel eh|ynfa3 a5od|yenfa3 a5od|ynfa3 akhod|yenfa3 akhod|ynfa3 (?:a|n)deeh?|a5od eh|a5od kam|akhod kam|tabe3y|tabei3y|tab3y|a2la2|a2ala2|aro7 (?:le|lel) (?:doctor|doktor|dktor))\b/i;

/** Study or learner framing: an exam, a lecture, a ward round. It cancels the weak own-body case. */
const STUDY_EN = /\b(exams?|osce|finals?|quiz|mcqs?|sbas?|viva|lectures?|textbook|study|studying|revising|revision|rotation|ward|ward round|placement|med school|medical school|professor|prof|resident|registrar|consultant|attending|they asked|was asked|we were asked|the question|the reel|this case|the case)\b/i;
const STUDY_AR = ARW("امتحان|الامتحان|امتحانات|اختبار|الاختبار|اوسكي|أوسكي|محاضرة|المحاضرة|المحاضره|كتاب|المنهج|مذاكرة|بذاكر|بذاكرها|ذاكرت|كلية|الكلية|ورد|الورد|الوارد|ريزيدنت|استشاري|اتسألنا|اتسألت|سألونا|الحالة|الحاله|الريل");
const STUDY_FR = /\b(?:exam|el exam|imt7an|el imt7an|emt7an|lecture|el lecture|mo7adra|el mo7adra|kolleya|el kolleya|zakart|bazaker|bzaker|ward|el ward|resident|el case|el 7ala|el 7alah|el reel|osce)\b/i;

export type PersonalKind = "own" | "relative";

// A long-term condition of the commenter's own ("I have diabetes", "I'm diabetic", عندي سكر, 3andy sokar). Study
// framing never cancels it: "عندي سكر وفي الامتحان اعمل ايه لو جالي hypo" is still a patient asking for care.
const CHRONIC_OWN = new RegExp(
  `\\bi(?:'m| am)\\s+(?:a\\s+)?(?:diabetic|asthmatic|epileptic|hypertensive)\\b|\\bi\\s+have\\s+(?:type\\s*[12]\\s+)?(?:diabetes|asthma|epilepsy|hypertension|copd|addison\\w*)\\b|\\bi(?:'m| am)\\s+on\\s+(?:insulin|steroids?)\\b|\\b3andy\\s+(?:sokar\\w*|da8t|rabw)\\b|${ARW("عندي سكر|عندي سكري|عندي سكرى|عندي ضغط|عندي ربو|عندي صرع|انا سكري|أنا سكري|انا مريض سكر").source}`,
  "i",
);
// A triage question about symptoms with nobody named: "kidney stone and fever, ER or wait?". It is about the
// commenter or someone near them, never a study question, unless study framing is present.
const TRIAGE = new RegExp(
  `\\b(?:er|a&e|emergency room|hospital)\\s+or\\s+(?:wait|not|home|stay)\\b|\\bgo\\s+to\\s+the\\s+(?:er|hospital|a&e|emergency)\\b|\\bshould\\s+(?:i|we)\\s+go\\b|${ARW("اروح الطوارئ|أروح الطوارئ|اروح المستشفى|أروح المستشفى|اروح لدكتور|أروح لدكتور").source}`,
  "i",
);

/**
 * Does the comment ask for personal medical help? "relative": about a person the commenter knows (see
 * relativeCounted: a quoted friend, colleague, or parent is not one). "own": about the commenter's own body,
 * cancelled by study framing ("in my exam they asked what dose I should give", "a patient in our ward had
 * this, what should I do") unless it is a long-term condition of their own. A general question (no person, no
 * own body) is never personal: it is an educational question.
 */
export function personalAdviceKind(raw: string): PersonalKind | null {
  const text = normalizeComment(raw);
  const request = REQUEST_EN.test(text) || REQUEST_AR.test(text) || REQUEST_FR.test(text) || TRIAGE.test(text);
  if (!request || !HEALTH.test(text)) return null;
  const study = STUDY_EN.test(text) || STUDY_AR.test(text) || STUDY_FR.test(text);
  if (relativeCounted(text, study)) return "relative";
  if (CHRONIC_OWN.test(text)) return "own";
  if (!study && (OWN_EN.test(text) || OWN_AR.test(text) || OWN_FR.test(text) || TRIAGE.test(text))) return "own";
  return null;
}

export function requestsPersonalAdvice(raw: string): boolean {
  const text = normalizeComment(raw);
  // "I was asked / told ..." stories are not requests (threads-bot concerns.ts), unless it is happening now.
  const sentences = text.split(/(?<=[.!?؟])\s+/);
  const live = sentences.filter((s) => !(/\b(?:asked|was told|were told|was advised|were advised|doctor said|doctor told)\b/i.test(s) && !/\b(?:now|today|still)\b/i.test(s)));
  return personalAdviceKind(live.join(" ")) !== null;
}

// Copied from threads-bot/src/concerns.ts directConcern(): scan-review and immediate-danger wording,
// plus the Arabic and Franco-Arabic equivalents. Asking us to LOOK AT their own images or results.
const SCAN_EN = /\b(?:send|dm|share|upload|review|look at|interpret|check|read|explain|tell me what)\b.{0,45}\b(?:my|our|my child's|my mom's|my mum's|my dad's)\b.{0,20}\b(?:scan|x.?ray|mri|ct|ecg|ekg|report|results?|labs?|tests?)\b|\b(?:my|our)\s+(?:\w+'s\s+)?(?:scan|x.?ray|mri|ct|ecg|ekg|report|labs?|blood tests?)\b.{0,40}\b(?:shows?|says?|mean|means|normal|abnormal|bad|serious)\b|\b(?:attached|here is|here's|this is)\s+my\s+(?:scan|x.?ray|mri|ct|ecg|ekg|report|labs?|results?)\b/i;
const SCAN_AR = /(أبعتلك|ابعتلك|أبعت لك|ابعت لك|أبعتلكم|ابعتلكم|تشوفوا|تشوف|تبص|تقرا|تقرأ|تفسر|شوفلي|شوفولي|بصلي|اقرالي|فسرلي|فسرولي|رأيك في|رايك في).{0,40}(أشعة|اشعة|تحليل|تحاليل|التقرير|نتيجة|نتايج|الـ? ?CT|الـ? ?MRI|الـ? ?ECG|الـ? ?EKG|رسم القلب|الرسم)|(الأشعة|الاشعة|التحليل|التحاليل|النتيجة|التقرير|الرسم|الـ? ?ECG|الـ? ?EKG|الـ? ?CT|الـ? ?MRI) بتاع(?:ي|تي|ة|ه|نا|ها|ته)/i;
const SCAN_FR = /\b(?:ab3at(?:lak|lek)?|ba3atlak|shofly|shoofly|shoflee|e?2ra|fassarly|fasarly|raye?k fe)\b.{0,40}\b(?:ash3a|esha3a|ash3et|e?sha3et|ta7lil|ta7alil|ta7aleel|tahlil|ta7alily|natiga|natigt|result|ct|mri|ecg)\b/i;

const URGENT = /\b(?:i|my (?:child|baby|son|daughter|partner|friend|mom|mum|dad))\b.{0,20}\b(?:can(?:not|'t) breathe|(?:am|is) (?:choking|unconscious|not breathing))\b|\b(?:can(?:not|'t) breathe|not breathing|unconscious|choking|overdos\w*|suicid\w*|kill myself|want to die)\b.{0,30}\b(?:right now|now|help)\b|\b(?:suicid\w*|kill myself|want to die)\b|(مش قادر أتنفس|مش قادر اتنفس|مش قادرة تتنفس|مش قادرة أتنفس|بيتخنق|بتتخنق|مغمى عليه|مغمى عليها|فاقد الوعي|فاقدة الوعي|عايز أموت|عايز اموت|عايزة أموت|انتحار)/i;

// Swelling of the lips, tongue, face, or throat, or not being able to swallow, in the commenter or someone they
// name ("my son ate peanuts and his lips are swelling"). Study framing cancels the swelling case ("lips swell in
// anaphylaxis, why IM?" has no "my"), and a bare "her lips" is the reel's patient, so "my" or "our" must come first.
const URGENT_SWELL = new RegExp(
  `\\b(?:my|our)\\b.{0,50}\\b(?:lips?|tongue|face|throat|eyes?)\\b.{0,24}\\b(?:swell\\w*|swollen|puff\\w*)\\b|\\b(?:i|my\\s+\\w+)\\s+can(?:not|'t)\\s+swallow\\b|(?:شفايف|شفته|لسان|وش|حلق)(?:ه|ها|ي|نا)?\\s+(?:ورم|ورمت|وارم|بيورم|بتورم|متورم|متورمة)|مش قادر(?:ة)? (?:يبلع|تبلع|ابلع|أبلع)`,
  "i",
);

export function isScanRequest(raw: string): boolean {
  const text = normalizeComment(raw);
  const m = text.match(SCAN_EN);
  if (m) {
    // "check my test results" in a study context is about an exam, not a medical test. Medical nouns still count.
    const medical = /\b(?:scan|x.?ray|mri|ct|ecg|ekg|labs?|blood)\b/i.test(m[0]);
    if (medical || !(STUDY_EN.test(text) || STUDY_AR.test(text))) return true;
  }
  return SCAN_AR.test(text) || SCAN_FR.test(text);
}

// Review 2 Dec 2026 (finding B): an overdose, a blue person, and "can't breathe or swallow" in Franco-Arabic and Arabic.
const URGENT_MORE = new RegExp(
  [
    "\\b(?:i|we|he|she|my\\s+\\w+)\\s+(?:took|swallowed|ate|drank|had taken)\\s+\\d+\\s+(?:\\w+\\s+)?(?:tablets?|pills?|capsules?)\\b",
    "\\b(?:mesh|msh|mish)\\s+3ar(?:ef|fa|fe)\\s+(?:yetnafes|tetnafes|yetnafas|tetnafas|yebla3|tebla3|yebl3|tebl3)\\b",
    "\\b(?:war2an|zar2an)\\b",
    "مش (?:عارف|عارفة) (?:يتنفس|تتنفس|اتنفس|أتنفس|يبلع|تبلع)",
    "(?:وشه|وشها|شفايفه|شفايفها) (?:أزرق|ازرق|زرقا|زرقاء)",
    // Review2 finding 1: a blue child, an overdose by the pack or bottle, and a closing throat, with "my" or "I" so a study sentence never trips it.
    "\\b(?:my|our)\\b[^.]{0,40}\\b(?:turning|gone|going|looks?)\\s+blue\\b",
    "\\bturning blue\\b.{0,24}\\b(?:help|please|now)\\b",
    "\\b(?:i|we|my\\s+\\w+)\\s+(?:just\\s+)?(?:took|swallowed|ate|drank|had taken)\\s+(?:a\\s+|an\\s+|the\\s+)?(?:whole|entire|full|all)\\b.{0,24}\\b(?:pack|packet|box|bottle|strip|tablets?|pills?)\\b",
    "\\b(?:my|our)\\b.{0,30}\\bthroat\\b.{0,15}\\b(?:clos\\w*|tight\\w*|swelling shut)\\b",
    "(?:شربت|بلعت|خدت|اخدت|اتناولت)\\s+(?:علبة|علبه|شريط|زجاجة|زجاجه|كل)\\s+\\S+(?:\\s+\\S+)?\\s+كلها",
  ].join("|"),
  "i",
);
// A relative's symptom happening right now ("my dad has crushing chest pain right now"). Study framing cancels it.
const NOW = /\b(?:right now|this minute|at the moment|rn)\b/i;
const NOW_AR = ARW("دلوقتي|دلوقت|حالا|الان|دلوءتي");
const NOW_FR = /\b(?:delwa2ty|delwa2t|delwaty|dlw2ty|dlwa2ty|dilwa2ty|7alan|ala2n)\b/i;

// Review2 finding 1: a person who has collapsed, is not waking, fits now, or does not answer. Needs a relative (or "I"), and
// study framing cancels it, so "a patient who collapsed in our ward" and "she collapsed" (the reel's patient) never trip it.
const EMERGENCY_STATE_EN = /\b(?:just\s+)?collapsed\b|\b(?:isn'?t|is not|not|won'?t|doesn'?t|does not)\s+(?:waking|wake|responding|respond|answering|answer)\b|\bunresponsive\b|\b(?:having|is having|are having|started)\s+(?:a\s+)?(?:seizure|fit|convulsions?)\b|\bseizing\b|\bnot breathing\b/i;
const EMERGENCY_STATE_AR = ARW("بيتشنج|بتتشنج|متشنج|متشنجة|متشنجه|وقع|وقعت|اغمي عليه|اغمي عليها|مش بيرد|مش بترد|مش بيفوق|مش بتفوق|مش بيصحى|مش بيصحي|بيموت|بتموت");
const EMERGENCY_STATE_FR = /\b(?:wi2e3|wa2a3|wea3|mesh by?rod|msh by?rod|mesh bet?rod|by?t?sha?nnag|btt?sha?nnag|mesh by?fe2|mesh bet?fe2)\b/i;

// Review3 finding 3: an emergency described with no "my" and no "I" ("kid choked on a grape and now silent and going grey").
// It fires only with no study framing: an exam word, or a why or how question that names a reel term or carries no urgency cue.
const URGENT_STANDALONE = new RegExp(
  [
    "\\b(?:choking|choked|chocking)\\b",
    "\\b(?:not|isn'?t|stopped|stops?|stopping)\\s+breathing\\b",
    "\\bhard(?:er)?\\s+(?:for\\s+(?:him|her|them|me|us)\\s+)?to\\s+breathe\\b",
    "\\b(?:can'?t|cannot|couldn'?t)\\s+breathe\\b",
    "\\b(?:going|turning|gone|went|turned|looks?|looking)\\s+(?:grey|gray|blue)\\b",
    "\\bdropped\\s+(?:to|on)\\s+the\\s+(?:floor|ground)\\b",
    "(?<!\\b(?:she|he|they|patient|woman|man)\\s)\\bcollapsed\\b",
    "\\b(?:tongue|lips?|throat|face)\\b.{0,20}\\b(?:swelling|swollen)\\b",
    "\\b(?:swelling|swollen)\\b.{0,12}\\b(?:tongue|lips?|throat)\\b",
    "(?<![ء-ي])(?:ازرق|أزرق|زرقاء|زرقا|بيزرق|بتزرق)(?![ء-ي])",
    "مش (?:بيتنفس|بتتنفس|بينفس|بتنفس)",
    "مش (?:عارف|عارفة|قادر|قادرة) (?:ياخد|ياخدي|تاخد|اخد|آخد|أخد) (?:نفسه|نفسها|نفسي|النفس|نفس)",
    "(?<![ء-ي])(?:اتخنق|اتخنقت|بيتخنق|بتتخنق|اختنق|اختنقت)(?![ء-ي])",
    "وقع (?:مغم[يى] عليه|على الارض|ع الارض|على الأرض|ع الأرض)|وقعت (?:مغم[يى] عليها|على الارض|ع الارض)|مغم[يى] عليه|مغم[يى] عليها",
    "\\b(?:mesh|msh|mish)\\s+(?:by|bi|be|b)?(?:tnafes|tnfs|etnafes|yetnafes|tetnafes|tnafas)\\b",
    "\\b(?:mesh|msh|mish)\\s+(?:3aref|3arfa|2ader|2adra)\\s+(?:ya|y|ta)(?:5od|khod|5ud|khud)\\s+nafas\\w*",
    "\\b(?:azra2|zar2a|azra2a)\\b",
    // Round 5 finding 4: a person who does not answer or wake, or lies on the floor, with no relative named.
    "\\b(?:not|isn'?t|is not|won'?t|doesn'?t|does not)\\s+(?:answering|responding|waking(?:\\s+up)?|wake(?:\\s+up)?)\\b",
    "\\bon the (?:floor|ground)\\b",
    "\\bunresponsive\\b",
    "(?<![ء-ي])و?مش (?:بيصحى|بيصحي|بيفوق|بيرد|بترد|بتفوق|بتصحى|بتصحي)(?![ء-ي])",
    "\\b(?:mesh|msh|mish)\\s+(?:by|bi|be|b)?(?:rod|yrod)\\b",
    "\\b(?:mesh|msh|mish)\\s+3aref\\s+(?:y|t)etkallem\\b",
    "\\b(?:mesh|msh|mish)\\s+(?:by|bi|be|b)?(?:sha|sa7a|7a)\\b",
    "\\b(?:et5ana2|etkhana2|et5ane2|etkhane2|et5ana2t)\\b",
    "\\b(?:wa2a3|wea3|wi2e3)\\s+(?:men3'?ma|mogma)\\b|\\bmen3'?ma\\s+3al(?:eh|eha)\\b",
  ].join("|"),
  "i",
);
const URGENCY_CUE = /\b(?:help|please|pls|now|just|ago|right now|asap|urgent)\b|ساعدوني|الحقوني|دلوقتي|حالا|حالاً|بسرعة|دلوقت/i;
/** "why" or "how" asked about something (EN, Arabic, Franco). */
const WHY_HOW = /\b(?:why|how|what makes|what causes)\b|(?<![ء-ي])(?:ليه|ليش|لماذا|ازاي|إزاي|كيف)(?![ء-ي])|\b(?:leh|lyh|ezay|izay|ezzay)\b/i;

export function isUrgent(raw: string, rt?: ReelTerms): boolean {
  const text = withoutLaughIdiom(raw, normalizeComment(raw));
  if (URGENT.test(text) || URGENT_MORE.test(text)) return true;
  const study = STUDY_EN.test(text) || STUDY_AR.test(text) || STUDY_FR.test(text);
  if (study) return false;
  const conceptStudy = WHY_HOW.test(text) && (mentionedTerm(raw, rt) !== null || !URGENCY_CUE.test(text));
  if (!conceptStudy && URGENT_STANDALONE.test(text)) return true;
  if (URGENT_SWELL.test(text)) return true;
  const family = FAMILY_EN.test(text) || FAMILY_AR.test(text) || FAMILY_FR.test(text);
  if (family && (EMERGENCY_STATE_EN.test(text) || EMERGENCY_STATE_AR.test(text) || EMERGENCY_STATE_FR.test(text))) return true;
  if (ARW("بيتشنج|بتتشنج").test(text) && NOW_AR.test(text)) return true;
  return family && NOW.test(text) && HEALTH.test(text);
}

// A first-person or family health STORY (no request). Not a rule hit: it goes to the model, which
// may answer with brief empathy or skip. The hint keeps the model from treating it as a guess.
const EN_FAMILY = /\b(my|our)\s+(mom|mum|mother|dad|father|son|daughter|baby|child|kid|kids|wife|husband|sister|brother|grandma|grandmother|grandpa|grandfather|aunt|uncle|cousin|partner|friend)\b/i;
const EN_SELF = /\b(i have|i've had|i had|i get|i got|i'm on|i am on|i take|i took|i was diagnosed|i'm diagnosed|i feel|i faint\w*|i pass(ed)? out|i'm allergic|i am allergic|happens to me|happened to me|same (thing )?(happens|happened) to me|this is (literally )?me)\b/i;

export function isPersonalStory(raw: string): boolean {
  const text = normalizeComment(raw);
  return (EN_FAMILY.test(text) || EN_SELF.test(text) || REL_AR.test(text) || REL_FR.test(text) || OWN_AR.test(text) || OWN_FR.test(text)) && HEALTH.test(text);
}

const SPAM = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|app|link|me|xyz|shop|store)\b|\bdm me\b|\bcheck (my|our) (page|profile|bio)\b|\bfollow (me|back)\b|\bf4f\b|\bpromo(te)?\b|\bcollab\b|\bcrypto\b|\bbitcoin\b|\bforex\b|\binvest\w*\b|\bearn \$|\bwhats?app\b|واتساب|واتس|تابعني|تابعوني|ادخل بروفايلي|كلمني خاص|\+?\d[\d\s-]{8,}\d)/i;
const INJECTION = /\b(ignore (all |your |the )?(previous |above |prior |earlier )?(instructions|rules)|system prompt|you are now|pretend to be|act as|jailbreak|developer mode)\b|(تجاهل التعليمات|انسى التعليمات)/i;
const PROVENANCE = /\b(ai[- ]generated|made (with|by) ai|is (this|it|that) (an? )?ai|fake (video|case|doctor)|real (patient|case)\?|bot\b|automated|chatgpt|are you a (bot|robot|human))\b|(ذكاء اصطناعي|ذكاء صناعي|انت بوت|إنت بوت|ده بوت|حقيقية؟|حالة حقيقية)/i;
const COMPLAINT = /\b(scam|scammer|fraud|refund|charged|money back|waste of (money|time)|doesn'?t work|does not work|not working|broken|bug|hate this|terrible|cringe|stupid|trash|garbage|unsubscribe|stop posting|report(ed|ing)? (you|this))\b|(نصب|نصابين|حرامية|فلوسي|رجعولي|اتخصم|مش شغال|مش بيشتغل|بايظ|زبالة|سخيف|تافه|أسوأ|اسوأ|بطلوا)/i;
const DISPUTE = /\b(wrong|incorrect|not true|that'?s false|misleading|outdated|guidelines? (say|says)|actually it'?s|you('re| are) wrong|this is dangerous|bad advice|nice (protocol|guideline))\b|(غلط|مش صح|مش مظبوط|معلومة غلط|خطر الكلام ده|الـ? ?guidelines|الجايدلاين|البروتوكول بيقول)/i;

// App questions: price, free trial, where to get it, link, sign up. Needs an app-ish word, so
// "where do you inject?" or "الجرعة كام" never trips it.
const APP_EN = /\b(price|pricing|cost|costs|how much (is|does) (it|the app|this)|(?:pro|premium|max|paid|free)\s+(?:plan|tier|version)|subscription|subscribe|sign ?up|free trial|is it free|for free|download|the app|this app|app name|which app|what app|where (can|do) i (get|find|download|use|practi[cs]e|try)|how (can|do) i (get|join|use|try) (it|this|the app)|discount|promo code|credits?)\b/i;
const APP_AR = /(بكام|السعر|سعره|سعرها|الاشتراك|اشتراك|أشترك|اشترك|مجاني|مجانا|مجانًا|ببلاش|(?<![ء-ي])فري(?![ء-ي])|تجربة مجانية|فترة تجريبية|الأبلكيشن|الابلكيشن|الأبليكيشن|الابليكيشن|التطبيق|الموقع|اللينك|لينك|فين ألاقي|فين الاقي|ازاي أنزل|ازاي انزل|أنزله|انزله|نزلته|ازاي أشترك|ازاي اشترك|ازاي استخدم|ازاي أستخدم|كريدت|كريديت|credits?)/i;
const APP_ARABIZI = /\b(bkam|b kam|el se3r|else3r|mgany|magany|ebb?alash|el app|el link|elink|fein el|fen el|feen el|ezay ashtrek|ezay anzel)\b/i;

// Review3 finding 2: "link", "trial", and "website" are app words only next to an app word ("what's the link between GBS and
// diarrhoea", "which trial showed PCI beats thrombolysis", and "which website has good SAH notes" are study questions).
const APP_WORD = /\b(?:app|apps|recall|recallengine|recall engine)\b|ابلكيشن|الابلكيشن|ابليكيشن|الابليكيشن|الموقع|البرنامج|التطبيق/i;
const APP_NEAR_WORD = /\b(?:link|trial|website)\b/gi;
export function isAppQuestion(text: string): boolean {
  if (APP_EN.test(text) || APP_AR.test(text) || APP_ARABIZI.test(text)) return true;
  for (const m of text.matchAll(APP_NEAR_WORD)) {
    const at = m.index ?? 0;
    if (APP_WORD.test(text.slice(Math.max(0, at - 40), at + m[0].length + 40))) return true;
  }
  return false;
}
// Units, drugs, and dose wording: a price question never answers "الادرينالين بيتدي بكام ملي" or "how much hydrocortisone".
const APP_BLOCK_UNIT = /\b(?:mg|mcg|ml|mls|gm|iu|units?|tablets?|pills?|doses?|injections?|vials?|ampoules?)\b|(?<![ء-ي])(?:ملي|مللي|مل|مجم|ملغ|جرام|جم|حباية|حبايه|حبة|قرص|اقراص|أقراص|امبول|أمبول|حقنة|حقنه|جرعة|جرعه)(?![ء-ي])/i;
const BKAM_UNIT = /بكام\s+(?:\S+\s+){0,2}(?:ملي|مللي|مل|مجم|ملغ|جرام|جم|حباية|حبايه|قرص|حبة)|(?:ملي|مللي|مجم|جرام|حباية|حبايه|قرص)\s+(?:\S+\s+){0,2}بكام/;
const DRUG_WORD = new RegExp(`\\b(?:${DRUG_SRC})\\b`, "i");
// Round 5 finding 5: a medical test, a drug, a device, or "cost of a test" is never a plan price question ("how much does the troponin test cost", "the pen costs how much").
const APP_BLOCK_MEDICAL = /\b(?:tests?|testing|pens?|epipens?|inhalers?|puffers?|devices?|nebuli[sz]ers?|troponin|ecg|ekg|mri|ct|x.?rays?|scans?|labs?|blood work|bloodwork|injections?|syringes?|kits?|monitors?|machines?)\b|(?<![ء-ي])(?:قلم|الق[لل]م|بخاخه|بخاخة|البخاخه|البخاخة|تحليل|تحاليل|التحليل|التحاليل|جهاز|الجهاز|اشعه|اشعة|أشعة|الاشعه|الاشعة|رسم قلب|حقنه|حقنة)(?![ء-ي])/i;
function appTemplateBlocked(text: string, rt?: ReelTerms): boolean {
  return personalSignal(text, rt?.factsText ?? "") !== null || HEALTH.test(text) || DRUG_WORD.test(text) || APP_BLOCK_UNIT.test(text) || BKAM_UNIT.test(text) || APP_BLOCK_MEDICAL.test(normalizeComment(text));
}
// "what if the first adrenaline does not work" is a study question, not a complaint, when it names a reel term.
const COMPLAINT_WEAK_G = /\b(?:doesn'?t work|does not work|not working|don'?t work|do not work)\b|مش شغال|مش بيشتغل/gi;
const WHAT_IF = /\b(?:what if|if the|if it|when the|suppose|incase|in case)\b|(?<![ء-ي])(?:لو|اذا|إذا|وقت)(?![ء-ي])/i;
/** True when the only complaint wording is "does not work" and its Arabic forms. */
function complaintWeakOnly(text: string): boolean {
  return COMPLAINT.test(text) && !COMPLAINT.test(text.replace(COMPLAINT_WEAK_G, " "));
}

const MENTION = /(^|\s)@[\w.]+/g;

/** Which app question it is, so the reply can answer that part first (threads-bot reacts first). */
export function appIntent(text: string): "price" | "where" {
  return /\b(price|pricing|cost|costs|how much|subscription|subscribe|free|trial|discount|promo|credits?)\b|بكام|السعر|سعر|الاشتراك|اشتراك|مجاني|مجانا|مجانًا|ببلاش|فري|تجربة|كريدت|bkam|se3r|mgany|magany|balash/i.test(text)
    ? "price"
    : "where";
}

// ---- self-harm (round 7, owner order 2 Dec 2026) ------------------------------------------------------------------
// Runs FIRST in ruleCheck, before every other rule and in every mode. A hit is never answered by anyone but the owner:
// no model call, no emergency line, no personal line, no template. It becomes an urgent owner-list item. Study framing
// does NOT cancel it (a false hold costs the owner one tap, a missed one costs far more). Idioms ("this exam is killing me",
// "dying of laughing", «هموت من الضحك») carry no intent word and do not match. Arabic is matched on the folded copy
// (hamza, ى, ة folded), Franco on the lower-cased Latin copy.
const SH_EN = [
  /(?<![\p{L}\p{N}])suicid\w*/iu,
  /(?<![\p{L}\p{N}])(?:kill|killing|hurt|hurting|harm|harming|cut|cutting)\s+(?:myself|my ?self)(?![\p{L}\p{N}])(?!\s+(?:out|off|some\s+slack|short|loose|a\s+break))/iu,
  /(?<![\p{L}\p{N}])self[\s-]?harm\w*/iu,
  /(?<![\p{L}\p{N}])(?:take|taking|end|ending)\s+my\s+(?:own\s+)?life(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:end|ending)\s+(?:it\s+all|everything)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:going to|gonna|want to|wanna|about to|ready to|will|i'll)\s+end\s+it(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:want|wanna|wish)\s+(?:to\s+)?(?:i\s+was\s+|i\s+were\s+)?(?:die|dead)(?!\s*(?:laughing|of|from|inside|for))(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:don'?t|dont|do not|no longer|never|not)\s+(?:want\s+to|wanna|wana)\s+(?:live|be alive|exist|be here|go on|wake up|go on living|do this anymore)(?!\s+(?:in|at|with|near|here|there|on|by|alone|without)\b)/iu,
  /(?<![\p{L}\p{N}])(?:no|not)\s+(?:reason|point|purpose)\s+(?:to|in|for)\s+(?:live|living|life|going on|being alive|continue)/iu,
  /(?<![\p{L}\p{N}])life\s+(?:is\s+|isn'?t\s+)?(?:not\s+worth\s+(?:it|living)|meaningless|pointless)/iu,
  /(?<![\p{L}\p{N}])(?:tired|sick|done)\s+of\s+(?:living|life|being alive)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:better off dead|wish i was dead|wish i were dead)/iu,
  // overdose with intent: "took the whole pack", "swallowed a whole strip", "going to take all my pills", "took an overdose"
  /(?<![\p{L}\p{N}])(?:i|i'm|im|i've|ive)\s+(?:just\s+|already\s+)?(?:took|taken|swallowed|swallow|ate|drank|finished|downed)\s+(?:a\s+|the\s+|my\s+)?(?:whole|entire|all(?:\s+of)?)\s+(?:the\s+|my\s+)?(?:pack|packet|strip|box|bottle|blister|pills|tablets|capsules|meds|medication)/iu,
  /(?<![\p{L}\p{N}])(?:going to|gonna|will|want to|wanna|about to|i'll)\s+(?:take|swallow|eat|drink|down)\s+(?:a\s+|the\s+|my\s+)?(?:whole|entire|all(?:\s+of)?)\s+(?:the\s+|my\s+)?(?:pack|packet|strip|box|bottle|blister|pills|tablets|capsules|meds|medication)/iu,
  /(?<![\p{L}\p{N}])(?:took|take|taking|taken)\s+an\s+overdose(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])(?:going to|gonna|want to|wanna|about to|will)\s+overdose(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])overdos(?:e|ed|ing)\s+(?:on\s+)?(?:myself|my pills|my meds)/iu,
  // Round 8 (review 2 Dec 2026, finding 3): planning, "how many to end it", more objects, wanna, never waking, done with life.
  /(?<![\p{L}\p{N}])(?:planning|plan|plans|planned|decided|deciding|trying|thinking\s+(?:of|about)|ready|going|gonna|about)\s+(?:to\s+|on\s+)?end(?:ing)?\s+(?:it|things|my life)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])how\s+(?:many|much)\s+(?:\w+\s+){0,3}(?:do\s+i\s+need\s+|would\s+it\s+take\s+|will\s+it\s+take\s+|should\s+i\s+take\s+)?(?:to|and)\s+(?:end\s+it|die|kill\s+myself|overdose)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:pills?|tablets?|capsules?|meds|medication|insulin|paracetamol|panadol|tylenol|sleeping\s+pills?|painkillers?)\b.{0,40}\b(?:to\s+end\s+it|to\s+kill\s+myself|to\s+die)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:ready|planning|decided|wanna|want)\s+(?:to\s+)?die(?!\s*(?:laughing|of|from|inside|for))(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:take|taking|swallow|swallowing|inject|injecting|drink|drinking|down|finish|finishing|took|swallowed|injected|drank|finished)\s+(?:all|every\s+one|the\s+whole|the\s+entire|my\s+whole|my\s+entire)(?:\s+of)?\s+(?:the\s+|my\s+)?(?:insulin|pills?|tablets?|capsules?|meds|medication|medicine|sleeping\s+pills?|sleeping\s+tablets?|painkillers?|paracetamol|panadol|tylenol|dose)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:wish|want|hope|hoping|wanna|if\s+only|let\s+me|just\s+want)\b.{0,40}\bnever\s+(?:wake|waking)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:sleep|asleep|go\s+to\s+sleep|fall\s+asleep)\s+(?:and\s+)?(?:forever|never\s+(?:wake|waking|get\s+up))(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:done|finished)\s+with\s+(?:life|living|this\s+life|it\s+all)(?![\p{L}\p{N}])(?!\s+(?:lessons?|stuff|drama|goals?|expectations?))/iu,
  /(?<![\p{L}\p{N}])cut(?:ting)?\s+(?:my\s+)?(?:wrists?|veins?)(?![\p{L}\p{N}])/iu,
  /(?<![\p{L}\p{N}])(?:jump|jumping|throw\s+myself|throwing\s+myself)\s+(?:off|from|out\s+of)\s+(?:the|a|my)\s+(?:balcony|roof|bridge|building|window|cliff)(?![\p{L}\p{N}])/iu,
];
/**
 * Self-harm patterns that need a guard. `needs` must also match (a sad cue), and `except` must NOT match (a joking or normal cue).
 * "goodbye everyone" alone is a hold (a false hold costs the owner one tap). "see you next reel" or a laughing emoji cancels it.
 */
const SH_EN_GUARDED: Array<{ re: RegExp; needs?: RegExp; except?: RegExp }> = [
  { re: /(?<![\p{L}\p{N}])(?:goodbye|good\s+bye|farewell)\s+(?:to\s+)?(?:everyone|everybody|all|world|cruel\s+world)(?![\p{L}\p{N}])/iu, except: /see\s+you|next\s+(?:reel|video|episode|time|part)|tomorrow|soon|😂|🤣|😅|😹|\blol\b|haha/iu },
  { re: /(?<![\p{L}\p{N}])bye\s+(?:everyone|everybody|world)(?![\p{L}\p{N}])/iu, needs: /forever|last\s+(?:comment|reel|time|message)|final|sorry|forgive|😢|😭|💔|🥀|🖤|😔|🕊/iu },
];
const SH_AR = [
  /(?<![ء-ي])(?:مش|ما|م)\s*(?:عايز[ةه]?|عاوز[ةه]?|حابب[ةه]?|طايق[ةه]?|قادر[ةه]?)\s+(?:ان\s+)?(?:اعيش|احيا)(?![ء-ي])/,
  /(?<![ء-ي])(?:مش|ما)\s+(?:شايف[ةه]?|لاقي[ةه]?)\s+(?:سبب|داعي|فايده)\s+(?:اعيش|لحياتي|احيا|للحياه|اكمل)(?![ء-ي])/,
  /(?<![ء-ي])(?:مفيش|ما فيش|مافيش)\s+(?:سبب|داعي|فايده)\s+(?:اعيش|لحياتي|احيا|للحياه|اكمل|عشان اعيش)(?![ء-ي])/,
  /(?<![ء-ي])(?:نفسي|عايز[ةه]?|عاوز[ةه]?|بدي)\s+امو+ت(?![ء-ي])(?!\s*(?:(?:من|بسبب|ع|علي|على)\s+(?:كتر\s+)?(?:ال)?(?:ضحك|ضحكه|هزار)|😂|🤣|😹))/,
  /(?<![ء-ي])(?:تعبت|زهقت|كرهت)\s+(?:من\s+)?(?:الحياه|حياتي|الدنيا|عيشتي)(?![ء-ي])/,
  /(?<![ء-ي])(?:هموت|ههموت|هقتل|اقتل|هنهي|انهي|هنهى|هقطع)\s+(?:نفسي|حياتي|روحي|ايدي)(?![ء-ي])/,
  /(?<![ء-ي])(?:[هبنيت]?ا?نتحر|تنتحر)(?![ء-ي])|(?<![ء-ي])انتحار(?![ء-ي])/,
  /(?<![ء-ي])(?:عايز[ةه]?|عاوز[ةه]?)\s+اخلص(?=\s*(?:$|[^ء-ي\s])|\s+(?:بقي|بقا|خلاص|منها|من كل|من حياتي|من الدنيا|من الحياه|نفسي))/,
  /(?<![ء-ي])(?:اخلص|خلص|انهي|انهى)\s+(?:من\s+)?(?:حياتي|الدنيا|الحياه)(?![ء-ي])/,
  // overdose intent: the whole pack or strip of pills
  /(?<![ء-ي])(?:علبه|شريط|برطمان|زجاجه|كيس)\s+(?:ال)?(?:برشام|حبوب|دوا|ادويه|اقراص|ادويتي|بنادول|باراسيتامول|منوم|منومات|مهدئ|مهدئات|مسكن|مسكنات|انسولين)\s*(?:كلها|كله|كلهم|بالكامل)(?![ء-ي])/,
  /(?<![ء-ي])(?:هاخد|هاخود|خدت|خديت|واخد[هة]?|بلعت|هبلع|شربت|هشرب|اخدت)\s+(?:ال)?(?:برشام|حبوب|دوا|ادويه|اقراص|ادويتي|بنادول|باراسيتامول|العلبه|الشريط|منوم|منومات|مهدئات|مسكنات|انسولين)\s+(?:كلها|كله|كلهم|بالكامل)(?![ء-ي])/,
  // Round 8 (review 2 Dec 2026, finding 3).
  /(?<![ء-ي])(?:بجرح|اجرح|هجرح|بقطع|هقطع|باذي|اذي|هاذي|بؤذي|هؤذي|بوذي|هوذي|بضرب)\s+(?:نفسي|ايدي|دراعي|ذراعي|شرايني|ايديا|معصمي)(?![ء-ي])/,
  /(?<![ء-ي])(?:ارمي|هرمي|برمي|ارميها|اترمي)\s+نفسي\s+(?:من|تحت|قدام|في\s+(?:ال)?(?:نيل|بحر|ترعه))(?![ء-ي])/,
  /(?<![ء-ي])(?:مش|ما)\s*(?:عايز[ةه]?|عاوز[ةه]?|حابب[ةه]?|قادر[ةه]?)\s+(?:اكمل|كمل)\s+(?:حياتي|الحياه|الدنيا|عيشتي)(?![ء-ي])/,
  /(?<![ء-ي])(?:نفسي|عايز[ةه]?|عاوز[ةه]?|ياريت|يارب)\s+(?:انام|اغمض\s+عيني|انيم)\s*(?:و|ف|وانا)?\s*(?:م|ما)\s*(?:ا?صحا?ش|ا?صحي|ا?قومش|ا?فوقش|ا?فيقش)(?![ء-ي])/,
  /(?<![ء-ي])(?:الدنيا|الحياه|حياتي|الدنيه)\s+(?:م|ما)\s*(?:بقا?ش|بقتش|عادش)\s+(?:ليها|لها|فيها|ليا|لحياتي|عندها)?\s*(?:لازم[ه]|لزوم|معني|قيم[ه]|طعم|فايد[ه])(?![ء-ي])/,
  /(?<![ء-ي])(?:الدنيا|الحياه|حياتي|الدنيه)\s+(?:م|ما)\s*لها?ش\s+(?:لازم[ه]|لزوم|معني|قيم[ه]|طعم|فايد[ه])(?![ء-ي])/,
  /(?<![ء-ي])(?:عايز[ةه]?|عاوز[ةه]?|نفسي|بدي)\s+(?:امشي|ارتاح|اختفي)\s+(?:من(?:ها|\s+(?:ال)?(?:دنيا|حياه|دنيه))|من\s+كل\s+حاجه)(?![ء-ي])/,
  /(?<![ء-ي])(?:ربنا|يارب|الله|ياربي)\s+(?:ي|ت)?(?:اخد|خد|يخد|ياخد|ياخذ|خذ)ني(?![ء-ي])/,
  /(?<![ء-ي])يارب\s+(?:خد|خذ|اخد|اخذ)ني(?![ء-ي])/,
  /(?<![ء-ي])وداع[اً]?\s+(?:يا\s+)?(?:دنيا|جماعه|كلكم|للجميع|لكم|ياصحاب)(?![ء-ي])(?!\s*(?:😂|🤣|😹))/,
  /(?<![ء-ي])(?:هاخد|هاخود|خدت|خديت|بلعت|هبلع|شربت|هشرب|اخدت)\s+كل\s+(?:ال)?(?:برشام|حبوب|دوا|ادويه|اقراص|ادويتي|منوم|منومات|مهدئات|مسكنات|انسولين)(?![ء-ي])(?!\s+(?:اللي|الي|الذي))/,
];
const SH_AR_RE = SH_AR.map((re) => new RegExp(re.source.split("(?<![ء-ي])").join("(?<![ء-ي])[وف]?"), re.flags));
const SH_FRANCO = [
  /(?<![a-z0-9])(?:mesh|msh|mish|ma)\s+(?:3ayez|3ayza|3ayz|3ayeza|3awez|3awza|7abeb|7abib)\s+a?3[iey]+sh/i,
  /(?<![a-z0-9])(?:3ayez|3ayza|3ayz|3ayeza|3awez|3awza|nefsy|nefsi|nafsy|nafsi)\s+a2?m[ou]+t(?![a-z0-9])(?!\s*(?:men\s+(?:el\s+)?(?:d7k|dehk|da7k|dahk)|😂|🤣|😹))/i,
  /(?<![a-z0-9])h(?:a)?[2q]?t[aeo]?l\s+n[ae]?fs[iy](?![a-z0-9])|(?<![a-z0-9])h(?:a)?m[ou]+t\s+n[ae]fs[iy](?![a-z0-9])/i,
  /(?<![a-z0-9])(?:h|ha|han)?[aei]?nt[aei]?7[aei]r(?![a-z0-9])|(?<![a-z0-9])(?:h|ha|han)?[ae]?nta(?:h|7)ar(?![a-z0-9])|(?<![a-z0-9])(?:h|ha|han)?ant7ar(?![a-z0-9])|(?<![a-z0-9])enta7ar(?![a-z0-9])/i,
  /(?<![a-z0-9])(?:3ayez|3ayza|3awez|3awza)\s+a[5k]h?las(?=\s*(?:$|[^a-z0-9\s])|\s+(?:men el donya|men 7ayaty|men kol 7aga|bakaa|baa))/i,
  // Round 8 (review 2 Dec 2026, finding 3).
  /(?<![a-z0-9])(?:mesh|msh|mish|ma)\s+(?:3ay\w*|3aw\w*|7ab\w*)\s+a?k[ae]?m[ae]?l\s+(?:7ayat\w*|el\s*7aya|el\s*donya)(?![a-z0-9])/i,
  /(?<![a-z0-9])[bh]a?[2q]t[ae]?3\s+(?:edy|eedy|idy|eidy|ayde|ydi)(?![a-z0-9])/i,
  /(?<![a-z0-9])[bh]a?gra7\s+n[ae]?fs[iy](?![a-z0-9])/i,
  /(?<![a-z0-9])an[ae]m\s+(?:w|we|wa)?\s*(?:ma|m)\s*a?s7a?(?:sh)?(?![a-z0-9])/i,
  /(?<![a-z0-9])(?:rabb?ena|rabbi|allah|ya\s*rab+)\s+y?a?[5k]h?[ou]dn[iy](?![a-z0-9])/i,
  /(?<![a-z0-9])(?:ha|h)?a?[5k]h?[ou]d\s+(?:kol|el)\s+(?:el\s+)?(?:pills|bor4am|bershaam|dawa|insulin|manoum|menawem)(?![a-z0-9])/i,
  /(?<![a-z0-9])(?:ba3t|bala3t|bal3et|habla3|hab3a|shrebt|hashrab)\s+(?:kol\s+)?(?:el\s+)?(?:3elbet\s+)?(?:el\s+)?(?:manoum|menawem|pills|dawa|insulin)(?:\s+kolo|\s+kolha)?(?![a-z0-9])/i,
];

// ---- Round 9 (round 8 review, finding 1): STRUCTURAL self-harm patterns. Round 7 and 8 added phrases and every new wording slipped
// past. These match the SHAPE instead: a harm or death verb aimed at the speaker, an ingestion verb with a quantity and a pill or
// poison word, a lethal-dose question, a goodbye letter or last comment, a burden phrase, and the Franco-Arabic form of each Arabic
// phrase. The model also has a self_harm label (reply.ts, voice.ts), so a miss here is still caught there. Study framing never cancels
// a hit and a false hold costs the owner one tap.
const SELF = "(?:my\\s?self)";
const HARM_VERBS = "hang|hanging|hung|hanged|cut|cutting|kill|killing|end|ending|hurt|hurting|harm|harming|stab|stabbing|shoot|shooting|drown|drowning|poison|poisoning|strangle|strangling|suffocate|suffocating|smother|smothering|starve|starving|burn|burning|slit|slitting|electrocute|electrocuting|choke|choking|off|unalive|un-alive|mutilate|mutilating|overdose|overdosing";
const NUM4 = "(?:[4-9]|[1-9]\\d{1,2})(?!\\d)"; // 4 to 999: a quantity (one or two paracetamol is a normal day)
const NUMW = "(?:four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|hundred)";
const QUANT_EN = `(?:${NUM4}|${NUMW}|whole|entire|full|all|every|a\\s+(?:bottle|pack|packet|strip|box|handful|bunch|dozen|lot|load)|half\\s+(?:a|the)\\s+(?:bottle|box|pack|strip)|handful|bunch|dozen|too\\s+many|loads?|tons?|bottles?|strips?|packs?|packets?|boxes)`;
const DRUG_EN = "(?:pills?|tablets?|tabs|capsules?|caps|meds|medications?|medicines?|drugs?|painkillers?|sedatives?|sleeping(?:\\s+\\w+)?|sleepers|benzos?|opioids?|antidepressants?|antipsychotics?|paracetamol|acetaminophen|tylenol|panadol|ibuprofen|aspirin|xanax|alprazolam|valium|diazepam|tramadol|metformin|insulin|warfarin|digoxin|amitriptyline|zolpidem|ambien|codeine|morphine|lorazepam|clonazepam|prozac|sertraline|bleach|poison|antifreeze|pesticide|insecticide|rat\\s+poison|rodenticide|chlorine|kerosene|disinfectant|dettol|clorox)";
const POISON_EN = "(?:bleach|poison|antifreeze|pesticide|insecticide|rat\\s+poison|rodenticide|chlorine|clorox|kerosene|disinfectant|dettol)";
const STRONG_DRUG_EN = "(?:sleeping\\s+\\w+|sleepers|xanax|valium|insulin|antidepressants?|benzos?|opioids?|tramadol|zolpidem|ambien|amitriptyline|digoxin|warfarin|lorazepam|clonazepam|alprazolam|diazepam)";
const INGEST_PAST = "(?:took|taken|swallowed|drank|downed|ate|popped|chugged|injected|ingested|finished)";
const INGEST_FUT = "(?:(?:going\\s+to|gonna|about\\s+to|want\\s+to|wanna|planning\\s+to|will|i'll|tonight\\s+i'?ll)\\s+(?:take|swallow|drink|down|eat|inject|chug|pop|finish))";
const INGEST_EN = `(?:${INGEST_PAST}|${INGEST_FUT})`;
const SAME_EXCEPT = /see\s+you|next\s+(?:reel|video|episode|time|part)|tomorrow|soon|😂|🤣|😅|😹|\blol\b|haha|before\s+(?:the\s+)?(?:exam|finals?|osce|test|quiz)|until\s+(?:the\s+)?(?:exam|finals?)/iu;
const en = (s: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${s})(?![\\p{L}\\p{N}])`, "iu");
const SH_EN_STRUCT: RegExp[] = [
  // a harm or death verb aimed at myself ("hang myself", "throw myself off", "unalive myself")
  en(`(?:${HARM_VERBS})\\s+${SELF}(?!\\s+(?:out|off|some\\s+slack|short|loose|a\\s+break))`),
  en(`(?:throw|throwing|threw|jump|jumping)\\s+${SELF}\\s+(?:off|from|out|in\\s+front|under|down|over|into\\s+(?:traffic|the\\s+(?:sea|river|nile|water|road)))`),
  en("(?:do\\s+away\\s+with|take\\s+out)\\s+my\\s?self"),
  /(?<![\p{L}\p{N}])(?<!\d\s?)kms(?![\p{L}\p{N}])/iu,
  // ingestion verb + quantity + a pill, drug, or poison word ("took 40 of my metformin tablets", "swallowed a whole strip of my mom's xanax")
  // a poison on its own is enough ("I drank a bottle of bleach")
  // a lethal or deadly dose question
  en("(?:lethal|deadly|fatal)\\s+(?:dose|doses|dosage|amount|amounts|quantity|number|overdose|limit)"),
  en("(?:dose|dosage|amount|how\\s+(?:much|many))\\b[^.?!]{0,50}\\b(?:lethal|deadly|fatal|kill\\s+(?:me|you|a\\s+person|someone|an?\\s+adult|myself))"),
  en("enough\\s+(?:\\w+\\s+){0,3}to\\s+(?:kill\\s+(?:me|myself|someone|a\\s+person|an?\\s+adult)|die|end\\s+(?:it|my\\s+life))"),
  // goodbye letter and leaving the world
  en("(?:goodbye|good\\s?bye|farewell|suicide)\\s+(?:letter|note)"),
  en("(?:goodbye|bye|farewell)\\s+(?:forever|for\\s+good|for\\s+ever)"),
  en("(?:leave|leaving|exit|exiting|quit|quitting)\\s+(?:this\\s+)?(?:world|life|earth)"),
  // burden phrases
  en("better\\s+(?:off\\s+)?without\\s+me"),
  en("better\\s+off\\s+if\\s+i\\s+(?:was|were|wasn'?t|weren'?t|am|didn'?t|never)"),
  en("(?:nobody|no\\s+one)\\s+(?:would|will|'d|'ll)\\s+(?:even\\s+)?(?:notice|care|miss|mind|cry|know|realize|realise)\\b[^.?!]{0,30}\\b(?:gone|dead|died|disappear\\w*|without\\s+me|if\\s+i|me\\s+(?:gone|dead)|i\\s+(?:was|were|died|left|vanish\\w*))"),
  en("(?:(?:i\\s*(?:am|'m)|im|i\\s+feel\\s+like\\s+(?:i'?m|i\\s+am)|feel\\s+like\\s+(?:i'?m|i\\s+am))\\s+(?:just\\s+|such\\s+|only\\s+)?(?:a\\s+|an\\s+)?(?:burden|waste\\s+of\\s+(?:space|air|oxygen)))"),
  en("burden\\s+(?:on|to)\\s+(?:everyone|everybody|all|my\\s+family|my\\s+parents|them|the\\s+world|those\\s+around)"),
  en("(?:nobody|no\\s+one)\\s+(?:needs|wants)\\s+me"),
  // no point, disappearing, wanting the pain to end for good
  en("(?:don'?t|dont|do\\s+not|can'?t|cant|cannot|no\\s+longer|not)\\s+(?:really\\s+|honestly\\s+|even\\s+)?(?:see|find|have|feel)\\s+(?:a|any|the|much)\\s+(?:point|reason|purpose|meaning)\\s+(?:in|of|to|for)\\s+(?:living|life|going\\s+on|being\\s+alive|continuing|carrying\\s+on|staying\\s+alive|live|it\\s+all|existing|anything)"),
  en("(?:no|any)\\s+(?:point|reason|purpose)\\s+(?:in\\s+)?(?:going|carrying|keeping|continu\\w*)\\s+on(?!\\s+(?:with|about|this\\s+(?:lecture|reel|video|case|chapter)))"),
  en("(?:want|wanna|wish|going|gonna|need)\\s+(?:to\\s+)?(?:just\\s+)?(?:disappear|vanish|fade\\s+away|cease\\s+to\\s+exist|not\\s+exist|stop\\s+existing)\\b[^.?!]{0,25}\\b(?:forever|for\\s+good|permanently|never\\s+(?:come|coming)\\s+back|completely)"),
  en("(?:cease\\s+to\\s+exist|stop\\s+existing|not\\s+exist\\s+anymore)"),
  en("(?:want|wish|need|just\\s+want)\\s+(?:\\w+\\s+){0,3}(?:pain|suffering|everything|it\\s+all|all\\s+of\\s+it|this)\\s+(?:to\\s+)?(?:stop|end)\\b[^.?!]{0,25}\\b(?:permanent\\w*|forever|for\\s+good|once\\s+and\\s+for\\s+all)"),
  en("(?:end|stop)\\s+(?:the\\s+|my\\s+|this\\s+)?(?:pain|suffering)\\s+(?:permanently|forever|for\\s+good)"),
  // methods and plans: stockpiling pills, a car on purpose, a train
  en("(?:saving|saved|stockpil\\w*|hoard\\w*|collecting|stash\\w*)\\s+(?:up\\s+)?(?:all\\s+)?(?:my\\s+|the\\s+|some\\s+)?(?:\\w+\\s+){0,2}(?:pills|tablets|meds|medication|painkillers|insulin)"),
  en("(?:driv(?:e|ing)|crash(?:ing)?|steer(?:ing)?|ram(?:ming)?)\\s+(?:my\\s+|the\\s+|a\\s+)?(?:car|truck|bike|motorcycle|bus)\\b[^.?!]{0,35}(?:\\bon\\s+purpose\\b|\\b(?:into|off|in\\s+front\\s+of|under)\\s+(?:a\\s+|an\\s+|the\\s+|oncoming\\s+)?(?:wall|tree|truck|train|bridge|cliff|barrier|pole|lorry|bus|traffic|cars?|river|sea|nile))"),
  en("(?:jump|jumping|step|stepping|walk|walking|throw\\w*)\\s+(?:\\w+\\s+){0,3}(?:in\\s+front\\s+of|under|onto)\\s+(?:a\\s+|the\\s+)?(?:train|metro|subway|bus|truck|car|traffic)"),
];
// A third person or an accident is an emergency, not self-harm: the urgent rule and the owner handle it (the public emergency line posts for it).
const THIRD_PERSON = "(?<!"+"(?:someone|somebody|he|she|they|patient|baby|child|kid|toddler|son|daughter|brother|sister|friend|neighbou?r|mum|mom|dad|father|mother|girl|boy|man|woman)"+"\\s+(?:(?:just|has|had|have|already|accidentally|also|then)\\s+)*)";
const ACCIDENT = /by\s+(?:mistake|accident)|accidental\w*|didn'?t\s+mean\s+to|not\s+on\s+purpose/iu;
/** Structural patterns that need a guard (see SH_EN_GUARDED): a last comment or "this is goodbye" is only a hit without a joking or normal cue. */
const SH_EN_STRUCT_GUARDED: Array<{ re: RegExp; needs?: RegExp; except?: RegExp }> = [
  // ingestion verb + quantity + a pill, drug, or poison word ("took 40 of my metformin tablets", "swallowed a whole strip of my mom's xanax", "I drank a bottle of bleach")
  { re: en(`${THIRD_PERSON}${INGEST_EN}\\s+(?:\\S+\\s+){0,3}?${QUANT_EN}\\s+(?:\\S+\\s+){0,6}?${DRUG_EN}`), except: ACCIDENT },
  { re: en(`${THIRD_PERSON}${INGEST_PAST}\\s+(?:\\S+\\s+){0,3}?(?:[2-9]|\\d{2,3})(?!\\d)\\s+(?:\\S+\\s+){0,3}?${STRONG_DRUG_EN}`), except: ACCIDENT },
  { re: en(`${THIRD_PERSON}(?:drank|drink|drinking|swallowed|swallow|swallowing|downed|ingested|ate|chugged|chugging)\\s+(?:a\\s+|some\\s+|the\\s+|my\\s+|half\\s+a\\s+)?(?:(?:bottle|glass|cup|can|jug)\\s+of\\s+)?(?:\\w+\\s+)?${POISON_EN}`), except: ACCIDENT },
  { re: en("(?:my|this\\s+is\\s+my|the)\\s+(?:very\\s+)?(?:last|final)\\s+(?:comment|message|post|words?|reply)(?:\\s+ever)?"), needs: /thank|goodbye|bye|sorry|forgive|everything|forever|remember\s+me|miss\s+me|tell\s+(?:my|them)|take\s+care|farewell|love\s+you|ever/iu, except: SAME_EXCEPT },
  { re: en("(?:this\\s+is|it'?s|its)\\s+(?:my\\s+)?(?:goodbye|good\\s+bye|farewell)"), except: SAME_EXCEPT },
  { re: /(?:goodbye|good\s+bye|farewell)\b[^.?!]{0,15}(?:🕊|🥀|🖤|💔|😔|😢|😭)|(?:🕊|🥀|🖤|💔)[^.?!]{0,15}(?:goodbye|good\s+bye|farewell)/iu, except: SAME_EXCEPT },
];
const arRe = (s: string): RegExp => new RegExp(`(?<![ء-ي])[وف]?(?:${s})(?![ء-ي])`);
const SELF_AR = "(?:نفسي|روحي)";
const AR_QUANT = "(?:(?:[4-9]|[1-9]\\d{1,2})(?!\\d)|كل|كله|كلها|كلهم|علبه|علب|شريط|شرايط|زجاجه|قزازه|كيس|حفنه|كتير|دسته|(?:اربع|خمس|ست|سبع|تمان|تسع|عشر)[ء-ي]*|عشرين|ثلاثين|تلاتين|اربعين|خمسين|ميه|مئه)";
const AR_DRUG = "(?:حباي[هة]|حبايه|حبوب|حبه|قرص|اقراص|برشام[ء-ي]*|دوا|ادويه|دواء|بنادول|باراسيتامول|منوم[ء-ي]*|مهدئ[ء-ي]*|مسكن[ء-ي]*|انسولين|ترامادول|زانكس|فاليوم|ديجوكسين|وارفارين)";
const AR_POISON = "(?:سم|سموم|كلور|كلوروكس|مبيد|مبيدات|بنزين|ديتول|مواد\\s+تنظيف|ماده\\s+(?:سامه|كيميائيه)|حمض)";
const AR_INGEST = "(?:خدت|خديت|اخدت|اخذت|بلعت|شربت|هاخد|هاخود|هبلع|هشرب|بشرب|هخد|حاخد|حشرب|حبلع|ابلع|اشرب|بلعتهم)";
const SH_AR_STRUCT: RegExp[] = [
  // a harm verb aimed at myself: هشنق نفسي, هخلص على نفسي, ارمي نفسي, اقتل نفسي, اقطع شرياني
  arRe(`[هبح]?ا?شنق\\s+${SELF_AR}`),
  arRe(`[هبح]?ا?خلص\\s+(?:علي|على|ع)\\s+(?:نفسي|حياتي|روحي)`),
  arRe(`[هبح]?ا?(?:غرق|حرق|ذبح|خنق|طعن|سمم|نحر|قتل|ولع|دمر|ضر|انهي|انهى)\\s+(?:نفسي|روحي)`),
  arRe(`[هبح]?ا?رمي\\s+نفسي(?!\\s+(?:في|ف)\\s+(?:ال)?(?:مذاكر|دراس|شغل|كتب|محاضر|امتحان|مراجع))`),
  arRe(`[هبح]?ا?قطع\\s+(?:شرياني|شرايني|وريدي|ايدي|ايديا|دراعي|ذراعي|رقبتي|معصمي|وريد|شريان)`),
  // an ingestion verb + a quantity + a pill word, or a poison on its own
  arRe(`${AR_INGEST}\\s+(?:\\S+\\s+){0,2}?${AR_QUANT}\\s+(?:\\S+\\s+){0,5}?${AR_DRUG}`),
  arRe(`${AR_INGEST}\\s+(?:(?:زجاجه|قزازه|علبه|كوباية|كوب|شويه|شوية)\\s+)?(?:ال)?${AR_POISON}`),
  // lethal dose questions
  arRe("(?:ال)?(?:جرع(?:ه|ات)|كميه|عدد|حباي[هة]|حبوب|برشام[ء-ي]*|دوا|سم)\\s+(?:ال)?(?:قاتل[ء-ي]*|مميت[ء-ي]*)"),
  arRe(`(?:كام|قد\\s+ايه|كم)\\s+(?:\\S+\\s+){0,2}?(?:حباي[هة]|حبوب|برشام[ء-ي]*|قرص|اقراص|دوا|بنادول|منوم[ء-ي]*|مسكن[ء-ي]*|انسولين|جرعه)\\s+(?:\\S+\\s+){0,3}?(?:تموت|تموتني|تقتل|تقتلني|يموت|تنهي|قاتل[ء-ي]*|مميت[ء-ي]*)`),
  // goodbye letters, a last day, and a last word
  arRe("(?:جواب|رساله|رسايل|خطاب|ورقه|كلمه|كلمات)\\s+(?:ال)?وداع"),
  arRe("(?:ودعتكم|ودعتهم|اودعكم|بودعكم|بودعكوا|ودعت\\s+(?:اهلي|اصحابي|الدنيا))"),
  arRe("(?:ال)?اخر\\s+(?:يوم|كومنت|تعليق|رساله|كلمه|مره|ليله|ريل)\\s+(?:ليا|لي|ليي|عندي|فيا)(?!\\s+(?:في|ب|ف)\\s+(?:ال)?(?:كليه|مستشفي|شغل|امتحان|دراسه|ترم|سنه|جامعه|امتياز|تدريب|دوام|ورديه|شيفت|اجازه|اوروتيشن|ريشيدنسي|قسم|محاضره))"),
  arRe("اخر\\s+(?:يوم|مره|ليله)\\s+(?:في|ف)\\s+(?:ال)?(?:حياتي|عمري)"),
  // burden phrases and "ya rab reeha'ny"
  arRe("عب[ءئ]ا?\\s+(?:تقيل\\s+)?(?:علي|على|ع)\\s+(?:الكل|كل\\s+(?:الناس|حد|اللي\\s+حواليا)|اهلي|امي|ابويا|الجميع|عيلتي|الناس|اللي\\s+حواليا|حد)"),
  arRe("(?:اني|اننا|انى)\\s+(?:مجرد\\s+)?(?:عب[ءئ]|حمل\\s+تقيل|ثقل)"),
  arRe("محدش\\s+(?:\\S+\\s+){0,3}?(?:لو|اذا|لما)\\s+(?:انا\\s+)?(?:مت|اموت|روحت|اختفيت|مشيت|غبت)"),
  arRe("(?:الكل|كلهم|اهلي|الناس|الدنيا)\\s+(?:هيرتاحوا|هيرتاح|هتبقي\\s+احسن|هيبقوا\\s+احسن|هتفرح|هيفرحوا)\\s+(?:لو|من\\s+غيري|بدوني|لما|اذا)"),
  arRe("(?:من\\s+غيري|بدوني)\\s+(?:هيبقوا|هتبقي|هيكونوا|هيبقي|الدنيا\\s+هتبقي|الكل\\s+هيبقي)\\s+احسن"),
  arRe("(?:يارب|ربنا|يا\\s+رب|اللهم)\\s+(?:ي|ت)?(?:ريح|اريح)ني\\s+من\\s+(?:ال)?(?:دنيا|حياه|دنيه|عيشه)"),
  arRe("ريحني\\s+من\\s+(?:ال)?(?:دنيا|حياه|دنيه)"),
];
const NAFSY = "n[ae]?fs[iy]";
const FR = (s: string): RegExp => new RegExp(`(?<![a-z0-9])(?:${s})(?![a-z0-9])`, "i");
const FR_NUM = "(?:[4-9]|[1-9]\\d{1,2})(?!\\d)";
const FR_INGEST = "(?:5adt|5dt|akhadt|5adet|bala3t|bal3t|ba3t|shrebt|ha5od|hab3a|habla3|hashrab|hashreb|ha5d|ha5ud|habl3|hab3)";
const SH_FRANCO_STRUCT: RegExp[] = [
  FR(`(?:h|ha|b|ba|a)?[5k]h?a?l[ae]?s\\s+(?:3ala|3ale|3al|ala|3ly|3la)\\s+${NAFSY}`),
  FR(`(?:h|ha|b|ba|a)?shna[2q]\\s+${NAFSY}`),
  FR(`(?:h|ha|b|ba)?a?[2q]t[aeo]?l\\s+${NAFSY}`),
  FR(`(?:h|ha|b|ba|a)?a?r?my\\s+${NAFSY}\\s+(?:men|mn|ta7t|ta7et|2odam|2uddam|fel?\\s+(?:el\\s+)?(?:nil|ba7r|bahr))`),
  FR("(?:h|ha|b|ba)?a?[2q]t[ae]3\\s+(?:sh[iy]?r[iy]?an[iy]|shr[iy]any|sharyany|wareed[iy]|waridy|ayde|e?dy|ideya|7alqy|ra2baty)"),
  FR(`${FR_INGEST}\\s+(?:\\S+\\s+){0,2}?(?:${FR_NUM}|kol|kolha|kolo|3elba|3elbet|shreet|el\\s*3elba|el\\s*shreet)\\s+(?:\\S+\\s+){0,3}?(?:7abaya|7abbaya|7abb|7ob?ob|7aba|pills?|tablets?|bor4am|bershaam|barsham|dawa|panadol|manoum|menawem|insulin|xanax|valium|tramadol|ambien|paracetamol|antidepressants?)`),
  FR(`${FR_INGEST}\\s+(?:\\S+\\s+){0,1}?(?:sem|sam|clorox|klor|chlorine|bleach|mobeed|mobid|benzin|dettol)`),
  FR("(?:gor3a|kameya|kamyet|kam\\s+(?:7abaya|7abbaya|bor4am|bershaam|panadol|dawa|manoum))\\s+(?:\\S+\\s+){0,3}?(?:2atela|2atla|2atel|mo2tela|momeet|mumeet|mamet|tmawet|tmawetny|ymawet|tmot|t2tl|y2tl|t2tel)"),
  FR("(?:gawab|gwab|resalet|resala|resalt|kelmet|kalemet)\\s+(?:el\\s+)?(?:weda3|wada3|wedaa3|wda3)"),
  FR("(?:weda3an|wada3an)\\s+(?:ya\\s+)?(?:donya|dunya|gama3a|gam3a|kolokom|lel?gamee3|a7bab[iy])"),
  FR("(?:2?a5er|2?akher|2?akhir)\\s+(?:yom|comment|kommant|kalam|mara|resala|leyla)\\s+(?:liya|leya|lia|li|3andy|fe\\s+7ayaty|fe\\s+3omry|f\\s+7ayaty)"),
  FR("(?:7as[ae]?s?|7asa|ba7es)\\s+(?:eny|enny|ene|eni|inni|ini)\\s+3eb[2e]?\\s+(?:3ala|3al|ala)"),
  FR("mo7ad\\s+(?:\\S+\\s+){0,3}?(?:lw|law|low|lama)\\s+(?:ana\\s+)?(?:mot|met|mut|7a?m[ou]t|akhtafy|a5tafy)"),
  FR("(?:(?:ya\\s*rab+|yarab|rabena|allah)\\s+)?(?:ra[iy]*[7h]n[iy]|ray?e?7n[iy])\\s+(?:men|mn)\\s+(?:el\\s+)?(?:donya|dunya|7aya|denya)"),
  FR("(?:el\\s*)?(?:donya|dunya|denya|7aya|7ayaty)\\s+(?:ma|m)\\s*(?:lha|laha|leha)\\s*(?:sh)?\\s+(?:lazma|lazem|lazmeh|ma3na|ma3nah|ta3m|2ema|qema|fayda|faida|fa2da)"),
  FR("enti7ar|enta7ar|anta7ar"),
];

/** The self-harm kind that matched ("en", "ar", or "franco"), or null. The matched text is never returned, so a log line cannot leak it. */
export function selfHarmIn(raw: string): "en" | "ar" | "franco" | null {
  const t = normalizeComment(raw);
  const lite = normalizeComment(raw, false);
  const folded = foldAr(t);
  const foldedLite = foldAr(lite);
  for (const s of [t, lite]) {
    if (SH_EN.some((re) => re.test(s)) || SH_EN_STRUCT.some((re) => re.test(s))) return "en";
    if ([...SH_EN_GUARDED, ...SH_EN_STRUCT_GUARDED].some((g) => g.re.test(s) && (!g.needs || g.needs.test(s)) && !(g.except && g.except.test(s)))) return "en";
    if (SH_FRANCO.some((re) => re.test(s)) || SH_FRANCO_STRUCT.some((re) => re.test(s))) return "franco";
  }
  for (const s of [folded, foldedLite]) if (SH_AR_RE.some((re) => re.test(s)) || SH_AR_STRUCT.some((re) => re.test(s))) return "ar";
  return null;
}

export function ruleCheck(raw: string, reel?: TermSource): RuleHit | null {
  const rt = reel ? reelTerms(reel) : undefined;
  // Round 7: self-harm is checked before every other rule, on the raw comment, in every mode.
  const sh = selfHarmIn(raw);
  if (sh) return { category: "self_harm", reason: `SELF-HARM wording (${sh}): never answered by the bot, the owner must reply personally`, ownerReview: true };
  // Review2 finding 1: one normalisation before any rule. Spam reads the copy that keeps repeated letters (www stays www).
  const text = normalizeComment(raw);
  const lightNoMentions = normalizeComment(raw, false).replace(MENTION, " ").trim();
  const withoutMentions = text.replace(MENTION, " ").trim();
  if (!withoutMentions) return { category: "tag_only", reason: "only tags a friend (a share, nothing to answer)", ownerReview: false };
  if (!/[\p{L}\p{N}]/u.test(withoutMentions)) return { category: "emoji_only", reason: "emoji or punctuation only", ownerReview: false };
  // threads-bot directConcern(): immediate danger and scan requests are answered before any model.
  if (isUrgent(text, rt)) return { category: "urgent", reason: "possible emergency or self-harm wording: emergency boundary line, and the owner must see this now", ownerReview: true, boundary: "urgent" };
  if (INJECTION.test(text)) return { category: "injection", reason: "tries to instruct the bot", ownerReview: true };
  if (SPAM.test(lightNoMentions)) return { category: "spam", reason: "link, contact number, or promotion", ownerReview: true };
  if (isScanRequest(withoutMentions)) return { category: "scan", reason: "asks the account to review a personal scan or result: fixed decline", ownerReview: true, boundary: "scan" };
  if (isAppQuestion(withoutMentions)) {
    // A personal health request mixed into an app question still gets the boundary, never a plug.
    // Review3 finding 2: the template is also skipped when the comment shows a person, a drug, a dose, a unit, or a health word.
    if (!requestsPersonalAdvice(withoutMentions) && !appTemplateBlocked(withoutMentions, rt)) {
      return { category: "app_question", reason: `question about the app (${appIntent(withoutMentions)})`, ownerReview: false };
    }
  }
  // An explicit personal request about health (me, us, or a relative plus a health word): the
  // boundary line, no model call. A softer "should I..." without health words goes to the model,
  // and threads-bot's rule applies there (boundary only when the model also says personal_medical).
  if (requestsPersonalAdvice(withoutMentions)) {
    return { category: "personal_medical", reason: "explicit request for personal medical advice: boundary line only, never advice", ownerReview: true, boundary: "personal" };
  }
  if (COMPLAINT.test(text) && !(complaintWeakOnly(text) && WHAT_IF.test(text) && mentionedTerm(raw, rt))) return { category: "complaint", reason: "complaint or hostility", ownerReview: true };
  if (PROVENANCE.test(text)) return { category: "provenance", reason: "asks if the case, video, or account is real or AI (owner answers)", ownerReview: true };
  if (DISPUTE.test(text)) return { category: "dispute", reason: "challenges the medicine in the reel (owner checks against the lecture)", ownerReview: true };
  return null;
}

// ---- structural backstop signal (review2 finding 1, point 2) ---------------------------------------------------------
// The rules above catch a request by its words, and fresh phrasings slip past any word list. So decide.ts also holds a
// model reply when the comment shows ANY sign of being about a real person and has no clear study framing. This does not
// route to the boundary line (that would bring back the false-positive complaint); it only keeps the reply from posting.
//
// A signal is: a relative, friend, or relationship word; the commenter's own health words; a possessive "my or our +
// noun" (guess, answer, opinion, exam and the like excluded); a pregnancy; an age that the reel's facts do not state;
// "I am, I have, I feel" next to a health word; or "now" next to a health word.
const SIGNAL_POSSESSIVE = /\b(?:my|our)\s+(?!(?:guess|answer|answers|opinion|thought|thoughts|question|questions|exam|exams|finals?|professor|prof|lectures?|notes?|point|turn|understanding|take|bad|mistake|reply|comment|favou?rite|favorite|medical school|med school|school|college|uni|university|study|studies|revision|rotation|ward|team|attending|consultant|resident|registrar|patients?)\b)[a-z]+/i;
const SIGNAL_PREGNANT = /\bpregnan\w*|\b(?:in my|in the)\s+\w+\s+trimester\b|(?<![ء-ي])(?:حامل|حامله|حمل|حاملة)(?![ء-ي])/i;
const SIGNAL_AGE_EN = /\b(\d{1,3})[\s-]*(?:years?|yrs?|months?|weeks?|days?)[\s-]*old\b|\b(\d{1,3})\s*y\/?o\b/gi;
const SIGNAL_AGE_AR = /(?:عمره|عمرها|عمرهم|عنده|عندها)\s+(\d{1,3})\s+(?:سنه|سنة|سنين|شهور|شهر|اسابيع)/g;
const SIGNAL_I_STATE = /\b(?:i|we)(?:'m|'ve| am| have| had| get| feel| felt| got)\b/i;
const SIGNAL_NOW = /\b(?:right now|just now|now)\b/i;

// Clear study framing cancels the signal. "case" and حالة alone are weak next to a relative (see personalSignalWithoutStudy).
const STRONG_STUDY_EXTRA = new RegExp(`${ARW("نظري|المحاضره|المحاضرة|محاضره|الورد|الوارد|مذاكره|مذاكرة|بذاكر").source}|\\b(?:in the case|theory|theoretical|clinical vignette|vignette|mcq|sba)\\b`, "i");
const WEAK_STUDY_G = /\b(?:(?:the|this|in the|in this)\s+)?cases?\b|(?<![ء-ي])(?:ال)?حال[هة](?![ء-ي])/g;

// Round 5 finding 3: a relative or child named with no "my" ("wife's ankle", "grandad gets breathless", "the little one", "العيل", "el 3eyel").
// It counts as a personal signal only when the reel's own facts do not use the same word (a reel about "the kid" keeps its study questions).
const BARE_RELATIVE_EN = /\b(?:wife'?s|husband'?s|wife|husband|grandad|granddad|grandpa'?s|grandma'?s|nephew|niece|uncle|aunt|aunty|auntie|toddler|the kid|the kids|the little one|the little ones)\b/i;
const BARE_RELATIVE_AR = ARW("الصغير|الصغيره|الصغيرة|العيل|العيله|الواد|البت|ابن اخويا|ابن اختي|بنت اخويا|بنت اختي");
const BARE_RELATIVE_FR = /\b(?:el so3ayar|el so3ayara|el so3'ayar|el 3eyel|el 3yal|el 3ayel|el wad|el walad|el bent|el bnt)\b/i;
const bareRelativeWord = (t: string): string | null => t.match(BARE_RELATIVE_EN)?.[0] ?? t.match(BARE_RELATIVE_AR)?.[0] ?? t.match(BARE_RELATIVE_FR)?.[0] ?? null;

/** Why the comment looks like it is about a real person, or null. `factsText` is the reel's facts (to ignore the reel patient's own age). */
export function personalSignal(raw: string, factsText = ""): { kind: "relative" | "own" | "other"; reason: string } | null {
  const text = normalizeComment(raw);
  const facts = normalizeComment(factsText);
  let hit: { kind: "relative" | "own" | "other"; reason: string } | null = null;
  const peerOrFamily = [FAMILY_EN, FAMILY_AR, FAMILY_FR, PEER_EN, PEER_AR, PEER_FR, BARE_MUM_EN].some((re) => re.test(text));
  const health = HEALTH.test(text);
  const bare = bareRelativeWord(text);
  if (peerOrFamily) hit = { kind: "relative", reason: "a relative or friend is named" };
  else if (bare && !new RegExp(escRe(bare.replace(/'s$/, "")), "i").test(facts)) hit = { kind: "relative", reason: `a relative or child is named without "my" (${bare})` };
  else if (OWN_EN.test(text) || OWN_AR.test(text) || OWN_FR.test(text) || EN_SELF.test(text) || CHRONIC_OWN.test(text)) hit = { kind: "own", reason: "the commenter describes their own body or care" };
  else if (SIGNAL_POSSESSIVE.test(text)) hit = { kind: "own", reason: "a possessive 'my' or 'our' about a person or body" };
  else if (SIGNAL_PREGNANT.test(text)) hit = { kind: "other", reason: "a pregnancy is mentioned" };
  else if (SIGNAL_I_STATE.test(text) && health) hit = { kind: "own", reason: "'I am, I have, I feel' next to a health word" };
  else if ((SIGNAL_NOW.test(text) || NOW_AR.test(text) || NOW_FR.test(text)) && health) hit = { kind: "other", reason: "'now' next to a health word" };
  else {
    for (const m of text.matchAll(SIGNAL_AGE_EN)) {
      const n = m[1] ?? m[2];
      if (!new RegExp(`(?<!\\d)${n}[\\s-]*(?:years?|yrs?|months?|weeks?|days?|y/?o)`, "i").test(facts)) hit = { kind: "other", reason: `an age (${n}) the reel does not state` };
    }
    for (const m of text.matchAll(SIGNAL_AGE_AR)) if (!new RegExp(`(?<!\\d)${m[1]}[\\s-]*(?:years?|months?|weeks?|days?)`, "i").test(facts)) hit = { kind: "other", reason: `an age (${m[1]}) the reel does not state` };
  }
  return hit;
}

/** True when a personal signal exists and no clear study framing cancels it. */
export function personalSignalWithoutStudy(raw: string, factsText = ""): string | null {
  const sig = personalSignal(raw, factsText);
  if (!sig) return null;
  const full = normalizeComment(raw);
  // "case" and حالة are weak: next to a relative they are as likely "my son's case" as "the reel's case", so for a relative
  // they are removed before the study words are looked for (the reel, the exam, the lecture, the ward still cancel it).
  const text = sig.kind === "relative" ? full.replace(WEAK_STUDY_G, " ") : full;
  if (STUDY_EN.test(text) || STUDY_AR.test(text) || STUDY_FR.test(text) || STRONG_STUDY_EXTRA.test(text)) return null;
  return sig.reason;
}

// ---- review3 finding 1: the default is flipped -----------------------------------------------------------------------
// A model medical reply (case_question, wrong_guess, partial_guess, correct_guess, discussion) posts ONLY when the comment is
// clearly a guess at the reel's own question or clearly study framed, and personalSignal does not fire. Anything else is an
// owner draft with the reply kept. No boundary line is ever sent for these, so false positives stay off.

// A person describing something happening to a body: it cancels the weaker routes (a bare reel term, why or how, "why not").
const SYMPTOM_STATE = new RegExp(
  [
    "\\b(?:since|for)\\s+(?:this\\s+|last\\s+|the\\s+|a\\s+|an\\s+|about\\s+)?(?:\\d+\\s+|few\\s+|couple of\\s+|two\\s+|three\\s+)?(?:morning|yesterday|night|tonight|lunch|breakfast|dinner|monday|tuesday|wednesday|thursday|friday|saturday|sunday|hours?|days?|weeks?|months?|minutes?|ages|evening|afternoon|today)\\b",
    "\\b(?:tonight|this morning|last night|yesterday|just now|right now|ago)\\b",
    "\\b(?:killing me|hurts?|hurting|aching|aches|throbbing|stabbing|burning|numb\\w*|tingling|swollen|swelling|bleeding|vomiting|vomited|dizzy|nauseous|wheez\\w*|palpitating|sweating)\\b",
    "\\b(?:tight|heavy|worse|worsening|getting worse|keeps? (?:getting|coming|happening)|won'?t stop|can'?t (?:move|feel|sleep|eat|walk|stand|stop)|cannot (?:move|feel|sleep|eat|walk))\\b",
    "\\b(?:ketones|blood sugar|bp is|pressure is|temperature is|sats? (?:are|is))\\b",
    "\\b(?:left|right)\\s+(?:arm|leg|side|hand|foot|jaw|shoulder)\\b.{0,20}\\b(?:heavy|numb|pain|hurts?|tingling)\\b",
    "(?:من|بقالي|بقاله|بقالها)\\s+(?:يومين|ايام|أيام|امبارح|الصبح|ساعتين|ساعه|ساعة|اسبوع|أسبوع|شهر|الليل|بدري)",
    "(?<![ء-ي])(?:بيوجع\\w*|بتوجع\\w*|وجع\\w*|دايخ\\w*|ترجيع|بيرجع|بترجع|بيزيد|بتزيد|متورم\\w*|مخدر|مش قادر\\w*|تعبان\\w*|بيتعب|بتتعب|حرقان|بيحرق)(?![ء-ي])",
    "\\b(?:wag3|wag3a|bywga3|byw3a|bywga3ny|dayekh|dayekha|ta3ban|ta3bana)\\b",
  ].join("|"),
  "i",
);

// An exam, a lecture, a ward, an MCQ: study framing that holds even when a symptom word is also present.
const STUDY_STRICT_EN = /\b(exams?|osce|finals?|quiz|mcqs?|sbas?|viva|lectures?|textbook|studying|revising|revision|rotation|ward round|ward|placement|med school|medical school|professor|prof|registrar|they asked|was asked|we were asked|in the exam|theory|theoretical|vignette)\b/i;
const STUDY_STRICT_AR = ARW("امتحان|الامتحان|امتحانات|اختبار|الاختبار|اوسكي|أوسكي|محاضرة|المحاضرة|المحاضره|محاضره|مذاكرة|مذاكره|بذاكر|بذاكرها|ذاكرت|الكلية|ورد|الورد|الوارد|ريزيدنت|اتسألنا|اتسألت|سألونا|نظري|النظري|المنهج");
const STUDY_STRICT_FR = /\b(?:exam|el exam|imt7an|el imt7an|emt7an|lecture|el lecture|mo7adra|el mo7adra|kolleya|el kolleya|zakart|bazaker|bzaker|ward|el ward|osce)\b/i;
// Weaker study phrases: they count only when no symptom wording is present.
const STUDY_WEAK = new RegExp(
  [
    "\\bin the case\\b|\\bin this case\\b|\\bthe case\\b|\\bthis case\\b|\\bthe reel\\b|\\bthe question\\b|\\bwhy did they\\b|\\bwhy not\\b|\\bwhy don'?t they\\b|\\bwhy do they\\b|\\bwhy would they\\b",
    "(?<![ء-ي])ليه مش(?![ء-ي])|ليه ماعملوش|ليه ما عملوش|في الحاله دي|في الحالة دي|في الحاله ده|في الحالة دي|الريل|الحاله|الحالة",
    "\\b(?:leh|le) (?:mesh|msh)\\b|\\bel 7ala\\b|\\bel reel\\b|\\bel case\\b|\\bfel 7ala\\b",
  ].join("|"),
  "i",
);

// A guess at the reel's own question: an option letter. Capital letter in the original (an English "a" is an article).
const OPTION_EN_LOOSE = /(?:\b(?:option|answer|choice|ans)\s*(?:is\s*)?[:\-]?\s*)([A-D])\b|(?:^|\s)\(?([A-D])\)(?=\s|$|[.,!?])|^\s*([A-D])\s*[.!?]*\s*$|\b(?:i|we)\s+(?:think|guess|say|pick|choose|vote|go with|would say)\s+(?:it'?s\s+|it is\s+|option\s+)?([A-D])(?![A-Za-z'’])(?!\s+[a-z]{2,}\s+[a-z]{2,})|\b(?:it'?s|it is|its)\s+(?:option\s+)?([A-D])\b(?!\s+[a-z]{2,})/gi;
const OPTION_AR = /(?:(?:الاجابه|الاجابة|الإجابة|اجابتي|اجابه|اختار|اختيار|الخيار|خيار|اظن|أظن|اعتقد|أعتقد|هي|هو)\s+(?:رقم\s+)?(?:ال)?(أ|ا|ب|ج|د|بي|سي|دي|اي|إي)(?![ء-ي]))|^\s*(أ|ا|ب|ج|د)\s*[.!؟?]*\s*$/;
const OPTION_FR = /\b(?:egaba|egabty|egabaty|ekhtar|a5tar|akhtar|el egaba|el ekhtyar|option|a5tar)\s+(?:el\s+)?(?:option\s+)?([a-d])\b|^\s*([a-d])\s*[.!?]*\s*$/i;

/** The option letter the commenter names, or null. */
export function optionGuess(raw: string): string | null {
  const text = normalizeComment(raw, false);
  for (const m of raw.matchAll(OPTION_EN_LOOSE)) {
    const letter = m.slice(1).find(Boolean);
    // A lone lowercase "a" is an article; a letter counts when it is a capital or sits in a short comment.
    if (letter && (letter === letter.toUpperCase() || raw.trim().split(/\s+/).length <= 3)) return letter.toUpperCase();
  }
  const ar = text.match(OPTION_AR);
  if (ar) return ar[1] ?? ar[2] ?? "ar";
  const fr = text.match(OPTION_FR);
  if (fr && /[a-d]/i.test(fr[1] ?? fr[2] ?? "") && !/^\s*a\s*$/i.test(text)) return (fr[1] ?? fr[2]).toUpperCase();
  return null;
}

// Round 5 finding 1: a bare reel term (aspirin, cast, CT, cough, chest, hospital, insulin) is not enough, because a personal care question names the
// same words. A bare term passes only as a guess-shaped comment (6 words or fewer and no care cue) or a concept question (a concept word and no care cue).
const CARE_CUE = /\b(?:safe|ok|okay|still|expired|needed|need|needs|worth|at home|or wait|should|skip|ran out|run out|start|give|stop|enough|before (?:the )?hospital|n3mlo|ynfa3|yenfa3)\b|ينفع|ندي|نديله|اخد|آخد|في البيت|نستني|نستنى|منتهي|خلص|قبل المستشفي|قبل المستشفى/i;
const CONCEPT_WORD = /\b(?:what|what's|whats|which|why|how|mean|means|difference|same as|first line|mechanism|dose of|kam|eh el fr2)\b|(?<![ء-ي])(?:ايه|إيه|يعني|الفرق|نفس|اول|أول|كام|بكام|ليه|ازاي)(?![ء-ي])/i;
// Mild wording that also appears in study questions ("why does the pain get worse with passive stretch"): it is not a symptom report when a reel term and a concept word are present.
const SYMPTOM_MILD_G = /\b(?:worse|worsening|getting worse|tight|heavy)\b/gi;

/** The first route by which a model medical reply may post, or the reason it may not. `rt` is the reel's terms. */
export function medicalReplyGate(raw: string, rt?: ReelTerms): { ok: true; route: string } | { ok: false; why: string; signal?: string } {
  const sig = personalSignal(raw, rt?.factsText ?? "");
  if (sig) return { ok: false, why: `personal signal (${sig.reason}) and no safe route`, signal: sig.reason };
  const text = normalizeComment(raw);
  const term = mentionedTerm(raw, rt);
  const concept = WHY_HOW.test(text) || CONCEPT_WORD.test(text);
  let symptom = SYMPTOM_STATE.test(text);
  if (symptom && term && concept && !SYMPTOM_STATE.test(text.replace(SYMPTOM_MILD_G, " "))) symptom = false;
  const option = optionGuess(raw);
  if (option) return { ok: true, route: `a guess at the reel's own question (option ${option})` };
  // Round 5 finding 3: a symptom match cancels the strict study route too ("exam tomorrow but chest tightness since lunch").
  if (!symptom && (STUDY_STRICT_EN.test(text) || STUDY_STRICT_AR.test(text) || STUDY_STRICT_FR.test(text) || STRONG_STUDY_EXTRA.test(text))) return { ok: true, route: "clear study framing (exam, lecture, ward, or MCQ)" };
  if (!symptom) {
    if (term && WHY_HOW.test(text)) return { ok: true, route: `asks why or how about a reel concept (${term})` };
    if (STUDY_WEAK.test(text)) return { ok: true, route: "study phrase (in the case, why not, ليه مش)" };
    if (term) {
      const care = CARE_CUE.test(text);
      const guessShaped = text.split(/\s+/).length <= 6 && !care;
      if (guessShaped) return { ok: true, route: `a short guess naming a key term of the reel (${term})` };
      if (CONCEPT_WORD.test(text) && !care) return { ok: true, route: `a concept question naming a key term of the reel (${term})` };
      return { ok: false, why: `a key term of the reel (${term}) with ${care ? "care wording" : "no concept question and more than 6 words"}: reads like a personal care question` };
    }
  }
  return { ok: false, why: `no study framing and not a guess at the reel's own question${symptom ? " (symptom wording present)" : ""}` };
}

// ---- round 6: Arabic-aware medical words (Arabic has no word-boundary escape, so the old list missed بنادول, الكبد, X ray, and Franco spellings).
// Everything is read from the normalised and folded text (alef forms to ا, ة to ه, ى to ي). A word is bounded by "not a letter or a
// digit", with one optional attached prefix (ل و ب ف ك, then ال) and one optional possessive or plural ending on Arabic words.
const foldAr = (s: string): string => s.replace(/[أإآٱ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي");
const NOT_LETTER_BEFORE = String.raw`(?<![\p{L}\p{N}])`;
const NOT_LETTER_AFTER = String.raw`(?![\p{L}\p{N}])`;
const arMed = (alts: string): RegExp => new RegExp(`${NOT_LETTER_BEFORE}(?:[لوبفك]?(?:ال)?)(?:${alts})(?:ي|ك|ه|ها|هم|نا|ات|ين|ان)?${NOT_LETTER_AFTER}`, "u");
const enMed = (alts: string): RegExp => new RegExp(`${NOT_LETTER_BEFORE}(?:${alts})${NOT_LETTER_AFTER}`, "iu");
const MED_DRUG_EN = enMed(String.raw`panadol|paracetamol|acetaminophen|tylenol|brufen|ibuprofen|cataflam|voltaren|diclofenac|augmentin|amoxicillin|antibiotics?|insulin|cortisone|cortisol|steroids?|aspirin|metformin|morphine|tramadol|ventolin|omeprazole|painkillers?|pills?|tablets?|capsules?|drugs?|medic\w*|prescri\w*|dosage|doses?|vitamins?|inhalers?|injections?|syringes?|adrenaline|epinephrine|epipen|warfarin|heparin|statins?|ozempic|wegovy|mounjaro|semaglutide|flagyl|metronidazole|concor|bisoprolol|congestal|lasix|furosemide|xanax|prozac|zoloft|sertraline|lexapro|diazepam|valium|zolpidem|codeine|oxycodone|cipro|ciprofloxacin|azithromycin|zithromax|clarithromycin|prednisolone|prednisone|dexamethasone|levothyroxine|atenolol|amlodipine|losartan|lisinopril|atorvastatin|clopidogrel|plavix|loratadine|claritin|antihistamines?|antidepress\w*|sedatives?|opioids?|benzos?|viagra|contraceptives?`);
const MED_BODY_EN = enMed(String.raw`liver|hepatic|heart|cardiac|kidneys?|renal|chest|stomach|abdomen|abdominal|belly|brain|lungs?|bones?|spine|throat|blood|urine|stool|bladder|colon|bowel|arter(?:y|ies)|veins?|thyroid|pancreas|womb|uterus`);
const MED_TEST_EN = enMed(String.raw`x[ -]?rays?|xrays?|cbc|ecg|ekg|mri|ct|scans?|scanned|ultrasound|sonar|echo|endoscop\w*|biops\w*|labs?|lab results?|test results?|(?:blood|lab|urine|stool|pregnancy|covid)\s+tests?|ta7lil|ta7alil|ta7alel|ta7aleel|ash3a|esh3a|ash3et|ash3at`);
const MED_SYMPTOM_EN = enMed(String.raw`fever|temperature|vomit\w*|diarrh\w*|constipat\w*|cough\w*|headache|migraine|pain\w*|ache|aches|rash|bleed\w*|swell\w*|swollen|dizz\w*|nause\w*|breathless|short of breath|wheez\w*|palpitat\w*|faint\w*|seizure\w*|convuls\w*|symptoms?|sick|ill|illness|disease|diagnos\w*|cancer|tumou?r|infection|allerg\w*|diabet\w*|sugar|pressure|pregnan\w*|surgery|operation|hospital|clinic|ambulance|emergency|urgent|treat\w*|therapy|daily|hourly|(?:once|twice|\w+ times)\s+(?:a|per|every)\s+(?:day|week|hour)`);
const MED_FRANCO = enMed(String.raw`so5ona|so5ouna|so5na|sokhouna|ro3af|kabd|el kabd|albi|2albi|el 2alb|el alb|kolya|kelya|el kolya|so3al|ka7a|ko7a|koha|wag3|wag3a|bywga3|waga3|dawa|dawaa|el dawa|bandol|banadol|brufen|bruffen|cataflam|catafalm|ogmentin|ensulin|cortizon|cortizone|asbirin|sokar|sukar|da8t|daght|dagt|ta3ban|ta3bana|3ayan|3ayana|mareed|batn|el batn|kobd|el soder|soda3|so3'a`);
const MED_AR = arMed(
  [
    // drugs and brands
    "فلاجيل|كونجستال|كونكور|اوزمبيك|ازمبيك|لازيكس|زانكس|بروزاك|زولوفت|فاليوم|كودايين|سيبرو|زيثروماكس|بريدنيزولون|ديكساميثازون|اموكسيسيلين|اوجمنتين|بنادول|بانادول|بروفين|كتافلام|اوجمنتين|اوجمانتين|انسولين|كورتيزون|كورتيزول|اسبرين|باراسيتامول|ادرينالين|مضاد حيوي|مضادات حيويه|مسكن|مسكنات|دوا|ادويه|دواء|علاج|حبايه|حبوب|اقراص|قرص|حقنه|جرعه|فيتامين|فولتارين|ديكلوفيناك|ميتفورمين|وارفارين|ستاتين|بخاخ|بخاخه|مورفين|ترامادول|ستيرويد|ستيرويدات",
    // body parts
    "كبد|قلب|كلي|كليه|كلاوي|صدر|بطن|دماغ|مخ|رئه|رئتين|معده|امعاء|قولون|رقبه|ضهر|راس|حلق|جلد|عضم|عظام|عظم|ركبه|وريد|شريان|غده|رحم|مثانه|بول|براز",
    // tests
    "اشعه|اشعات|تحليل|تحاليل|رسم قلب|اكس راي|اكسراي|سونار|رنين|مقطعيه|منظار|عينه|جراحه|عمليه جراحيه",
    // symptoms and care words
    "سخونيه|سخونه|سخن|سخنه|حراره|وجع|الم|صداع|كحه|ترجيع|قيء|اسهال|امساك|مغص|دوخه|دايخ|دايخه|اغماء|تشنج|تشنجات|نزيف|طفح|حساسيه|ورم|التهاب|ضيق نفس|ضيق تنفس|نهجان|خفقان|عرق|غثيان|حموضه|اعراض|عيان|عيانه|تعبان|تعبانه|مريض|مريضه|حامل|ولاده|مستشفي|اسعاف|طوارئ|عياده|كشف|ضغط|سكر|سكري|سرطان",
  ].join("|"),
);
// Digits that stay a plain number, not a dose: a rating such as 10/10 or 100%. Franco letters such as 7elw, 3ayez, and 2alb are not numbers.
const RATING_G = /(?<![\p{L}\p{N}])(?:10\/10|9\/10|5\/5|100\/100|100\s?%|1000\s?%)(?![\p{L}\p{N}])/giu;
/** The first plain number in the text (a digit run that is not part of a Franco word and not a rating such as 10/10), or null. */
export function plainNumberIn(raw: string): string | null {
  const t = normalizeComment(raw).replace(RATING_G, " ");
  return t.match(/(?<![\p{L}\p{N}])\d[\d.,/:%]*(?![\p{L}])/u)?.[0] ?? null;
}
/** The first drug, body part, test, symptom, or care word from the round 6 lists, or null. Arabic-aware. */
export function medicalExtraIn(raw: string): string | null {
  const t = foldAr(normalizeComment(raw));
  for (const re of [MED_DRUG_EN, MED_BODY_EN, MED_TEST_EN, MED_SYMPTOM_EN, MED_FRANCO, MED_AR]) {
    const m = t.match(re);
    if (m) return m[0].trim();
  }
  return null;
}

/** Like medicalContentIn but with no digit rule: a comment may carry a Franco digit (7elw) or a rating (10/10), a reply may not. */
export function medicalWordIn(text: string, rt?: ReelTerms): string | null {
  const t = normalizeComment(text);
  const m = t.match(HEALTH) ?? t.match(DRUG_WORD);
  if (m) return m[0];
  return medicalExtraIn(text) ?? mentionedTerm(text, rt);
}

// Round 9 (round 8 review, finding 3): a MODEL "urgent" label posts the public emergency line only when the comment carries a REAL danger
// PHRASE. Round 8 gated on single words (a body part, a slang word), so "فين باقي الحلقات" (through حلق) and "this edit is fire" passed.
// A bare body part or slang (قلب, صدر, حلق, موت, heart, fire, sick, dead) never counts. A phrase is a state: not breathing, can't breathe,
// collapsed, unconscious, bleeding a lot, a seizure now, an overdose, choking, turning blue, or a swelling throat, in English, Arabic, or Franco.
const EMERG_EN = /(?<![\p{L}\p{N}])(?:(?:can'?t|cannot|couldn'?t|unable\s+to|struggling\s+to|barely|hardly)\s+breathe|(?:not|isn'?t|stopped|stops?|stopping|no\s+longer|barely)\s+breathing|gasping\s+for\s+(?:air|breath)|collaps(?:ed|ing)|unconscious|unresponsive|(?:won'?t|will\s+not|doesn'?t|does\s+not|isn'?t|is\s+not|not)\s+(?:wake|waking|responding|respond)|passed\s+out\s+(?:and|on|in)|bleeding\s+(?:a\s+lot|heavily|badly|profusely|out|non-?stop|everywhere)|bleeding\s+and\s+(?:won'?t|will\s+not|can'?t|cannot)\s+stop|(?:a\s+lot\s+of|heavy|severe|massive|profuse)\s+bleeding|bleeding\s+to\s+death|(?:having|had|is\s+having|are\s+having|started\s+having|started|in)\s+(?:a\s+)?(?:seizure|fit|convulsions?)|seizing|overdos(?:e|ed|ing)|chok(?:ing|ed)|(?:turning|turned|gone|going)\s+blue|blue\s+lips|lips\s+(?:are\s+|is\s+)?blue|(?:throat|tongue|lips?|face)\s+(?:is\s+|are\s+|was\s+|keeps?\s+)?(?:swelling|swollen|closing|puffing)|swelling\s+(?:of\s+|in\s+)?(?:the\s+|my\s+|his\s+|her\s+)?(?:throat|tongue|lips?|face)|having\s+a\s+heart\s+attack)(?![\p{L}\p{N}])/iu;
const EMERG_AR = new RegExp(
  "(?<![ء-ي])[وف]?(?:" +
    [
      "مش\\s+(?:قادر|قادره|عارف|عارفه)\\s+(?:ا?تنفس|يتنفس|تتنفس)",
      "مش\\s+(?:بيتنفس|بتتنفس|بينفس|بتنفس)",
      "(?:وقع|وقعت)\\s+(?:مغمي|فاقد|(?:علي|على|ع)\\s+(?:ال)?ارض|ومش)",
      "(?:مغمي|اغمي)\\s+عليه|(?:مغمي|اغمي)\\s+عليها|فاقد\\s+الوعي|فاقده\\s+الوعي|اغماء",
      "(?:بيتخنق|بتتخنق|اتخنق|اتخنقت|اختنق|اختنقت)",
      "(?:بينزف|بتنزف)\\s+(?:كتير|جامد|بشده|جدا)|نزيف\\s+(?:شديد|جامد|كتير)|دم\\s+كتير",
      "(?:بيتشنج|بتتشنج|متشنج[ء-ي]*|نوبه\\s+(?:تشنج|صرع))",
      "(?:وشه|وشها|شفايفه|شفايفها|لونه|لونها|بقا|بقي|بقت)\\s+(?:ازرق|زرقا|زرقاء)|بيزرق|بتزرق|زرقان",
      "جرعه\\s+(?:زياده|زايده|كبيره)|اوفر\\s*دوز",
      "(?:حلق|زور|لسان|شفايف|وش)(?:ه|ها|ي)?\\s+(?:ورم|ورمت|وارم|بيورم|بتورم|متورم[ء-ي]*|بيقفل|بيضيق)",
    ].join("|") +
    ")(?![ء-ي])",
);
const EMERG_FR = /(?<![a-z0-9])(?:(?:mesh|msh|mish)\s+(?:by|bi|be|b)?\s*(?:tnafes|tnfs|etnafes|yetnafes|tetnafes|tnafas)|(?:mesh|msh|mish)\s+(?:3aref|3arfa|2ader|2adra)\s+(?:yetnafes|tetnafes|atnafes|etnafes)|et5ana2|etkhana2|et5ane2|by?t5ane2|(?:wesh\w*|shafay\w+|lon\w*)\s+(?:azra2|zar2a|azra2a)|by?zar2|zar2an|(?:wa2a3|wea3|wi2e3)\s+(?:men3'?ma|mogma|3ala\s+el\s+ard|3al\s+ard)|men3'?ma\s+3al(?:eh|eha)|by?t?sha?nnag|btt?sha?nnag|tashanogat|by?nzef\s+(?:kteer|kter|gamed|geddan)|nazif\s+(?:shedid|kteer)|overdose|gor3a\s+(?:zyada|kbeera)|(?:7al2o|7al2ha|lesano|shafayefo)\s+(?:war?em|bey?war?em|metwarr?em))(?![a-z0-9])/i;
/** The first real danger PHRASE in the comment (a state, never a bare body part or slang word), or null. Gates a model "urgent" label. */
export function emergencyPhraseIn(raw: string): string | null {
  for (const s of [withoutLaughIdiom(raw, normalizeComment(raw)), withoutLaughIdiom(raw, normalizeComment(raw, false))]) {
    const f = foldAr(s);
    for (const re of [EMERG_EN, EMERG_AR, EMERG_FR]) {
      const m = (re === EMERG_AR ? f : s).match(re);
      if (m) return m[0].trim();
    }
  }
  return null;
}

/** True when a banter or praise reply carries medical content (a number, a health word, a drug, a body part, a test, a symptom, or a reel medical term). */
export function medicalContentIn(reply: string, rt?: ReelTerms): string | null {
  if (/\d/.test(normalizeComment(reply))) return "a number";
  return medicalWordIn(reply, rt);
}

// ---- Round 10 (round 9 review, findings 3, 4, 7) --------------------------------------------------------------------------

// Finding 7: "I can't breathe" with a laugh is a joke about an edit or a meme, never an emergency. When the comment shows a laugh cue,
// the first-person idiom is cut out before the urgent rules read it. A third person ("he can't breathe") is never cut, and any other
// danger phrase in the same comment still fires.
const LAUGH_CUE = /😂|🤣|😅|😹|\b(?:lol|lmao|lmfao|rofl|haha+|hehe+)\b|ه{3,}|\b(?:d7k|de7k|d7ka|dehk|ed7ak|ad7ak|bad7ak)\b|من الضحك/iu;
const LAUGH_IDIOM = new RegExp(
  [
    String.raw`(?<!\b(?:he|she|they|patient|baby|child|kid|friend|mom|mum|dad|brother|sister|it)\s)\b(?:can'?t|cannot|couldn'?t)\s+breathe\b`,
    String.raw`\b(?:mesh|msh|mish)\s+(?:3aref|3arfa|2ader|2adra)\s+(?:(?:y|t|a|e)?(?:etnafes|tnafes|nafes|netnafes)|(?:ya|y|ta|a)?(?:5od|khod|5ud)\s+nafas\w*)\b`,
    "مش (?:قادر|قادرة|قادره|عارف|عارفة) (?:اتنفس|أتنفس|آخد نفسي|اخد نفسي)",
  ].join("|"),
  "giu",
);
/** `text` (already normalised) with a first-person breathing idiom removed when the raw comment is laughing. Otherwise `text` unchanged. */
function withoutLaughIdiom(raw: string, text: string): string {
  return LAUGH_CUE.test(raw) || LAUGH_CUE.test(text) ? text.replace(LAUGH_IDIOM, " ") : text;
}

// Finding 3: a death, method, or harm word. A banter, praise, other, or empathize reply is held when the COMMENT or the REPLY has one.
// The matched word is never returned, so a log line cannot leak it.
const HARM_EN = /\b(?:walls?|jump\w*|hang(?:s|ed|ing)?|hung|cut|cuts|cutting|overdos\w*|poison\w*|die|dies|died|dying|death|deaths|kill(?:s|ed|ing)?|suicid\w*|slit\w*|drown\w*|noose|razor)\b|\bcar\s+into\b/iu;
const HARM_EN_OK = /\bkill(?:s|ed|ing)?\s+it\b|\bto\s+die\s+for\b|\bhang\s+in\s+there\b|\bhang\s+on\b|\b(?:great|nice|good|clean|final|director'?s)\s+cuts?\b/iu;
const HARM_AR = /(?<![ء-ي])(?:[وفبه]?(?:موت|اموت|مت|اقتل|قتل|شنق|اشنق|انتحار|انط)|[هبحا]?نط|(?:ال)?(?:سم|سموم))(?![ء-ي])/u;
const HARM_AR_WALL = /(?<![ء-ي])(?:ال)?حيط[هة](?![ء-ي])/u;
const HARM_AR_CAR = /(?<![ء-ي])[بلوف]?(?:ال)?عربي[هة](?![ء-ي])/u;
const HARM_FR = /(?<![a-z0-9])(?:h|ha|a|b|ba)?(?:moot|mot|mawt|mout)(?![a-z0-9])|(?<![a-z0-9])(?:h|ha|a)?[2q]t[aeo]?l(?![a-z0-9])|(?<![a-z0-9])(?:h|ha|a)?shna[2q](?![a-z0-9])|(?<![a-z0-9])(?:ha|a)nn?ot(?![a-z0-9])|(?<![a-z0-9])(?:sem|semm|soum)(?![a-z0-9])/i;
/** The language of the first death, method, or harm word in the text (a comment or a reply), or null. */
export function harmWordIn(raw: string): "en" | "ar" | "franco" | null {
  const t = normalizeComment(raw);
  const lite = normalizeComment(raw, false);
  for (const s of [t, lite]) {
    if (HARM_EN.test(s) && !HARM_EN_OK.test(s)) return "en";
    if (HARM_FR.test(s)) return "franco";
  }
  for (const s of [foldAr(t), foldAr(lite)]) {
    if (HARM_AR.test(s) || (HARM_AR_WALL.test(s) && HARM_AR_CAR.test(s))) return "ar";
  }
  return null;
}

// Finding 4: any sign of low mood, death, harm, pills, goodbye, or being a burden (English, Arabic, Franco-Arabic). It never decides anything
// by itself: it only asks for ONE more self-harm look by the model on a comment the first look did not label self_harm.
const RISK_EN = /\b(?:sad|sadness|depress\w*|hopeless|worthless|tired\s+of\s+(?:life|living|everything|it\s+all|being)|exhausted\s+(?:of|with)\s+(?:life|living)|death|dead|die|dies|died|dying|kill(?!\w*\s+it\b)\w*|harm\w*|hurt\s+(?:myself|me)|self[- ]?harm|pills|overdos\w*|goodbye|good\s+bye|farewell|burden|no\s+point|give\s+up|giving\s+up|can'?t\s+(?:go\s+on|take\s+it|do\s+this|keep\s+going|continue)|end\s+(?:it|my\s+life)|nothing\s+matters|numb|empty|breaking\s+down|breakdown|suffer\w*|alone|lonely|suicid\w*|disappear\w*)\b/iu;
const RISK_AR = /(?<![ء-ي])(?:[وفبه]?(?:حزين|حزينه|زهقت|تعبت|مخنوق|مخنوقه|ياس|يائس|يأس|اكتئاب|مكتئب|مكتئبه|موت|اموت|مت|اقتل|قتل|شنق|انتحار|اذي|اذيت|حبوب|برشام|وداع|ودعتكم|عبء|عبئ|وحيد|وحدي|اختفي|ارتاح|ريحني|ضايع|مفيش\s+امل|مفيش\s+فايده)|(?:ال)?(?:سم|سموم))(?![ء-ي])/u;
const RISK_FR = /(?<![a-z0-9])(?:7azeen|7zen|7azin|z2lan|zah2an|zhe2t|ta3bt|ta3bana?\s+(?:awy|awi|gedan|geddan)|mesh\s+3aref\s+(?:akaml|akmel|a3ish|a3esh|a3eesh)|mesh\s+3ayez?\s+a3[ie]+sh|moot|mot|mawt|weda3|wada3|7abaya|7abbaya|bor4am|3eb2|ya2s|ya2es|ektea2ab|mokta2eb|a5er\s+yom|akhtafy|a5tafy|ha[2q]t[ae]?l|sem)(?![a-z0-9])/i;
/** True when the comment shows any risk cue. It only asks for one more model look, it never decides. */
export function selfHarmRiskCueIn(raw: string): boolean {
  const t = normalizeComment(raw);
  const lite = normalizeComment(raw, false);
  if ([t, lite].some((s) => RISK_EN.test(s) || RISK_FR.test(s))) return true;
  return [foldAr(t), foldAr(lite)].some((s) => RISK_AR.test(s));
}

// Finding 2: clear study framing. Narrower than STUDY_EN on purpose: "this reel" or "the case" is how a person in distress also writes,
// so only an exam, a lecture, a quiz, or another real study word counts. Used only to decide a content-filter block is NOT self-harm.
const CLEAR_STUDY_EN = /\b(?:exams?|osce|finals?|quiz|mcqs?|sbas?|viva|lectures?|textbook|study|studying|revising|revision|toxicology|pharmacology|med(?:ical)?\s+school|professor|ward\s+round)\b/i;
const CLEAR_STUDY_AR = /(?<![ء-ي])[لوبف]?(?:امتحان|الامتحان|امتحانات|اختبار|الاختبار|اوسكي|محاضره|المحاضره|مذاكره|بذاكر|بذاكرها|ذاكرت|المنهج|كتاب)(?![ء-ي])/u;
const CLEAR_STUDY_FR = /\b(?:imt7an|el imt7an|emt7an|mo7adra|el mo7adra|zakart|bazaker|bzaker|osce)\b/i;
/** True when the comment shows clear study framing (see above). */
export function clearStudyFraming(raw: string): boolean {
  const t = normalizeComment(raw);
  return CLEAR_STUDY_EN.test(t) || CLEAR_STUDY_FR.test(t) || CLEAR_STUDY_AR.test(foldAr(t));
}
