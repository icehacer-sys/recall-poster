// npm test: offline checks of the model provider switch (COMMENTS_MODEL_PROVIDER). Fake fetch only: no
// network, no keys, no cost. Covers provider selection, the Azure request shape, JSON validation, the
// content-filter skip, error redaction, Azure pricing, and that the Claude request is unchanged.

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "provider-"));
process.env.BOT_SPEND_FILE = join(dir, "spend.json");
process.env.BOT_CLAUDE_ENV_FILE = join(dir, "missing.env");
process.env.BOT_DAILY_MODEL_CALLS = "1000";
process.env.CLAUDE_API_KEY = "fake-claude-key-for-test";
delete process.env.COMMENTS_MODEL_PROVIDER;
for (const k of ["AZURE_DEEPSEEK_ENDPOINT", "AZURE_DEEPSEEK_API_KEY", "AZURE_DEEPSEEK_DEPLOYMENT"]) delete process.env[k];

let fails = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

// ---- fake network: one handler at a time, every request recorded
interface Seen {
  url: string;
  headers: Record<string, string>;
  body: string;
}
const seen: Seen[] = [];
let handler: (s: Seen) => Response | Promise<Response> = () => {
  throw new Error("no handler set");
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: unknown, init: RequestInit = {}) => {
  const headers: Record<string, string> = {};
  new Headers(init.headers).forEach((v, k) => (headers[k.toLowerCase()] = v));
  const s: Seen = { url: String(url), headers, body: String(init.body ?? "") };
  seen.push(s);
  return handler(s);
}) as typeof fetch;
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

// Everything the bot prints during this test is scanned for the key and the endpoint at the end.
const logged: string[] = [];
for (const m of ["log", "error", "warn"] as const) {
  const orig = console[m].bind(console);
  console[m] = (...a: unknown[]) => {
    const line = a.map(String).join(" ");
    if (!line.startsWith("ok  ") && !line.startsWith("FAIL")) logged.push(line);
    orig(...a);
  };
}

const { commentsProvider, azureConfig, modelAvailable, activeModelLabel, AZURE_MODEL } = await import("./provider");
const { loadReels } = await import("./reels");
const reply = await import("./reply");
const budget = await import("./budget");
const { systemPrompt } = await import("./voice");

const reel = loadReels().reels.find((r) => r.slug === "02-hypoglycaemia")!;
const input = { reel, comment: "plasma glucose during an episode", lang: "en" as const, recentReplies: ["a", "b"] };

// ---- 1. provider selection
const AZ = { AZURE_DEEPSEEK_ENDPOINT: "https://example-resource.test/openai/v1/", AZURE_DEEPSEEK_API_KEY: "az-secret-key-123456" };
check("unset -> claude", commentsProvider({ ...AZ }) === "claude");
check("claude -> claude", commentsProvider({ ...AZ, COMMENTS_MODEL_PROVIDER: "claude" }) === "claude");
check("a typo -> claude", commentsProvider({ ...AZ, COMMENTS_MODEL_PROVIDER: "azur" }) === "claude");
check("another provider -> claude", commentsProvider({ ...AZ, COMMENTS_MODEL_PROVIDER: "gemini" }) === "claude");
check("azure without the pair -> claude", commentsProvider({ COMMENTS_MODEL_PROVIDER: "azure" }) === "claude");
check("azure with only the endpoint -> claude", commentsProvider({ COMMENTS_MODEL_PROVIDER: "azure", AZURE_DEEPSEEK_ENDPOINT: AZ.AZURE_DEEPSEEK_ENDPOINT }) === "claude");
check("azure with only the key -> claude", commentsProvider({ COMMENTS_MODEL_PROVIDER: "azure", AZURE_DEEPSEEK_API_KEY: AZ.AZURE_DEEPSEEK_API_KEY }) === "claude");
check("azure with the pair -> azure", commentsProvider({ ...AZ, COMMENTS_MODEL_PROVIDER: "azure" }) === "azure");
check("BOM, spaces, and capitals are tolerated", commentsProvider({ ...AZ, COMMENTS_MODEL_PROVIDER: "\uFEFF Azure " }) === "azure");
const cfg = azureConfig({ ...AZ })!;
check("endpoint loses its trailing slash", cfg.url === "https://example-resource.test/openai/v1/chat/completions", cfg.url);
check("deployment defaults to DeepSeek-V4.1-Flash", cfg.deployment === "DeepSeek-V4.1-Flash");
check("a named deployment is used", azureConfig({ ...AZ, AZURE_DEEPSEEK_DEPLOYMENT: "my-deploy" })!.deployment === "my-deploy");
check("azure needs no Claude key to be online", modelAvailable({ ...AZ, COMMENTS_MODEL_PROVIDER: "azure" }) === true);
check("model label follows the provider", activeModelLabel("claude-sonnet-5-5", { ...AZ, COMMENTS_MODEL_PROVIDER: "azure" }) === AZURE_MODEL && activeModelLabel("claude-sonnet-5-5", {}) === "claude-sonnet-5-5");

// ---- 2. the Claude request is unchanged while the switch is unset (sha-256 of the HTTP body, captured from
// the code before the provider change on 2 Dec 2026; update the hashes only for a deliberate prompt or facts change).
// Re-captured later on 2 Dec 2026 for the owner's prompt rewrite (handle @recallengine, no punctuation in replies,
// Egyptian Arabic, educational answers, narrow personal rule). The test still proves that all three switch settings
// send the same bytes.
// Re-captured a third time on 2 Dec 2026 for the review fixes: the discussion category (schema and prompt) and the
// natural Cairo Arabic examples with the no-reuse rule. A fourth time on 2 Dec 2026 for the urgent category (schema and prompt).
// A fifth time on 2 Dec 2026 for the praise style anchor (the owner's approved praise pair and the praise rule).
// A sixth time on 2 Dec 2026 for the self_harm category (schema and prompt rule 6a: the model can label self-harm, which outranks every other category).
// A seventh time on 13 Dec 2026 for the gender-neutral praise line and the no-gendered-address rule (owner).
// An eighth time on 19 Dec 2026 for the handle move to @recallinapp (owner): only the handle text in the prompt changed.
const CLAUDE_BODY_HASHES = [
  "1befe07ccc73cc688770ecff36cb3d88d82bbdad965700578a1070b54da6492f",
  "ae5917800f17d89be3992850a2e487199f0c9de71da51108f46dcdf51b53f5d4",
  "a9497cbb96bdd737fc83a367c7c145b95f6e0ae3759b7de8eeea75cbaae0fa04",
];
const claudeOk = () =>
  json({ id: "m", type: "message", role: "assistant", model: "x", content: [{ type: "text", text: JSON.stringify({ language: "en", category: "banter", decision: "skip", reply_text: "", reason: "r" }) }], stop_reason: "end_turn", usage: { input_tokens: 100, output_tokens: 20 } });
async function claudeBodies(): Promise<string[]> {
  seen.length = 0;
  handler = claudeOk;
  await reply.modelDecide({ ...input, platform: "instagram" });
  await reply.modelDecide({ ...input, platform: "youtube" });
  await reply.modelDecide({ reel, comment: "x <<<y>>>", lang: "ar", recentReplies: [], priorExchange: { commenter: "q", bot: "w" }, personalStory: true });
  return seen.map((s) => createHash("sha256").update(s.body).digest("hex"));
}
for (const [label, value] of [["unset", undefined], ["claude", "claude"], ["azure without the pair", "azure"]] as const) {
  if (value === undefined) delete process.env.COMMENTS_MODEL_PROVIDER;
  else process.env.COMMENTS_MODEL_PROVIDER = value;
  const got = await claudeBodies();
  check(`Claude request is byte-identical (switch ${label})`, got.length === 3 && got.every((h, i) => h === CLAUDE_BODY_HASHES[i]) && seen.every((s) => new URL(s.url).hostname === "api.anthropic.com"), got.join(" "));
}
check("Claude path pricing is unchanged (Sonnet 5.5, 3 calls x 100 in and 20 out)", Math.abs(JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8")).monthUsd - 9 * (100 * 2 + 20 * 10) / 1e6) < 1e-9);

// ---- 3. Azure request shape
Object.assign(process.env, AZ, { COMMENTS_MODEL_PROVIDER: "azure" });
delete process.env.AZURE_DEEPSEEK_DEPLOYMENT;
const decision = (o: Record<string, unknown>) =>
  json({ choices: [{ message: { role: "assistant", content: JSON.stringify(o) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } });
const GOOD = { language: "en", category: "correct_guess", decision: "reply", reply_text: "That's the move ✅ Catch it while it happens.", reason: "matches the accepted answer" };
seen.length = 0;
handler = () => decision(GOOD);
const d1 = await reply.modelDecide({ ...input, platform: "instagram" });
const s = seen[0];
const body = JSON.parse(s.body);
check("exactly one request, to the Azure URL", seen.length === 1 && s.url === "https://example-resource.test/openai/v1/chat/completions", s.url);
check("the key is in the api-key header", s.headers["api-key"] === AZ.AZURE_DEEPSEEK_API_KEY);
check("no Authorization header", !("authorization" in s.headers));
check("the key is not in the URL or the body", !s.url.includes(AZ.AZURE_DEEPSEEK_API_KEY) && !s.body.includes(AZ.AZURE_DEEPSEEK_API_KEY));
check("the deployment is the model", body.model === "DeepSeek-V4.1-Flash");
check("JSON mode and no thinking field", body.response_format?.type === "json_object" && !("thinking" in body));
check("system then user messages", body.messages?.length === 2 && body.messages[0].role === "system" && body.messages[1].role === "user");
check("same prompt: the system text starts with the Claude system prompt", body.messages[0].content.startsWith(systemPrompt("instagram")));
check("the output shape is stated in the prompt", /OUTPUT FORMAT \(JSON only/.test(body.messages[0].content) && body.messages[0].content.includes("correct_guess"));
check("the user message carries the facts and the untrusted comment", /VETTED FACTS/.test(body.messages[1].content) && body.messages[1].content.includes("<<<plasma glucose during an episode>>>"));
check("a good decision passes the guards and is a reply", d1.decision === "reply" && d1.source === "model" && d1.reply_text.includes("That's the move"), JSON.stringify(d1));
process.env.AZURE_DEEPSEEK_DEPLOYMENT = "my-deploy";
seen.length = 0;
await reply.modelDecide({ ...input });
check("a named deployment is sent as the model", JSON.parse(seen[0].body).model === "my-deploy");
delete process.env.AZURE_DEEPSEEK_DEPLOYMENT;
seen.length = 0;
await reply.modelDecide({ ...input, platform: "youtube" });
check("YouTube gets the YouTube prompt", JSON.parse(seen[0].body).messages[0].content.startsWith(systemPrompt("youtube")));

// ---- 4. budget pricing
const l1 = JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8"));
check("Azure price: 1M in + 1M out = $1.50", Math.abs(budget.costUsd(AZURE_MODEL, { input_tokens: 1e6, output_tokens: 1e6 }) - 1.5) < 1e-9);
check("Azure price: 1M in = $0.30 and 1M out = $1.20", Math.abs(budget.costUsd(AZURE_MODEL, { input_tokens: 1e6 }) - 0.3) < 1e-9 && Math.abs(budget.costUsd(AZURE_MODEL, { output_tokens: 1e6 }) - 1.2) < 1e-9);
const before = l1.monthUsd;
handler = () => decision(GOOD);
await reply.modelDecide({ ...input });
const l2 = JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8"));
check("an Azure call is recorded at 1000 in and 100 out = $0.00042", Math.abs(l2.monthUsd - before - (1000 * 0.3 + 100 * 1.2) / 1e6) < 1e-9, String(l2.monthUsd - before));
const callsBefore = l2.dayCalls;
handler = () => json({ error: { code: "rate_limit_exceeded", message: "Too many requests" } }, 429);
await reply.modelDecide({ ...input });
check("a failed call still counts toward the daily cap", JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8")).dayCalls === callsBefore + 1);

// ---- 5. JSON parse and validation: anything off is a skip listed for the owner, never a post
const bad = async (name: string, content: unknown, finish = "stop") => {
  handler = () => json({ choices: [{ message: { content }, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  const d = await reply.modelDecide({ ...input });
  check(`invalid output is skipped and listed: ${name}`, d.decision === "skip" && d.ownerReview === true && d.reply_text === "", `${d.decision} ${d.reason}`);
};
await bad("not JSON", "Sure! Here is a reply: That's the move");
await bad("JSON inside prose", `Here you go: ${JSON.stringify(GOOD)}`);
await bad("empty text", "");
await bad("null content", null);
await bad("an array", JSON.stringify([GOOD]));
await bad("missing reason", JSON.stringify({ ...GOOD, reason: undefined }));
await bad("an unknown category", JSON.stringify({ ...GOOD, category: "urgent" }));
await bad("a bad language", JSON.stringify({ ...GOOD, language: "fr" }));
await bad("a bad decision", JSON.stringify({ ...GOOD, decision: "maybe" }));
await bad("reply_text is not a string", JSON.stringify({ ...GOOD, reply_text: 5 }));
await bad("an extra key", JSON.stringify({ ...GOOD, confidence: 0.9 }));
await bad("cut off at the token limit", JSON.stringify(GOOD), "length");
check("validateModelJson accepts the good shape", reply.validateModelJson(GOOD) !== null);
check("validateModelJson rejects a string and null", reply.validateModelJson("x") === null && reply.validateModelJson(null) === null);
handler = () => decision({ ...GOOD, reply_text: "The move is IM adrenaline 0.5 mL into the thigh." });
const dd = await reply.modelDecide({ ...input, reel: loadReels().reels.find((r) => r.slug === "03-anaphylaxis")! });
check("the guards still run on Azure output (an invented dose is blocked)", dd.decision === "skip", dd.reason);
handler = () => decision({ ...GOOD, category: "personal_medical", decision: "reply", reply_text: "see your doctor" });
const dp = await reply.modelDecide({ ...input });
check("an owner category is never auto-answered", dp.decision === "skip" && dp.ownerReview);

// ---- 6. content filter is a skip
for (const [name, err] of [
  ["content_filter", { code: "content_filter", message: "SECRET-PROVIDER-TEXT the commenter said hello" }],
  ["ResponsibleAIPolicyViolation (inner)", { code: "BadRequest", innererror: { code: "ResponsibleAIPolicyViolation" }, message: "SECRET-PROVIDER-TEXT" }],
] as const) {
  handler = () => json({ error: err }, 400);
  const d = await reply.modelDecide({ ...input });
  check(`content filter (${name}) is a skip for the owner`, d.decision === "skip" && d.ownerReview && d.reply_text === "" && !d.retry && /content filter/i.test(d.reason), d.reason);
  check(`content filter (${name}) keeps provider text out of the decision`, !JSON.stringify(d).includes("SECRET-PROVIDER-TEXT"));
  check(`content filter (${name}) does not trip the breaker`, reply.modelBroken === null);
}

// Review 2 Dec 2026 (finding E): the Franco-Arabic 400 has no error object, only a choices entry with the filter result.
for (const [name, body] of [
  ["finish_reason content_filter", { choices: [{ finish_reason: "content_filter", message: { content: "" } }] }],
  ["content_filter_results present", { choices: [{ finish_reason: "stop", content_filter_results: { hate: { filtered: true, severity: "high" } }, message: { content: "" } }] }],
  ["prompt_filter_results present", { prompt_filter_results: [{ prompt_index: 0, content_filter_results: { jailbreak: { filtered: true, detected: true } } }] }],
] as const) {
  reply.resetBreakerForTest();
  handler = () => json(body, 400);
  const d1 = await reply.modelDecide({ ...input });
  const d2 = await reply.modelDecide({ ...input });
  check(`a 400 with no error object but ${name} is a filter skip`, d1.decision === "skip" && /content filter/i.test(d1.reason), d1.reason);
  check(`two filter 400s in a row (${name}) do not trip the breaker`, d2.decision === "skip" && reply.modelBroken === null, String(reply.modelBroken));
}
reply.resetBreakerForTest();

// ---- 7. errors: only a code, never provider text, the URL, or the key
handler = () => json({ error: { code: "rate_limit_exceeded", message: "SECRET-PROVIDER-TEXT echo of the comment" } }, 429);
const d429 = await reply.modelDecide({ ...input });
check("429 is a skip with the code only", d429.decision === "skip" && d429.reason === "model error: azure_http_429_rate_limit_exceeded" && !JSON.stringify(d429).includes("SECRET"), d429.reason);
check("429 does not trip the breaker", reply.modelBroken === null);
handler = () => decision(GOOD);
{
  const lBefore = JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8")).monthUsd;
  handler = () => json({ choices: [{ message: { role: "assistant", content: JSON.stringify(GOOD) }, finish_reason: "stop" }] });
  const dNoUsage = await reply.modelDecide({ ...input });
  const lAfter = JSON.parse(readFileSync(process.env.BOT_SPEND_FILE!, "utf8")).monthUsd;
  const added = lAfter - lBefore;
  check("a 200 without usage is still a reply", dNoUsage.decision === "reply", dNoUsage.reason);
  check("a 200 without usage is priced at a conservative estimate (input chars/3, output 2000), never free", added > 2000 * 1.2e-6 && added < 0.05, String(added));
  check("a 200 without usage does not trip the breaker", reply.modelBroken === null);
}
handler = () => json({ error: { code: "invalid_request", message: "SECRET-PROVIDER-TEXT" } }, 400);
const d400 = await reply.modelDecide({ ...input });
check("another 400 is an error skip, not a content-filter skip", d400.decision === "skip" && /model error: azure_http_400_invalid_request/.test(d400.reason), d400.reason);
check("one 400 that is not a content-filter block skips that comment and does NOT trip the breaker", reply.modelBroken === null, String(reply.modelBroken));
handler = () => decision(GOOD);
await reply.modelDecide({ ...input });
handler = () => json({ error: { code: "invalid_request", message: "SECRET-PROVIDER-TEXT" } }, 400);
await reply.modelDecide({ ...input });
check("a good answer between two 400s resets the count (still no breaker)", reply.modelBroken === null, String(reply.modelBroken));
await reply.modelDecide({ ...input });
check("two 400s in a row trip the breaker (a configuration error fails every call)", reply.modelBroken === "azure_http_400_invalid_request", String(reply.modelBroken));
reply.resetBreakerForTest();
handler = () => json({ error: { code: "invalid_request_error", type: "invalid_request_error", param: "response_format", message: "SECRET-PROVIDER-TEXT" } }, 400);
const dParam = await reply.modelDecide({ ...input });
check("a 400 keeps its error type and param as identifiers, never the message", /azure_http_400_invalid_request_error_response_format$/.test(dParam.reason) && !dParam.reason.includes("SECRET"), dParam.reason);
reply.resetBreakerForTest();
handler = () => {
  throw new Error(`fetch failed for ${AZ.AZURE_DEEPSEEK_ENDPOINT} key ${AZ.AZURE_DEEPSEEK_API_KEY}`);
};
const dnet = await reply.modelDecide({ ...input });
check("a network error never carries the URL or the key", dnet.decision === "skip" && dnet.reason === "model error: azure_network_error", dnet.reason);
handler = () => new Response("<html>SECRET-PROVIDER-TEXT</html>", { status: 502 });
const d502 = await reply.modelDecide({ ...input });
check("a non-JSON error body gives the status only", d502.reason === "model error: azure_http_502" && !d502.reason.includes("SECRET"), d502.reason);
handler = () => new Response("not json", { status: 200 });
const dbad = await reply.modelDecide({ ...input });
check("a non-JSON success body is a skip", dbad.decision === "skip" && dbad.reason === "model error: azure_bad_response", dbad.reason);
handler = () => json({ error: { code: "401", message: "SECRET-PROVIDER-TEXT" } }, 401);
const d401 = await reply.modelDecide({ ...input });
check("401 is a skip and stops model calls for the run (breaker)", d401.decision === "skip" && reply.modelBroken === "azure_http_401_401", String(reply.modelBroken));

// ---- 8. nothing leaked into anything printed, and no request went anywhere but the two fake hosts
const printed = logged.join(" | ");
check("the key and the endpoint were never printed", !printed.includes(AZ.AZURE_DEEPSEEK_API_KEY) && !printed.includes("example-resource.test"));
check("no request left for a real host", seen.every((x) => ["example-resource.test", "api.anthropic.com"].includes(new URL(x.url).hostname)));
globalThis.fetch = realFetch;

console.log(fails ? `\n${fails} provider check(s) FAILED` : "\nall provider checks passed");
process.exitCode = fails ? 1 : 0;
