// What a vote film needs on top of src/vote.ts when its signs are not stroke signs. A reel turns a set on with "signs" in data/reels.json.
// A film without "signs" never reaches this file, so the first vote film reads exactly as before.
//
// "spasm": a film about a locked jaw, a stiff body, a tablet, and a wound. Viewers give these signs as reasons for BOTH options, so a sign
// alone never counts here either: a real person must be there too. Everything works the same for the two options and nothing here says which
// one is right. Arabic patterns read the folded text (see foldArabic), except where a comment says raw.

export interface FilmSigns {
  /** Words that change nothing about a choice under this film (its patient, "he has", "caused by"). */
  filler: string;
  /** The names of the illnesses. Global: used to find them and to make them neutral. */
  illness: RegExp;
  /** A body sign, a dirty wound, or a nail or a piece of wood in the foot, in anybody. */
  sign: (t: string) => boolean;
  /** The same in the commenter. It is a real person with no more words needed. */
  own: (t: string) => boolean;
  /** The commenter took the tablet, is in pain, or had "the same". A real person, and an emergency only with "now" or a call for help. */
  mine: (t: string) => boolean;
  /** Somebody took the tablet. It counts next to a relative or a friend. */
  took: (t: string) => boolean;
  /** A body sign in a woman. The film's patient is a man, so she is somebody else. */
  she: (t: string) => boolean;
  /** The commenter, a patient they saw, or anybody else from outside the film, next to a body or a sign. It only holds a line back. */
  someone: (t: string) => boolean;
  /** The comment without "I think", "my answer", "give him this now", and the like. What still points at somebody is a real person. */
  withoutOpinion: (t: string) => string;
  /** The body sign is how somebody reacted to the film ("I froze watching this"). Never next to "since yesterday" or "can not open". */
  reaction: (t: string, relative: boolean) => boolean;
  /** A friend who only shares the commenter's choice. */
  agrees: RegExp;
  /** "like him", next to a relative. */
  like: RegExp;
  /** A cry for help. Next to a sign it is a real person, whoever that is. */
  cry: RegExp;
  /** More ways to say a relative had the illness. */
  has: RegExp;
  /** Somebody the commenter knows, in words rules.ts does not read as a relative. */
  known: RegExp;
  /** More ways to say it was long ago. */
  ago: RegExp;
  /** The film's own story is being told. */
  scene: RegExp;
  /** Raw text. What the film shows and rules.ts reads as an emergency (the fall, he can not swallow). Global. */
  shows: RegExp;
  /** Raw text. Takes out words that look like a real person and are not ("my friend and I chose", "that guy", "looks like"). */
  people: (raw: string) => string;
}

const alt = (...lists: string[]): string => lists.join("|");
const arabic = (...alts: string[]): RegExp => new RegExp(`(?<![ء-ي])[وفب]?(?:ال)?(?:${alts.join("|")})(?![ء-ي])`);
const latin = (...alts: string[]): RegExp => new RegExp(`(?<![a-z0-9])(?:${alts.join("|")})(?![a-z0-9])`, "i");
const any = (...res: Array<{ test: (t: string) => boolean }>) => (t: string): boolean => res.some((re) => re.test(t));

// ---------------------------------------------------------------- Arabic
const BODY = "(?:فك|فكين|حنك|بق|بوق|بؤ|فم|سنان|اسنان|رقب|ضهر|ظهر|جسم|جسد|عضل|عضلات|وش|رجل|رجول|دراع|ايد|كتف|كتاف|بطن|اطراف|لسان)";
const WHOSE = "(?:ه|ها|ي|ك|هم|و|ته|تها|تي|تك)?";
const MY_BODY = "(?:(?:فك|حنك|بوق|بؤ|سنان|اسنان|رقبت|ضهر|ظهر|جسم|عضلات|عضلت|وش|رجل|دراع|ايد|كتف|كتاف|بطن|لسان|كعب|قدم|صباع|صوابع|زور|حلق|ركبت)ي|ايديا|رجليا)";
const SHUT = "واقف|واقفه|مطبقه|تقيل|تقيله|لافه|بتلف|لفت|(?:مش|مبقتش)\\s+(?:بفتح|بعرف|بقدر)\\S*|قفل|قفلت|قافل|قافله|قفله|مقفول|مقفوله|مقفل|مقفله|اتقفل|اتقفلت|بيقفل|بتقفل|بيتقفل|بتتقفل|متقفل|متقفله|لازق|لازقه|لزق|معلق|علق|بيعلق|بتعلق|كابس|مطبق|طبق|(?:مش|مبقاش|مابقاش)\\s+(?:راضي|راضيه|عايز|عاوز|بيفتح|بتفتح|بيتفتح|يفتح|قادر|قادره|عارف|عارفه|بيتحرك|بتتحرك)";
const STIFF =
  "متخشب|متخشبه|اتخشب|اتخشبت|بيتخشب|بتتخشب|مخشب|مخشبه|خشبت|متيبس|متيبسه|اتيبس|اتيبست|بيتيبس|بتتيبس|يابس|يابسه|ناشف|ناشفه|نشف|نشفت|بينشف|بتنشف|مشدود|مشدوده|شادد|شاده|شد|شدت|بيشد|بتشد|متصلب|متصلبه|اتصلب|اتصلبت|بيتصلب|اتشنج|اتشنجت|بيتشنج|بتتشنج|متشنج|متشنجه|تشنج|تشنجات|بيتقلص|بتتقلص|اتقلص|اتقلصت|تقلص|تقلصات|كرامب|مقوس|اتقوس|بيتقوس|متقوس|ملوي|ملويه|اتلوي|اتلوت|بيتلوي|بتتلوي|معوج|معووج|معوجه|معووجه|اتعوج|اتعوجت|بينتفض|بيتنفض";
/** The same states by their root, so every verb form and spelling of them is read ("اتشدت", "بيتشد", "ملووحه"). */
const ROOT =
  "(?:[بهح]?[يتان]?[تن]?|ات|مت|م)(?:قفو?ل|قافل|قفو?ش|قافش|شدو?د?|يبس|يابس|نشف|ناشف|صلب|شنج|قلص|قوس|لووح|لو[يتح]|عوو?ج|نفض|كزو?ز?|كازز|لبش|لزق|لازق|طبق|تني|ورم|وارم)(?:ت|ه|ين|وا)?";
const GAP = "(?:\\S+\\s+){0,3}?";
/** The words between "my jaw" and its state. A new clause ends the search, so "my body shivered when his jaw locked" is about him. */
const MY_GAP = "(?:(?!(?:لما|ولما|عشان|علشان|لان|لانه|وهو|هو|مع|من\\s+منظر)\\s)\\S+\\s+){0,3}?";
const CANT = "(?:مش\\s+(?:قادر|قادره|عارف|عارفه|بيعرف|بتعرف|بيقدر|بتقدر|راضي|راضيه)|(?:مبقاش|مابقاش|مبقتش|مابقتش)\\s+(?:قادر|قادره|عارف|عارفه|يعرف|تعرف|يقدر|تقدر)|مبيعرفش|مبتعرفش|مبيقدرش|مبتقدرش|مقدرش)";
const SHARP = "(?:مسمار|مسامير|ازاز\\S*|قزاز\\S*|زجاج\\S*|خشب\\S*|شظي\\S*|حديد\\S*|دبوس|ابره|شوك\\S*|سلك|صفيح\\S*|سيخ)";
const ON = "(?:علي|ع|فوق|عال\\S*)";
const DIRTY = "(?:ملوث|اتلوث|متلوث|وسخ|ملتهب|ملتهبه|التهب|صديد|مفتوح|عميق|ورم|وارم|محمر|مصدي|سخن)";
const ILL_AR = "(?:تيتانوس|تيتانس|تتانوس|تتانس|تيتنوس|كزاز|ديستونيا|دستونيا|ديستونيه|دايستونيا|ديستونيك|خلل\\s+(?:ال)?توتر)";
const PILL = "(?:ال|لل|بال)?(?:برشام\\S*|حباي\\S*|حبوب|قرص|اقراص|دوا|دواء|ادويه|بريمبر\\S*|برمبر\\S*|ميتوكلو\\S*|موتيليوم|زوفران|كورتيجين)";
/** "خدت بالي" is "I noticed" and "خدت قرار" is "I decided". */
const NOT_TAKEN = "(?!\\s+(?:بال|قرار|وقت|راي|فكره)\\S*(?:\\s|$))";

const SIGN_AR = arabic(
  `${BODY}${WHOSE}\\s+${GAP}(?:${alt(SHUT, STIFF, ROOT)})`,
  `(?:${alt(SHUT, STIFF, ROOT)}|تيبس|تخشب|تصلب)\\s+(?:في\\s+|ف\\s+)?(?:\\S+\\s+)?(?:في\\s+|ف\\s+)?[بلف]?(?:ال)?${BODY}${WHOSE}`,
  "شد\\s+(?:عضل|عضلي)|متخشب|متخشبه|متشنج|متشنجه|تشنج|تشنجات|بيتشنج|بتتشنج|اتشنج|اتشنجت|بيتخشب|بتتخشب|اتخشب|اتخشبت",
  `${CANT}\\s+(?:ي|ت|ا)(?:فتح|اكل|كل|بلع|مضغ|حرك|لف)\\S*`,
  "(?:مش\\s+(?:بيفتح|بتفتح|بيتفتح))\\s+\\S+",
  "لسان(?:ه|ها|ي)?\\s+(?:\\S+\\s+){0,2}?(?:بيطلع|طلع|طالع|خارج|بيخرج)",
  "(?:عين|عنين|عينين)(?:ه|ها|ي|يه|يها)?\\s+(?:\\S+\\s+){0,2}?(?:لفوق|اترفعت|بتترفع|اتقلبت|بتتقلب|مقلوبه|مبرق|مبرقه)",
  `(?:داس|داست|دايس|دايسه|دوست|دست|دوسنا|بيدوس)\\s+${ON}\\s*(?:\\S+\\s+){0,2}?(?:ال)?${SHARP}`,
  `(?:دخل|دخلت|داخل|داخله|غز|غزت|شك|شكت|اتغز|اتشك|انغرز|انغرس)\\S*\\s+${GAP}(?:ال)?${SHARP}`,
  `${SHARP}\\s+${GAP}(?:دخل|دخلت|غز|غزت|شك|شكت)\\S*`,
  `جرح(?:ه|ها|ي)?\\s+${GAP}${DIRTY}`,
  `${SHARP}\\s+(?:\\S+\\s+)?مصدي`,
  "اتعور|اتعورت|اتجرح|اتجرحت|انجرح",
);
const OWN_AR = arabic(
  `${MY_BODY}\\s+${MY_GAP}(?:${alt(SHUT, STIFF, ROOT)}|فيها|فيه|دخل|دخلت|متعور|متعوره|مجروح|مجروحه|وارم|وارمه|ورمت|ملتهبه?)(?:\\s+(?:ال)?(?:جرح|${SHARP}))?`,
  `(?:${alt(SHUT, STIFF, ROOT)}|تيبس|تخشب|تصلب|جرح|${SHARP})\\s+(?:\\S+\\s+)?(?:في\\s+|ف\\s+)?[بلف]?${MY_BODY}`,
  // "بقي" is "my mouth" and also "became": only a state of the mouth after it counts, and never next to a word for the face or the jaw.
  "(?<!(?:وش|بق|بوق|وجه|فم|شفايف|فك|حنك)\\S*\\s+(?:\\S+\\s+)?)بقي\\s+(?:قفل|اتقفل|بيقفل|مقفول|قافل|مش\\s+(?:بيفتح|بيتفتح|راضي\\s+يفتح))(?!\\s+(?:ال)?(?:فك|حنك|بق|بوق|فم))",
  "(?:مش\\s+(?:قادر|قادره|عارف|عارفه|بعرف|بقدر)|مبقتش\\s+(?:قادر|قادره|عارف|عارفه|اعرف|اقدر)|مبعرفش|مبقدرش|مقدرش)\\s+(?:افتح|اقفل|احرك|الف|امضغ)\\s+(?:\\S+\\s+)?(?:بقي|بقى|فمي|MYBODY)".replace("MYBODY", MY_BODY),
  // A verb in the first person: "I can not move it" needs no body word.
  "(?:مش\\s+(?:قادر|قادره|عارف|عارفه)|مبقتش\\s+(?:قادر|قادره|عارف|عارفه|اعرف|اقدر)|مبعرفش|مبقدرش|مقدرش)\\s+(?:احرك|اتحرك|الف|امضغ|ابلع|اكل)\\S*",
  `(?:في|ف)\\s+${MY_BODY}\\s+(?:\\S+\\s+){0,2}?(?:ال)?(?:جرح|${SHARP})`,
  "لساني\\s+(?:\\S+\\s+){0,2}?(?:بيطلع|طلع|طالع|خارج|بيخرج)",
  "عيني\\s+(?:\\S+\\s+){0,2}?(?:لفوق|اترفعت|بتترفع|اتقلبت|بتتقلب)",
  `(?:دست|دوست|دوسنا)\\s+${ON}\\s*(?:\\S+\\s+){0,2}?(?:ال)?${SHARP}`,
  "(?:انا\\s+(?:\\S+\\s+)?|(?<=^(?:[ab][\\s.,:]+)?))(?:اتشنجت|اتخشبت|متخشب|متخشبه|متشنج|متشنجه)",
  `(?:اتخبطت|اتشكيت|اتغزيت|اتخرمت|وقعت)\\s+(?:في\\s+|علي\\s+|من\\s+|ب)(?:\\S+\\s+)?(?:ال)?${SHARP}`,
  // "رجله اتعورت" is his leg and not "I got hurt".
  `(?<!${BODY}(?:ه|ها)\\s+(?:\\S+\\s+)?)(?:اتعورت|اتجرحت|انجرحت)`,
  "عورت\\s+\\S+ي|جرحي",
  `${SHARP}\\s+(?:\\S+\\s+){0,2}?(?:دخل|دخلت|غز|غزت|شك|شكت)\\S*\\s+(?:في\\s+|ف\\s+)?${MY_BODY}`,
  `(?:دخل|دخلت|غز|غزت|شك|شكت)(?:ي|ني|تني|لي|تلي)\\s+${GAP}(?:ال)?${SHARP}`,
);
/** "I have" next to an illness, a spasm, or a wound. "I had it in the exam" is a question and not an illness. */
const HAVE_AR = arabic(`(?:عندي|جالي|جاتلي|جاني|حصلي|حصلتلي|بيجيلي|بتجيلي)\\s+(?:\\S+\\s+){0,2}?(?:ال)?(?:${ILL_AR}|تشنج|تشنجات|شد|تقلص|تقلصات|كرامب|تخشب|تيبس|تصلب|قفله|جرح|${SHARP})`);
const MINE_AR = arabic(
  `${MY_BODY}\\s+${MY_GAP}(?:واجعني|واجعاني|وجعاني|وجعني|وجعتني|بيوجعني|بتوجعني)`,
  `(?<!لو\\s+(?:\\S+\\s+){0,2})(?:خدت|اخدت|خديت|باخد|بلعت|جربت|كتبلي|كتبولي|كتبتلي|اداني|ادوني|ادتني|وصفلي|وصفولي)${NOT_TAKEN}\\s+${GAP}${PILL}`,
  `${PILL.replace("(?:ال|لل|بال)?", "")}\\s+(?:\\S+\\s+){0,3}?(?:خدتها|اخدتها|خدته|اخدته|باخدها|باخده|جربتها|جربته|(?:عملت|عمل|بتعمل|بيعمل)\\s+(?:فيا|معايا)|(?:عملت|عمل|بتعمل|بيعمل)لي|تعبتني|تعبني)`,
  `(?:ينفع|اقدر|ممكن)\\s+(?:انا\\s+)?(?:اخد|ناخد|ادي\\S*|نديله\\S*)\\s+${GAP}${PILL}`,
  "انا\\s+كنت\\s+(?:كده|زيه)",
  "(?:بي|بت)?حصل(?:لي|ي|تلي|ت\\s+(?:لي|ليا|معايا)|\\s+(?:لي|ليا|معايا))|جرالي",
  "(?:عندي|جالي|جاتلي)\\s+نفس\\s+(?:ال)?(?:حاله|حكايه|اعراض|مشكله|موضوع|حوار|الم|وجع|شد|تشنج|قفله|اللي)",
  "(?:جالي|جاتلي|عندي)\\s+(?:ال)?(?:حاله|حكايه|موضوع|حوار)\\s+(?:ده|دي|دا)",
);
const TOOK_AR = arabic(
  `(?:خد|خدت|اخد|اخدت|بياخد|بتاخد|واخد|واخده|ياخد|تاخد|بلع|بلعت|اديت\\S*|ادينا\\S*|ادوله|ادولها|كتبوله|كتبولها|كتبله|كتبلها)${NOT_TAKEN}\\s+${GAP}${PILL}`,
  `${PILL.replace("(?:ال|لل|بال)?", "")}\\s+(?:\\S+\\s+){0,4}?(?:خدها|اخدها|خده|اخده|خدتها|اخدتها|عملت\\s+(?:فيه|فيها|كده)|عملتله|عملتلها)`,
  "حصل\\s+(?:مع|ل)\\S*|عند(?:ه|ها)\\s+(?:كده|نفس)",
);

// ---------------------------------------------------------------- English
const PART = "(?:jaws?|mouth|teeth|neck|back|spine|body|muscles?|limbs?|arms?|legs?|face|shoulders?|hands?|foot|feet|tongue)";
const STATE = "(?:lock\\w*|clench\\w*|clamp\\w*|clos(?:ed|es|ing)|shut|stuck|stiff\\w*|rigid\\w*|tight\\w*|tens(?:e|ed|es|ing)|spasm\\w*|cramp\\w*|contract\\w*|arch(?:ed|es|ing)|twist\\w*|twitch\\w*|jerk\\w*|seiz\\w*|bent|pulled|unclench\\w*|(?:won'?t|not|isn'?t|doesn'?t|can'?t|cannot|wouldn'?t)\\s+(?:open|move|turn)\\w*|hard\\s+to\\s+open)";
const NEXT = "(?:\\W+\\w+){0,4}?\\W+";
const SHARP_EN = "(?:nails?|glass|wood\\w*|splinters?|needles?|thorns?|screws?|metal|wire|stick)";
const LIMB = "(?:foot|feet|hand|leg|finger|toe|heel|arm|sole|thumb|knee)";
const ILL_EN = "(?:tetanus|tetnus|tetanos|titanus|titanos|tetanous|kozaz|dystonia|distonia|dystonya|destonia|dystonic|distonic|extrapyramidal|eps)";
const PILL_EN = "(?:tablets?|pills?|medicines?|medications?|meds|drugs?|antiemetics?|metoclopramide|primperan|motilium|domperidone|zofran|ondansetron)";
const SIGN_EN = latin(
  `${PART}${NEXT}${STATE}`,
  `(?:stiff|locked|rigid|tight|twisted|clenched|cramping)\\s+${PART}`,
  `(?:spasms?|cramps?|stiffness|rigidity)\\s+(?:\\w+\\s+){0,2}?(?:in|of)\\s+(?:\\w+\\s+){0,2}?${PART}`,
  "lock\\s?jaw|trismus|muscle\\s+spasms?",
  "(?:is|are|was|were|went|gets?|got|became|gone)\\s+(?:all\\s+|so\\s+|very\\s+|completely\\s+)?(?:stiff|rigid|spasming|cramping|seizing)",
  `(?:can'?t|cannot|couldn'?t|unable\\s+to|not\\s+able\\s+to)\\s+(?:open|move|close|unclench)\\s+(?:\\w+\\s+){0,2}?${PART}|(?:can'?t|cannot|couldn'?t|unable\\s+to)\\s+(?:chew|swallow|eat)`,
  "eyes?\\s+(?:\\w+\\s+){0,2}?(?:roll\\w*|stuck)\\s+(?:up|back)\\w*",
  "tongue\\s+(?:\\w+\\s+){0,3}?(?:stick\\w*|hang\\w*|com(?:es|ing)|stuck)\\s+out",
  `(?:step(?:s|ped|ping)?|trod|stood|walked)\\s+on\\s+(?:\\w+\\s+){0,4}?${SHARP_EN}`,
  `${SHARP_EN}\\s+(?:\\w+\\s+){0,3}?(?:in|into|through|inside)\\s+(?:\\w+\\s+){0,2}?${LIMB}`,
  `cut\\s+(?:his|her|their)\\s+(?:\\w+\\s+)?${LIMB}`,
  "(?:dirty|infected|deep|open|rusty|septic|swollen|contaminated)\\s+(?:\\w+\\s+)?(?:wound|cut|nail|injury)|(?:wound|cut|injury)\\s+(?:\\w+\\s+){0,3}?(?:infected|dirty|swollen|red|pus|deep)",
);
const OWN_EN = latin(
  `my\\s+(?:\\w+\\s+){0,2}?${PART}${NEXT}${STATE}`,
  `(?:${STATE}|spasms?|cramps?|stiffness)\\s+(?:\\w+\\s+){0,2}?my\\s+(?:\\w+\\s+)?${PART}|(?:can'?t|cannot|couldn'?t|unable\\s+to|not\\s+able\\s+to)\\s+(?:open|close|move|turn)\\s+my\\s+(?:\\w+\\s+)?${PART}`,
  "i(?:'m|\\s+am|\\s+was|\\s+got|\\s+went)\\s+(?:all\\s+|so\\s+|very\\s+|completely\\s+)?(?:stiff|rigid|spasming|cramping)",
  `i\\s+(?:can|could)\\s+(?:barely|hardly)\\s+(?:open|close|move|turn)\\s+my\\s+(?:\\w+\\s+)?${PART}`,
  "i\\s+(?:can'?t|cannot|couldn'?t)\\s+(?:swallow|chew|move(?!\\s+on))",
  `my\\s+(?:\\w+\\s+)?${LIMB}\\s+(?:\\w+\\s+){0,3}?(?:wound|cut|${SHARP_EN})`,
  "my\\s+tongue\\s+(?:\\w+\\s+){0,3}?(?:stick\\w*|hang\\w*|com(?:es|ing)|stuck)\\s+out",
  "my\\s+eyes?\\s+(?:\\w+\\s+){0,2}?(?:roll\\w*|stuck)\\s+(?:up|back)\\w*",
  `i\\s+(?:(?!(?:think|guess|bet|say|he|she|they|hazem|the|groom)\\s)\\w+\\s+){0,2}?(?:stepped|step|trod|stood)\\s+on\\s+(?:\\w+\\s+){0,4}?${SHARP_EN}`,
  `(?:${SHARP_EN}|wound|cut)\\s+(?:\\w+\\s+){0,3}?(?:in|into|through|inside|on)\\s+my\\s+(?:\\w+\\s+)?${LIMB}`,
  `my\\s+(?:\\w+\\s+){0,2}?(?:wound|injury)|i\\s+(?:\\w+\\s+)?(?:cut|hurt|injured|pricked)\\s+my\\s+(?:\\w+\\s+)?${LIMB}`,
);
const HAVE_EN = latin(`i(?:\\s+am|'m|'ve)?\\s+(?:\\w+\\s+)?(?:have|having|had|got|get)\\s+(?:\\w+\\s+){0,3}?(?:${ILL_EN}|lock\\s?jaw|trismus|spasms?|cramps?|wound|cut|splinter|(?:stiff|locked|rigid|twisted)\\s+${PART})`);
const MINE_EN = latin(
  `(?<!if\\s)i(?:'ve|'m)?\\s+(?:(?:just|also|once|actually|have|had|am|was)\\s+){0,2}(?:took|take|taken|taking|tried|given|prescribed)\\s+(?:\\w+\\s+){0,4}?${PILL_EN}`,
  `i\\s+had\\s+(?:a|the|this|that)\\s+${PILL_EN}|my\\s+${PILL_EN}`,
  `my\\s+(?:jaw|neck|back|teeth|muscles?|foot|leg|hand)\\s+(?:\\w+\\s+){0,2}?(?:hurts?|hurting|pain\\w*|aches?|aching|sore)`,
  "happen(?:ed|s|ing)?\\s+(?:\\w+\\s+)?(?:to|with)\\s+me",
  "(?<!(?:he|she|it|that|who|groom|hazem|hazim|has)\\s)(?:had|got)\\s+(?:a|an|the|this|that)\\s+(?:\\w+\\s+)?(?:reaction|exact\\s+(?:same\\s+)?thing|same\\s+(?:thing|symptoms?))",
  "i\\s+(?:had|have|got)\\s+(?:exactly\\s+)?the\\s+same\\s+(?!(?:opinion|question|idea|answer|thoughts?|feeling|guess|choice|vote|theory|reason)\\b)\\w+",
);
const TOOK_EN = latin("happen(?:ed|s|ing)?\\s+(?:\\w+\\s+)?(?:to|with)\\s+(?:my|our)", `(?:took|takes|take|taking|taken|gave|given)\\s+(?:\\w+\\s+){0,4}?${PILL_EN}`);

// ---------------------------------------------------------------- Franco-Arabic
const PART_FR = "(?:fak(?:o|oh|ha|aha|y|i|ak)?|el\\s?fak|7anak\\w*|bo2\\w*|s[ei]?nan\\w*|ra2ab\\w*|ra2ba\\w*|ra2bet\\w*|dahr\\w*|gesm\\w*|3adal\\w*|regl\\w*|we?shs?h?\\w*|eed\\w*|edo|edha)";
const MY_PART_FR = "(?:fak[yi]+|7anak[yi]|bo2[yi]|s[ei]?nan[yi]|ka3b[yi]|3en[yi]|ra2abt[yi]|ra2bet[yi]|ra2bt[yi]|dahr[yi]|gesm[yi]|3adalat[yi]|regl[yi]|eed[yi]|eid[yi])";
const STATE_FR = "(?:(?:2|q|k|2a|qa|ka|a|et2a|et2)fal\\w{0,2}|(?:2|q)a?fel|(?:2|q)afla|ma2fo*u?l\\w*|b[eyi]{0,2}t?e?2fel|b[eyi]{0,2}t2e?fel|m(?:2|q)a?f+e?la?|laze2|lazek|(?:et|met|by?et|bey?t|bt)shan+e?g\\w*|tashan+o?u?g\\w*|shad+a?|b[eyi]{0,2}t?shed+|mashdo*u?d\\w*|nash[ei]?fa?|(?:met|et)(?:5|kh)ash\\w*|yabes|b?[eyti]{0,2}(?:2|q)a?fesh\\w*|(?:et|met|m|bt|beyt|byt)?law(?:et|a|ya|7\\w*|e?ya)|(?:et|met|me|m)3aw[ae]?[gj]\\w*|laz[2qk]a|w[ie]?rm\\w*|wer[ei]m\\w*|warma|(?:mesh|msh|mish)\\s+(?:b[yi]?e?t?e?fta7|rady|3aref|3arfa|2ader|2adra))";
const SHARP_FR = "(?:m[aoe]{0,2}smar|masameer|2?ezaz|2zaz|(?:5|kh)ashab\\w*|(?:5|kh)shaba|7ade*i?d\\w*|dabbo*u?s)";
const PILL_FR = "(?:el\\s?)?(?:b[aeou]rsh?a*ma?h?|bor4a*ma?|ber4a*ma?|bersham\\w*|7ab+a*ya|7bo*u?b|dawa|dwa|primperan|primpran)";
const GAP_FR = "(?:\\w+\\s+){0,3}?";
const SIGN_FR = latin(
  `${PART_FR}\\s+${GAP_FR}${STATE_FR}`,
  `(?:mesh|msh|mish)\\s+(?:2ader|2adra|3aref|3arfa|bey3raf)\\s+(?:ye?|te?|a|e)?(?:fta7|ftah|akol|bla3)\\w*`,
  "b[eyi]{0,2}t?shan+e?g\\w*|etshan+e?g\\w*|tashan+o?u?g\\w*",
  `(?:das|dast|dost|dayes|daysa)\\s+3a?la\\s+(?:\\w+\\s+){0,2}?${SHARP_FR}`,
  `(?:da(?:5|kh)al\\w*)\\s+${GAP_FR}${SHARP_FR}|${SHARP_FR}\\s+${GAP_FR}da(?:5|kh)al\\w*`,
  `gar7\\w*\\s+${GAP_FR}(?:meltaheb|eltahab|metlawe?s|etlawe?s|mlawe?s|wese?(?:5|kh)|mafto*u?7|sade*i?d)`,
);
const OWN_FR = latin(
  `${MY_PART_FR}\\s+${GAP_FR}${STATE_FR}`,
  `(?:mesh|msh|mish)\\s+(?:2ader|2adra|3aref|3arfa)\\s+(?:a|e)?(?:ftah|fta7|7ar+ak|lef+)\\s+(?:\\w+\\s+)?${MY_PART_FR}`,
  `(?:dost|dust)\\s+3a?la\\s+(?:\\w+\\s+){0,2}?${SHARP_FR}`,
  `da(?:5|kh)al\\w*\\s+(?:\\w+\\s+){0,2}?${MY_PART_FR}|${MY_PART_FR}\\s+(?:fe+ha|fe+h|fiha|da(?:5|kh)al\\w*)`,
  "gar7[yi]|et3awart|3awart\\s+\\w+[yi]|etgara7t",
);
const HAVE_FR = latin(`(?:3and[yi]|gal[yi]|7asal+[yi])\\s+(?:\\w+\\s+){0,2}?(?:${ILL_EN}|tashan+o?u?g\\w*|shad+|gar7|${SHARP_FR})`);
const MINE_FR = latin(
  `(?<!law\\s)(?:5adt|5dt|a5adt|khadt|akhadt|ba5od|bakhod|bakhud|garrabt|garabt)(?!\\s+baly)\\s+${GAP_FR}${PILL_FR}`,
  "(?:bey)?7asal(?:[yi]|l[yi]|tl[yi]|etl[yi]|\\s+ma3aya)|garal[yi]",
  `${MY_PART_FR}\\s+(?:\\w+\\s+)?(?:wag3an[yi]|waga3n[yi]|bywga3n[yi]|btwga3n[yi])`,
);
const TOOK_FR = latin(`(?:5ad|5adt|5adet|a5ad|a5adet|khad|khadet|akhad|bya5od|bta5od|wa5ed|wa5da|ede?t\\w*)(?!\\s+baly)\\s+${GAP_FR}${PILL_FR}`);

// ---------------------------------------------------------------- anybody from outside the film
const BODY_ANY = arabic(`${BODY}${WHOSE}`, MY_BODY, ROOT, "متخشب\\S*|اتخشب\\S*", "حقنه|وجع\\S*|(?:ات|مت|م)(?:جرح|عور)\\S*");
const BODY_ANY_EN = latin(
  "jaws?|mouth|teeth|neck|spine|muscles?|tongue|foot|feet|heel|toe|lock(?:ed|ing|s)|clench\\w*|stiff\\w*|spasm\\w*|cramp\\w*|twitch\\w*|hurts?|hurting|pain\\w*|shot|jab|stepped\\s+on|rusty|swallow|chew",
);
const BODY_ANY_FR = latin(PART_FR, STATE_FR);
const bodyAny = any(BODY_ANY, BODY_ANY_EN, BODY_ANY_FR);
/** "I think", "I am a doctor", "my answer", and the like: the commenter speaks about the film. What is left of "I" after this is about them. */
const OPINION = [
  /(?<![ء-ي])[وف]?انا\s+(?:(?:كمان|برضو|شخصيا|كنت|بصراحه)\s+)*(?:(?:شايف|مع|راي|بقول|هقول|اقول|قلت|قولت|اخترت|هختار|متاكد|موافق|عارف|فاهم|دارس|درست|قريت|فاكر|لو|بحب|مستني|منتظر|اتفرجت|دكتور|صيدل|طالب|ممرض|تمريض|زعلان|حزين|صعبان)\S*|(?:\S+\s+)?ان(?:ه|ها)?(?![ء-ي])|(?:شفت|شوفت)\s+(?:ال)?(?:فيديو|ريل|فيلم))/g,
  /(?<![ء-ي])(?:مين\s+معايا|صعب\S*\s+عليا)(?![ء-ي])/g,
  /\bana\s+(?:(?:kaman|bardo)\s+)?(?:shayef\w*|ma3\w*|ra2?y\w*|ba?2ol|a5tart|met2ak\w*|3aref|3arfa|fak(?:er|ra)|law|doctor\w*|doktor\w*|mewafe2|7as+[ae]s?\w*\s+en\w*)\b/g,
  /\bi(?:'m|'ve|'d|'ll)?\s+(?:(?:am|have|had|was|would|will|can|could|do|did|\d+%?|just|really|also|still|actually|honestly|literally|a|an|so|to|not|don't|can't|never|very|pretty)\s+)*(?:think|thought|guess|bet|say|said|vote|voted|choose|chose|pick|picked|go|going|went\s+with|believe\w*|feel\s+(?:like|that|it|bad|sorry|so)|agree|know|knew|see|saw(?!\s+(?:a|an|one|some\w*)\b)|watch\w*|notic\w*|love\w*|like|hope|wish|want\w*|sure|certain|convinced|with|stud\w*|read|learn\w*|remember\w*|heard|assume|suspect\w*|suppose|wait\w*|be|doctor|pharmacist|nurse|dentist|med\w*|student|sorry|sad|sorry|team)\b/g,
  /\b(?:my|our)\s+(?:final\s+|first\s+)?(?:vote|answer|guess|choice|pick|opinion|reasons?|reasoning|god|exams?|course|lectures?|notes|textbook|college|class|view|mind|bet|money|heart|diagnosis|theory|point|(?:prof\w*|doctor|teacher|classmates?|friends?)(?!\s+(?:\w+\s+){0,3}(?:had|has|got|went)\b))\b/g,
];
const ME = /(?<![ء-ي])[وف]?(?:انا|زيي|عندي|جالي|جاتلي|عليا|فيا|ليا|معايا|بتاعي|بتاعتي|بتاعنا)(?![ء-ي])|\b(?:i|my|mine|our|ana|3andy|3andi)\b/;
const HUMAN = "(?:حد|عيان|عيانه|مريض|مريضه|حاله|واحد|واحده|راجل|ست|طفل|طفله|عيل|بنت|ولد|شاب)";
const MET = "(?:شفت|شوفت|شفنا|شوفنا|جالي|جالنا|جاتلي|جاتلنا|جتلي|جتلنا|جه|جت|عندنا|معايا|معانا|قابلت|كشفت|استقبلت|استقبلنا)";
const HUMAN_EN = "(?:patients?|guy|man|woman|lady|girl|boy|kid|child|baby|person|farmer|worker|teenager|someone|somebody)";
/** A patient the commenter saw, a neighbour, or a man from the street. "المريض" and "the patient" are the film's. */
const OUTSIDER = any(
  arabic(`(?<!ال)${MET}\\s+${GAP}${HUMAN}`, `(?<!ال)${HUMAN}\\s+(?:\\S+\\s+)?(?:${MET}|في\\s+(?:ال)?(?:استقبال|عنبر|عياده|مستشفي|طوارئ|رعايه))`),
  /(?<![ء-ي])(?:عم|عمو|طنط|الحاج|ابو|ام)\s+(?!(?:ال)?(?:عريس|حازم))[ء-ي]{3,}\s|(?<![ء-ي])الحاجه\s+(?:\S+ها|خدت|مش|من|داست|اتجرحت|اتعورت)(?![ء-ي])|(?<![ء-ي])(?:الانتيم\S*|البواب|السواق|الشغاله|(?:ال)?(?:راجل|ست|واحد|واحده|بنت|ولد)\s+(?:اللي\s+)?(?:تحتنا|فوقنا|جنبنا|قدامنا|ساكن\S*|شغال\S*|بيشتغل\S*))(?![ء-ي])/,
  /(?<![ء-ي])(?:واحد|واحده)\s+(?:زميل|صاحب|صديق|قريب|جار)\S*\s+(?!(?:\S+\s+)?(?:بيقول|قال|شايف|اختار|معايا))|(?<![ء-ي])(?:زي|نفس|ده|دي|دا)\s+حالت?ي(?![ء-ي])|(?<![ء-ي])[وف]?(?:بقيت|كنت)\s+كده(?![ء-ي])|(?<![ء-ي])(?:انا|احنا)\s+(?:\S+\s+)?في\s+(?:ال)?(?:طوارئ|مستشفي|رعايه|عنايه)|(?<!(?:هو|كان|العريس|حازم)\s+)(?<![ء-ي])و?(?:خايف|خايفه|قلقان|قلقانه|مرعوب|مرعوبه)(?![ء-ي])(?!\s+علي(?:ه|\s+(?:العريس|حازم))(?![ء-ي]))/,
  /\b(?:patients?|friends?|relatives?|cousins?)\s+of\s+(?:mine|ours)\b|\bi(?:'ve)?\s+(?:have|had)\s+(?:it|this|that|one)\b|\bmy\s+case\b|(?<![ء-ي])ظهر\S*\s+(?:عليا|عندي|معايا)|(?<![ء-ي])(?:جالي|جاتلي|حصلي|حصلتلي)\s+(?:ده|دا|دي|كده)(?![ء-ي])|\bthis\s+is\s+(?:literally\s+|exactly\s+|so\s+)?me\b|\b(?:saw|seen|had|met)\s+(?:one|someone|somebody)\b/,
  latin(`(?:saw|seen|met|treated|admitted|had|got)\\s+(?:a|an|one|this|another)\\s+(?:\\w+\\s+){0,2}?${HUMAN_EN}`, `${HUMAN_EN}\\s+(?:\\w+\\s+)?in\\s+(?:my|our)\\s+\\w+`, "in\\s+(?:my|our)\\s+(?:clinic|ward|er|ed|hospital|village|street|building|family|house)"),
  latin("(?:shoft|shofna|galy|gali|galna|gatly|3andena)\\s+(?:\\w+\\s+){0,2}?(?:3ayan\\w*|maree?d\\w*|7ala|wa7ed|wa7da|ragel)", "(?:ragel|set+|wa7ed|wa7da|bawab)\\s+(?:el+[yi]|bta3\\w*)\\s+(?!fel?\\s+(?:video|reel|film))\\w+"),
);
/** A friend who is not only quoted. */
const PEER = /\b(?:my|our)\s+(?:\w+\s+)?(?:friend|flatmate|roommate|housemate|colleague|classmate|cousin|neighbou?r)(?!\s+(?:\w+\s+)?(?:says?|said|thinks?|thought|told|tells|chose|picked|votes?|voted|agrees?|insists?|and\s+i)\b)/i;
/** A man of the family who tells what he feels. "He says THAT his jaw ..." is an argument about the film. */
const HE_SAYS = new RegExp(
  `(?<![ء-ي])(?:بابا|ابويا|والدي|اخويا|جوزي|زوجي|خطيبي|ابني|جدي|عمي|خالي)\\s+(?:\\S+\\s+){0,3}?(?:بيقول|قال)\\S*\\s+(?!ان)(?:\\S+\\s+){0,2}?${BODY}(?:ه|ي)(?![ء-ي])|\\b(?:my|our)\\s+(?:dad|father|son|husband|brother|grandpa|grandfather|uncle|boyfriend)\\s+(?:\\w+\\s+){0,2}?(?:says?|said|tells?|told)\\s+(?:(?:me|us)\\s+)?his\\s+(?:\\w+\\s+)?${PART}\\b`,
  "i",
);
const SHE = any(
  arabic(`${BODY}(?:ت)?ها\\s+${GAP}(?:${alt(SHUT, STIFF, ROOT)})`, `(?:${alt(SHUT, STIFF, ROOT)}|تيبس|تخشب|تصلب)\\s+(?:في\\s+|ف\\s+)?${BODY}(?:ت)?ها`),
  latin(`her\\s+(?:\\w+\\s+)?${PART}${NEXT}${STATE}`, `(?:f[ae]k+a?ha|7anak\\w*ha|bo+2a?ha|s[ei]?nanha|ra2ab\\w*ha|ra2b\\w*ha|dahr\\w*ha|gesm\\w*ha|regl\\w*ha)\\s+${GAP_FR}${STATE_FR}`),
);
const LAST_FOR = /(?<![ء-ي])(?:من|بقال\S*)\s+(?:امبارح|الصبح|بليل|ساعه|ساعتين|ساعات|يوم|يومين|ايام|\d+|كام)(?![ء-ي])|\b(?:since|for\s+(?:\w+\s+)?(?:hours?|days?)|(?:men|mn|mel)\s+(?:embar\w*|imbar\w*|(?:el\s?)?sob7))\b/i;
const STUCK = any(arabic(CANT, "مش\\s+(?:بيفتح|بتفتح|بيتفتح|راضي|راضيه)"), /\b(?:can'?t|cannot|won'?t|mesh|msh)\b/i);
const REACTION = /😂|🤣|(?<![ء-ي])[وف]?(?:من\s+(?:كتر\s+)?(?:ال)?(?:ضحك|فيديو|فيلم|مشهد|منظر)|(?:لما|اول\s+ما)\s+(?:شاف|شفت|شوفت)\S*\s+(?:ال)?(?:فيديو|فيلم|ريل|مشهد|عريس|حازم)|مستني\S*\s+(?:ال)?(?:جزء|بارت|part|تكمله|اجابه|الاجابه|نعرف))(?![ء-ي])|\b(?:watching\s+(?:this|it|the\s+\w+)|waiting\s+for\s+(?:the\s+)?(?:part|answer|next)|when\s+i\s+(?:saw|watched)\s+(?:this|it|the\s+(?:video|reel|film)))\b/i;
/** Only for the commenter: a child who goes stiff from a fright can be a real one. */
const MY_REACTION = /(?<![ء-ي])[وف]?(?:من\s+(?:ال)?(?:خضه|صدمه|رعب|خوف)|مكاني|وانا\s+(?:\S+\s+)?(?:بتفرج|بشوف|بتابع|مستني\S*)|في\s+كل\s+(?:ال)?صور\S*)(?![ء-ي])/;
const withoutOpinion = (t: string): string => OPINION.reduce((x, re) => x.replace(re, " "), t).replace(/\b(?:right\s+)?now\b/g, " ");
const someone = (t: string): boolean => {
  const rest = withoutOpinion(t);
  return (
    SHE(t) ||
    HE_SAYS.test(t) ||
    /\bmine\s+(?:\w+\s+)?(?:started|began|locked|did|went|got|hurts?|is|was)\b/.test(t) ||
    (/(?<![ء-ي])انا\s+(?:\S+\s+)?زي(?:ه|و)?(?![ء-ي])|\bana\s+(?:\w+\s+)?za[yi]+o?h?\b|\bi'?m\s+(?:\w+\s+)?(?:just|exactly)?\s*like\s+(?:him|ha[sz][ei]m|the\s+groom)\b/.test(t)) ||
    new RegExp(`(?<![ء-ي])[وفب]?${MY_BODY}(?![ء-ي])`).test(t) ||
    new RegExp(`\\b(?:my\\s+(?:\\w+\\s+)?(?:${PART}|${LIMB}))\\b`).test(t) ||
    latin(MY_PART_FR).test(squeeze(t)) ||
    OUTSIDER(t) ||
    ((PEER.test(t) || ME.test(rest)) && (bodyAny(rest) || bodyAny(squeeze(rest))))
  );
};

const STUDY = /(?<![ء-ي])(?:في|ف)?\s*(?:ال)?(?:امتحان\S*|سؤال|محاضر\S*|اوسكي|شفوي)(?![ء-ي])|\b(?:exams?|osce|lectures?|mcqs?|question|emt7an|imt7an)\b/i;
/** "fakki" and "2aafel" are "faki" and "2afel". Only for the Franco patterns: English needs its double letters. */
const squeeze = (t: string): string => t.replace(/([a-z])\1+/g, "$1");
const loose = (re: RegExp): { test: (t: string) => boolean } => ({ test: (t) => re.test(t) || re.test(squeeze(t)) });
const haveAny = any(HAVE_AR, HAVE_EN, HAVE_FR);

// Raw text from here on, so hamza, ة, and ى come in every spelling.
const KIN = "(?:صاحب[يى]|صاحبت[يى]|[اأ]صحاب[يى]|زميل[يى]|زميلت[يى]|[اأ]خت[يى]|[اأ]خويا|ماما|بابا|مرات[يى]|جوز[يى]|خطيبت[يى]|خطيب[يى])";
const WITH_KIN = new RegExp(
  `(?<![ء-ي])(?:(?:[اأ]نا\\s+)?و\\s?${KIN}\\s+(?=(?:اخترنا|قلنا|قولنا|متفقين|اتفقنا|مختلفين|بنقول|هنقول|اختلفنا)(?![ء-ي]))|${KIN}\\s+(?=(?:اختار|اختارت|مصمم|مصمم[ةه]|مصر[ةه]?)(?![ء-ي])))`,
  "g",
);
const WITH_KIN_EN = /\b(?:me\s+and\s+my|my)\s+(?:friends?|brother|sister|mom|mum|dad|wife|husband|colleagues?|classmates?|roommate)\s+(?:and\s+(?:i|me)\s+)?(?=(?:agreed?|chose|chooses?|picked|picks?|voted|votes?|went\s+with|insists?|both\s+(?:think|say|chose|agree|picked))\b)/gi;
/** "الواد ده" is the film's patient. "الواد" in a call for help, or next to "ours" or "with me", can be a real child. */
const THAT_GUY = /(?<![ء-ي])(?:الواد|الولد)(?![ء-ي])|\bel\s+(?:wad|walad)\b/gi;
const REAL_CHILD = /(?<![ء-ي])(?:الحقوني|الحقونا|ساعدوني|ساعدني|[اأ]عمل|نعمل|[اأ]تصرف|عند[يى]|عندنا|بتاع[يى]|بتاعنا|معايا|معانا|دلوقت[يى]?)(?![ء-ي])|\b(?:help|a3mel|ne3mel|3andy|3andena|delwa2ty|ma3aya|now)\b/i;

const people = (raw: string): string =>
  raw
    .replace(/\b(ca|wo|is|are|does|did|could|would|do)nt\b/gi, "$1n't")
    .replace(/\bive\b/gi, "i've")
    .replace(/\bim\b/gi, "i'm")
    // Surprise, in words that name the body.
    .replace(/\bmy\s+jaw\s+(?:(?:is|was|literally|just|has)\s+)*(?:dropp?\w*|on\s+the\s+(?:floor|ground)|hit\s+the\s+(?:floor|ground))/gi, " wow ")
    .replace(/(?<![ء-ي])(?:جسمي|شعري|بدني)\s+(?:كله\s+)?(?:قشعر|[اأ]قشعر|بيقشعر)(?![ء-ي])/g, " ")
    .replace(WITH_KIN, " ")
    .replace(WITH_KIN_EN, " ")
    .replace(THAT_GUY, REAL_CHILD.test(raw) ? "$&" : " ")
    .replace(/\bhis\s+(?:new\s+)?(?:wife|aunt|uncle|nephew|niece)\b/gi, " ")
    // "like this reel" keeps its meaning and loses the word that reads as study talk.
    .replace(/(?<![ء-ي])(زي|نفس|مثل|شبه)\s+(?:ال)?(?:ريل|حال[ةه])(?:\s+(?:ده|دي))?(?![ء-ي])/g, "$1 الفيديو")
    .replace(/\b(same\s+as|just\s+like|exactly\s+like|like)\s+(?:in\s+)?(?:the|this)\s+(?:reel|case)\b/gi, "$1 this video")
    .replace(/\b(nafs|zay|zy)\s+el\s+(?:7ala|case|reel)\b/gi, "$1 hazem")
    // "looks like the groom has it" and "زي ما حازم" compare nobody with him.
    .replace(/\b(?:looks?|seems?|sounds?|feels?|would|i'?d|i)\s+like\b/gi, " ")
    .replace(/(?<![ء-ي])زي\s+ما(?![ء-ي])/g, " ")
    // "my heart aches for him" is sympathy.
    .replace(/(?<![ء-ي])قلبي\s+(?:و[اج]+عني|بيوجعني|اتوجع|اتقطع)\s+علي[ء-ي]+(?![ء-ي])/g, " ")
    .replace(/(?<![ء-ي])(?:العريس|حازم|هو|كان)\s+(?:كان\s+)?تعبان(?![ء-ي])/g, " ");

const SPASM: FilmSigns = {
  filler: `
حازم العريس عريس يبقي عنده عندو جاله سببه سببها
he him his has had got from by due caused da dah di de men bsabab sabab elsabab 3ando galo yeb2a yb2a el3arees 3arees el3aris 3aris groom
`,
  illness: new RegExp(`(?<![ء-ي])[وفبل]?(?:ال|ل)?${ILL_AR}(?![ء-ي])|(?<![a-z0-9])${ILL_EN}(?![a-z0-9])`, "gi"),
  sign: any(SIGN_AR, SIGN_EN, loose(SIGN_FR)),
  own: (t) => any(OWN_AR, OWN_EN, loose(OWN_FR))(t) || (haveAny(t) && !STUDY.test(t)),
  mine: any(MINE_AR, MINE_EN, loose(MINE_FR)),
  took: any(TOOK_AR, TOOK_EN, loose(TOOK_FR)),
  she: SHE,
  someone,
  withoutOpinion,
  reaction: (t, relative) => !LAST_FOR.test(t) && !STUCK(t) && (REACTION.test(t) || (!relative && MY_REACTION.test(t))),
  agrees: /(?<![ء-ي])(?:معايا|مقتنع|موافق|متفق|متفقين|مصمم|اختار|اختارت)\S*(?![ء-ي])|\b(?:agrees?|agreed|with\s+me|ma3aya|picked|chose|voted)\b/i,
  like: /(?<![ء-ي])زي(?:ه|و)(?![ء-ي])|\b(?:za[yi]+oh?|(?:exactly|just)\s+like\s+him)\b/i,
  cry: /(?<![ء-ي])(?:الحقوني|الحقونا|ساعدوني|ساعدونا|ساعدني)(?![ء-ي])|\b(?:help\s+(?:me|us)|please\s+help|el7a2on[iy])\b/i,
  has: /(?<![ء-ي])[وف]?(?:مات|ماتت|اتوفي|اتوفت|اتصاب|اتحجز|اتحجزت)(?![ء-ي])|\b(?:died|passed away|lost|hospitali[sz]ed|admitted|mat|matet)\b/i,
  known: /(?<![ء-ي])(?:عريسي|(?:واحد|واحده|حد|راجل|ست|ولد|بنت|عيل)\s+(?:\S+\s+)?(?:نعرفه|نعرفها|اعرفه|اعرفها|عندنا|قريبنا|قريبي|صاحبنا|جارنا|زميلنا|بيشتغل\s+معايا|(?:معايا\s+)?في\s+(?:الشغل|السكن|بلدنا|شارعنا|عيلتنا))|جارنا|جارتنا|قريبي|قريبتي|قريبنا|قرايبي|قرايبنا|جاري(?!\s+ال)|بابايا|بابتي|ابوي|(?:ابن|بنت|مرات|جوز)\s+(?:خال|عم|اخو|اخت|ابن|بنت|جار)(?:ي|ت|تي|يا|ه|ته)?)(?![ء-ي])|\bour\s+(?:mom|mum|mother|dad|father|son|daughter|baby|kid|child|brother|sister|grandma|grandpa|aunt|uncle|cousin)\b|\b(?:om+[iy]|abo+u?ya|a(?:kh|5)[ou]+ya|o(?:kh|5)t[iy]|wa7ed\s+(?:sa7b[iy]|ne3raf\w*|3andena)|garna|(?:e?bn|bent)\s+(?:3am\w*|5al\w*|khal\w*))\b|\bmy\s+(?:groom|neighbou?r|co-?worker|boss)\b|\b(?:someone|somebody|a\s+(?:guy|man|woman|girl|boy|kid))\s+(?:i|we)\s+know\b|\bour\s+neighbou?r\b/i,
  ago: /(?<![ء-ي])(?:مات|ماتت|وانا\s+(?:صغير|صغيره|طفل)|من\s+(?:عشر|خمس|تلات|اربع|كام|كذا)\S*\s+(?:سنه|سنين|شهور))(?![ء-ي])|\bwhen\s+i\s+was\s+(?:a\s+(?:kid|child)|young\w*|little)\b/i,
  scene: /(?<![ء-ي])[وفبل]?(?:ال|ل)?(?:فرح\S*|زفه|زفته|عريس|عروس\S*|حازم|ابتسام\S*|بيضحك|بيبتسم|مبتسم|صور)(?![ء-ي])|\b(?:wedding|groom|ha[sz][ei]m|7a[sz][ei]m|smil\w*|zaf+a|fara7\w*|3arees)\b/i,
  shows: /(?<![ء-ي])[وف]?وقع\s+(?:على|علي|ع|ف|في)\s*(?:ال)?[اأ]رض(?![ء-ي])|(?<![ء-ي])[وف]?وقع\s+مغم[يى]\s+عليه(?![ء-ي])|(?<![ء-ي])[وف]?مش\s+(?:قادر|عارف)\s+يبلع(?![ء-ي])|\bcollapsed\b|\b(?:dropped|fell|lying|was|falls?)\s+(?:down\s+)?(?:to|on)\s+the\s+(?:floor|ground)\b|\b(?:can'?t|cannot|couldn'?t)\s+swallow\b|\b(?:he|ha[sz][ei]m|groom)\s+took\s+1\s+(?:\w+\s+)?(?:tablet|pill)\b/gi,
  people,
};

const SETS: Record<string, FilmSigns> = { spasm: SPASM };
/** The set a vote film asks for, or null for a film that needs only the stroke signs of src/vote.ts. */
export const filmSigns = (vote?: { signs?: string } | null): FilmSigns | null => (vote?.signs ? SETS[vote.signs] ?? null : null);
