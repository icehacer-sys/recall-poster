// Offline tests for campaigns.json and its validator (SPEC.md section 2).
// Run: npx tsx dm-webhook/test/campaigns-test.ts (from the repo root)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dmKeywordIn } from "../../comments/src/keywords.ts";
import {
  MAX_BUTTONS,
  YEAR_CHOICES,
  bare,
  bytes,
  chars,
  keywordMatches,
  linkButtons,
  loadCampaigns,
  extraLinkDisplays,
  matchComment,
  matchDm,
  matchKeyword,
  pickVariant,
  styleProblems,
  usablePublicReplies,
} from "../supabase/functions/ig-dm-webhook/campaigns.ts";
import { campaignWith, seedCampaigns } from "./fakes.ts";

let fails = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passes++;
  else fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}
/** A campaign built from the clinical seed with its own id, keyword, scope, and priority (for the priority tests). */
function campaignRaw(id: string, keywords: string[], media: "all" | string[], priority: number): Record<string, any> {
  const c = (seedCampaigns() as { campaigns: Record<string, any>[] }).campaigns[0];
  return { ...structuredClone(c), id, keywords, scope: { media }, priority };
}
const errorsOf = (raw: unknown) => loadCampaigns(raw).errors;
const rejects = (name: string, patch: (c: Record<string, any>) => void, needle: string) => {
  const errs = errorsOf(campaignWith(patch));
  check(name, errs.some((e) => e.includes(needle)), JSON.stringify(errs));
};

// ---- the seed file
// The real repo file (fakes.seedCampaigns() turns it into a link-mode fixture for the handler tests).
const seed = loadCampaigns(JSON.parse(readFileSync(new URL("../campaigns.json", import.meta.url), "utf8")));
check("campaigns.json loads with no errors", seed.errors.length === 0, JSON.stringify(seed.errors));
const clinical = seed.campaigns[0];
const k30 = seed.campaigns[1];
const recall = seed.campaigns[2];
check("the seed has three campaigns: clinical (gate, active), 30k (gate, inactive, priority 10), and recall (gate, active, priority 0)", seed.campaigns.length === 3 && clinical?.id === "clinical" && clinical.mode === "gate" && clinical.active && clinical.priority === 0 && k30?.id === "30k" && k30.mode === "gate" && !k30.active && k30.priority === 10 && recall?.id === "recall" && recall.mode === "gate" && recall.active && recall.priority === 0 && recall.scope.media === "all" && recall.match === "bare");
check("the 30k seed: scope all, bare match, keywords 30k and 30ك, voice note as clinical", k30.scope.media === "all" && k30.match === "bare" && k30.keywords.join() === "30k,30ك" && k30.voice_note_url === clinical.voice_note_url && k30.texts.follow_retry === clinical.texts.follow_retry);
check("the 30k seed texts are the owner's approved lines (17 Dec 2026)", k30.public_replies.join("|") === "عينك حلوة وبعتنالك على الخاص 👀|خدت بالك من الورقة وبعتنالك على الخاص 👀|شوف رسايلك في حاجة مستنياك 👀" && k30.opener.text === "عينك حلوة 👀\nلو عايز الهدية تابع @recallengine وابعتلي تم وهبعتهالك على طول" && k30.opener.quick_reply === "تم ✅" && k30.opener.style === "text" && k30.link.text === "مبروك 🎉\nده كود 30K بخصم 30% على أي اشتراك\nوالكود شغال 3 أيام بس" && k30.followup.delay_minutes === 180 && k30.followup.text === "الكود لسه شغال ومتبقيلك يومين ⏳" && k30.followup.only_if_not_clicked === false);
check("the 30k seed buttons: pricing, then clinical (two in all)", linkButtons(k30, k30.link.url).map((b) => `${b.title}|${b.url}`).join() === "افتح الاشتراكات|https://recallengine.app/pricing,افتح الـ clinical|https://recallengine.app/clinical" && extraLinkDisplays(k30).join() === "recallengine.app/clinical");
check("the seed DM holds {link} once in place of the URL", clinical.private_reply.split("{link}").length === 2 && clinical.private_reply.includes("شكرا إنك كتبت clinical") && clinical.private_reply.includes("في سنة كام") && !clinical.private_reply.includes("http"));
check("the seed link is recallengine.app/clinical and shows without the scheme", clinical.link.url === "https://recallengine.app/clinical" && clinical.link.display === "recallengine.app/clinical");
check("the seed quick reply and the follow retry ask for «تم»", clinical.opener.quick_reply === "تم ✅" && clinical.texts.follow_retry === "لسه مش ظاهرلي إنك متابع جرب تاني وابعتلي تم 🙂");
check("the seed texts are the owner's approved lines (16 Dec 2026)", clinical.private_reply.split("\n").length === 7 && clinical.opener.text.split("\n").length === 3 && clinical.link.text.startsWith("تسلم 🙏\n") && clinical.public_replies.every((r) => r.endsWith("💙")));
check("the seed button is «افتح الـ clinical» (17 characters)", clinical.link.button === "افتح الـ clinical" && chars(clinical.link.button) === 17);
check("the seed opener is short, one emoji, one question, and no URL", chars(clinical.opener.text) <= 120 && !/https?:/.test(clinical.opener.text));
check("the seed has 3 to 5 public replies", clinical.public_replies.length >= 3 && clinical.public_replies.length <= 5);
check("no seed text has an em or en dash", !/[–—]/.test(JSON.stringify(seedCampaigns())));

// ---- the rules
rejects("a button title over 20 characters is rejected", (c) => (c.link.button = "افتح الـ clinical skills"), "20-character title limit");
rejects("a quick-reply title over 20 characters is rejected", (c) => (c.opener.quick_reply = "تابعت خلاص يا جماعة ✅✅"), "20-character title limit");
check("every year quick reply fits in 20 characters", YEAR_CHOICES.every((y) => chars(y.title) <= 20) && YEAR_CHOICES.length === 7);
rejects("a message over 1000 bytes is rejected", (c) => (c.link.text = "ا".repeat(501)), "1000-byte limit");
check("1000 bytes is about 500 Arabic letters", bytes("ا".repeat(500)) === 1000);
rejects("the private reply is measured with the display link filled in", (c) => (c.private_reply = "ا".repeat(490) + "{link}"), "1000-byte limit");
rejects("a variant's text is held to the same limit", (c) => (c.variants = [{ id: "A", weight: 50, link_text: "ب".repeat(600) }]), "1000-byte limit");
rejects("a first message over 120 characters is rejected", (c) => (c.opener.text = "أهلا " + "ا".repeat(120)), "120-character first-message limit");
rejects("a first message with 2 emoji is rejected", (c) => (c.opener.text = "أهلا 👋 تابعنا 🔔"), "at most 1");
rejects("a first message with 2 questions is rejected", (c) => (c.opener.text = "أهلا؟ عايز اللينك؟"), "questions, at most 1");
rejects("a first message with a link is rejected", (c) => (c.opener.text = "خد اللينك https://x.example"), "must not carry a link");
// ---- owner style rules (16 Dec 2026): each is mutation-checked
const everyText: Array<[string, (c: Record<string, any>, t: string) => void]> = [
  ["private_reply", (c, t) => (c.private_reply = `${t}\n{link}`)],
  ["opener.text", (c, t) => (c.opener.text = t)],
  ["link.text", (c, t) => (c.link.text = t)],
  ["public reply", (c, t) => (c.public_replies[0] = t)],
  ["follow_retry", (c, t) => (c.texts.follow_retry = t)],
  ["soft_follow_ask", (c, t) => (c.texts.soft_follow_ask = t)],
  ["opt_out_confirm", (c, t) => (c.texts.opt_out_confirm = t)],
  ["year_question", (c, t) => (c.texts.year_question = t)],
  ["follow-up text", (c, t) => (c.followup.text = t)],
  ["variant link_text", (c, t) => (c.variants = [{ id: "A", weight: 50, link_text: t }])],
];
for (const [where, put] of everyText) {
  rejects(`style: an ASCII comma in ${where} is rejected`, (c) => put(c, "أهلا, تعالى"), "has a comma");
  rejects(`style: an Arabic comma in ${where} is rejected`, (c) => put(c, "أهلا، تعالى"), "has a comma");
  rejects(`style: a sentence period in ${where} is rejected`, (c) => put(c, "أهلا بيك. تعالى"), "has a period");
  rejects(`style: text after an emoji in ${where} is rejected`, (c) => put(c, "أهلا 👋 تعالى"), "after an emoji");
  rejects(`style: «دكتور» in ${where} is rejected`, (c) => put(c, "أهلا يا دكتور"), "دكتور");
  rejects(`style: «أنا مصطفى» in ${where} is rejected`, (c) => put(c, "أنا مصطفى صاحب الموقع"), "أنا مصطفى");
}
check("style: a period inside a domain, a URL, or an @handle is fine", styleProblems("روح recallengine.app/clinical أو https://recallengine.app/x?a=1.2 أو @recall.engine").length === 0, JSON.stringify(styleProblems("روح recallengine.app/clinical")));
check("style: the Arabic comma is caught on its own", styleProblems("أ،ب").length === 1 && styleProblems("a,b").length === 1);
check("style: emoji at the end of a line, several emoji, and a variation selector are fine", styleProblems("أهلا 👋\nتمام ✅🙏\nشكرا ❤\uFE0F").length === 0);
check("style: an emoji in the middle of a later line is caught", styleProblems("أهلا\nتمام ✅ وبعدين").length === 1);
check("style: «انا مصطفى» without the hamza and with tashkeel is caught too", styleProblems("انا مصطفى").length === 1 && styleProblems("أَنَا مُصْطَفَى").length === 1 && styleProblems("دُكْتُور").length === 1);
check("style: the word مصطفى alone is fine", styleProblems("شكرا مصطفى").length === 0);
rejects("link.display with a scheme is rejected", (c) => (c.link.display = "https://recallengine.app/clinical"), "link.display");
rejects("link.display missing is rejected", (c) => delete c.link.display, "link.display");
rejects("a private reply without {link} is rejected", (c) => (c.private_reply = "أهلا"), "{link} exactly once");
rejects("an unknown key is rejected (catches typos)", (c) => (c.keyword = ["x"]), 'unknown key "keyword"');
rejects("only 2 public replies are rejected (3 to 5)", (c) => (c.public_replies = c.public_replies.slice(0, 2)), "3 to 5");
rejects("a follow-up later than 22 hours is rejected", (c) => (c.followup.delay_minutes = 23 * 60), "1 to 1320");
rejects("a non-https link is rejected", (c) => (c.link.url = "http://x.example"), "https URL");
rejects("gate mode needs a public reply that does not promise the link", (c) => ((c.mode = "gate"), (c.public_replies = ["اللينك 1", "اللينك 2", "اللينك 3"])), "gate mode needs");
rejects("a voice note in a format Instagram does not send (mp3) is rejected", (c) => (c.voice_note_url = "https://cdn.example.com/voice.mp3"), ".aac, .m4a, .wav, or .mp4");
rejects("a voice note URL with no audio file name is rejected", (c) => (c.voice_note_url = "https://cdn.example.com/voice"), ".aac, .m4a, .wav, or .mp4");
check("a voice note as m4a, aac, wav, or mp4 (a query string allowed) loads", ["voice.m4a", "v.aac", "v.WAV", "v.mp4?v=2"].every((f) => errorsOf(campaignWith((c) => (c.voice_note_url = `https://cdn.example.com/${f}`))).length === 0));
check("a shortcode-scoped campaign matches the bot's forward only with that shortcode", (() => {
  const sc = loadCampaigns(campaignWith((c) => (c.scope = { media: ["DEx1y2z3abc"] }))).campaigns;
  return matchKeyword(sc, "clinical", "1790000000000001", "DEx1y2z3abc")?.id === "clinical" && matchKeyword(sc, "clinical", "1790000000000001") === null;
})());
check("at most 2 buttons: the link template has one", linkButtons(clinical, "https://x.example").length === 1 && MAX_BUTTONS === 2);
rejects("three buttons are rejected (link.extra_buttons plus the main one)", (c) => (c.link.extra_buttons = [{ title: "أ", url: "https://x.example/a" }, { title: "ب", url: "https://x.example/b" }]), "at most 2");
rejects("an extra button title over 20 characters is rejected", (c) => (c.link.extra_buttons = [{ title: "افتح الـ clinical skills", url: "https://x.example/a" }]), "20-character title limit");
rejects("an extra button with a non-https url is rejected", (c) => (c.link.extra_buttons = [{ title: "أ", url: "http://x.example" }]), "https URL");
rejects("an unknown key in an extra button is rejected", (c) => (c.link.extra_buttons = [{ title: "أ", url: "https://x.example/a", x: 1 }]), 'unknown key "x"');
check("one extra button loads and the template carries both", (() => {
  const c = loadCampaigns(campaignWith((x) => (x.link.extra_buttons = [{ title: "أ", url: "https://x.example/a" }]))).campaigns[0];
  return !!c && linkButtons(c, c.link.url).length === 2;
})());
rejects("priority must be a whole number", (c) => (c.priority = 1.5), "priority");
rejects("priority must not be text", (c) => (c.priority = "high"), "priority");
check("priority is optional and defaults to 0", clinical.priority === 0 && loadCampaigns(campaignWith((c) => (c.priority = 3))).campaigns[0].priority === 3);
check("notes keys starting with _ are allowed", errorsOf(campaignWith((c) => (c._why = "test"))).length === 0);
const two = seedCampaigns() as { campaigns: Record<string, any>[] };
two.campaigns.splice(1, 2); // only clinical, then a clone
two.campaigns.push({ ...structuredClone(two.campaigns[0]), id: "clinical2" });
check("two active campaigns claiming one keyword on the same posts are rejected", errorsOf(two).some((e) => e.includes("both claim")));
two.campaigns[1].keywords = ["osce"];
check("a second campaign with its own keyword is fine", errorsOf(two).length === 0, JSON.stringify(errorsOf(two)));
check("any error means no campaigns at all", loadCampaigns(campaignWith((c) => (c.mode = "both"))).campaigns.length === 0);
check("a broken file shape is rejected", errorsOf([]).length === 1 && errorsOf({ campaigns: "x" }).length === 1);

// ---- matching (normalised like comments/src/keywords.ts)
for (const s of ["clinical", "Clinical!!", "#clinical", "clinical 🔥", "كلينيكال", "  CLINICALS ", "clinical diagnosis first", "hello"]) {
  const ours = !!clinical.keywords.find((k) => keywordMatches(s, k, "bare"));
  check(`bare match agrees with keywords.ts for "${s}"`, ours === !!dmKeywordIn(s));
}
// The shared cases: the engine matcher here and the bot matcher (comments/src/selftest.ts) run the same file.
const cases = JSON.parse(readFileSync(fileURLToPath(new URL("./keyword-cases.json", import.meta.url)), "utf8")) as { match: string[]; no_match: string[] };
const engineHit = (s: string) => matchComment(seed.campaigns, s, "123456") === clinical;
for (const s of cases.match) {
  check(`shared: "${s}" starts the flow (engine and bot)`, engineHit(s) && dmKeywordIn(s) !== null, `engine ${engineHit(s)} bot ${dmKeywordIn(s)}`);
  check(`shared: the bot's keyword for "${s}" finds the engine campaign`, matchKeyword(seed.campaigns, dmKeywordIn(s) ?? "", "123456") === clinical);
}
for (const s of cases.no_match) check(`shared: "${s}" stays a normal comment (engine and bot)`, !engineHit(s) && dmKeywordIn(s) === null, `engine ${engineHit(s)} bot ${dmKeywordIn(s)}`);
check("a longer sentence is still caught by a DM (contains) match: «ابعتلي clinical skills»", matchDm(seed.campaigns, "ابعتلي clinical skills") === clinical);
check("a DM with a typo or the Arabic spelling matches too", matchDm(seed.campaigns, "عايز clincal") === clinical && matchDm(seed.campaigns, "ابعتلي كلنكال") === clinical);
check("bare() is the keywords.ts normalisation", bare("Clinical!! 🔥") === "clinical" && bare("كلينيكال.") === "كلينيكال");
check("contains: a whole word inside a sentence", keywordMatches("ابعتلي clinical لو سمحت", "clinical", "contains") && !keywordMatches("preclinicalstuff", "clinical", "contains"));
check("a comment matches by the campaign's rule", matchComment(seed.campaigns, "Clinical!", "123456") === clinical && matchComment(seed.campaigns, "clinical skills please", "123456") === null);
check("a DM matches as a whole word", matchDm(seed.campaigns, "ابعتلي clinical") === clinical && matchDm(seed.campaigns, "hello") === null);
check("the bot's keyword finds its campaign", matchKeyword(seed.campaigns, "clinicals", "123456") === clinical && matchKeyword(seed.campaigns, "osce", "123456") === null);
const scoped = loadCampaigns(campaignWith((c) => (c.scope = { media: ["1111111"] }))).campaigns;
check("a post-scoped campaign ignores other posts", matchComment(scoped, "clinical", "2222222") === null && matchComment(scoped, "clinical", "1111111") !== null);
check("link mode uses every public reply", usablePublicReplies({ ...clinical, mode: "link" }).length === 3);
check("gate mode (the live seed) drops the public reply that says the link is already in the messages", usablePublicReplies(clinical).length === 2);
const gate = loadCampaigns(campaignWith((c) => (c.mode = "gate"))).campaigns[0];
check("gate mode drops the 'link is in your messages' reply", usablePublicReplies(gate).length === 2 && usablePublicReplies(gate).every((r) => !r.includes("لينك")));
const ab = loadCampaigns(campaignWith((c) => (c.variants = [{ id: "A", weight: 50 }, { id: "B", weight: 50 }]))).campaigns[0];
const picks = Array.from({ length: 400 }, (_, i) => pickVariant(ab, `key${i}`)!.id);
check("variants: stable for a key and split by weight", pickVariant(ab, "k1")!.id === pickVariant(ab, "k1")!.id && picks.filter((p) => p === "A").length > 150 && picks.filter((p) => p === "B").length > 150);
check("no variants means none", pickVariant(clinical, "x") === null);

// ---- the 30k campaign and two keywords in one comment (owner, 17 Dec 2026)
const on = loadCampaigns(JSON.parse(readFileSync(new URL("../campaigns.json", import.meta.url), "utf8").replace('"id": "30k",\r\n      "active": false', '"id": "30k",\r\n      "active": true').replace('"id": "30k",\n      "active": false', '"id": "30k",\n      "active": true'))).campaigns;
const on30 = on[1];
check("the switched-on copy of the seed has 30k active", on.length === 3 && on30.active && on30.id === "30k", String(on30?.active));
const id = (list: typeof on, s: string) => matchComment(list, s, "123456")?.id ?? null;
for (const s of ["30K", "30k", "30 K", "٣٠k", "٣٠K", "30ك", "٣٠ك", "30K 🔥", "#30K", "ابعتلي 30K", "30K please", "30 K please", "send me 30k", "30K تم", "٣٠ك!!"]) check(`30k on: "${s}" goes to 30k`, id(on, s) === "30k", String(id(on, s)));
for (const s of ["clinical 30K", "30K clinical 🔥", "clinical ٣٠k", "كلينيكال 30ك", "30 K clinical", "ابعتلي clinical 30K", "clincal 30k"]) check(`30k on: "${s}" (both keywords) goes to 30k by priority`, id(on, s) === "30k", String(id(on, s)));
for (const s of ["clinical", "Clinical!!", "ابعتلي كلينيكال"]) check(`30k on: "${s}" still goes to clinical`, id(on, s) === "clinical");
for (const s of ["I got 30K views today", "30K followers", "300k", "3k", "30", "k30", "30kk", "clinical 30K skills", "30 K 30 K 30 K 30 K 30 K 30 K 30 K 30 K 30 K 30 K"]) check(`30k on: "${s}" is a normal comment`, id(on, s) !== "30k", String(id(on, s)));
check("30k on: a DM naming both keywords goes to 30k, a DM naming one goes to its own", matchDm(on, "ابعتلي clinical 30K")?.id === "30k" && matchDm(on, "ابعتلي clinical")?.id === "clinical" && matchDm(on, "ابعتلي 30 K")?.id === "30k");
check("30k on: the bot's forwarded keyword «30k» finds 30k and «clinical» finds clinical", matchKeyword(on, "30k", "123456")?.id === "30k" && matchKeyword(on, "30K", "123456")?.id === "30k" && matchKeyword(on, "clinical", "123456")?.id === "clinical");
check("30k off (the seed as shipped): «clinical 30K» and «30K clinical 🔥» go to clinical", id(seed.campaigns, "clinical 30K") === "clinical" && id(seed.campaigns, "30K clinical 🔥") === "clinical" && id(seed.campaigns, "ابعتلي clinical 30k") === "clinical");
check("30k off: «30K» alone and its spellings match nothing", ["30K", "30k", "30 K", "٣٠K", "30ك", "٣٠ك"].every((s) => id(seed.campaigns, s) === null));
check("30k off: a DM «30K» matches nothing and «clinical 30K» goes to clinical", matchDm(seed.campaigns, "30K") === null && matchDm(seed.campaigns, "clinical 30K")?.id === "clinical");
check("30k off: the bot's forwarded «30k» finds nothing", matchKeyword(seed.campaigns, "30k", "123456") === null);
check("priority: with equal priority a post-scoped campaign beats an all-posts one when a comment names both", (() => {
  const two = loadCampaigns({ campaigns: [campaignRaw("a", ["alpha"], "all", 0), campaignRaw("b", ["beta"], ["1111111"], 0)] });
  return two.errors.length === 0 && matchComment(two.campaigns, "alpha beta", "1111111")?.id === "b" && matchComment(two.campaigns, "alpha beta", "2222222")?.id === "a" && matchComment(two.campaigns, "alpha", "1111111")?.id === "a";
})());
check("priority: the higher priority wins even over a post-scoped campaign", (() => {
  const two = loadCampaigns({ campaigns: [campaignRaw("a", ["alpha"], "all", 5), campaignRaw("b", ["beta"], ["1111111"], 0)] });
  return two.errors.length === 0 && matchComment(two.campaigns, "beta alpha", "1111111")?.id === "a" && matchComment(two.campaigns, "beta", "1111111")?.id === "b";
})());
check("one comment gets one campaign: matchComment returns a single result", !Array.isArray(matchComment(on, "clinical 30K", "123456")));
// ---- the recall campaign (owner, 17 Dec 2026): the 20K reel's call to action
check("the recall seed: keywords, voice note, and the shared texts as clinical", recall.keywords.join() === "recall,recallengine,ريكول,ريكال,ريكوول,ريكل" && recall.voice_note_url === clinical.voice_note_url && recall.texts.follow_retry === clinical.texts.follow_retry && recall.texts.soft_follow_ask === clinical.texts.soft_follow_ask && recall.texts.opt_out_confirm === clinical.texts.opt_out_confirm && recall.followup.text === "" && recall.followup.delay_minutes === clinical.followup.delay_minutes);
check("the recall seed texts are the owner's approved lines", recall.opener.text === "أهلا 👋\nعايز لينك الموقع؟\nتابع @recallengine وابعتلي تم وهبعتهولك على طول" && recall.opener.quick_reply === "تم ✅" && recall.opener.style === "text" && recall.link.text === "تسلم 🙏\n\nاضغط على الزرار تحت وافتح Recall Engine\nوالـ Library كلها مفتوحة لك 7 أيام ببلاش من غير اشتراك" && recall.link.button === "افتح Recall Engine" && recall.link.display === "recallengine.app" && recall.link.url === "https://www.recallengine.app/signup?utm_source=instagram&utm_medium=dm&utm_campaign=20k_recall");
check("the recall seed: 3 public replies each ending in an emoji and 2 survive in gate mode", recall.public_replies.length === 3 && recall.public_replies.every((r) => r.endsWith("💙")) && usablePublicReplies(recall).length === 2);
check("the recall seed has no clinical-skills wording", !/clinical|كلينيكال/i.test(JSON.stringify(recall)));
for (const s of ["recall", "Recall", "ريكول", "ريكال", "ريكوول", "ريكل", "Recall 🔥", "عايز recall", "recall engine", "Recall Engine", "recallengine", "RecallEngine!!", "عايز Recall Engine", "recal", "recalll", "ابعتلي ريكول", "recall please", "recall @recallengine", "@recallengine recall", "recall 30K", "30K recall"]) check(`recall: "${s}" goes to recall`, id(seed.campaigns, s) === "recall", String(id(seed.campaigns, s)));
for (const s of ["@recallengine", "@RecallEngine", "@recallengine 🔥", "@recallengine @recallengine", "@recallengine تم", "@recallengine_x", "@friend recall", "I will recall it later", "recall the lecture", "recall engine is great", "recall is good", "ريكول مهم", "30K", "hello @recallengine"]) check(`recall: "${s}" does not go to recall`, id(seed.campaigns, s) !== "recall", String(id(seed.campaigns, s)));
check("recall: a bare @recallengine (a mention or tag) matches no campaign and no DM", ["@recallengine", "@RecallEngine", "@recallengine 🔥"].every((s) => id(seed.campaigns, s) === null && matchDm(seed.campaigns, s) === null));
check("recall: «clinical recall» in either order matches exactly one campaign (clinical: first of two equal priorities)", id(seed.campaigns, "clinical recall") === "clinical" && id(seed.campaigns, "recall clinical") === "clinical" && id(seed.campaigns, "ريكول كلينيكال") === "clinical");
check("recall: with 30k on, «recall 30K» and «30K recall» go to 30k, and «recall» stays with recall", id(on, "recall 30K") === "30k" && id(on, "30K recall") === "30k" && id(on, "recall") === "recall" && matchDm(on, "ابعتلي recall 30K")?.id === "30k");
check("recall: the bot's forwarded keyword «recall» finds recall, while clinical keeps clinical", matchKeyword(seed.campaigns, "recall", "123456")?.id === "recall" && matchKeyword(seed.campaigns, "clinical", "123456")?.id === "clinical" && dmKeywordIn("recall") === null);
check("recall: a DM names it as a whole word, the handle alone is not a keyword", matchDm(seed.campaigns, "ابعتلي recall")?.id === "recall" && matchDm(seed.campaigns, "ابعتلي ريكول")?.id === "recall" && matchDm(seed.campaigns, "hello @recallengine") === null);
check("recall: DMs match only the bare word (dm_match bare), so a support question that mentions the brand starts no flow", ["recall", "Recall 🔥", "ريكول", "عايز recall", "Recall Engine"].every((t) => matchDm(seed.campaigns, t)?.id === "recall") && ["عندي مشكلة في recall", "هو Recall Engine بفلوس؟", "الموقع recall مش شغال عندي", "I use recall daily"].every((t) => matchDm(seed.campaigns, t) === null));
check("recall: clinical DMs keep whole-word (contains) matching", matchDm(seed.campaigns, "ممكن لينك الـ clinical skills")?.id === "clinical" && matchDm(seed.campaigns, "ابعتلي clinical skills")?.id === "clinical");
check("dm_match is optional and must be bare or contains", loadCampaigns({ campaigns: [{ ...JSON.parse(JSON.stringify(seed.campaigns[0])), dm_match: "sometimes" }] }).errors.some((e) => e.includes("dm_match")));
check("recall: clinical is untouched (still only its own keywords and texts)", clinical.keywords.length === 8 && id(seed.campaigns, "clinical") === "clinical" && id(seed.campaigns, "ريكول") === "recall");
check("the digit normalisation: Arabic-Indic and Persian digits become Latin", bare("٣٠K") === "30k" && bare("۳۰ك") === "30ك" && keywordMatches("٣٠ ك", "30ك", "bare"));

console.log(fails ? `\n${fails} of ${fails + passes} campaign check(s) FAILED` : `\nall ${passes} campaign checks passed`);
process.exitCode = fails ? 1 : 0;
