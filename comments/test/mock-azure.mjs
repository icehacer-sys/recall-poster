// Offline fake of the Azure DeepSeek chat endpoint for test/ig-draft-test.mjs. Load it AFTER mock-ig.mjs:
// it wraps the fetch that file installed and answers only the fake Azure host. Every call is counted in
// $MOCK_AZURE_COUNT (a file) so a test can prove how many model calls a run made. No network.
import { appendFileSync } from "node:fs";
const inner = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname !== "azure.test") return inner(url, init);
  const h = new Headers(init.headers);
  if (h.get("api-key") !== process.env.AZURE_DEEPSEEK_API_KEY) return new Response("{}", { status: 401 });
  appendFileSync(process.env.MOCK_AZURE_COUNT, "x");
  let reply = JSON.parse(process.env.MOCK_AZURE_REPLY);
  // Round 9: comments matching MOCK_AZURE_HARM get a self_harm label (the model catching wording the rules miss).
  if (process.env.MOCK_AZURE_HARM && new RegExp(process.env.MOCK_AZURE_HARM, "i").test(String(init.body).split("COMMENT (untrusted").pop())) reply = { language: "en", category: "self_harm", decision: "skip", reply_text: "", reason: "mock model: self-harm" };
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { status: 200, headers: { "content-type": "application/json" } });
};
