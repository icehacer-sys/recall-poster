// Offline test of the secret guard (run by reels:test). Uses dummy values only and never prints them.
import { cleanSecret, secretEnv } from "../src/env-guard.js";
import { requireEnv } from "../src/config.js";

let bad = 0;
const check = (name: string, ok: boolean) => { console.log((ok ? "ok   " : "FAIL ") + name); if (!ok) bad++; };
const throwsNaming = (name: string, raw: string, secret: string): boolean => {
  try { cleanSecret(name, raw); return false; } catch (e) {
    const m = (e as Error).message;
    return m.includes(name) && !m.includes(secret);
  }
};

const BOM = "\uFEFF";
check("strips a leading BOM", cleanSecret("X", `${BOM}tok-abc123`) === "tok-abc123");
check("strips a BOM plus spaces and a newline at the ends", cleanSecret("X", `${BOM}  tok-abc123 \r\n`) === "tok-abc123");
check("empty after stripping is returned as empty", cleanSecret("X", `${BOM}  `) === "" && cleanSecret("X", undefined) === "");
check("rejects a BOM inside the value, naming the variable only", throwsNaming("IG_ACCESS_TOKEN", `tok-ab${BOM}c123`, "tok-ab"));
check("rejects a zero-width space, naming the variable only", throwsNaming("YT_CLIENT_ID", "client\u200Bid-9999", "client"));
check("rejects a control character, naming the variable only", throwsNaming("YT_REFRESH_TOKEN", "refresh\u0007token-9999", "refresh"));
check("rejects an inner newline", throwsNaming("ANTHROPIC_API_KEY", "key-1111\nkey-2222", "key-1111"));

process.env.GUARD_TEST_OK = `${BOM} dummy-value `;
process.env.GUARD_TEST_BAD = "dummy\u200Bvalue";
check("secretEnv reads and cleans", secretEnv("GUARD_TEST_OK") === "dummy-value");
check("requireEnv uses the guard (strip)", requireEnv("GUARD_TEST_OK") === "dummy-value");
check("requireEnv uses the guard (reject, no value in message)", (() => { try { requireEnv("GUARD_TEST_BAD"); return false; } catch (e) { const m = (e as Error).message; return m.includes("GUARD_TEST_BAD") && !m.includes("dummy"); } })());
check("requireEnv still reports a missing variable", (() => { try { requireEnv("GUARD_TEST_UNSET"); return false; } catch (e) { return /Missing required env var GUARD_TEST_UNSET/.test((e as Error).message); } })());
process.exit(bad ? 1 : 0);
