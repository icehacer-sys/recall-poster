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
function wrongForTerm(text: string, q: Quantity, factsText: string): string | null {
  const before = toLatinDigits(text.slice(0, q.index)).match(/([A-Za-z][A-Za-z0-9-]{3,})\s*$/);
  if (!before) return null;
  const term = before[1].toLowerCase();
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
  for (const p of AR_PREFIXES) if (token.startsWith(p) && token.length > 2) out.add(token.slice(1));
  for (const f of [...out]) if (f.startsWith("ال") && f.length > 3) out.add(f.slice(2));
  return [...out];
}

/** Arabic number words and bare quantity units in a reply (each one is a reason to skip to the owner). */
export function arabicQuantityWords(text: string): string[] {
  const tokens = foldArabic(toLatinDigits(text)).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const out: string[] = [];
  tokens.forEach((tok, i) => {
    if (!/[ء-ي]/.test(tok)) return;
    const word = forms(tok).find((f) => AR_NUMBER_WORDS.has(f));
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
const AR_FRACTION_STEMS = ["نص", "نصف", "ربع", "تلت", "ثلث"].map(foldArabic);
const AR_TIME_STEMS = ["ساعه", "ساعة", "يوم", "دقيقه", "اسبوع", "شهر", "سنه"].map(foldArabic);

/** Dose units (any language), a spelled fraction or multiplier the facts lack, and fused or dual Arabic quantity forms. */
export function doseWordProblems(text: string, reel: ReelFacts): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(EN_DOSE_UNIT)) out.push(`dose unit ${m[1]}`);
  const facts = factLines(reel).join(" ").toLowerCase();
  for (const m of text.matchAll(EN_MULTIPLIER)) if (!facts.includes(m[1].toLowerCase())) out.push(`fraction or multiplier ${m[1]}`);
  const tokens = foldArabic(toLatinDigits(text)).split(/[^\p{L}\p{N}]+/u).filter((t) => /[ء-ي]/.test(t));
  for (const tok of tokens) {
    const hit = forms(tok).find((f) => {
      if (AR_DOSE_UNITS.has(f)) return true;
      // dual: ملليين (two mL), جرامين (two grams)
      if (f.length > 3 && f.endsWith("ين") && (AR_DOSE_UNITS.has(f.slice(0, -2)) || AR_DOSE_UNITS.has(f.slice(0, -3)))) return true;
      // fused: ربعساعة (a quarter hour), نصساعة
      return AR_FRACTION_STEMS.some((st) => f.startsWith(st) && AR_TIME_STEMS.includes(f.slice(st.length)));
    });
    if (hit) out.push(`Arabic dose or fused quantity word ${tok}`);
  }
  return [...new Set(out)];
}

/**
 * Quantities in a reply that the vetted facts do not state: a number with the wrong or an unknown unit, a bare
 * number that is not in the facts, any Arabic number word, a bare Arabic quantity unit, or a spelled-out English
 * number with a unit. Empty list = every quantity is vetted.
 */
export function unknownNumbers(text: string, reel: ReelFacts): string[] {
  const { pairs, bare, text: factsText } = factQuantities(reel);
  const numbers = quantities(text).flatMap((q) => {
    if (!q.unit) return bare.has(q.num) ? [] : [q.shown];
    if (!pairs.has(`${q.num}|${q.unit}`)) return [q.shown];
    const wrong = wrongForTerm(text, q, factsText);
    return wrong ? [wrong] : [];
  });
  return [...new Set([...doseWordProblems(text, reel), ...numbers, ...arabicQuantityWords(text), ...spelledNumbersNotInFacts(text, reel)])];
}
