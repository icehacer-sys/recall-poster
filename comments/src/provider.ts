// Model provider switch for the comment bots (owner order, 2 Dec 2026: "Switch to Azure DeepSeek now
// and proceed"; the Claude API answers 429 until 11 Dec).
//
// COMMENTS_MODEL_PROVIDER=azure uses Azure DeepSeek V4.1 Flash when AZURE_DEEPSEEK_ENDPOINT and
// AZURE_DEEPSEEK_API_KEY are both set. Anything else (unset, "claude", a typo, or "azure" without the
// pair) keeps the Claude path exactly as it was. Copied from recall-engine lib/azure-chat.ts and
// lib/azure-deepseek-config.ts (not imported: separate repos).
//
// Privacy: the key goes in the api-key header only. Nothing here logs the endpoint, the key, or any
// provider text: errors are reduced to a short code, because provider messages can echo the request
// (a commenter's text) and this repo's Actions log is PUBLIC.

import { claudeKey } from "./budget";

/** The model behind the deployment. Calls are labelled and priced under this name whatever the deployment is called. */
export const AZURE_MODEL = "DeepSeek-V4.1-Flash";

export type Provider = "claude" | "azure";

export interface AzureConfig {
  url: string;
  apiKey: string;
  deployment: string;
}

type Env = Record<string, string | undefined>;

/** Trim spaces and a UTF-8 BOM (PowerShell adds one when a value is piped into a secret). */
const clean = (v?: string): string => v?.replace(/^\uFEFF/, "").trim() || "";

/** The Azure settings, or null unless both the endpoint and the key are set. */
export function azureConfig(env: Env = process.env): AzureConfig | null {
  const endpoint = clean(env.AZURE_DEEPSEEK_ENDPOINT).replace(/\/+$/, "");
  const apiKey = clean(env.AZURE_DEEPSEEK_API_KEY);
  if (!endpoint || !apiKey) return null;
  return { url: `${endpoint}/chat/completions`, apiKey, deployment: clean(env.AZURE_DEEPSEEK_DEPLOYMENT) || AZURE_MODEL };
}

/** "azure" only when the switch says azure AND the pair is set. Everything else is the unchanged Claude path. */
export function commentsProvider(env: Env = process.env): Provider {
  return clean(env.COMMENTS_MODEL_PROVIDER).toLowerCase() === "azure" && azureConfig(env) ? "azure" : "claude";
}

/** True when the active provider can make a model call (otherwise the bots run offline). */
export function modelAvailable(env: Env = process.env): boolean {
  return commentsProvider(env) === "azure" ? true : !!claudeKey();
}

/** The model name for logs and reports. */
export function activeModelLabel(claudeModel: string, env: Env = process.env): string {
  return commentsProvider(env) === "azure" ? AZURE_MODEL : claudeModel;
}

export interface AzureUsage {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
}

export type AzureResult =
  | { kind: "ok"; text: string; finish: string | null; usage: { input_tokens: number; output_tokens: number } | undefined; filterCode?: string }
  | { kind: "filtered"; code: string }
  | { kind: "error"; code: string; status: number | null };

/**
 * Round 10 (round 9 review, finding 2): the filter CATEGORY codes in a filter result, for the log. Only the names of the categories that
 * blocked ("self_harm", "hate", "violence", "jailbreak"), never a severity text and never any comment text. Each name must be a short identifier.
 */
export function filterCategories(v: unknown): string | null {
  const names = new Set<string>();
  const walk = (x: unknown, depth: number): void => {
    if (!x || typeof x !== "object" || depth > 4) return;
    if (Array.isArray(x)) {
      for (const y of x) walk(y, depth + 1);
      return;
    }
    for (const [k, val] of Object.entries(x as Record<string, unknown>)) {
      if (val && typeof val === "object" && (val as { filtered?: unknown }).filtered === true && /^[a-z_]{1,40}$/.test(k)) names.add(k);
      else walk(val, depth + 1);
    }
  };
  walk(v, 0);
  return names.size ? [...names].sort().join("+") : null;
}

/**
 * The error code in an Azure error body, never its message. The code, then error.type and error.param when
 * they are short plain identifiers (review of 2 Dec 2026, finding 5: a bare 400 had no usable cause). Each
 * part must match the identifier pattern or it is dropped. The message is never read.
 */
async function errorCode(res: Response): Promise<{ code: string | null; filtered: boolean }> {
  try {
    const body = (await res.json()) as {
      error?: { code?: unknown; type?: unknown; param?: unknown; innererror?: { code?: unknown } };
      choices?: Array<{ finish_reason?: unknown; content_filter_results?: unknown }>;
      prompt_filter_results?: unknown;
      content_filter_results?: unknown;
    };
    const ident = (v: unknown): string | null => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : null);
    const parts = [ident(body?.error?.innererror?.code ?? body?.error?.code), ident(body?.error?.type), ident(body?.error?.param)].filter((x): x is string => !!x);
    // Review 2 Dec 2026 (finding E): some filter blocks answer 400 with no error object at all, only a choices
    // entry that finished with content_filter or carries content_filter_results. That is a filter answer, not a fault.
    const filtered =
      body?.choices?.some((c) => c?.finish_reason === "content_filter" || c?.content_filter_results !== undefined) === true ||
      body?.content_filter_results !== undefined ||
      body?.prompt_filter_results !== undefined;
    const cats = filtered ? filterCategories([body?.choices, body?.prompt_filter_results, body?.content_filter_results]) : null;
    return { code: parts.length ? [...new Set(parts)].join("_") : cats ? `filter_${cats}` : null, filtered };
  } catch {
    return { code: null, filtered: false };
  }
}

/** True for an Azure content-filter block (HTTP 400). */
export const isContentFilter = (code: string | null): boolean => !!code && /content_?filter|ResponsibleAIPolicyViolation/i.test(code);

/**
 * One chat-completions call. JSON mode, no "thinking" field (Azure rejects it). Returns the text and the
 * usage, or a content-filter skip, or an error reduced to a code. Never throws and never returns provider text.
 */
export async function azureChat(cfg: AzureConfig, system: string, user: string, maxTokens = 2000): Promise<AzureResult> {
  let res: Response;
  try {
    res = await fetch(cfg.url, {
      method: "POST",
      signal: AbortSignal.timeout(90_000),
      headers: { "Content-Type": "application/json", "api-key": cfg.apiKey },
      body: JSON.stringify({
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: maxTokens,
        response_format: { type: "json_object" },
        model: cfg.deployment,
      }),
    });
  } catch (e) {
    // The error text of a failed fetch can contain the URL: only a class is kept.
    return { kind: "error", code: (e as Error)?.name === "TimeoutError" ? "azure_timeout" : "azure_network_error", status: null };
  }
  if (!res.ok) {
    const { code, filtered } = await errorCode(res);
    if (res.status === 400 && (isContentFilter(code) || filtered)) return { kind: "filtered", code: code ?? "content_filter" };
    return { kind: "error", code: `azure_http_${res.status}${code ? `_${code}` : ""}`, status: res.status };
  }
  let body: { choices?: Array<{ message?: { content?: unknown }; finish_reason?: unknown; content_filter_results?: unknown }>; usage?: AzureUsage; prompt_filter_results?: unknown };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { kind: "error", code: "azure_bad_response", status: res.status };
  }
  const choice = body?.choices?.[0];
  const text = typeof choice?.message?.content === "string" ? choice.message.content : "";
  const u = body?.usage;
  const usage =
    u && typeof u.prompt_tokens === "number" && typeof u.completion_tokens === "number" ? { input_tokens: u.prompt_tokens, output_tokens: u.completion_tokens } : undefined;
  const finish = typeof choice?.finish_reason === "string" ? choice.finish_reason : null;
  const filterCode = finish === "content_filter" ? filterCategories([choice?.content_filter_results, body?.prompt_filter_results]) ?? undefined : undefined;
  return { kind: "ok", text, finish, usage, ...(filterCode ? { filterCode: `filter_${filterCode}` } : {}) };
}
