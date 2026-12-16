// Runs the same smoke checks as smoke.mts against the handler in-process (fake db and fake Graph API),
// so the smoke script itself is tested without a deployment. Also proves that no check sends a DM.
// Run: npx tsx dm-webhook/test/smoke-offline.mts
import { handle } from "../supabase/functions/ig-dm-webhook/handler.ts";
import { BASE, KEYS, SECRET, world } from "./fakes.ts";
import { printResults, runChecks, type Result } from "./smoke-checks.mts";

const secrets = { appSecret: SECRET, verifyToken: KEYS.verify, triggerKey: KEYS.trigger, reportKey: KEYS.report };
// The live engine ships with DM_ENGINE=off, so run once off (as deployed) and once on (as it will be live).
let fails = 0;
for (const engine of ["off", "on"]) {
  const w = world({ env: { DM_ENGINE: engine } });
  const send = (req: Request) => handle(req, w.deps);
  console.log(`-- engine ${engine}`);
  const results: Result[] = await runChecks(BASE, send, secrets, "all");
  results.push({ name: "no check called Meta or wrote to the database", ok: w.calls.length === 0 && w.db.writes === 0, detail: `${w.calls.length} calls, ${w.db.writes} writes` });
  results.push({ name: "no log line holds a key or the app secret", ok: !w.logs.some((l) => [KEYS.trigger, KEYS.cron, KEYS.report, SECRET].some((s) => l.includes(s))), detail: "" });
  results.push({ name: "all 10 checks ran", ok: results.length === 12, detail: `${results.length - 2} checks` });
  fails += printResults(results);
}
// A negative control: wrong secrets must make the checks FAIL, so the script cannot pass by accident.
const w = world();
const bad = await runChecks(BASE, (req) => handle(req, w.deps), { ...secrets, appSecret: "wrong", verifyToken: "wrong", reportKey: "wrong" }, "all");
const failed = bad.filter((r) => !r.ok).length;
const controlOk = failed >= 3;
console.log(`${controlOk ? "PASS" : "FAIL"} negative control: wrong secrets make ${failed} checks fail`);
if (!controlOk) fails++;
process.exit(fails ? 1 : 0);
