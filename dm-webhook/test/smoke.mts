// Live smoke test for a deployed Recall DM engine. It never sends a real DM: it only uses a handshake, a bad
// signature, an echo event, wrong keys, and an unknown /go id. It prints no secret.
// Run: npx tsx dm-webhook/test/smoke.mts --url https://<ref>.supabase.co/functions/v1/ig-dm-webhook --mode all
// Needs META_APP_SECRET in the environment (for the signed check) and W:/Projects/recall-poster/.env.dm-engine
// (or the file named in DM_ENGINE_KEYS_FILE) for META_VERIFY_TOKEN, ENGINE_TRIGGER_KEY, and REPORT_KEY.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { printResults, runChecks, type Mode } from "./smoke-checks.mts";

const args = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const MODES: Mode[] = ["handshake", "signed", "trigger", "report", "all"];
const url = (arg("url") ?? "").replace(/\/+$/, "");
const mode = (arg("mode") ?? "all") as Mode;
if (!url.startsWith("https://") || !MODES.includes(mode)) {
  console.log("Usage: npx tsx dm-webhook/test/smoke.mts --url https://<ref>.supabase.co/functions/v1/ig-dm-webhook --mode handshake|signed|trigger|report|all");
  process.exit(2);
}

function readEnvFile(path: string): Record<string, string> {
  const map: Record<string, string> = {};
  if (!existsSync(path)) return map;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    const i = t.indexOf("=");
    if (!t || t.startsWith("#") || i < 1) continue;
    map[t.slice(0, i).trim()] = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
  }
  return map;
}

const keysFile = process.env.DM_ENGINE_KEYS_FILE ?? fileURLToPath(new URL("../../.env.dm-engine", import.meta.url));
const f = readEnvFile(keysFile);
const secrets = {
  appSecret: process.env.META_APP_SECRET ?? "",
  verifyToken: f.META_VERIFY_TOKEN ?? "",
  triggerKey: f.ENGINE_TRIGGER_KEY ?? "",
  reportKey: f.REPORT_KEY ?? "",
};
const needs: Record<string, Array<[string, string]>> = {
  handshake: [["META_VERIFY_TOKEN (.env.dm-engine)", secrets.verifyToken]],
  signed: [["META_APP_SECRET (environment)", secrets.appSecret]],
  trigger: [],
  report: [["REPORT_KEY (.env.dm-engine)", secrets.reportKey]],
};
const modes = mode === "all" ? Object.keys(needs) : [mode];
const missing = modes.flatMap((m) => needs[m]).filter(([, v]) => !v).map(([n]) => n);
if (missing.length) {
  console.log(`FAIL setup: missing ${missing.join(", ")}`);
  process.exit(1);
}

// Redirects are never followed: the /go check reads the Location header itself.
const send = (req: Request) => fetch(req, { redirect: "manual" });
const fails = printResults(await runChecks(url, send, secrets, mode));
process.exit(fails ? 1 : 0);
