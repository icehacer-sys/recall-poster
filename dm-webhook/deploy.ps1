<#
.SYNOPSIS
  Deploys the Recall DM engine (Supabase Edge Function ig-dm-webhook). Windows PowerShell 5.1.

.DESCRIPTION
  Generates the random keys, exchanges the Facebook user token for the Page token, sets the secrets with
  DM_ENGINE=off, deploys the function, and saves the generated keys to W:/Projects/recall-poster/.env.dm-engine
  (git-ignored). It never prints a secret. It only prints the last 4 characters of the values it reads.

  The migration is NOT applied by default: paste dm-webhook/supabase/migrations/*.sql into the Supabase SQL
  editor first. -ApplyMigration runs supabase db push instead. That is only safe on a project whose
  migrations all live in this folder.

  Before you run it:
    1. Log in once with: npx supabase login
    2. Run the migration SQL in the SQL editor of the target project.
    3. Copy the Meta App Secret (32 hex characters) to the clipboard. The script clears the clipboard after.
    4. Make sure W:/Projects/recall-poster/.env has IG_FB_DM_TOKEN (the Facebook Login user token).

  Run with -DryRun first. It only prints the steps and touches nothing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File dm-webhook/deploy.ps1 -ProjectRef abcdefghijklmnopqrst -DryRun
#>
param(
  [Parameter(Mandatory = $true)][string]$ProjectRef,
  [switch]$ApplyMigration,
  [switch]$SkipMigration, # kept so old command lines still work: skipping is now the default
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent $Here
$EnvSource = Join-Path $RepoRoot '.env'
$KeysFile = Join-Path $RepoRoot '.env.dm-engine'
$FunctionName = 'ig-dm-webhook'
$TempEnv = Join-Path $env:TEMP ("dm-engine-secrets-{0}.env" -f ([guid]::NewGuid().ToString('N')))
$GraphBase = 'https://graph.facebook.com/v25.0'
$IgAccountId = '17841433632292886' # @recallengine (IG_ACCOUNT_ID_DEFAULT in handler.ts)

function Write-Step([string]$text) {
  Write-Host ''
  Write-Host ("== " + $text)
}

function Get-Last4([string]$value) {
  if ($value.Length -le 4) { return '****' }
  return ('...' + $value.Substring($value.Length - 4))
}

function New-Key {
  # 32 random bytes, base64url without padding
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  return ([Convert]::ToBase64String($bytes)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

function Read-EnvFile([string]$path) {
  $map = @{}
  if (-not (Test-Path -LiteralPath $path)) { return $map }
  foreach ($line in [System.IO.File]::ReadAllLines($path)) {
    $t = $line.Trim()
    if ($t.Length -eq 0 -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    if ($i -lt 1) { continue }
    $k = $t.Substring(0, $i).Trim()
    $v = $t.Substring($i + 1).Trim()
    if ($v.Length -ge 2 -and (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'")))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    $map[$k] = $v.TrimStart([char]0xFEFF)
  }
  return $map
}

function Write-Utf8NoBom([string]$path, [string]$text) {
  [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

# The CLI changed its target flag between versions: older ones take --project-ref, newer ones --remote=<ref>.
function Get-TargetFlag {
  $help = (& npx supabase secrets set --help 2>&1 | Out-String)
  if ($help -match '--remote') { return "--remote=$ProjectRef" }
  if ($help -match '--project-ref') { return "--project-ref=$ProjectRef" }
  return $null
}

# The engine sends with a Page token. The .env holds the owner's Facebook user token. That token can mint a token
# for every Page he manages. Ask Graph for the Page that owns our Instagram account and keep only its token. A Page
# token from a long-lived user token does not expire. The token goes in a header, never in the URL.
function Get-PageToken([string]$userToken) {
  $uri = $GraphBase + '/me/accounts?fields=id,access_token,instagram_business_account&limit=100'
  try {
    $r = Invoke-RestMethod -Method Get -Uri $uri -Headers @{ Authorization = ('Bearer ' + $userToken) } -TimeoutSec 30
  } catch {
    throw ('The Page lookup (/me/accounts) failed: HTTP ' + $_.Exception.Response.StatusCode.value__ + '. Check IG_FB_DM_TOKEN in .env.')
  }
  $page = @($r.data | Where-Object { $_.instagram_business_account -and $_.instagram_business_account.id -eq $IgAccountId }) | Select-Object -First 1
  if (-not $page -or -not $page.access_token) { throw ('No Page linked to Instagram account ' + $IgAccountId + ' in this token. Check the token permissions.') }
  return @{ id = [string]$page.id; token = [string]$page.access_token }
}

function Remove-SecretsFile([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) { return }
  for ($i = 0; $i -lt 3; $i++) {
    Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath $path)) { Write-Host 'Temporary secrets file deleted.'; return }
    Start-Sleep -Seconds 2
  }
  if (Test-Path -LiteralPath $path) {
    Write-Warning ('The temporary secrets file could NOT be deleted. It holds the App Secret and the Page token. Delete it by hand now: ' + $path)
  }
}

# --yes: the CLI refuses hosted changes from an agent without it. Running this script IS the owner's confirmation.
function Invoke-Supabase([string[]]$cliArgs) {
  & npx supabase @cliArgs
  if ($LASTEXITCODE -ne 0) { throw ("supabase " + $cliArgs[0] + " failed with exit code " + $LASTEXITCODE) }
}

if ($ProjectRef -notmatch '^[a-z0-9]{20}$') {
  Write-Host 'Warning: the project ref is normally 20 lowercase letters and digits. Check it in the Supabase dashboard URL.'
}

if ($DryRun) { Write-Host 'DRY RUN: nothing below is executed. Steps are only printed.' }

try {
  # ---- a. CLI and migration file
  Write-Step 'Step a: check the Supabase CLI and the migration file'
  $migrations = @(Get-ChildItem -LiteralPath (Join-Path $Here 'supabase/migrations') -Filter '*.sql' -ErrorAction SilentlyContinue)
  if ($migrations.Count -eq 0) { throw 'No supabase/migrations/*.sql found next to this script.' }
  Write-Host ("Found migration: " + ($migrations | ForEach-Object { $_.Name }) -join ', ')
  if ($DryRun) {
    Write-Host 'Would run: npx supabase --version'
    $targetFlag = "--remote=$ProjectRef"
    Write-Host ("Target flag (assumed for the dry run): " + $targetFlag)
  } else {
    Invoke-Supabase @('--version')
    $targetFlag = Get-TargetFlag
    if (-not $targetFlag) { throw 'This CLI version accepts neither --remote nor --project-ref. Update it: npm i -g supabase' }
    Write-Host ("Target flag for this CLI: " + ($targetFlag -replace '=.*', '=<ref>'))
  }

  # ---- b. migration (by hand by default: db push on a shared project can break the other repo's history)
  Write-Step 'Step b: the migration'
  if ($ApplyMigration) {
    Write-Host 'Command: npx supabase db push <target flag> (-ApplyMigration). Only for a project whose migrations all live in this folder.'
    if (-not $DryRun) {
      Invoke-Supabase @('db', 'push', $targetFlag)
    }
  } else {
    Write-Host 'Not applied here. Paste dm-webhook/supabase/migrations/*.sql into the Supabase SQL editor of the project (safe to run twice).'
    Write-Host 'Do not use supabase db push against a project whose migrations live in another repo.'
  }

  # ---- c. generate keys (or reuse the saved ones so a re-deploy never breaks the Meta setup)
  Write-Step 'Step c: generate META_VERIFY_TOKEN, CRON_KEY, ENGINE_TRIGGER_KEY, and REPORT_KEY'
  $names = @('META_VERIFY_TOKEN', 'CRON_KEY', 'ENGINE_TRIGGER_KEY', 'REPORT_KEY')
  $keys = [ordered]@{}
  $saved = Read-EnvFile $KeysFile
  if ($DryRun) {
    Write-Host 'Would generate 4 random 32-byte base64url values (or reuse the ones already saved in .env.dm-engine).'
  } else {
    foreach ($n in $names) {
      if ($saved.ContainsKey($n) -and $saved[$n].Length -ge 32) {
        $keys[$n] = $saved[$n]
        Write-Host ("$n reused from .env.dm-engine (" + (Get-Last4 $keys[$n]) + ')')
      } else {
        $keys[$n] = New-Key
        Write-Host ("$n generated (" + (Get-Last4 $keys[$n]) + ')')
      }
    }
  }

  # ---- d. Meta app secret and page token
  Write-Step 'Step d: read META_APP_SECRET from the clipboard and get the Page token for IG_PAGE_TOKEN'
  if ($DryRun) {
    Write-Host 'Would read the clipboard (must be 32 hex characters) and clear it after.'
    Write-Host ('Would exchange IG_FB_DM_TOKEN (a user token) for the Page token of Instagram account ' + $IgAccountId + ' via GET /me/accounts.')
  } else {
    $appSecret = ((Get-Clipboard -Raw) | Out-String).Trim()
    Set-Clipboard -Value ' ' # the App Secret must not stay in the clipboard or its history
    if ($appSecret -notmatch '^[0-9a-fA-F]{32}$') {
      throw 'The clipboard does not hold a 32-character hex App Secret. Copy it from Meta App Dashboard, Settings, Basic, then run again.'
    }
    Write-Host ("META_APP_SECRET read from the clipboard (" + (Get-Last4 $appSecret) + '). The clipboard is cleared.')
    $src = Read-EnvFile $EnvSource
    if (-not $src.ContainsKey('IG_FB_DM_TOKEN') -or $src['IG_FB_DM_TOKEN'].Length -lt 20) {
      throw ("IG_FB_DM_TOKEN is missing or too short in " + $EnvSource)
    }
    $page = Get-PageToken $src['IG_FB_DM_TOKEN']
    $pageToken = $page.token
    $pageId = $page.id
    $src = $null
    Write-Host ("IG_PAGE_TOKEN is the Page token of Page " + $pageId + " (" + (Get-Last4 $pageToken) + '), not the user token.')

    # Save the generated keys before anything remote happens, so they are never lost.
    $ignored = $false
    $gi = Join-Path $RepoRoot '.gitignore'
    if (Test-Path -LiteralPath $gi) {
      $giText = [System.IO.File]::ReadAllText($gi)
      $ignored = ($giText -match '(?m)^\s*\.env\.\*\s*$')
    }
    if (-not $ignored) {
      Write-Warning '.gitignore does not contain .env.* so .env.dm-engine would be committed. Add ".env.dm-engine" to .gitignore first. Nothing was saved.'
      throw 'Refusing to write the keys file into an unprotected folder.'
    }
  }

  # ---- e. secrets
  Write-Step 'Step e: set the secrets through a temporary env file (deleted afterwards). DM_ENGINE stays off.'
  if ($DryRun) {
    Write-Host 'Would write META_APP_SECRET, META_VERIFY_TOKEN, IG_PAGE_TOKEN, IG_PAGE_ID, CRON_KEY, ENGINE_TRIGGER_KEY, REPORT_KEY, and DM_ENGINE=off to a temp file.'
    Write-Host 'Would run: npx supabase secrets set --env-file <temp file> <target flag>'
  } else {
    # g (moved earlier on purpose): save the keys before pushing anything.
    $lines = @()
    foreach ($n in $names) { $lines += ($n + '=' + $keys[$n]) }
    Write-Utf8NoBom $KeysFile (($lines -join "`r`n") + "`r`n")
    Write-Host ("Saved the 4 generated keys to " + $KeysFile + ' (git-ignored).')

    $envLines = @(
      ('META_APP_SECRET=' + $appSecret),
      ('IG_PAGE_TOKEN=' + $pageToken),
      ('IG_PAGE_ID=' + $pageId),
      'DM_ENGINE=off'
    )
    foreach ($n in $names) { $envLines += ($n + '=' + $keys[$n]) }
    Write-Utf8NoBom $TempEnv (($envLines -join "`n") + "`n")
    Invoke-Supabase @('secrets', 'set', '--env-file', $TempEnv, $targetFlag, '--yes')
  }
}
finally {
  Remove-SecretsFile $TempEnv
  $appSecret = $null
  $pageToken = $null
}

# ---- f. deploy
Write-Step 'Step f: deploy the function (no JWT check: Meta cannot send one)'
Write-Host ("Command: npx supabase functions deploy $FunctionName --no-verify-jwt <target flag>")
Write-Host 'Run from the dm-webhook folder so campaigns.json is bundled.'
if (-not $DryRun) {
  Push-Location $Here
  try { Invoke-Supabase @('functions', 'deploy', $FunctionName, '--no-verify-jwt', $targetFlag, '--yes') }
  finally { Pop-Location }
}

# ---- g. keys file (already written in step e for a real run)
Write-Step 'Step g: keys file'
if ($DryRun) {
  Write-Host ("Would save the 4 generated keys to " + $KeysFile + ' (needs .env.* in .gitignore).')
} else {
  Write-Host ("Keys are in " + $KeysFile + '. Open that file to copy them. They are never printed here.')
}

# ---- h. next steps
Write-Step 'Step h: what to do next'
$callback = "https://$ProjectRef.supabase.co/functions/v1/$FunctionName"
Write-Host ("Callback URL: " + $callback)
Write-Host ''
Write-Host 'The engine is deployed with DM_ENGINE=off. It answers Meta but sends nothing. Next, by hand:'
Write-Host '1. Meta App Dashboard, Webhooks, object Instagram. Paste the callback URL above.'
Write-Host '   For the verify token, copy META_VERIFY_TOKEN from .env.dm-engine. Press Verify and Save.'
Write-Host '2. Subscribe the Instagram fields: comments, messages, messaging_postbacks, and messaging_referrals.'
Write-Host '3. Run the live smoke test: npx tsx dm-webhook/test/smoke.mts --url <callback URL> --mode all'
Write-Host '   (set META_APP_SECRET in your shell first). It never sends a real DM.'
Write-Host '4. Add ENGINE_TRIGGER_KEY as a GitHub Actions secret and the callback URL as the variable ENGINE_URL.'
Write-Host '5. Run the cron migration (20261217000000_dm_cron.sql). It generates the key in the database and schedules /cron every 5 minutes.'
Write-Host '6. Switch the engine on when you are ready: npx supabase secrets set DM_ENGINE=on <target flag>'
Write-Host '7. Before the bot switches: write a test comment with the keyword from a test account. POST its ids'
Write-Host '   to <callback URL>/trigger (header x-engine-key). It must answer {"status":"sent"} and the test account'
Write-Host '   must get the DM. That proves the Page token works for a real send. Only then set BOT_DM_ROUTE=engine.'
Write-Host '8. Open the owner report: <callback URL>/report and type REPORT_KEY from .env.dm-engine into the form.'
Write-Host '   Rollback: set the bot to BOT_DM_ROUTE=direct. Keep DM_ENGINE=drain until the report shows 0 queued and 0 pending. Then set it off.'
Write-Host ''
if ($DryRun) { Write-Host 'Dry run finished. Nothing was changed.' } else { Write-Host 'Done.' }
