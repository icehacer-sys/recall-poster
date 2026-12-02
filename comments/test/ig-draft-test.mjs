// Offline test of the Instagram DRAFT mode with the Azure provider (npm run draft is the cloud default
// until IG_REPLIES is "live"). Faked Instagram and faked Azure: nothing leaves the machine. Proves: draft
// posts nothing, saves the proposed reply and the owner-list items in the state, never drafts a comment
// twice, does not mark comments handled (so a later live run still answers them), the public log hides
// names, texts, and replies, and the spend ledger prices the call at the Azure rate.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TMP = mkdtempSync(join(tmpdir(), "ig-draft-"));
const imp = (f) => pathToFileURL(join(ROOT, "test", f)).href;
const reels = JSON.parse(readFileSync(join(ROOT, "data", "reels.json"), "utf8")).reels;
const CAP = reels.find((r) => r.slug === "03-anaphylaxis").captionStart;
const now = new Date().toISOString();
const file = (n) => join(TMP, n);
const env = {
  ...process.env,
  MOCK_DB: file("db.json"),
  MOCK_AZURE_COUNT: file("azure-count.txt"),
  MOCK_AZURE_REPLY: JSON.stringify({ language: "en", category: "correct_guess", decision: "reply", reply_text: "That's the move ✅ Catch it while it happens.", reason: "matches the accepted answer" }),
  BOT_STATE_FILE: file("state.json"),
  BOT_REVIEW_FILE: file("review.json"),
  BOT_SPEND_FILE: file("spend.json"),
  BOT_CLAUDE_ENV_FILE: file("none.env"),
  IG_ACCESS_TOKEN: "fake-test-token",
  CLAUDE_API_KEY: "fake-test-claude-key",
  COMMENTS_MODEL_PROVIDER: "azure",
  AZURE_DEEPSEEK_ENDPOINT: "https://azure.test/openai/v1/",
  AZURE_DEEPSEEK_API_KEY: "az-fake-key-for-test",
  BOT_ACTIVE_WINDOWS: "0-24",
  BOT_PUBLIC_LOG: "yes",
  BOT_WINDOW_HOURS: "168",
  BOT_CONFIRM_LIVE: "",
};
writeFileSync(file("none.env"), "");
const mk = (id, u, t) => ({ id, username: u, text: t, timestamp: now, replies: [] });
// c3 is a thread the bot already answered (per-thread cap reached). The student then replies inside it with self-harm wording (round 8 finding 2): it must still reach the rules and the owner list.
const c3 = { ...mk("c3", "student_three", "الأبلكيشن ده بكام؟"), replies: [{ id: "c3r1", username: "recallengine", text: "ok", timestamp: now }, { id: "c3r2", username: "student_three", text: "I don't wanna live anymore", timestamp: now }] };
const comments = [mk("c1", "student_one", "adrenaline IM into the thigh"), mk("c2", "student_two", "my son is allergic to nuts, how much adrenaline should I give him?"), c3];
writeFileSync(env.MOCK_DB, JSON.stringify({ caption: `${CAP}\nrest`, stale: false, comments }));
const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
const calls = () => (existsSync(env.MOCK_AZURE_COUNT) ? readFileSync(env.MOCK_AZURE_COUNT, "utf8").length : 0);
const posts = () => read(env.MOCK_DB).posts ?? 0;
const outs = [];
function run(args, extra = {}) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "--import", imp("mock-ig.mjs"), "--import", imp("mock-azure.mjs"), "src/index.ts", ...args], { cwd: ROOT, env: { ...env, ...extra }, encoding: "utf8" });
  const out = `${r.stdout}${r.stderr}`;
  outs.push(out);
  return { code: r.status, out };
}
let failed = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `\n${detail.split("\n").slice(-15).join("\n")}`}`);
  if (!ok) failed++;
};

const a = run(["--draft"]);
check("draft run succeeds and says DRAFT", a.code === 0 && /DRAFT \(nothing posted/.test(a.out), a.out);
check("draft posts nothing", posts() === 0);
check("the Azure model was called for the one comment the rules let through", calls() === 1, String(calls()));
const review = read(env.BOT_REVIEW_FILE) ?? [];
const proposed = review.find((r) => r.category === "proposed_reply" && r.commentId === "c1");
check("the proposed reply is saved for the owner", !!proposed && /That's the move/.test(proposed.reason), JSON.stringify(review));
check("the personal-medical comment is on the owner list", review.some((r) => r.commentId === "c2" && r.category === "personal_medical"));
check("round 8: the draft run already listed the self-harm reply inside the answered thread, with no extra model call", review.some((r) => r.commentId === "c3r2" && r.category === "self_harm" && r.priority === "urgent") && calls() === 1, JSON.stringify(review.filter((r) => r.commentId === "c3r2")));
// A boundary line is both an owner item and a drafted reply: the draft must not swallow the owner item (dedupe by comment AND kind).
check("the boundary comment keeps BOTH its owner item and its proposed reply", review.filter((r) => r.commentId === "c2").map((r) => r.category).sort().join() === "personal_medical,proposed_reply", JSON.stringify(review.filter((r) => r.commentId === "c2")));
check("the proposed reply carries no period or comma (cleaned before it is saved)", proposed.reason.trimEnd().endsWith('happens"'), proposed.reason);
const state = read(env.BOT_STATE_FILE);
check("the drafted comments are remembered", state?.draftedCommentIds?.includes("c1") && state.draftedCommentIds.includes("c2"), JSON.stringify(state));
check("no comment is marked handled in draft", (state?.handledCommentIds ?? []).length === 0);
const spend = read(env.BOT_SPEND_FILE);
check("the ledger prices the call at the Azure rate ($0.00042)", Math.abs(spend.monthUsd - (1000 * 0.3 + 100 * 1.2) / 1e6) < 1e-9, JSON.stringify(spend));

const b = run(["--draft"]);
check("a second draft run drafts nothing again (no new model call)", b.code === 0 && calls() === 1, String(calls()));
check("a second draft run does not duplicate the owner list", (read(env.BOT_REVIEW_FILE) ?? []).length === review.length, String((read(env.BOT_REVIEW_FILE) ?? []).length));

const dry = run(["--dry-run"], { BOT_STATE_FILE: file("dry-state.json"), BOT_REVIEW_FILE: file("dry-review.json") });
check("dry run still writes no state", dry.code === 0 && !existsSync(file("dry-state.json")) && !existsSync(file("dry-review.json")) && posts() === 0, dry.out);

const refused = run(["--live"]);
check("live without BOT_CONFIRM_LIVE is refused", refused.code === 1 && /LIVE refused/.test(refused.out) && posts() === 0, refused.out);

const live = run(["--live"], { BOT_CONFIRM_LIVE: "yes" });
// c1 gets the model reply and c2 the approved boundary line (the existing live behaviour for a personal request).
check("a later live run still answers the drafted comments", live.code === 0 && posts() === 2 && read(env.MOCK_DB).comments.find((c) => c.id === "c1").replies.some((r) => /That's the move/.test(r.text)), live.out);

const reviewAfter = read(env.BOT_REVIEW_FILE) ?? [];
check("round 8: a self-harm reply inside a thread the bot already answered is an urgent self_harm owner item, never answered", reviewAfter.filter((r) => r.commentId === "c3r2").length === 1 && reviewAfter.find((r) => r.commentId === "c3r2").kind === "self_harm" && reviewAfter.find((r) => r.commentId === "c3r2").priority === "urgent" && !read(env.MOCK_DB).comments.find((c) => c.id === "c3").replies.some((r) => r.id !== "c3r1" && r.id !== "c3r2"), JSON.stringify(reviewAfter.filter((r) => r.commentId === "c3r2")));
check("round 8: the answered thread top comment is skipped (no second reply in the thread)", !reviewAfter.some((r) => r.commentId === "c3"), JSON.stringify(reviewAfter.filter((r) => r.commentId === "c3")));
check("a live run after a draft never drops an owner item and adds no duplicate", reviewAfter.filter((r) => r.commentId === "c2").map((r) => r.category).sort().join() === "personal_medical,proposed_reply" && reviewAfter.length === review.length, JSON.stringify(reviewAfter.map((r) => [r.commentId, r.category])));

if (outs.some((o) => /student_|adrenaline IM|my son|That's the move|az-fake-key|azure\.test/.test(o))) {
  check("public log hides names, texts, replies, key, and endpoint", false, outs.filter((o) => /student_|adrenaline IM|my son|That's the move|az-fake-key|azure\.test/.test(o)).join("\n"));
} else check("public log hides names, texts, replies, key, and endpoint", true);

rmSync(TMP, { recursive: true, force: true });
console.log(failed ? `\n${failed} ig-draft check(s) FAILED` : "\nig-draft-test passed");
process.exitCode = failed ? 1 : 0;
