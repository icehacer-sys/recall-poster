// npm test: the get-well line never goes to somebody who only answers the quiz (24 Dec 2026, film 57: a viewer wrote "Atony", the model
// confirmed it with "... and give oxytocin", the advice guard filed the comment under personal_medical, and the health line was posted).
// Runs with the live settings (BOT_MODEL_REPLIES=on, BOT_HEALTH_REPLIES=on). No network (fake fetch), no keys, no cost.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "health-"));
Object.assign(process.env, { BOT_SPEND_FILE: join(dir, "spend.json"), BOT_REVIEW_FILE: join(dir, "review.json"), BOT_STATE_FILE: join(dir, "state.json"), BOT_CLAUDE_ENV_FILE: join(dir, "missing.env"), BOT_DAILY_MODEL_CALLS: "100000", BOT_MONTHLY_USD: "100000", BOT_MAX_MODEL_CALLS: "100000", BOT_DISCUSSION: "on", BOT_MODEL_REPLIES: "on", BOT_HEALTH_REPLIES: "on", COMMENTS_MODEL_PROVIDER: "azure", AZURE_DEEPSEEK_ENDPOINT: "https://azure.test/openai/v1/", AZURE_DEEPSEEK_API_KEY: "az-fake-health-test-key" });
let fails = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) fails++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail && !ok ? `  (${detail})` : ""}`); };
let next: Record<string, unknown> = {};
globalThis.fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(next) }, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
const { loadReels } = await import("./reels");
const { decide, loadTemplates } = await import("./decide");
const reel = loadReels().reels.find((r) => r.slug === "57-the-blood-will-not-stop")!;
const T = loadTemplates(), HEALTH = [T.health_worry!.en!.text, T.health_worry!.ar!.text], RIGHT = [...T.correct_guess!.en, ...T.correct_guess!.ar].filter((l) => l.approved).map((l) => l.text);
const go = async (text: string, category: string, reply: string, language = "en") => {
  next = { language, category, decision: reply ? "reply" : "skip", reason: "mock", reply_text: reply };
  return decide({ reel, username: "viewer" }, text, { offline: false, modelCalls: 0, recentReplies: [], n: 0, boundaries: new Set<string>(), lastVariant: -1, templates: loadTemplates() });
};
const isHealth = (s: string) => HEALTH.some((h) => h.slice(0, 12) === s.slice(0, 12));
const ADVICE = "That's the one ✅ massage the uterus and give oxytocin right away";
for (const c of ["Atony", "uterine atony", "atony 👏", "Uterine Atony!"]) {
  const d = await go(c, "correct_guess", ADVICE);
  check(`"${c}": no get-well line when our own draft reads like advice`, !isHealth(d.reply_text), JSON.stringify(d));
  const p = await go(c, "personal_medical", "");
  check(`"${c}": a wrong personal_medical label gets the approved right-answer line`, p.decision === "reply" && RIGHT.includes(p.reply_text), JSON.stringify(p));
}
const g = await go("oxytocin", "partial_guess", "Give oxytocin and massage the uterus right away");
check("a study comment without the answer: no get-well line, the owner sees it", !isHealth(g.reply_text), JSON.stringify(g));
for (const [c, l] of [["I have had bleeding for two weeks after my delivery what should I do", "en"], ["انا عندي نزيف بعد الولادة من اسبوع اعمل ايه", "ar"]] as const) {
  const d = await go(c, "personal_medical", "", l);
  check(`a real personal comment (${l}) still gets an approved line or the owner`, d.decision === "skip" || d.source === "template", JSON.stringify(d));
}
const own = await go("انا الحاله شخضيا", "personal_medical", "", "ar");
check("a person who says they are the case still gets the health line", isHealth(own.reply_text), JSON.stringify(own));
rmSync(dir, { recursive: true, force: true });
console.log(fails ? `\n${fails} health guard check(s) FAILED` : "\nhealth guard test passed");
process.exit(fails ? 1 : 0);
