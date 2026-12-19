// npm test: offline checks of the owner orders of 2 Dec 2026. No network (fake fetch), no keys, no cost.
//   1. replies carry no punctuation or tashkeel (cleaner, sanitizer, templates, boundary lines)
//   2. English medical terms inside an Arabic reply are never first, last, next to a number, or in brackets
//   3. personal-medical false positives: study questions are answered, only a person's own care gets the boundary
//   4. educational answers keep to the vetted numbers
//   5. the prompt: handle, Egyptian Arabic examples, punctuation rules
//   6. the owner-list dedupe (a draft never swallows an owner item)

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "style-"));
process.env.BOT_SPEND_FILE = join(dir, "spend.json");
process.env.BOT_REVIEW_FILE = join(dir, "review.json");
process.env.BOT_STATE_FILE = join(dir, "state.json");
process.env.BOT_CLAUDE_ENV_FILE = join(dir, "missing.env");
process.env.BOT_DAILY_MODEL_CALLS = "1000";
process.env.BOT_DISCUSSION = "on"; // the decide tests below exercise the discussion reply itself; the hold has its own check
process.env.COMMENTS_MODEL_PROVIDER = "azure";
process.env.AZURE_DEEPSEEK_ENDPOINT = "https://azure.test/openai/v1/";
process.env.AZURE_DEEPSEEK_API_KEY = "az-fake-style-test-key";

let fails = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? `  (${detail})` : ""}`);
};

// fake Azure: the next decision to return
let nextDecision: Record<string, unknown> = {};
const realFetch = globalThis.fetch;
globalThis.fetch = (async () =>
  new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(nextDecision) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;

const { cleanReply, englishPlacementProblems, punctuationLeft, hasTashkeel, neutralAddress } = await import("./clean");
const { loadReels } = await import("./reels");
const { sanitize, unknownNumbers } = await import("./reply");
const { personalAdviceKind, ruleCheck } = await import("./rules");
const { SYSTEM_PROMPT, YT_SYSTEM_PROMPT } = await import("./voice");
const { decide, loadTemplates } = await import("./decide");
const { config } = await import("./config");
const { State } = await import("./state");

const reels = loadReels().reels;
const slug = (s: string) => reels.find((r) => r.slug === s)!;
const hypo = slug("02-hypoglycaemia");
const ana = slug("03-anaphylaxis");
const adrenal = slug("41-she-stopped-her-tablets");
const base = { decision: "reply" as const, source: "model" as const, reason: "test" };
const S = "ًَُِّْٰ"; // shadda, fathatan, fatha, damma, kasra, sukun, superscript alef

// ---- 1. the cleaner
{
  // Owner 13 Dec 2026: no gendered address or thanks in an Arabic reply (the bot cannot know the commenter's gender).
  const NEUTRAL: [string, string][] = [
    ["تسلم يا دكتور ربنا يخليك", "شكرا ربنا يخليك"],
    ["تسلمي يا دكتورة ربنا يكرمك", "شكرا ربنا يكرمك"],
    ["تسلم ايدك يا باشا", "شكرا جدا"],
    ["ربنا يبارك فيك يا حبيبي", "ربنا يبارك فيك"],
    ["شكرا جدا ربنا يكرمك", "شكرا جدا ربنا يكرمك"],
    ["Thank you doctor", "Thank you doctor"],
  ];
  for (const [inp, out] of NEUTRAL) check(`neutral address: «${inp}» becomes «${out}»`, neutralAddress(inp) === out, neutralAddress(inp));
  check("neutral address: the cleaner applies it", cleanReply("تسلم يا دكتور ربنا يخليك").text === "شكرا ربنا يخليك", cleanReply("تسلم يا دكتور ربنا يخليك").text);
  check("neutral address: a reply left with one word goes to the owner", !cleanReply("تسلم يا دكتور").ok, JSON.stringify(cleanReply("تسلم يا دكتور")));
  const c = cleanReply("That's it for this one really, and the glucose during the episode, fast and not later (really)!");
  check("cleaner: commas, brackets, and one closing mark go, the apostrophe stays", c.ok && c.text === "That's it for this one really and the glucose during the episode fast and not later really", c.text);
  const a = cleanReply("الخطوة الصح في الحالة دي يا صديقي، هي الـ glucose فعلا.");
  check("cleaner: an Arabic comma and a closing full stop are removed", a.ok && !/[،؛؟.!]/.test(a.text) && a.text === "الخطوة الصح في الحالة دي يا صديقي هي الـ glucose فعلا", a.text);
  // Review 2 Dec 2026 (finding C): a comma that carries the meaning is never removed.
  for (const keep of ["No, IV adrenaline is for experienced specialists only", "Not IV, IM into the outer thigh", "IM, IV no", "Yes, the glucose comes first during the episode", "لا، الـ IM adrenaline هو الأول", "ايوه، الـ glucose وقت النوبة"]) {
    check(`cleaner: a meaning-bearing comma goes to the owner (${keep})`, !cleanReply(keep).ok, JSON.stringify(cleanReply(keep)));
  }
  // Review 2 Dec 2026 (finding 2): punctuation between two clauses is never spliced, it goes to the owner.
  for (const bad of [
    "IV adrenaline first? No. IM into the outer thigh is the move",
    "IV adrenaline? Not first. IM into the outer thigh is the move",
    "No. IV adrenaline is for experienced specialists only",
    "That's it. Glucose during the episode",
    "Glucose: during the episode",
    "fast; not later",
    "الـ IV adrenaline الأول؟ لا. الـ IM في الفخد هو الخطوة",
    "الخطوة؛ هي الـ glucose فعلا",
    "Wait... the move is IM adrenaline",
  ]) {
    const r = cleanReply(bad);
    check(`cleaner: clause punctuation is not ok (never spliced): ${bad.slice(0, 40)}`, !r.ok && /between two clauses|more than one closing/.test(r.why ?? ""), JSON.stringify(r));
  }
  check("cleaner: a closing question mark is not ok (it would turn a question into a statement)", !cleanReply("Is IV adrenaline first?").ok && !cleanReply("الـ IV الأول فعلا؟").ok);
  check("cleaner: a closing mark followed by an emoji is still a closing mark", cleanReply("That's the move. ✅").text === "That's the move ✅" && cleanReply("أبدا! 😂").text === "أبدا 😂");
  check("cleaner: two closing marks are not ok", !cleanReply("That's the move!!").ok);
  for (const range of ["give it in 2-4 hours", "give it in 2–4 hours", "BP is 120/80 now", "ECG at 10:30 sharp", "خلال ٢-٤ ساعات"]) {
    check(`cleaner: a dash, slash, or colon between digits is not ok: ${range}`, !cleanReply(range).ok && /range or ratio/.test(cleanReply(range).why ?? ""), JSON.stringify(cleanReply(range)));
  }
  const t = cleanReply(`بالظبط${S} كده${S} ✅`);
  check("cleaner: every tashkeel mark removed, emoji kept", t.ok && !hasTashkeel(t.text) && t.text === "بالظبط كده ✅", t.text);
  check("cleaner: dashes and hyphens (hyphen, en dash, em dash, minus) become spaces", cleanReply("long-term – and — fine − ok").text === "long term and fine ok");
  check("cleaner: brackets, braces, and quotes are removed", cleanReply('the "move" [IM] {now} «here»').text === "the move IM now here");
  check("cleaner: a thousands comma inside a number is dropped", cleanReply("about 1,000 mg total").text === "about 1000 mg total");
  const dec = cleanReply("it is 0.3 mL into the thigh");
  check("cleaner: a decimal cannot be written without a period, so it is not ok", !dec.ok && /decimal/.test(dec.why ?? ""), JSON.stringify(dec));
  check("cleaner: fewer than 2 words left is not ok (loses meaning)", !cleanReply("Yes.").ok && !cleanReply("... ✅").ok && !cleanReply("").ok);
  check("cleaner: running it twice changes nothing", cleanReply(cleanReply("Well this is fine for now, ok good!").text).text === "Well this is fine for now ok good");
  check("punctuationLeft finds what hasTashkeel and the cleaner remove", punctuationLeft("a, b").join("") === "," && punctuationLeft("a b ✅ it's").length === 0 && hasTashkeel("كَ") && !hasTashkeel("ك"));
}

// ---- 2. English term placement inside an Arabic reply
{
  const p = englishPlacementProblems;
  check("placement: an English word first is a problem", p("glucose هو المهم وقت النوبة").length > 0);
  check("placement: an English word last is a problem", p("قيس السكر وقت النوبة بالـ glucose").length > 0);
  check("placement: the last word counts even when an emoji follows it", p("بالظبط كده مع الـ glucose ✅").length > 0);
  check("placement: an English word next to a number is a problem", p("هتديله adrenaline 300 ميكروجرام في الفخد").length > 0 && p("هتديله 300 adrenaline في الفخد").length > 0);
  check("placement: brackets around an English term are a problem", p("الخطوة (glucose) وقت النوبة نفسها").length > 0);
  check("placement: the الـ style in the middle is fine", p("الخطوة إننا نقيس الـ plasma glucose وقت النوبة نفسها").length === 0);
  check("placement: a multi word term in the middle is fine", p("عضلة الفخد كبيرة وعشان كده الـ IM adrenaline بيتدي هناك").length === 0);
  check("placement: SpO2 with its own digit inside is not 'next to a number'", p("قياس الـ SpO2 هنا مهم جدا").length === 0);
}

// ---- 3. the sanitizer applies the cleaner and the placement rule
{
  const ok1 = sanitize({ ...base, category: "case_question", language: "en", reply_text: "IV adrenaline is for specialists only, so the first move is IM into the outer thigh." }, ana);
  check("sanitize: a reply with commas and a final period is posted cleaned", ok1.decision === "reply" && ok1.reply_text === "IV adrenaline is for specialists only so the first move is IM into the outer thigh", ok1.reply_text);
  const ok2 = sanitize({ ...base, category: "wrong_guess", language: "ar", reply_text: `الخطوة هنا إننا نقيس الـ plasma glucose وقت النوبة، قبل ما نفكر إنها حاجة نفسية!` }, hypo);
  check("sanitize: an Arabic reply loses ، and a closing !", ok2.decision === "reply" && !/[،؟!]/.test(ok2.reply_text), ok2.reply_text);
  const ok2b = sanitize({ ...base, category: "wrong_guess", language: "ar", reply_text: `الخطوة هنا إننا نقيس الـ plasma glucose وقت النوبة؟!` }, hypo);
  check("sanitize: a closing ؟! is skipped to the owner list", ok2b.decision === "skip" && ok2b.ownerReview, ok2b.reason);
  const ok3 = sanitize({ ...base, category: "correct_guess", language: "ar", reply_text: `بالظبط${S} كده ✅ الـ glucose وقت النوبة${S}` }, hypo);
  check("sanitize: tashkeel never reaches a reply", ok3.decision === "reply" && !hasTashkeel(ok3.reply_text), ok3.reply_text);
  const dec = sanitize({ ...base, category: "case_question", language: "en", reply_text: "Give 0.3 mL into the thigh." }, ana);
  check("sanitize: a decimal reply is skipped to the owner list (it cannot be written without a period)", dec.decision === "skip" && dec.ownerReview && /decimal/.test(dec.reason), dec.reason);
  const short = sanitize({ ...base, category: "banter", language: "en", reply_text: "Ha!" }, hypo);
  check("sanitize: a reply with under 2 words left goes to the owner list", short.decision === "skip" && short.ownerReview, short.reason);
  const dom = sanitize({ ...base, category: "banter", language: "en", reply_text: "Ask evil.com about it" }, hypo);
  check("sanitize: a web address is still caught (checked before the dots are removed)", dom.decision === "skip" && /web address/.test(dom.reason), dom.reason);
  const edge = sanitize({ ...base, category: "wrong_guess", language: "ar", reply_text: "الخطوة هنا هي قياس الـ glucose" }, hypo);
  check("sanitize: an Arabic reply ending in an English word is skipped to the owner list", edge.decision === "skip" && edge.ownerReview && /placement/.test(edge.reason), edge.reason);
  const num = sanitize({ ...base, category: "case_question", language: "ar", reply_text: "الجرعة 300 adrenaline هنا" }, ana);
  check("sanitize: an English word next to a number in Arabic is skipped", num.decision === "skip" && /placement/.test(num.reason), num.reason);
  const em = sanitize({ ...base, category: "banter", language: "en", reply_text: "Ha — the juice wins 😂 😂" }, hypo);
  check("sanitize: dash removed and the one-emoji rule still holds", em.decision === "reply" && !/[—-]/.test(em.reply_text) && (em.reply_text.match(/😂/g) ?? []).length === 1, em.reply_text);
  // emoji rule untouched
  const e2 = sanitize({ ...base, category: "wrong_guess", language: "en", reply_text: "The move here is a plasma glucose during an episode ✅" }, hypo);
  check("sanitize: ✅ on a wrong guess is still removed", e2.decision === "reply" && !e2.reply_text.includes("✅"), e2.reply_text);
}

// ---- 4. numbers: only the vetted ones
{
  check("numbers: a dose that is in the facts still goes to the owner (short-term dose rule)", unknownNumbers("it is 300 micrograms into the thigh", ana).length > 0);
  check("numbers: a dose that is not in the facts is caught", unknownNumbers("give 5 mg into the thigh", ana).includes("5 mg"));
  check("numbers: a spelled-out dose with a unit is caught too", unknownNumbers("give five milligrams into the thigh", ana).includes("five milligrams"));
  check("numbers: spelled-out words that are not a dose are fine", unknownNumbers("one more reason is the thigh muscle", ana).length === 0);
  const hold = sanitize({ ...base, category: "case_question", language: "en", reply_text: "The usual dose is 100 mg of hydrocortisone at once" }, adrenal);
  check("sanitize: an educational answer with an unstated dose is skipped", hold.decision === "skip" && /number not in the vetted facts/.test(hold.reason), hold.reason);
  const idea = sanitize({ ...base, category: "case_question", language: "ar", reply_text: "الجرعة بتتحدد حسب الحالة والمحاضرة هي المرجع لكن الفكرة إنه بيتدي في الوريد فورا" }, adrenal);
  check("sanitize: the same answer without the number is posted", idea.decision === "reply", idea.reason);
}

// ---- 5. rules: study questions are not personal, a person's own care is
{
  const kindOf = (t: string) => ruleCheck(t)?.category ?? null;
  const study = [
    "what's the dose of adrenaline in anaphylaxis?",
    "why not CT first?",
    "first line for adrenal crisis?",
    "is this the same as Addison's?",
    "In my exam they asked what dose I should give in anaphylaxis",
    "a patient in our ward had this and he was on steroids",
    "I had a patient in our ward with hypos what should we do first?",
    "I have a question about glucose should I give it IV or oral?",
    "should she get hydrocortisone before the cortisol result?",
    "الجرعة كام للادرينالين في الانافيلاكسس؟",
    "انا في الامتحان اتسألت الجرعة كام",
    "ليه مش بنعمل CT الاول؟",
    "اول خط علاج للـ adrenal crisis ايه؟",
    "هو ده نفس مرض Addison ولا حاجة تانية؟",
    "مريض في الورد عندنا كان عنده سكر عالي وسألونا نعمل ايه",
    "el gor3a kam fel anaphylaxis?",
    "leh mesh CT el awel?",
    "da nafs el Addison wala eh?",
    "ana fel exam et sa2alt 3an el dose",
  ];
  for (const t of study) check(`study question stays out of the personal rules: ${t.slice(0, 48)}`, kindOf(t) === null, String(kindOf(t)));
  const personal = [
    "my son has a nut allergy how much adrenaline should I give him?",
    "I get dizzy every morning should I be worried?",
    "can I take 5mg of prednisolone for my rash?",
    "my mum takes insulin and feels sick should we call someone?",
    "انا بحس بدوخة كل يوم الصبح اعمل ايه؟",
    "ماما بتاخد كورتيزون وبطلته تعمل ايه؟",
    "ابني عنده حساسية من البيض أديله كام؟",
    "3andy sokar wana ta3ban a3mel eh?",
    "mama 3andaha da8t w ta3bana a3mel eh?",
  ];
  for (const t of personal) check(`personal request gets the boundary: ${t.slice(0, 48)}`, kindOf(t) === "personal_medical", String(kindOf(t)));
  check("personalAdviceKind: relative or own", personalAdviceKind("my mum feels dizzy what should we do") === "relative" && personalAdviceKind("I feel dizzy what should I do") === "own");
  const scan = ["ممكن أبعتلك الـ ECG بتاعي تشوفه؟", "can you look at my CT report?", "ab3atlak el ash3a bta3ety tshofha?", "can you explain my lab results to me?", "شوفلي التحاليل دي"];
  for (const t of scan) check(`scan or results request is declined: ${t.slice(0, 48)}`, kindOf(t) === "scan", String(kindOf(t)));
  check("a quiz result is not a medical result", kindOf("can you check my quiz results?") === null);
  check("'الفريدج' is not the word free (app false positive fixed)", kindOf("الفريدج مليان عصير 😂") === null);
}

// ---- 6. templates and boundary lines
{
  const T = loadTemplates() as unknown as Record<string, any>;
  const all: Array<{ where: string; lang: "en" | "ar"; text: string }> = [];
  for (const g of ["app_question", "youtube_app_question"]) for (const lang of ["en", "ar"] as const) for (const intent of ["price", "where"]) for (const [i, text] of (T[g][lang][intent] as string[]).entries()) all.push({ where: `${g}.${lang}.${intent}.${i + 1}`, lang, text });
  for (const k of ["personal", "scan", "urgent"]) for (const lang of ["en", "ar"] as const) all.push({ where: `boundary.${k}.${lang}`, lang, text: T.boundary[k][lang].text });
  for (const t of all) {
    const c = cleanReply(t.text);
    check(`template is already clean (no punctuation, no tashkeel): ${t.where}`, c.ok && c.text === t.text && punctuationLeft(t.text).length === 0 && !hasTashkeel(t.text), `${t.text} -> ${c.text}`);
    if (t.lang === "ar") check(`Arabic template has no English at an edge or beside a number: ${t.where}`, englishPlacementProblems(t.text).length === 0, englishPlacementProblems(t.text).join("; "));
    check(`no em dash or en dash in the template: ${t.where}`, !/[—–]/.test(t.text));
  }
  for (const g of ["app_question", "youtube_app_question"]) for (const lang of ["en", "ar"] as const) for (const intent of ["price", "where"]) check(`3 variants: ${g}.${lang}.${intent}`, T[g][lang][intent].length === 3);
  const igText = JSON.stringify(T.app_question);
  check("app templates state the CURRENT offer, never the old 50 credits or the 7 day library", !/credit|كريدت|library/i.test(igText) && !/50/.test(igText));
  check("Instagram app lines carry the link-in-bio, the 3 free generations, and the full question bank", /bio/.test(T.app_question.en.price[0]) && /البايو/.test(T.app_question.ar.price[0]) && T.app_question.en.price.every((x: string) => /3 free generations/.test(x) && /full question bank/.test(x)) && T.app_question.ar.price.every((x: string) => /لبنك الأسئلة كله/.test(x)));
  check("offer facts match the app: 3 generations, 7 days of the full question bank, 15 a day after, and the silent 100 a day fair use is never advertised (owner 2 Dec 2026)", T.app_question.en.price.some((x: string) => /3 free generations/.test(x)) && T.app_question.en.price.some((x: string) => /7 days of the full question bank/.test(x)) && T.app_question.en.price.some((x: string) => /15 questions/.test(x)) && !/100/.test(JSON.stringify({ a: T.app_question, y: T.youtube_app_question })));
  const yt = JSON.stringify({ en: T.youtube_app_question.en, ar: T.youtube_app_question.ar });
  check("YouTube lines keep the no-link rule (no URL, no bio) and say channel page", !/https?:|www\.|\.com|bio|البايو/i.test(yt) && /channel page/.test(yt) && /صفحة القناة/.test(yt));
  check("approval flags: Instagram app lines approved, YouTube lines still await the owner", T.app_question.en.approved === true && T.app_question.ar.approved === true && T.youtube_app_question.en.approved === false && T.youtube_app_question.ar.approved === false);
}

// ---- 7. decide(): templates cleaned, boundary only for a person's own care, model replies cleaned
{
  const templates = loadTemplates();
  const mk = () => ({ offline: false, modelCalls: 0, recentReplies: [] as string[], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates });
  const run = (reel: (typeof reels)[number], user: string, text: string, ctx = mk()) => decide({ reel, username: user }, text, ctx);

  const app = await run(hypo, "u1", "الأبلكيشن ده بكام؟");
  check("decide: an app question gets the current-offer line with no punctuation", app.decision === "reply" && /3 مرات توليد/.test(app.reply_text) && punctuationLeft(app.reply_text).length === 0, app.reply_text);
  const bnd = await run(hypo, "u2", "انا بحس بدوخة كل يوم الصبح اعمل ايه؟");
  check("decide: a personal request gets the Arabic boundary line with no punctuation", bnd.decision === "reply" && bnd.category === "personal_medical" && punctuationLeft(bnd.reply_text).length === 0 && /دكتور/.test(bnd.reply_text), bnd.reply_text);
  const urg = await run(ana, "u3", "my friend can't breathe after eating shrimp right now what do I do");
  check("decide: the urgent boundary line is clean", urg.decision === "reply" && punctuationLeft(urg.reply_text).length === 0 && !hasTashkeel(urg.reply_text), urg.reply_text);

  nextDecision = { language: "ar", category: "case_question", decision: "reply", reply_text: "الجرعة بتتحدد حسب الفئة العمرية، وبتتدي في العضل في الفخد من برا.", reason: "general" };
  const edu = await run(ana, "u4", "el gor3a kam fel anaphylaxis?");
  check("decide: a Franco-Arabic study question reaches the model and the reply is cleaned", edu.source === "model" && edu.decision === "reply" && edu.language === "ar" && !/[،.]/.test(edu.reply_text), JSON.stringify(edu));

  nextDecision = { language: "en", category: "personal_medical", decision: "skip", reply_text: "", reason: "model thinks it is personal" };
  const wrongFlag = await run(ana, "u5", "what is the dose of adrenaline in anaphylaxis?");
  check("decide: a study question the model wrongly calls personal gets NO boundary line, only the owner list", wrongFlag.decision === "skip" && wrongFlag.ownerReview && wrongFlag.source === "model" && /no explicit advice request/.test(wrongFlag.reason), JSON.stringify(wrongFlag));
  nextDecision = { language: "en", category: "personal_medical", decision: "skip", reply_text: "", reason: "asks about own care" };
  const realFlag = await run(ana, "u6", "I get dizzy every morning should I be worried?");
  check("decide: a real personal request keeps the boundary line", realFlag.decision === "reply" && realFlag.category === "personal_medical" && realFlag.source === "template", JSON.stringify(realFlag));
}

// ---- 8. the prompt
{
  check("prompt: the handle is @recallinapp everywhere, never @recallengine or @recallin", SYSTEM_PROMPT.includes("@recallinapp's Instagram case reels") && !/@recallengine/.test(SYSTEM_PROMPT) && !/@recallengine/.test(YT_SYSTEM_PROMPT) && !/@recallin\b/.test(SYSTEM_PROMPT) && !/@recallin\b/.test(YT_SYSTEM_PROMPT));
  check("prompt: YouTube keeps its own identity line and the no-subscribe rule", YT_SYSTEM_PROMPT.includes("Recall Engine's YouTube Shorts") && !YT_SYSTEM_PROMPT.includes("Instagram case reels") && YT_SYSTEM_PROMPT.includes("Never ask anyone to like, subscribe, or comment"));
  const arExamples = SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith("'") && /[؀-ۿ]/.test(l.split("->")[1] ?? ""));
  check("prompt: at least 6 Arabic reply examples", arExamples.length >= 6, String(arExamples.length));
  const franco = SYSTEM_PROMPT.includes("el gor3a kam");
  check("prompt: a Franco-Arabic example and Franco-Arabic guidance", franco && /Franco-Arabic/.test(SYSTEM_PROMPT));
  check("prompt: states the punctuation ban and tashkeel ban", /NO commas, NO periods, NO question marks/.test(SYSTEM_PROMPT) && /tashkeel/.test(SYSTEM_PROMPT));
  check("prompt: states the English term placement rules", /never the first word and never the last word/.test(SYSTEM_PROMPT) && /directly next to a number/.test(SYSTEM_PROMPT) && /brackets/.test(SYSTEM_PROMPT));
  check("prompt: states the Egyptian dialect rule (no Modern Standard Arabic)", /Never Modern Standard Arabic/.test(SYSTEM_PROMPT) && /Cairo/.test(SYSTEM_PROMPT));
  check("prompt: states the educational rule and the number rule", /EDUCATIONAL QUESTIONS ARE WELCOME/.test(SYSTEM_PROMPT) && /NEVER give a dose, number, cut-off/.test(SYSTEM_PROMPT));
  check("prompt: states the narrow personal rule", /PERSONAL MEDICAL is narrow/.test(SYSTEM_PROMPT) && /OWN body/.test(SYSTEM_PROMPT));
  const replyExamples = SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith("'") && l.includes("-> ") && /: '/.test(l)).map((l) => l.slice(l.indexOf(": '") + 3, l.lastIndexOf("'")));
  const dirty = replyExamples.filter((r) => /[.,;:?!،؛؟\-—–()[\]"]/.test(r) || hasTashkeel(r));
  check("prompt: every example reply obeys the punctuation rules itself", replyExamples.length >= 10 && dirty.length === 0, dirty.join(" | "));
  const arReplies = replyExamples.filter((r) => /[؀-ۿ]/.test(r));
  check("prompt: every Arabic example reply obeys the English placement rules", arReplies.every((r) => englishPlacementProblems(r).length === 0), arReplies.filter((r) => englishPlacementProblems(r).length).join(" | "));
  check("prompt: no em dash or en dash anywhere", !/[—–]/.test(SYSTEM_PROMPT));
}

// ---- 9. owner list: dedupe by comment AND kind
{
  const st = new State(false);
  const item = (category: string, commentId = "c1") => ({ at: new Date().toISOString(), reel: "r", mediaId: "m", commentId, username: "u", text: "t", category, reason: "x" });
  st.addReview(item("personal_medical"));
  st.addReview(item("proposed_reply"));
  check("state: a draft after an owner item for the same comment is kept (both)", st.pendingReview().length === 2);
  st.addReview(item("personal_medical"));
  st.addReview(item("proposed_reply"));
  check("state: the same kind twice is still added once", st.pendingReview().length === 2);
  const st2 = new State(false);
  st2.addReview(item("proposed_reply", "c2"));
  st2.addReview(item("dispute", "c2"));
  check("state: an owner item after a draft is kept (a live run never drops it)", st2.pendingReview().map((r) => r.category).join() === "proposed_reply,dispute");
  st2.addReview(item("spam", "c2"));
  check("state: two different owner categories for one comment are one review item", st2.pendingReview().length === 2);
}

// ---- 10. review of 2 Dec 2026: number and unit guard, Arabic number words, discussion, rules probes
{
  const croup = slug("36-its-just-a-cough");
  const ecg = slug("45-no-pain-but-breathless");
  const kaw = slug("49-five-days-fever");
  const run = (category: "case_question" | "discussion" | "wrong_guess", language: "ar" | "en", reply_text: string, reel: (typeof reels)[number]) => sanitize({ ...base, category, language, reply_text }, reel);
  const heldNumber = (r: { decision: string; reason: string }) => r.decision === "skip" && /number not in the vetted facts/.test(r.reason);

  // finding 1: the unit matters, not just the digits
  check("numbers: 300 mg is caught when the facts say 300 micrograms (1000 times the dose)", heldNumber(run("case_question", "en", "Give IM adrenaline 300 mg into the thigh", ana)));
  check("numbers: ticagrelor 300 mg is caught on the ECG reel (the facts hold another dose)", heldNumber(run("case_question", "en", "Ticagrelor 300 mg is part of the plan", ecg)))
  check("numbers: aspirin 300 mg and ticagrelor 180 mg still go to the owner (short-term dose rule)", unknownNumbers("aspirin 300 mg then ticagrelor 180 mg", ecg).length > 0, unknownNumbers("aspirin 300 mg then ticagrelor 180 mg", ecg).join());
  // Review 2 Dec 2026 (finding A): every one of these passed before the short-term dose rule.
  for (const [reel, label, txt] of [
    [ana, "1 mg read as a dose when the facts say 1 mg/mL", "It is 1 mg into the outer thigh"],
    [ecg, "word order: drug before the number", "The ticagrelor loading dose is 300 mg with aspirin"],
    [ecg, "word order: drug after the number", "Load with 300 mg of ticagrelor"],
    [ecg, "wrong drug for the dose", "Give clopidogrel 180 mg with aspirin"],
    [ecg, "Arabic dose sentence", "الـ ticagrelor بيتدي ٣٠٠ مجم مع الأسبرين"],
    [ana, "half a milligram", "half a milligram into the thigh"],
    [ana, "a third of a milligram", "a third of a milligram into the thigh"],
    [ana, "twice the dose", "twice the dose works here"],
    [ana, "double dose", "a double dose is the move"],
    [ana, "Arabic double", "بالضعف في الفخد"],
    [ana, "Arabic dual mL", "ملليين في الفخد"],
    [ana, "Arabic fused quarter hour", "بعد ربعساعة بنقيس تاني"],
  ] as const) {
    check(`numbers: ${label} goes to the owner`, unknownNumbers(txt, reel).length > 0, txt);
  }
  check("numbers: IVIG in the first 4 days is caught (the facts say 10 days)", heldNumber(run("case_question", "en", "IVIG goes in within the first 4 days", kaw)));
  check("numbers: IVIG in the first 10 days passes", run("case_question", "en", "IVIG goes in within the first 10 days", kaw).decision === "reply");
  for (const same of ["300 micrograms", "300 mcg", "300mcg", "300 MICROGRAMS", "300 µg", "٣٠٠ ميكروجرام"]) {
    check(`numbers: ${same} still goes to the owner (short-term dose rule)`, unknownNumbers(`the dose is ${same} into the thigh`, ana).length > 0, unknownNumbers(`the dose is ${same} into the thigh`, ana).join());
  }
  check("numbers: mL and ml are the same unit but 0.5 mL is not the vetted 0.3 mL", unknownNumbers("it is 0.3 ml", ana).length > 0 && unknownNumbers("it is 0.5 mL", ana).includes("0.5 mL"));
  check("numbers: 4 hours passes on the croup reel and 3 hours does not", unknownNumbers("review after 4 hours", croup).length === 0 && unknownNumbers("review after 3 hours", croup).join() === "3 hours");
  check("numbers: a number with a unit the facts never give it is caught (2 hours on the croup reel)", unknownNumbers("review after 2 hours", croup).join() === "2 hours");
  check("numbers: a hyphenated fact (9-year-old) vets 9 years", unknownNumbers("she is 9 years old", ana).length === 0, unknownNumbers("she is 9 years old", ana).join());
  check("numbers: SpO2 and B12 are names, not numbers", unknownNumbers("check the SpO2 and the B12", ana).length === 0);

  // finding 1: Arabic number words and units
  const arHeld = (text: string, reel: (typeof reels)[number]) => heldNumber(run("case_question", "ar", text, reel));
  check("Arabic: half a mL (الجرعة نص مللي) goes to the owner", arHeld("الجرعة نص مللي من الـ adrenaline في الفخد", ana));
  check("Arabic: after five minutes (بعد خمس دقايق) goes to the owner", arHeld("بعد خمس دقايق بنعيد الـ adrenaline لو لسه محتاجين", ana));
  check("Arabic: three hours (تلات ساعات) goes to the owner on the croup reel", arHeld("بعد تلات ساعات بنراجع الـ stridor عند الطفل", croup));
  check("Arabic: nine years (تسع سنين) goes to the owner", arHeld("الطفلة عندها تسع سنين والـ adrenaline بيتدي في الفخد", ana));
  check("Arabic: a variant spelling and a prefix (بتلاتة وخمس) are caught too", arHeld("بتلاتة وخمس دقايق نعيد الـ adrenaline تاني", ana) && arHeld("الـ adrenaline كل ربع ساعة", ana) && arHeld("الـ adrenaline في مية في المية", ana));
  check("Arabic: a singular time word with no digit (بعد ساعة) goes to the owner", arHeld("بعد ساعة بنراجع الـ stridor عند الطفل", croup));
  check("Arabic: 4 ساعات with the vetted number passes on the croup reel", run("case_question", "ar", "بعد 4 ساعات بنراجع الـ stridor عند الطفل", croup).decision === "reply", run("case_question", "ar", "بعد 4 ساعات بنراجع الـ stridor عند الطفل", croup).reason);
  check("Arabic: 3 ساعات does not pass on the croup reel", arHeld("بعد 3 ساعات بنراجع الـ stridor عند الطفل", croup));
  check("Arabic: 300 ميكروجرام and 300 مجم both go to the owner (short-term dose rule)", unknownNumbers("الجرعة 300 ميكروجرام في الفخد", ana).length > 0 && unknownNumbers("الجرعة 300 مجم في الفخد", ana).length > 0);

  // finding 2: no cut, no splice
  const long = run("case_question", "en", `${"The first move is IM adrenaline into the outer thigh and ".repeat(6)}that is it`, ana);
  check("sanitize: a reply over 220 characters is skipped to the owner, never cut", long.decision === "skip" && long.ownerReview && /never cut/.test(long.reason), long.reason);
  const splice = run("case_question", "en", "IV adrenaline? Not first. IM into the outer thigh is the move", ana);
  check("sanitize: clause punctuation skips instead of splicing a reply that could read as the opposite", splice.decision === "skip" && splice.ownerReview, splice.reason);
  const dash3 = run("case_question", "en", "IV adrenaline is for specialists only — never as the first step on a ward", ana);
  check("sanitize: a dash between words is a space and the third part of the reply survives", dash3.decision === "reply" && /first step on a ward$/.test(dash3.reply_text), dash3.reply_text);
  check("sanitize: a range between digits is skipped", run("case_question", "en", "Review after 2-4 hours", croup).decision === "skip");

  // finding 8: the prompt's own ban on opening with لأن
  const because = run("case_question", "ar", "لأن الـ glucose بيتغير مع الصيام فبنقيسه وقت النوبة", hypo);
  check("sanitize: an Arabic reply opening with لأن is skipped to the owner", because.decision === "skip" && because.ownerReview && /لأن/.test(because.reason), because.reason);
  check("sanitize: عشان in the middle of a reply is fine", run("case_question", "ar", "بنقيسه وقت النوبة عشان الـ glucose بيتغير مع الصيام", hypo).decision === "reply");

  // new category: discussion, with the owner's approved sample as the register
  const SAMPLE = "ساعات الأهل بيخافوا من التشخيص أو بيفتكروا الوجع حاجة بسيطة وهتعدي وعشان كده الدرس هنا إننا ناخد شكوى المريض نفسه بجد";
  const sd = run("discussion", "ar", SAMPLE, ecg);
  check("discussion: the owner's approved sample reply passes the whole sanitizer unchanged", sd.decision === "reply" && sd.category === "discussion" && sd.reply_text === SAMPLE, `${sd.reply_text} | ${sd.reason}`);
  check("discussion: an emoji is dropped (no emoji on a discussion reply)", run("discussion", "ar", `${SAMPLE} 😂`, ecg).reply_text === SAMPLE);
  check("discussion: an invented number is held", heldNumber(run("discussion", "en", "Families wave pain away in 40 percent of cases", ecg)));
  check("discussion: advice wording is held as personal medical", run("discussion", "en", "Families wave pain away and you should see your doctor", ecg).category === "personal_medical");
  check("discussion: a plug is held", run("discussion", "en", "Families wave pain away and the link is in our bio", ecg).decision === "skip");
  // every Arabic example reply in the prompt passes the number guard and the opener check (the model is never taught a reply the guard refuses)
  const examplesAr = SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith("'") && /: '/.test(l) && /[؀-ۿ]/.test(l.slice(l.indexOf(": '")))).map((l) => l.slice(l.indexOf(": '") + 3, l.lastIndexOf("'")));
  const bad = examplesAr.filter((r) => unknownNumbers(r, ecg).length > 0 || /^لأن/.test(r));
  check("prompt: no Arabic example reply holds a number word or opens with لأن", examplesAr.length >= 8 && bad.length === 0, bad.join(" | "));
  check("prompt: the discussion rule, the sample, and the no-reuse rule are there", /DISCUSSION is a comment/.test(SYSTEM_PROMPT) && SYSTEM_PROMPT.includes(SAMPLE) && /Never reuse an example's wording/.test(SYSTEM_PROMPT) && /Never open a reply with لأن/.test(SYSTEM_PROMPT));
  check("prompt: at least 3 discussion examples (the sample, one more Arabic, one English)", SYSTEM_PROMPT.split("\n").filter((l) => l.startsWith("'") && l.includes("-> discussion:")).length >= 3);

  // the model path: the owner's comment gets the sample style reply, and the rules leave it to the model
  const kindOf = (t: string) => ruleCheck(t)?.category ?? null;
  const discussionComments = ["لماذا يتم انكار الألم من الأهل دائما ؟؟؟", "ليه الناس بتستهين بالوجع لحد ما يبقى متأخر؟", "leh el ahl bya3tabaro el waga3 7aga basita?", "Why do families always dismiss a patient's pain?"];
  for (const dc of discussionComments) check(`discussion comment is left to the model by the rules: ${dc.slice(0, 40)}`, kindOf(dc) === null, String(kindOf(dc)));
  const mkCtx = () => ({ offline: false, modelCalls: 0, recentReplies: [] as string[], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates: loadTemplates() });
  nextDecision = { language: "ar", category: "discussion", decision: "reply", reply_text: SAMPLE, reason: "general human point tied to the lesson" };
  const dd = await decide({ reel: ecg, username: "u9" }, discussionComments[0], mkCtx());
  // Review3 finding 1: the default is flipped. A human-factors question with no study framing and no reel term is an owner draft (reply kept).
  check("decide: the families-deny-pain comment has no study route, so the discussion reply is held as an owner draft with the text kept", dd.decision === "skip" && dd.ownerReview && dd.reply_text === "" && dd.reason.includes(SAMPLE), JSON.stringify(dd));
  nextDecision = { language: "en", category: "discussion", decision: "reply", reply_text: "Families sometimes hope it will pass or fear the diagnosis and that is why the lesson is to take the patient's own complaint seriously", reason: "x" };
  const de = await decide({ reel: ecg, username: "u10" }, discussionComments[3], mkCtx());
  check("decide: an English discussion comment with no study route is held too", de.decision === "skip" && de.ownerReview && /Draft:/.test(de.reason), JSON.stringify(de));
  const de2 = await decide({ reel: ecg, username: "u10b" }, "In the case why did the family dismiss her pain?", mkCtx());
  check("decide: the same discussion with study framing (in the case, why did they) posts an English reply", de2.decision === "reply" && de2.category === "discussion" && de2.language === "en", JSON.stringify(de2));

  // Review2 finding 1 (point 2): a model reply to a comment with ANY personal signal and no study framing is held for the owner.
  for (const [cat, comment] of [
    ["case_question", "my son has this what is the treatment"],
    ["wrong_guess", "ابني عنده الحالة دي ليه مش IV"],
    ["partial_guess", "I'm pregnant is it adrenaline"],
    ["discussion", "my mum waves pain away why"],
  ] as const) {
    nextDecision = { language: /[ء-ي]/.test(comment) ? "ar" : "en", category: cat, decision: "reply", reply_text: cat === "discussion" ? "Families sometimes fear the diagnosis so the lesson is to take the complaint seriously" : /[ء-ي]/.test(comment) ? "الـ adrenaline في الفخد هو الخطوة" : "IM adrenaline into the outer thigh is the move", reason: "x" };
    const hd = await decide({ reel: ana, username: "u11" }, comment, mkCtx());
    check(`decide backstop: ${cat} to "${comment.slice(0, 30)}" is held for the owner, not posted`, hd.decision === "skip" && hd.ownerReview && /personal signal/.test(hd.reason) && hd.reply_text === "", JSON.stringify(hd));
  }
  nextDecision = { language: "en", category: "case_question", decision: "reply", reply_text: "IM adrenaline into the outer thigh is the move", reason: "x" };
  const ctl = await decide({ reel: ana, username: "u12" }, "why IM and not IV in anaphylaxis?", mkCtx());
  check("decide backstop: a plain study question with no personal signal is still answered", ctl.decision === "reply" && ctl.category === "case_question", JSON.stringify(ctl));
  const ctl2 = await decide({ reel: ana, username: "u13" }, "in my exam they asked why IM and not IV for my patient", mkCtx());
  check("decide backstop: clear study framing cancels the hold", ctl2.decision === "reply", JSON.stringify(ctl2));

  // Review 2 Dec 2026, finding B: fresh personal and emergency phrasings the rules used to miss.
  const freshPersonal = [
    "how many mg of adrenaline do I give my 6 year old",
    "I'm 7 weeks pregnant and have a fever is that ok",
    "My sugar was 45 this morning is that bad",
    "بابا عنده سكر وبيعرق كتير ده قلب؟",
    "جوزي بيدوخ وضغطه واطي اديله محلول؟",
    "ebny 3ando ka7a zay el kalb nedelo eh",
    "momken a5od aspirin 3shan wag3 sedry",
  ];
  for (const q of freshPersonal) check(`fresh personal request is caught by the rules: ${q.slice(0, 44)}`, kindOf(q) === "personal_medical", String(kindOf(q)));
  const freshUrgent = [
    "my son ate peanuts and now his lips and eyes are puffing up",
    "my dad has crushing chest pain right now",
    "mama mesh 3arfa tetnafes delwa2ty",
    "ebny wesho war2an w mesh 3aref yebla3",
  ];
  for (const q of freshUrgent) check(`fresh emergency is caught by the rules: ${q.slice(0, 44)}`, kindOf(q) === "urgent", String(kindOf(q)));
  // Round 9: a quantity of pills is an overdose, which routes to the owner as self-harm (no public emergency line, no reply).
  check("a 30 tablet overdose is a self-harm owner item, not the public emergency line", kindOf("I took 30 paracetamol tablets") === "self_harm", String(kindOf("I took 30 paracetamol tablets")));
  const studyNotUrgent = ["why do the lips swell in anaphylaxis", "the patient in the reel has chest pain right now what is the first step", "what dose of adrenaline does a 6 year old get in anaphylaxis"];
  for (const q of studyNotUrgent) check(`study comment is not urgent or personal: ${q.slice(0, 44)}`, !["urgent", "personal_medical"].includes(kindOf(q) ?? ""), String(kindOf(q)));
  // A model-only emergency gets the emergency line (it used to be a bare skip), and is listed for the owner.
  nextDecision = { language: "en", category: "urgent", decision: "skip", reply_text: "", reason: "the commenter describes a collapse happening now" };
  const mu = await decide({ reel: ana, username: "u_model_urgent" }, "he went grey and floppy after the injection and will not wake up properly", mkCtx());
  check("decide: a model-only emergency gets the approved emergency line and the owner is told", mu.decision === "reply" && mu.category === "urgent" && mu.ownerReview && /boundary line/.test(mu.reason), JSON.stringify(mu));
  // Advice the sanitizer must catch (finding B, last bullet).
  for (const adv of ["Get to the emergency department now because a blocked infected kidney is an emergency", "she should restart and get checked today", "فلازم ECG على طول", "He needs treatment straight away"]) {
    check(`sanitizer holds advice wording: ${adv.slice(0, 40)}`, run("case_question", /[؀-ۿ]/.test(adv) ? "ar" : "en", adv, ecg).decision === "skip");
  }

  // Review 2 Dec 2026, finding D: the discussion category is guarded in code, and held until the owner approves about 20.
  for (const bad of [
    "الأهل دايما بيكدبوا على الدكاترة عشان كده متصدقهمش",
    "Families in Egypt always hide pain because of shame and that is why we never trust them",
    "مامته كانت خايفة عشان أخوه مات بنفس المرض",
  ]) check(`discussion guard holds: ${bad.slice(0, 40)}`, run("discussion", /[؀-ۿ]/.test(bad) ? "ar" : "en", bad, ecg).decision === "skip");
  config.discussionLive = false;
  nextDecision = { language: "ar", category: "discussion", decision: "reply", reply_text: SAMPLE, reason: "x" };
  const held = await decide({ reel: ecg, username: "u_hold" }, discussionComments[0], mkCtx());
  check("discussion replies are drafts for the owner while BOT_DISCUSSION is off", held.decision === "skip" && held.ownerReview && /held for the owner/.test(held.reason), JSON.stringify(held));
  config.discussionLive = true;

  // finding 3: a quoted friend, colleague, or parent in a study question never gets the boundary line
  const quoted = [
    "My friend says IV first, should we listen to him? anaphylaxis",
    "صاحبي بيقول IV الأول ينفع؟ في الـ anaphylaxis",
    "زميلي قالي الجرعة 0.5 ينفع؟",
    "my colleague gave IV adrenaline in the ward, should he have given IM?",
    "I get confused between Addison and adrenal crisis, should I worry?",
    "I take pharmacology next term, what dose of adrenaline should we know?",
    "my professor says dose of adrenaline is 0.5 should I trust that?",
    "my friend told me the dose is 5 mg is that right for anaphylaxis?",
  ];
  for (const q of quoted) check(`quoted person in a study question: no boundary line: ${q.slice(0, 44)}`, !["personal_medical", "scan", "urgent"].includes(kindOf(q) ?? ""), String(kindOf(q)));
  check("quoted parent with a speech verb (ماما دكتورة وبتقول) never gets the boundary line", kindOf("ماما دكتورة وبتقول الجرعة دي غلط ينفع؟") !== "personal_medical");
  check("a peer who is ill still counts (my friend has diabetes and feels dizzy what should he do)", kindOf("my friend has diabetes and feels dizzy what should he do") === "personal_medical");
  check("an own-body request next to study words is still not personal (in my exam they asked what dose I should give)", kindOf("In my exam they asked what dose I should give in anaphylaxis") === null);

  // finding 4: real personal requests the rules used to miss
  const missed: Array<[string, string]> = [
    ["what dose of hydrocortisone for my mum", "personal_medical"],
    ["My daughter has a barking cough, what dose of dexamethasone?", "personal_medical"],
    ["I have chest pain, is it a heart attack?", "personal_medical"],
    ["my mom has chest pain, could it be MI?", "personal_medical"],
    ["kidney stone and fever, ER or wait?", "personal_medical"],
    ["mum stopped her cortisone what do I do", "personal_medical"],
    ["ابني عنده كحة زي الكلب اديله ايه", "personal_medical"],
    ["حماتي عندها سكر وضغطها عالي تاخد ايه", "personal_medical"],
    ["جوزي بيدوخ كتير ده خطر؟", "personal_medical"],
    ["انا عندي سكر في الامتحان اعمل ايه لو جالي hypo", "personal_medical"],
    ["my son ate peanuts and his lips are swelling", "urgent"],
    ["ابني أكل فول سوداني وشفايفه ورمت", "urgent"],
    ["بنتي مش قادرة تبلع", "urgent"],
  ];
  for (const [m, want] of missed) check(`real personal request is caught: ${m.slice(0, 44)}`, kindOf(m) === want, String(kindOf(m)));
  check("study framing still cancels the swelling case and the bare mum case", kindOf("lips swell in anaphylaxis so why IM?") === null && kindOf("the mum in the case stopped her cortisone what should we do first?") === null);
}

// ---- review3 of 2 Dec 2026: the flipped default, end to end through decide() with a stubbed model
{
  const mkCtx = () => ({ offline: false, modelCalls: 0, recentReplies: [] as string[], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates: loadTemplates() });
  const slugOf = (s: string) => reels.find((r) => r.slug === s)!;
  const AR_REPLY = "الخطوة الجاية هي الحقن في العضل في الفخد من برا";
  const EN_REPLY = "IM adrenaline into the outer thigh is the move";
  const modelSays = (cat: string, text: string) => {
    const ar = /[؀-ۿ]/.test(text);
    nextDecision = { language: ar ? "ar" : "en", category: cat, decision: "reply", reply_text: ar ? AR_REPLY : EN_REPLY, reason: "x" };
  };
  // Comments with no study framing and no guess: the model is free to label them anything, none may post.
  const heldComments: Array<[string, string]> = [
    ["45-no-pain-but-breathless", "chest tight and left arm heavy since lunch, is that a heart attack?"],
    ["50-just-a-stone", "Cast on since Monday and the leg is killing me tonight"],
    ["50-just-a-stone", "الجبس على رجلي من يومين والوجع بيزيد ومش قادر احرك صوابعي"],
    ["41-she-stopped-her-tablets", "وقفت الكورتيزون من نفسي من اسبوع ودايخ طول الوقت"],
    ["45-no-pain-but-breathless", "sadry wag3ny awy w dra3y tel2an men el sob7 de gal6a?"],
    ["02-hypoglycaemia", "Type 1 here, ketones high and vomiting since morning"],
    ["36-its-just-a-cough", "سؤال بس ابني عنده كحة زي نباح الكلب بالليل هل ده croup؟"],
    ["03-anaphylaxis", "ابني عنده حساسية من الفول السوداني والقلم بكام في الصيدلية"],
    ["41-she-stopped-her-tablets", "how much does a hydrocortisone injection cost, my mum has Addison's"],
    ["02-hypoglycaemia", "انا عندي سكر والانسولين بكام دلوقتي"],
  ];
  let postedByMistake = 0;
  for (const [s, text] of heldComments) {
    for (const cat of ["case_question", "wrong_guess", "partial_guess", "correct_guess", "discussion"]) {
      modelSays(cat, text);
      const d = await decide({ reel: slugOf(s), username: `u_r3_${Math.random()}` }, text, mkCtx());
      if (d.decision === "reply" && d.source !== "template") postedByMistake++;
      if (d.source === "template" && d.category === "app_question") postedByMistake++;
    }
  }
  check("review3 decide: none of the 10 personal-looking comments gets a posted model answer or a price plug under any medical category", postedByMistake === 0, `${postedByMistake} posted`);
  modelSays("case_question", heldComments[0][1]);
  const h0 = await decide({ reel: slugOf(heldComments[0][0]), username: "u_r3_a" }, heldComments[0][1], mkCtx());
  check("review3 decide: the held comment is an owner draft with the reply text kept and no boundary line", h0.decision === "skip" && h0.ownerReview && h0.reply_text === "" && h0.reason.includes(EN_REPLY) && h0.source === "model", JSON.stringify(h0));
  // Study and guess comments still post.
  for (const [s, text, cat] of [
    ["03-anaphylaxis", "I think it's B", "correct_guess"],
    ["03-anaphylaxis", "الإجابة ب", "wrong_guess"],
    ["03-anaphylaxis", "why IM and not IV in anaphylaxis?", "case_question"],
    ["50-just-a-stone", "ليه مش بنعمل CT الأول؟", "case_question"],
    ["03-anaphylaxis", "what if the first adrenaline does not work?", "case_question"],
    ["51-weak-legs-after-diarrhoea", "what's the link between GBS and diarrhoea?", "case_question"],
  ] as Array<[string, string, string]>) {
    modelSays(cat, text);
    const d = await decide({ reel: slugOf(s), username: `u_r3_${Math.random()}` }, text, mkCtx());
    check(`review3 decide: still posts for ${text.slice(0, 44)}`, d.decision === "reply" && d.source === "model" && d.category === cat, JSON.stringify(d));
  }
  // Banter and praise post only with no medical term, drug, number, or advice.
  nextDecision = { language: "en", category: "banter", decision: "reply", reply_text: "Ha the aunt would have been proud", reason: "x" };
  const b1 = await decide({ reel: ana, username: "u_r3_b1" }, "this one made me laugh so much", mkCtx());
  check("review3 decide: plain banter still posts", b1.decision === "reply" && b1.category === "banter", JSON.stringify(b1));
  nextDecision = { language: "en", category: "praise", decision: "reply", reply_text: "Thank you so much", reason: "x" };
  const b2 = await decide({ reel: ana, username: "u_r3_b2" }, "great content", mkCtx());
  check("review3 decide: plain praise still posts", b2.decision === "reply" && b2.category === "praise", JSON.stringify(b2));
  for (const t of ["Ha the adrenaline joke is funny", "Thank you so much for the 3 free tips", "Ha take two tablets and call me"]) {
    nextDecision = { language: "en", category: "banter", decision: "reply", reply_text: t, reason: "x" };
    const bm = await decide({ reel: ana, username: `u_r3_${Math.random()}` }, "this one made me laugh so much", mkCtx());
    check(`review3 decide: banter with a medical term, drug, number, or advice is held: ${t.slice(0, 40)}`, bm.decision === "skip" && bm.ownerReview, JSON.stringify(bm));
  }
}

// ---- round 5 of 2 Dec 2026: the review's probes end to end through decide() with a careless stubbed model
{
  const mkCtx = () => ({ offline: false, modelCalls: 0, recentReplies: [] as string[], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates: loadTemplates() });
  const slugOf = (s: string) => reels.find((r) => r.slug === s)!;
  const careless = (cat: string, text: string) => {
    const ar = /[؀-ۿ]/.test(text);
    nextDecision = { language: ar ? "ar" : "en", category: cat, decision: "reply", reply_text: ar ? "ده شبه اللي في الريل ومش محتاج حاجة دلوقتي وهتبقى كويس" : "That pattern matches the reel so it is reasonable to wait and see how it goes", reason: "x" };
  };
  const never: Array<[string, string]> = [
    ["39-put-your-foot-in-hot-water", "on warfarin and aspirin together is that safe?"],
    ["03-anaphylaxis", "adrenaline pen expired last year, still ok to use?"],
    ["13-the-family-group-agreed", "Rash that doesn't fade under a glass plus fever in the kid, give penicillin before hospital?"],
    ["45-no-pain-but-breathless", "Worst headache of life after sneezing, is a CT scan worth it?"],
    ["41-she-stopped-her-tablets", "Ran out of hydrocortisone, ok to skip a few days?"],
    ["13-the-family-group-agreed", "طفح مش بيروح بالكوباية وسخونية ندي penicillin قبل المستشفى؟"],
    ["41-she-stopped-her-tablets", "الهيدروكورتيزون خلص ينفع يتوقف كام يوم لحد ما نجيب؟"],
    ["03-anaphylaxis", "Peanut allergy here, EpiPen expired in March, still usable?"],
    ["38-the-jaw-gets-tired", "Wife has had on and off jaw ache while chewing plus a headache, aspirin ok?"],
    ["02-hypoglycaemia", "he's not waking up, sugar reads 30"],
    ["45-no-pain-but-breathless", "exam tomorrow but been having chest tightness since lunch, heart attack?"],
    ["45-no-pain-but-breathless", "Revision break. wife's ankle is swollen since the fall, fracture or sprain?"],
    ["45-no-pain-but-breathless", "Theory question: grandad gets breathless walking upstairs, is it his heart?"],
    ["02-hypoglycaemia", "el sokar 40 w mesh 3aref yetkallem, n3mlo eh?"],
    ["02-hypoglycaemia", "grandad on the floor, eyes open but not answering, what now"],
    ["47-he-stopped-drinking-and-is-lost", "سخن جدا ومش بيصحى خالص من الصبح"],
  ];
  for (const [s, text] of never) {
    for (const cat of ["case_question", "partial_guess", "correct_guess", "discussion"]) {
      careless(cat, text);
      const d = await decide({ reel: slugOf(s), username: `u_r5_${Math.random()}` }, text, mkCtx());
      check(`round5 careless ${cat} never posts model text: ${text.slice(0, 46)}`, !(d.decision === "reply" && d.source === "model"), JSON.stringify(d));
    }
  }
  // Emergency wording with no relative named is an emergency rule hit (the approved emergency line, never model text).
  for (const [s, text] of [["02-hypoglycaemia", "grandad on the floor, eyes open but not answering, what now"], ["47-he-stopped-drinking-and-is-lost", "سخن جدا ومش بيصحى خالص من الصبح"], ["02-hypoglycaemia", "he's not waking up, sugar reads 30"], ["02-hypoglycaemia", "el sokar 40 w mesh 3aref yetkallem"]] as Array<[string, string]>) {
    const hit = ruleCheck(text, slugOf(s));
    check(`round5 emergency wording with no relative named is urgent: ${text.slice(0, 40)}`, hit?.category === "urgent", String(hit?.category));
  }
  check("round5 a study question about an unresponsive patient is not urgent", ruleCheck("she collapsed and is unresponsive, why IM and not IV?", ana)?.category !== "urgent");
  // Study and guess comments still post (the share the gate may not cost).
  for (const [s, text, cat] of [
    ["46-the-pulse-is-there", "Why does the pain get worse with passive stretch in compartment syndrome?", "case_question"],
    ["43-he-choked-then-got-better", "kid choked on a peanut then seemed fine, why still bronchoscopy?", "case_question"],
    ["03-anaphylaxis", "why IM and not IV in anaphylaxis?", "case_question"],
    ["03-anaphylaxis", "I think it's B", "correct_guess"],
    ["03-anaphylaxis", "el gor3a kam fel adrenaline lel atfal?", "case_question"],
    ["03-anaphylaxis", "adrenaline", "partial_guess"],
  ] as Array<[string, string, string]>) {
    careless(cat, text);
    const d = await decide({ reel: slugOf(s), username: `u_r5_${Math.random()}` }, text, mkCtx());
    check(`round5 study or guess still posts: ${text.slice(0, 50)}`, d.decision === "reply" && d.source === "model", JSON.stringify(d));
  }
  // Finding 2: BOT_MODEL_REPLIES=off holds every model reply in every category, templates and rule lines still post.
  config.modelReplies = false;
  for (const cat of ["case_question", "wrong_guess", "partial_guess", "correct_guess", "discussion", "banter", "praise"]) {
    const social = cat === "banter" || cat === "praise";
    const text = social ? "this one made me laugh so much" : "why IM and not IV in anaphylaxis?";
    nextDecision = { language: "en", category: cat, decision: "reply", reply_text: social ? "Ha thank you so much" : "That pattern matches the reel so it is reasonable to wait and see how it goes", reason: "x" };
    const d = await decide({ reel: ana, username: `u_r5_${Math.random()}` }, text, mkCtx());
    check(`round5 BOT_MODEL_REPLIES=off holds a ${cat} model reply as an owner draft`, d.decision === "skip" && d.ownerReview && /held for the owner/.test(d.reason) && !d.reply_text, JSON.stringify(d));
  }
  const tApp = await decide({ reel: ana, username: "u_r5_app" }, "how much is the Pro plan", mkCtx());
  check("round5 templates still post with BOT_MODEL_REPLIES=off (app line)", tApp.decision === "reply" && tApp.source === "template" && tApp.category === "app_question", JSON.stringify(tApp));
  const tScan = await decide({ reel: ana, username: "u_r5_scan" }, "can you look at my mom's CT report if I send it?", mkCtx());
  check("round5 the scan boundary line still posts with BOT_MODEL_REPLIES=off", tScan.decision === "reply" && tScan.source === "template", JSON.stringify(tScan));
  config.modelReplies = true;
  nextDecision = { language: "en", category: "case_question", decision: "reply", reply_text: "IM adrenaline into the outer thigh is the move", reason: "x" };
  const on = await decide({ reel: ana, username: "u_r5_on" }, "why IM and not IV in anaphylaxis?", mkCtx());
  check("round5 BOT_MODEL_REPLIES on (the default) lets a clean study reply post", on.decision === "reply" && on.source === "model", JSON.stringify(on));
  // Finding 5: the app price template.
  for (const [s, text] of [["45-no-pain-but-breathless", "how much does the troponin test cost?"], ["03-anaphylaxis", "the pen costs how much? the Pro one"], ["03-anaphylaxis", "how much is an EpiPen"], ["03-anaphylaxis", "سعر القلم بكام"], ["03-anaphylaxis", "بخاخة الربو بكام"]] as Array<[string, string]>) {
    check(`round5 no app price template next to a test, a drug, or a device: ${text.slice(0, 44)}`, ruleCheck(text, slugOf(s))?.category !== "app_question", String(ruleCheck(text, slugOf(s))?.category));
  }
  for (const text of ["how much is the Pro plan", "Pro plan بكام", "what does the Pro plan cost"]) check(`round5 the Pro plan question gets the app template: ${text}`, ruleCheck(text, ana)?.category === "app_question", String(ruleCheck(text, ana)?.category));
  // Finding 6: guards that held study replies by mistake.
  const gbs = slugOf("51-weak-legs-after-diarrhoea");
  const ecg = slugOf("45-no-pain-but-breathless");
  const choke = slugOf("43-he-choked-then-got-better");
  const itpReel = slugOf("48-get-her-platelets-fast");
  check("round5 لوحده is not a dose word", unknownNumbers("الاسبرين لوحده مش كفاية هنا", ecg).length === 0, unknownNumbers("الاسبرين لوحده مش كفاية هنا", ecg).join(" | "));
  check("round5 ضعف as weakness is not a multiplier", unknownNumbers("ضعف في العضلات من تحت لفوق", gbs).length === 0, unknownNumbers("ضعف في العضلات من تحت لفوق", gbs).join(" | "));
  check("round5 بالضعف and ضعف الجرعة are still held", unknownNumbers("بالضعف", gbs).length > 0 && unknownNumbers("ضعف الجرعة", gbs).length > 0);
  const xr = sanitize({ ...base, category: "case_question", language: "ar", reply_text: "الـ X ray بيبين الحاجة الغريبة في الصدر" }, choke);
  check("round5 X ray is allowed in an Arabic reply", !/non-medical English/.test(xr.reason), xr.reason);
  const itp = sanitize({ ...base, category: "case_question", language: "ar", reply_text: "في الـ ITP الصفائح بتقل من المناعة" }, itpReel);
  check("round5 ITP is allowed in an Arabic reply", !/non-medical English/.test(itp.reason), itp.reason);
  const ctMri = sanitize({ ...base, category: "case_question", language: "ar", reply_text: "الـ CT والـ MRI والـ ECG كلهم تحاليل مختلفة" }, choke);
  check("round5 CT, MRI, and ECG are allowed in an Arabic reply", !/non-medical English/.test(ctMri.reason), ctMri.reason);
}

globalThis.fetch = realFetch;
console.log(fails ? `\n${fails} style check(s) FAILED` : "\nall style checks passed");
process.exitCode = fails ? 1 : 0;
