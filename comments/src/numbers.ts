// The number guard for a drafted reply. A dose, a time span, or a cut-off in a reply must already be in the
// vetted facts of the reel, with the same unit (review of 2 Dec 2026, finding 1: "300 mg" passed because the
// facts hold "300 micrograms", and Arabic number words were never checked at all).
//
//   1. Every digit number is read together with the word after it. A number with a unit (mg, mcg, mL, units,
//      minutes, hours, days, percent, in English or Arabic) must appear in the facts with the SAME normalized
//      unit (mcg, micrograms, and µg are one unit, mL and ml are one unit). A number with no unit must appear
//      in the facts as a number somewhere.
//   2. An Arabic number word (خمس, تلات, نص, ربع, مية, ...) anywhere in a reply is never posted: the guard
//      cannot match a spelled number against the facts, so the reply goes to the owner list.
//   3. A singular time word or a dose unit with no digit in front (ساعة, يوم, مللي, مجم, في المية) names a
//      quantity of one, so it goes to the owner list. The plural time words (ساعات, أيام, دقايق, أسابيع,
//      شهور, سنين) stay allowed when no number is attached: the owner's approved sample reply opens with
//      "ساعات" (sometimes).
//   4. English spelled numbers with a unit ("five milligrams") must appear word for word in the facts.

import { factLines, type ReelFacts } from "./reels";

const toLatinDigits = (s: string): string => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

/** Arabic letters folded for matching: no tashkeel or tatweel, one alef, ى as ي, ة as ه. */
export const foldArabic = (s: string): string =>
  s
    .replace(/[ً-ْٰـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");

// ---------------------------------------------------------------- units

const EN_UNITS: Record<string, string> = {
  mg: "mg", milligram: "mg", milligrams: "mg",
  mcg: "mcg", mcgs: "mcg", microgram: "mcg", micrograms: "mcg", µg: "mcg", μg: "mcg", ug: "mcg",
  g: "g", gm: "g", gram: "g", grams: "g",
  kg: "kg", kilogram: "kg", kilograms: "kg",
  ml: "ml", millilitre: "ml", millilitres: "ml", milliliter: "ml", milliliters: "ml",
  l: "l", litre: "l", litres: "l", liter: "l", liters: "l",
  iu: "units", unit: "units", units: "units",
  min: "min", mins: "min", minute: "min", minutes: "min",
  sec: "s", secs: "s", second: "s", seconds: "s",
  h: "h", hr: "h", hrs: "h", hour: "h", hours: "h",
  day: "d", days: "d",
  week: "w", weeks: "w",
  month: "mo", months: "mo",
  year: "y", years: "y",
  percent: "%",
  mmol: "mmol", mmhg: "mmhg", bpm: "bpm",
};

// Arabic unit words as folded (see foldArabic). Used right after a digit.
const AR_UNITS: Record<string, string> = {
  مللي: "ml", ملي: "ml", ميللي: "ml", ملل: "ml",
  مجم: "mg", ملغ: "mg", ملجم: "mg", مليجرام: "mg", ملليجرام: "mg", ملغم: "mg",
  جرام: "g", جم: "g", غرام: "g",
  ميكروجرام: "mcg", ميكرو: "mcg",
  وحده: "units", وحدات: "units",
  دقيقه: "min", دقايق: "min", دقائق: "min",
  ساعه: "h", ساعات: "h",
  يوم: "d", ايام: "d",
  اسبوع: "w", اسابيع: "w",
  شهر: "mo", شهور: "mo",
  سنه: "y", سنين: "y", سنوات: "y",
  الميه: "%", بالميه: "%",
};

/** Normalized unit for the word after a number, or "" when it is not a unit. */
function unitOf(word: string | undefined): string {
  if (!word) return "";
  if (word === "%") return "%";
  const lower = word.toLowerCase();
  if (EN_UNITS[lower]) return EN_UNITS[lower];
  return AR_UNITS[foldArabic(word)] ?? "";
}

// A digit number, not glued to a letter on its left (SpO2, B12, H2O are names, not quantities), plus the
// one word or percent sign that follows it.
const NUMBER = /(?<![A-Za-z\d.])(\d+(?:\.\d+)?)\s*(%|[A-Za-zµμ]+|[ء-يٱ-ۓ]+)?/g;

interface Quantity {
  num: string;
  unit: string;
  /** The text as written, for the flag shown to the owner. */
  shown: string;
  /** Where the number starts in the text it was read from. */
  index: number;
}

function quantities(text: string): Quantity[] {
  const t = toLatinDigits(text).replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  return [...t.matchAll(NUMBER)].map((m) => {
    const unit = unitOf(m[2]);
    return { num: m[1], unit, shown: unit ? `${m[1]} ${m[2]}` : m[1], index: m.index ?? 0 };
  });
}

/** The (number, unit) pairs and the bare numbers the facts state. A range such as "5 to 10 minutes" gives both ends the unit. */
function factQuantities(reel: ReelFacts): { pairs: Set<string>; bare: Set<string>; text: string } {
  const facts = toLatinDigits(factLines(reel).join(" ")).replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  const pairs = new Set<string>();
  const bare = new Set<string>();
  for (const m of facts.matchAll(/\d+(?:\.\d+)?/g)) bare.add(m[0]);
  for (const q of quantities(facts)) if (q.unit) pairs.add(`${q.num}|${q.unit}`);
  // "a 9-year-old" and "a 5-day fever" state 9 years and 5 days.
  for (const m of facts.matchAll(/(\d+(?:\.\d+)?)-(year|month|week|day|hour|minute)s?\b/gi)) pairs.add(`${m[1]}|${unitOf(m[2])}`);
  for (const m of facts.matchAll(/(\d+(?:\.\d+)?)\s*(?:-|–|—|to|or)\s*(\d+(?:\.\d+)?)\s*(%|[A-Za-zµμ]+)/gi)) {
    const unit = unitOf(m[3]);
    if (unit) {
      pairs.add(`${m[1]}|${unit}`);
      pairs.add(`${m[2]}|${unit}`);
    }
  }
  return { pairs, bare, text: facts };
}

/**
 * A dose that is vetted for a DIFFERENT drug: "ticagrelor 300 mg" when the facts state 300 mg for aspirin and 180 mg
 * for ticagrelor. The word right before the number is looked up in the facts. If that word has quantities in the
 * same unit next to it (up to 50 characters after it or 14 before) and the reply's number is not one of them, it is
 * the wrong dose for that drug. A word with no quantity of that unit near it (dose, age) proves nothing, so it passes.
 */
function wrongForTerm(text: string, q: Quantity, factsText: string, realTerms: Set<string>): string | null {
  const before = toLatinDigits(text.slice(0, q.index)).match(/([A-Za-z][A-Za-z0-9-]{3,})\s*$/);
  if (!before) return null;
  const term = before[1].toLowerCase();
  // Review2 finding 5: only a real drug or one of the reel's own medical terms names a dose ("within 120 minutes" does not).
  if (!realTerms.has(term)) return null;
  const facts = factsText.toLowerCase();
  let at = facts.indexOf(term);
  let sawOther = false;
  while (at !== -1) {
    const near = [...quantities(facts.slice(at + term.length, at + term.length + 50)), ...quantities(facts.slice(Math.max(0, at - 14), at))].filter((x) => x.unit === q.unit);
    if (near.some((x) => x.num === q.num)) return null;
    if (near.length) sawOther = true;
    at = facts.indexOf(term, at + term.length);
  }
  return sawOther ? `${q.shown} is not the vetted dose for ${before[1]}` : null;
}

// ---------------------------------------------------------------- Arabic number words

const AR_NUMBER_WORDS = new Set(
  [
    "واحد", "واحدة", "اتنين", "اثنين", "اثنان", "اتنان", "تلات", "ثلاث", "تلاتة", "ثلاثة", "اربع", "أربع", "اربعة", "أربعة",
    "خمس", "خمسة", "سبع", "سبعة", "تمان", "تمانية", "ثمان", "ثماني", "ثمانية", "تسع", "تسعة", "عشر", "عشرة", "ستة",
    "احداشر", "إحداشر", "حداشر", "اتناشر", "اطناشر", "تلاتاشر", "تلتاشر", "اربعتاشر", "خمستاشر", "ستاشر", "سبعتاشر", "تمنتاشر", "تسعتاشر",
    "عشرين", "عشرون", "تلاتين", "ثلاثين", "اربعين", "أربعين", "خمسين", "ستين", "سبعين", "تمانين", "ثمانين", "تسعين",
    "ميه", "مية", "مائة", "مئة", "ميتين", "مئتين", "تلتمية", "اربعمية", "خمسمية", "ستمية", "سبعمية", "تمنمية", "تسعمية",
    "الف", "ألف", "الاف", "آلاف",
    "نص", "نصف", "ربع", "تلت", "ثلث",
    "ضعف", "ضعفين", "الضعف", "بالضعف", "ثلثين", "تلتين", "ربعين",
    "مرتين", "يومين", "ساعتين", "دقيقتين", "اسبوعين", "شهرين", "سنتين",
    // Review2 finding 2: six and eight as spelled in Egyptian Arabic, and the ordinals third to tenth.
    "ست", "تمن", "تالت", "تالتة", "ثالث", "ثالثة", "رابع", "رابعة", "خامس", "خامسة", "سادس", "سادسة", "سابع", "سابعة",
    "تامن", "تامنة", "ثامن", "ثامنة", "تاسع", "تاسعة", "عاشر", "عاشرة",
  ].map(foldArabic),
);

// Singular time words and dose units: a quantity of one, never posted without the owner seeing it.
const AR_BARE_UNITS = new Set(
  ["ساعة", "يوم", "دقيقة", "اسبوع", "أسبوع", "شهر", "سنة", "مللي", "ملي", "ميللي", "مجم", "ملغ", "ملجم", "مليجرام", "ملليجرام", "جرام", "ميكروجرام", "وحدة", "وحدات", "المية", "بالمية"].map(foldArabic),
);

const AR_PREFIXES = ["و", "ب", "ل", "ف", "ك"];

/** The number-word forms of a token: itself, without one prefix letter, without ال, and both. */
function forms(token: string): string[] {
  const out = new Set([token]);
  // Round 5 finding 6: لوحده, لوحدها, لوحدي mean "alone". Stripping the ل would read them as the dose unit وحده.
  if (token.startsWith("لوحد")) return [token];
  for (const p of AR_PREFIXES) if (token.startsWith(p) && token.length > 2) out.add(token.slice(1));
  for (const f of [...out]) if (f.startsWith("ال") && f.length > 3) out.add(f.slice(2));
  return [...out];
}

// Round 5 finding 6: ضعف alone is "weakness" (ضعف في العضلات). It is a multiplier only as الضعف or بالضعف, or when a dose, a unit, or a digit follows or precedes it.
const AR_DOSE_NEXT = new Set(["جرعه", "الجرعه", "الدوا", "دوا", "الدواء", "دواء", "الكميه", "كميه"].map(foldArabic));
function isWeaknessWord(tokens: string[], i: number): boolean {
  if (!["ضعف", "وضعف", "فضعف"].includes(tokens[i])) return false;
  const near = [tokens[i - 1], tokens[i + 1]].filter(Boolean) as string[];
  return !near.some((n) => /^\d/.test(n) || AR_DOSE_NEXT.has(n) || forms(n).some((f) => AR_DOSE_UNITS.has(f) || AR_BARE_UNITS.has(f)));
}

/** Arabic number words and bare quantity units in a reply (each one is a reason to skip to the owner). */
export function arabicQuantityWords(text: string): string[] {
  const tokens = foldArabic(toLatinDigits(text)).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const out: string[] = [];
  tokens.forEach((tok, i) => {
    if (!/[ء-ي]/.test(tok)) return;
    const word = forms(tok).find((f) => AR_NUMBER_WORDS.has(f));
    if (word && isWeaknessWord(tokens, i)) return;
    if (word) return void out.push(`Arabic number word ${tok}`);
    // An exact singular time word or dose unit. A digit right before it is checked as a number and unit pair instead.
    if (AR_BARE_UNITS.has(tok) && !/^\d/.test(tokens[i - 1] ?? "")) out.push(`Arabic unit word ${tok}`);
  });
  return [...new Set(out)];
}

// ---------------------------------------------------------------- English spelled numbers

const NUM_WORD = "(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half)";
const NUM_UNIT = "(?:mg|mcg|micrograms?|milligrams?|grams?|ml|millilitres?|milliliters?|litres?|liters?|units?|percent|mmol|mmhg|hours?|minutes?|days?|weeks?|months?|years?)";

/** A spelled-out number with a unit ("five milligrams") that the vetted facts do not contain. */
export function spelledNumbersNotInFacts(text: string, reel: ReelFacts): string[] {
  const facts = factLines(reel).join(" ").toLowerCase();
  const hits = text.toLowerCase().match(new RegExp(`\\b${NUM_WORD}(?:\\s+${NUM_WORD})?\\s+${NUM_UNIT}\\b`, "g")) ?? [];
  return hits.filter((h) => !facts.includes(h));
}

// ---------------------------------------------------------------- dose units and multipliers (review 2 Dec 2026, finding A)

// Short-term rule: a reply that names ANY dose unit goes to the owner list, with or without a digit. The word-order
// drug check and the "1 mg/mL" strength reading let wrong doses through ("It is 1 mg into the outer thigh").
const EN_DOSE_UNIT = /(?<![A-Za-z])(mg|mcg|mcgs|µg|μg|ug|ml|g|gm|kg|iu|units?|(?:milli|micro|kilo)?grams?|millilit(?:re|er)s?|kilograms?)(?![A-Za-z\d])/gi;
const AR_DOSE_UNITS = new Set(
  ["مللي", "ملي", "ميللي", "ملل", "مجم", "ملغ", "ملجم", "ملغم", "مليجرام", "ملليجرام", "جرام", "جم", "غرام", "ميكروجرام", "ميكرو", "وحدة", "وحدات"].map(foldArabic),
);
// English fractions and multipliers are never in a reply unless the facts use the same word.
const EN_MULTIPLIER = /\b(half|halves|third|thirds|quarter|quarters|twice|double|doubled|doubling|triple|tripled|treble)\b/gi;
// Review3 finding 4: Arabic multiplier verbs and dose levels ("بتتضاعف", "high dose", "جرعة عالية") are held unless the facts say them.
const AR_MULTIPLIER_STEMS = ["تضاعف", "بتتضاعف", "يتضاعف", "ضاعف", "بيتضاعف", "اتضاعف", "مضاعفه", "مضاعفة", "بيضاعف", "نضاعف", "تضاعفت"].map(foldArabic);
const EN_DOSE_LEVEL = /\b(?:high|low|higher|lower|large|small|big|double|full|reduced|increased)[\s-]+(?:dose|doses|dosing)\b/gi;
const AR_DOSE_LEVEL = /جرع[هة]\s+(?:ال)?(?:عاليه|عالية|قليله|قليلة|كبيره|كبيرة|صغيره|صغيرة|كاملة|كامله|واطيه|واطية|اقل|أقل|اكبر|أكبر)/;
const AR_FRACTION_STEMS = ["نص", "نصف", "ربع", "تلت", "ثلث"].map(foldArabic);
const AR_TIME_STEMS = ["ساعه", "ساعة", "يوم", "دقيقه", "اسبوع", "شهر", "سنه"].map(foldArabic);

/** Dose units (any language), a spelled fraction or multiplier the facts lack, and fused or dual Arabic quantity forms. */
export function doseWordProblems(text: string, reel: ReelFacts): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(EN_DOSE_UNIT)) out.push(`dose unit ${m[1]}`);
  const facts = factLines(reel).join(" ").toLowerCase();
  for (const m of text.matchAll(EN_MULTIPLIER)) if (!facts.includes(m[1].toLowerCase())) out.push(`fraction or multiplier ${m[1]}`);
  for (const m of text.matchAll(EN_DOSE_LEVEL)) if (!facts.replace(/[\s-]+/g, " ").includes(m[0].toLowerCase().replace(/[\s-]+/g, " "))) out.push(`dose level ${m[0]}`);
  const foldedAll = foldArabic(text);
  const factsFolded = foldArabic(facts);
  const lv = foldedAll.match(new RegExp(foldArabic(AR_DOSE_LEVEL.source)));
  if (lv && !factsFolded.includes(lv[0])) out.push(`dose level ${lv[0]}`);
  const tokens = foldArabic(toLatinDigits(text)).split(/[^\p{L}\p{N}]+/u).filter((t) => /[ء-ي]/.test(t));
  for (const tok of tokens) {
    const hit = forms(tok).find((f) => {
      if (AR_DOSE_UNITS.has(f)) return true;
      // dual: ملليين (two mL), جرامين (two grams)
      if (f.length > 3 && f.endsWith("ين") && (AR_DOSE_UNITS.has(f.slice(0, -2)) || AR_DOSE_UNITS.has(f.slice(0, -3)))) return true;
      // fused: ربعساعة (a quarter hour), نصساعة
      if (AR_MULTIPLIER_STEMS.includes(f) && !foldArabic(facts).includes(f)) return true;
      return AR_FRACTION_STEMS.some((st) => f.startsWith(st) && AR_TIME_STEMS.includes(f.slice(st.length)));
    });
    if (hit) out.push(`Arabic dose or fused quantity word ${tok}`);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------- counts, ordinals, drug-side digits, vague quantifiers (review2 findings 2 and 5)

// Real drug and route words (the word before a number names a dose only when it is one of these or a reel medical term).
const DRUG_WORDS = [
  "adrenaline", "epinephrine", "aspirin", "ticagrelor", "clopidogrel", "dexamethasone", "prednisolone", "prednisone", "hydrocortisone",
  "cortisone", "salbutamol", "albuterol", "ipratropium", "insulin", "glucagon", "glucose", "dextrose", "heparin", "paracetamol",
  "acetaminophen", "ibuprofen", "morphine", "atropine", "amiodarone", "calcium", "gluconate", "furosemide", "oxygen", "ivig",
  "immunoglobulin", "metformin", "warfarin", "penicillin", "antibiotic", "antibiotics", "steroid", "steroids", "nebuliser", "nebulizer", "inhaler",
];
const ROUTE_WORDS = ["im", "iv", "io", "sc", "oral", "orally", "nebulised", "nebulized", "inhaled", "sublingual", "rectal", "intramuscular", "intravenous", "subcutaneous", "intranasal"];

/** The drug names and reel medical terms (lowercase) a number may be tied to. */
function realTerms(reel: ReelFacts): Set<string> {
  return new Set([...DRUG_WORDS, ...reel.medicalTerms.map((w) => w.toLowerCase())]);
}

const EN_CARDINAL = "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|couple|dozen";
const EN_ORDINAL = "second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth";
const EN_COUNT_NOUN = "puffs|tablets|pills|shots|injections|injectors|auto ?injectors|doses|pens|capsules|drops|sprays|vials|ampoules|courses|rounds|times|boluses|sachets|patches|breaths|compressions|cycles|attempts";
const EN_NUMBER_WORD_RE = new RegExp(`^(?:${EN_CARDINAL}|${EN_ORDINAL})$`);
const EN_COUNTED_RE = new RegExp(`\\b(?:\\d+|one|${EN_CARDINAL})\\s+(?:${EN_COUNT_NOUN})\\b`, "g");
const AR_COUNT_NOUN_PLURAL = new Set(["حقن", "حبوب", "حبايات", "بخات", "ابر", "جرعات", "قطرات", "اقراص", "امبولات", "مرات", "كبسولات", "بخاخات", "لفات", "جلسات", "كورسات"].map(foldArabic));
// Dual count nouns (two injections, two puffs, two tablets, two drops): the dual form is a number in one word.
const AR_DUAL_COUNT_NOUN = new Set(
  ["حقنتين", "حقنتان", "بختين", "بخين", "بختان", "بخيتين", "بخيتن", "بخيتان", "بخيتين", "قرصين", "قرصان", "حبايتين", "حبتين", "حبتان", "نقطتين", "امبولين", "امبولتين", "كبسولتين", "جرعتين", "جرعتان", "بخاختين", "بخاخين", "لفتين", "كورسين", "جلستين"].map(foldArabic),
);
const AR_ORDINALS_FOLDED = new Set(["تالت", "تالته", "ثالث", "ثالثه", "رابع", "رابعه", "خامس", "خامسه", "سادس", "سادسه", "سابع", "سابعه", "تامن", "تامنه", "ثامن", "ثامنه", "تاسع", "تاسعه", "عاشر", "عاشره"]);

/**
 * English cardinals two to thousand and ordinals second to tenth, a plural count noun after any number, an Arabic dual count
 * noun, an Arabic ordinal, and an Arabic plural count noun after a number. Each is held unless the exact phrase is in the facts
 * (review2 finding 2: "four puffs", "two auto injectors", "the fifth minute", "بخيتن", "حقنتين", "تالت حقنة" all posted).
 * "one" and "first" stay allowed.
 */
export function countWordProblems(text: string, reel: ReelFacts): string[] {
  const out: string[] = [];
  const facts = factLines(reel).join(" ").toLowerCase().replace(/[-_]/g, " ");
  const lower = text.toLowerCase().replace(/[-_]/g, " ");
  const words = lower.split(/[^a-z0-9']+/).filter(Boolean);
  words.forEach((w, i) => {
    if (!EN_NUMBER_WORD_RE.test(w)) return;
    const phrase = words[i + 1] ? `${w} ${words[i + 1]}` : w;
    if (!facts.includes(phrase)) out.push(`number or ordinal word "${phrase}"`);
  });
  for (const m of lower.matchAll(EN_COUNTED_RE)) if (!facts.includes(m[0])) out.push(`counted noun "${m[0]}"`);
  const tokens = foldArabic(toLatinDigits(text)).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  tokens.forEach((tok, i) => {
    const fs = forms(tok);
    if (fs.some((f) => AR_DUAL_COUNT_NOUN.has(f))) out.push(`Arabic dual count noun ${tok}`);
    if (fs.some((f) => AR_ORDINALS_FOLDED.has(f))) out.push(`Arabic ordinal ${tok}`);
    const prev = tokens[i - 1];
    if (prev && fs.some((f) => AR_COUNT_NOUN_PLURAL.has(f)) && (/^\d/.test(prev) || forms(prev).some((f) => AR_NUMBER_WORDS.has(f)))) out.push(`Arabic counted noun ${prev} ${tok}`);
  });
  return [...new Set(out)];
}

const VAGUE_EN = /(?<!\bthe\s)\bmost\b|\b(?:usually|often|rarely|generally|typically|commonly|frequently|seldom|several)\b/gi;
const VAGUE_AR = ["اغلب", "اغلبيه", "معظم", "غالبا", "الغالب", "غالبيه", "نادرا", "عاده"].map(foldArabic);

/** A vague quantifier (most, usually, often, rarely, أغلب, معظم, غالبا) the vetted facts do not use. */
export function vagueQuantifiers(text: string, reel: ReelFacts): string[] {
  const out: string[] = [];
  const facts = factLines(reel).join(" ").toLowerCase();
  const factsFolded = foldArabic(facts);
  for (const m of text.matchAll(VAGUE_EN)) if (!new RegExp(`\\b${m[0].toLowerCase()}\\b`).test(facts)) out.push(`vague quantifier ${m[0]}`);
  const tokens = foldArabic(text).split(/[^\p{L}\p{N}]+/u).filter((t) => /[ء-ي]/.test(t));
  for (const tok of tokens) {
    const hit = forms(tok).find((f) => VAGUE_AR.includes(f));
    if (hit && !factsFolded.includes(hit)) out.push(`vague quantifier ${tok}`);
  }
  return [...new Set(out)];
}

/**
 * A digit with no unit next to a drug or route word ("300 of adrenaline", "IV 2"). It is held unless the facts state the SAME
 * bare number next to that word with no unit either. A number that carries a unit in the facts ("300 micrograms") is a dose,
 * and a reply that drops the unit is exactly the wrong-dose shape the guard exists for.
 */
export function unitlessDrugNumbers(text: string, reel: ReelFacts, factsText: string): string[] {
  const out: string[] = [];
  const terms = new Set([...realTerms(reel), ...ROUTE_WORDS]);
  const skipTerms = new Set(["mg", "ml", "dose", "age", "mmol", "l", "ms"]);
  const latin = toLatinDigits(text);
  for (const q of quantities(latin)) {
    if (q.unit) continue;
    const before = latin.slice(0, q.index).split(/[^A-Za-z0-9]+/).filter(Boolean).slice(-2).reverse();
    const after = latin.slice(q.index + q.num.length).split(/[^A-Za-z0-9]+/).filter((w) => w && w.toLowerCase() !== "of").slice(0, 3);
    const term = [...before, ...after].map((w) => w.toLowerCase()).find((w) => terms.has(w) && !skipTerms.has(w) && !/^\d/.test(w));
    if (!term) continue;
    const facts = factsText.toLowerCase();
    let at = facts.indexOf(term);
    let ok = false;
    while (at !== -1 && !ok) {
      const near = [...quantities(facts.slice(at + term.length, at + term.length + 50)), ...quantities(facts.slice(Math.max(0, at - 14), at))];
      if (near.some((x) => x.num === q.num && !x.unit)) ok = true;
      at = facts.indexOf(term, at + term.length);
    }
    if (!ok) out.push(`${q.num} next to ${term} with no unit`);
  }
  return out;
}

/**
 * Quantities in a reply that the vetted facts do not state: a number with the wrong or an unknown unit, a bare
 * number that is not in the facts, any Arabic number word, a bare Arabic quantity unit, a spelled-out English
 * number with a unit, an English count or ordinal word, a counted noun, a dual Arabic count noun, a unitless digit
 * next to a drug, or a vague quantifier. Empty list = every quantity is vetted.
 */
export function unknownNumbers(text: string, reel: ReelFacts): string[] {
  const { pairs, bare, text: factsText } = factQuantities(reel);
  const numbers = quantities(text).flatMap((q) => {
    if (!q.unit) return bare.has(q.num) ? [] : [q.shown];
    if (!pairs.has(`${q.num}|${q.unit}`)) return [q.shown];
    const wrong = wrongForTerm(text, q, factsText, realTerms(reel));
    return wrong ? [wrong] : [];
  });
  return [
    ...new Set([
      ...doseWordProblems(text, reel),
      ...numbers,
      ...arabicQuantityWords(text),
      ...spelledNumbersNotInFacts(text, reel),
      ...countWordProblems(text, reel),
      ...unitlessDrugNumbers(text, reel, factsText),
      ...vagueQuantifiers(text, reel),
    ]),
  ];
}
