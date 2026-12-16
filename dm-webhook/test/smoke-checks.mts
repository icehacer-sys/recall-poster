// Shared smoke checks for the Recall DM engine. smoke.mts runs them against a deployed URL and
// smoke-offline.mts runs them in-process. Every check is safe: handshakes, bad signatures, echo events,
// wrong keys, and an unknown /go id. Nothing here can send a real DM, and nothing prints a secret.
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export type Mode = "handshake" | "signed" | "trigger" | "report" | "all";
export interface Secrets {
  appSecret: string;
  verifyToken: string;
  triggerKey: string;
  reportKey: string;
}
/** Sends a request and returns the response. Redirects must NOT be followed. */
export type Send = (req: Request) => Promise<Response>;

const OUR_ACCOUNT = "17841433632292886"; // the @recallengine account id, public in the handler defaults
const SOMEONE = "1234567890123456"; // made-up IGSID
const UNKNOWN_LEAD = "00000000-0000-4000-8000-000000000000";

export const campaignLink = (): string => {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../campaigns.json", import.meta.url)), "utf8")) as { campaigns: Array<{ link: { url: string } }> };
  return raw.campaigns[0].link.url;
};

const sign = (raw: string, secret: string) => "sha256=" + createHmac("sha256", secret).update(Buffer.from(raw, "utf8")).digest("hex");

const echoPayload = () =>
  JSON.stringify({
    object: "instagram",
    entry: [{ id: OUR_ACCOUNT, time: 1, messaging: [{ sender: { id: OUR_ACCOUNT }, recipient: { id: SOMEONE }, timestamp: Date.now(), message: { mid: `mid.smoke.${Date.now()}`, is_echo: true, text: "smoke" } }] }],
  });

export interface Result {
  name: string;
  ok: boolean;
  detail: string;
}

/** Runs the checks for a mode. `base` is the function URL with no trailing slash. */
export async function runChecks(base: string, send: Send, s: Secrets, mode: Mode, onExtra?: (name: string) => void | Promise<void>): Promise<Result[]> {
  const out: Result[] = [];
  const add = async (name: string, fn: () => Promise<[boolean, string?]>) => {
    try {
      const [ok, detail] = await fn();
      out.push({ name, ok, detail: ok ? "" : detail ?? "" });
    } catch (e) {
      out.push({ name, ok: false, detail: `threw ${(e as Error).name}` });
    }
    if (onExtra) await onExtra(name);
  };
  const want = (m: Exclude<Mode, "all">) => mode === "all" || mode === m;

  if (want("handshake")) {
    const challenge = String(Math.floor(Math.random() * 1e9) + 1e8);
    await add("handshake: right token returns the challenge", async () => {
      const r = await send(new Request(`${base}?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(s.verifyToken)}&hub.challenge=${challenge}`));
      const t = await r.text();
      return [r.status === 200 && t === challenge, `status ${r.status}`];
    });
    await add("handshake: wrong token is 403", async () => {
      const r = await send(new Request(`${base}?hub.mode=subscribe&hub.verify_token=definitely-wrong&hub.challenge=1`));
      return [r.status === 403, `status ${r.status}`];
    });
  }

  if (want("signed")) {
    const body = echoPayload();
    const post = (sig: string | null) =>
      send(new Request(base, { method: "POST", headers: { "Content-Type": "application/json", ...(sig ? { "X-Hub-Signature-256": sig } : {}) }, body }));
    await add("signature: a bad signature is 401", async () => {
      const r = await post(sign(body, "not-the-secret"));
      return [r.status === 401, `status ${r.status}`];
    });
    await add("signature: a missing signature is 401", async () => {
      const r = await post(null);
      return [r.status === 401, `status ${r.status}`];
    });
    await add("signature: a valid signature with an echo event is 200", async () => {
      const r = await post(sign(body, s.appSecret));
      return [r.status === 200, `status ${r.status}`];
    });
  }

  if (want("trigger")) {
    await add("trigger: a wrong key is refused", async () => {
      const r = await send(new Request(`${base}/trigger`, { method: "POST", headers: { "Content-Type": "application/json", "x-engine-key": "definitely-wrong" }, body: JSON.stringify({ comment_id: "1", media_id: "1", keyword: "clinical" }) }));
      return [r.status === 401 || r.status === 403, `status ${r.status}`];
    });
    await add("trigger: no key is refused", async () => {
      const r = await send(new Request(`${base}/trigger`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }));
      return [r.status === 401 || r.status === 403, `status ${r.status}`];
    });
    await add("go: an unknown lead id redirects to the plain campaign link", async () => {
      const r = await send(new Request(`${base}/go/${UNKNOWN_LEAD}`, { redirect: "manual" }));
      const loc = r.headers.get("location") ?? "";
      return [[301, 302, 303, 307, 308].includes(r.status) && loc === campaignLink(), `status ${r.status}, location ${loc === campaignLink() ? "matches" : "differs"}`];
    });
  }

  if (want("report")) {
    // The key travels in a POST body (the form) or the x-report-key header, never in the URL.
    const postKey = (key: string) =>
      send(new Request(`${base}/report`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ key }).toString() }));
    await add("report: a wrong key is refused", async () => {
      const r = await postKey("definitely-wrong");
      return [r.status === 401 || r.status === 403, `status ${r.status}`];
    });
    await add("report: the right key returns HTML", async () => {
      const r = await postKey(s.reportKey);
      const t = await r.text();
      return [r.status === 200 && (r.headers.get("content-type") ?? "").includes("text/html") && t.includes("<html") && t.includes("Warm leads"), `status ${r.status}`];
    });
  }
  return out;
}

/** Prints one PASS or FAIL line per check. Returns the number of failures. */
export function printResults(results: Result[]): number {
  let fails = 0;
  for (const r of results) {
    if (!r.ok) fails++;
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.ok || !r.detail ? "" : `  (${r.detail})`}`);
  }
  console.log(`${results.length - fails} passed, ${fails} failed`);
  return fails;
}
