// Static checks for the files that cannot run offline: the migration, deploy.ps1, and dm-webhook/.gitignore.
// Each check matches a review finding (16 Dec 2026). Run: npx tsx dm-webhook/test/repo-test.ts (from the repo root)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

let fails = 0;
let passes = 0;
function check(name: string, ok: boolean): void {
  if (ok) passes++;
  else fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
}
const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
const sql = read("../supabase/migrations/20261216120000_dm_engine.sql");
const ps = read("../deploy.ps1");
const ignore = read("../.gitignore").split("\n").map((l) => l.trim());

// ---- migration
check("migration: the event id sequence is revoked from the client roles", /revoke all on sequence public\.dm_events_id_seq from public, anon, authenticated;/.test(sql));
check("migration: one DM per campaign, post, and commenter is a unique key", /create unique index if not exists \w+ on public\.dm_leads \(campaign_id, media_id, commenter_key\) where commenter_key is not null;/.test(sql));
check("migration: attempts, commenter_key, and username exist (and are added on a re-run)", ["attempts", "commenter_key", "username"].every((c) => new RegExp(`alter table public\\.dm_leads add column if not exists ${c} `).test(sql)));
check("migration: opt-outs keep the username HMAC for the bot's path", /user_hash text check/.test(sql) && /dm_suppress_user_hash_idx/.test(sql));
check("migration: the purge has an index on last activity", /on public\.dm_leads \(updated_at\)/.test(sql));

// ---- deploy.ps1
const code = ps
  .split("\n")
  .filter((l) => !l.trim().startsWith("#") && !/^\s*Write-(Host|Warning)/.test(l))
  .join("\n");
check("deploy: IG_PAGE_TOKEN is never the user token copied as is", !/\$pageToken\s*=\s*\$src\['IG_FB_DM_TOKEN'\]/.test(code));
check("deploy: the user token is exchanged for the Page token of our Instagram account", /\/me\/accounts\?fields=id,access_token,instagram_business_account/.test(code) && /Authorization\s*=\s*\(?["']Bearer /.test(code) && /instagram_business_account\.id\s*-eq\s*\$IgAccountId/.test(code));
check("deploy: the Page id found is set as IG_PAGE_ID too", /'IG_PAGE_ID=' \+ \$pageId/.test(code));
check("deploy: db push runs only with -ApplyMigration (the SQL editor is the default)", /\[switch\]\$ApplyMigration/.test(ps) && /if \(\$ApplyMigration\)[\s\S]{0,400}'db', 'push'/.test(code) && !/if \(-not \$SkipMigration\)/.test(code));
check("deploy: the clipboard is cleared right after the App Secret is read", /Get-Clipboard[\s\S]{0,200}Set-Clipboard -Value ' '/.test(code));
check("deploy: the temp secrets file is checked after the delete and a failure is reported", /Remove-Item -LiteralPath \$path[^\n]*\n\s*if \(-not \(Test-Path -LiteralPath \$path\)\)[\s\S]{0,300}Write-Warning/.test(ps) && /finally \{\s*\n\s*Remove-SecretsFile \$TempEnv/.test(ps) && !/SilentlyContinue\s*\n\s*Write-Host 'Temporary secrets file deleted\.'/.test(ps));
check("deploy: one real /trigger send on a test comment comes before the bot switches to the engine", /test comment/i.test(ps) && /BOT_DM_ROUTE=engine/.test(ps));
check("deploy: the report link never carries the key", !/report\?key=/.test(ps));

// ---- .gitignore (the repo is public)
check(".gitignore: the Supabase CLI cache folders are ignored", ignore.includes("supabase/.temp/") && ignore.includes("supabase/.branches/"));

console.log(fails ? `\n${fails} of ${fails + passes} repo check(s) FAILED` : `\nall ${passes} repo checks passed`);
process.exitCode = fails ? 1 : 0;
