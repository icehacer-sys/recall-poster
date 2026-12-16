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
check("the seed is the one campaign 'clinical' in gate mode", seed.campaigns.length === 1 && clinical?.id === "clinical" && clinical.mode === "gate" && clinical.active);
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
check("notes keys starting with _ are allowed", errorsOf(campaignWith((c) => (c._why = "test"))).length === 0);
const two = seedCampaigns() as { campaigns: Record<string, any>[] };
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

console.log(fails ? `\n${fails} of ${fails + passes} campaign check(s) FAILED` : `\nall ${passes} campaign checks passed`);
process.exitCode = fails ? 1 : 0;
