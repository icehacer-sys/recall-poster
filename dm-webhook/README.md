# Recall DM engine (ig-dm-webhook)

A free comment-to-DM engine for @recallengine: one Supabase Edge Function plus three Postgres tables. The design is in `SPEC.md`. Not deployed.

## What it does

- **Link mode (works today under Standard Access).** A keyword comment gets one private reply: the campaign's text with the clean link (`link.display`), the follow ask, and the year question. A public reply from the campaign pool goes under the comment only after the DM went out.
- **Gate mode (after Meta allows it).** The private reply is a short opener with no link. Any message from them (text, tap, sticker, image, or audio) runs the follow check. Following: the link comes first as a one-button message. The voice note (only after a passed check), the year question, and one follow-up come after it. Not following: wait 20 s and check again. Still not following: ask again with «تم ✅». The third failure fails open with the link and a soft follow ask. A follow-check error also fails open.
- **Triggers:** keyword comments (forwarded by the GitHub bot or sent by the webhook `comments` field), DM keywords ("ابعتلي clinical"), story replies, ig.me ref links (`ref=<campaign id>`), and ice breakers (`CAMPAIGN:<id>`).
- **Replies:** a year answer is tagged on the lead. «stop», «وقف», or «الغاء» suppresses the person for good and confirms once. Anything else marks `needs_human` for the owner's report.
- **Safety:** signed webhooks only (bodies capped at 1 MB while they stream in), constant-time keys, Meta retries handled once, never a DM to someone who did not trigger, one DM per person per post, opt-outs on every path (also while the engine is off), the 24-hour window, 600 private replies an hour plus a daily cap (the rest wait as `queued`), and the 90-day purge by last activity. Logs never hold names, message text, tokens (even one Meta echoes back), or a full IGSID.
- **Failures:** a token or permission fault pauses the queue (no lead fails, `/trigger` answers 503). One lead's server error never blocks the queue (at most 6 tries). A crash after a reply leaves a claim that `/cron` finishes.

## Files

- `campaigns.json`: the campaigns, reviewed in git and bundled at deploy. The seed is `clinical` in link mode. The public replies, the opener, the soft follow ask, and the opt-out confirmation are drafts for the owner.
- `supabase/functions/ig-dm-webhook/campaigns.ts`: the loader and validator. Any error turns the engine off.
- `supabase/functions/ig-dm-webhook/handler.ts`: routes and flows. It uses no Deno APIs.
- `supabase/functions/ig-dm-webhook/index.ts`: Deno entry and the Supabase queries.
- `supabase/migrations/20261216120000_dm_engine.sql`: `dm_leads`, `dm_events`, `dm_suppress`, the `dm_funnel` report function, and the report grants.
- `supabase/migrations/20261217000000_dm_cron.sql`: the `/cron` schedule. It creates the Vault key inside the database, the `dm_cron_key_ok` check, and the 5-minute pg_cron job.
- `test/`: offline tests with a fake Graph API and a fake database.

## Campaign rules (checked at load and in tests)

Every button and quick-reply title is at most 20 characters. Every message is at most 1000 bytes (`{link}` is measured as `link.display`). The opener is at most 120 characters with at most one emoji and one question and no link. A link template has at most 2 buttons (one today). Keywords are normalised like `comments/src/keywords.ts`. Two active campaigns may not claim one keyword on the same posts. Unknown keys are refused (keys starting with `_` are notes). Owner style rules also apply: no comma, no period outside a URL or @handle, an emoji ends its line, no «دكتور» and no «أنا مصطفى». Gate mode never uses a public reply that says the link is already in the messages.

## Routes

| Route | Auth | Does |
|---|---|---|
| `GET /` | `META_VERIFY_TOKEN` | Meta's handshake (works while the engine is off) |
| `POST /` | `X-Hub-Signature-256` with `META_APP_SECRET`, checked before parsing | webhook events |
| `POST /trigger` | header `x-engine-key` = `ENGINE_TRIGGER_KEY` | the bot forwards `{comment_id, media_id, keyword, comment_at, shortcode, user_hash}` (`user_hash` is an HMAC of the username, never the username) |
| `GET /go/<lead id>` | none (unguessable uuid) | kept for old links only. Records the first click and answers 302 to the campaign link with utm tags |
| `POST /cron` | header `x-cron-key` = `CRON_KEY` or the database key (`dm_cron_key_ok`) | stale claims, the queue, follow-ups, and the purge |
| `GET /report` | none | a form: type `REPORT_KEY` there. The key goes in a POST body, never in the URL (browser history and request logs) |
| `POST /report` | form field `key`, or header `x-report-key` (also on GET) | the funnel (today, 7 days, all), the waiting counts, and warm leads with usernames. Form field `format`: `html`, `text`, or `json` |

With the engine off or draining, `/trigger` answers 503 (not 200). The bot then keeps the comment and retries. A token or permission fault also answers 503. No comment is lost during a rollback. The bot puts the answers `no_campaign`, `failed`, and `expired` on its owner list.

The username HMAC uses `ENGINE_TRIGGER_KEY`. Rotating that key makes opt-outs recorded before it match by IGSID only (webhook and DM paths), not on the bot's path.

## Test

From the repo root:

```bash
npx tsx dm-webhook/test/campaigns-test.ts
npx tsx dm-webhook/test/handler-test.ts
npx tsx dm-webhook/test/repo-test.ts
npx tsx dm-webhook/test/smoke-offline.mts
npx tsc -p dm-webhook
```

## Environment (names only, set as Edge Function secrets)

| Name | Needed | Meaning |
|---|---|---|
| `DM_ENGINE` | yes | `on` to act; `drain` only sends the queue (for a rollback); anything else is off (opt-outs are still recorded) |
| `META_APP_SECRET` | yes | app secret for the signature check |
| `META_VERIFY_TOKEN` | yes | long random string, also typed into the Meta dashboard |
| `IG_PAGE_TOKEN` | yes | Page token (not the user token) for messages and the follow check. deploy.ps1 gets it from `/me/accounts` |
| `ENGINE_TRIGGER_KEY` | yes | long random string, also a GitHub secret for the bot |
| `CRON_KEY` | no | only for manual `/cron` calls. pg_cron uses a key generated in the database (see the cron migration) |
| `REPORT_KEY` | yes | long random string for the report link |
| `IG_COMMENT_TOKEN` | no | token for public comment replies (defaults to `IG_PAGE_TOKEN`) |
| `ENGINE_PUBLIC_URL` | no | no longer used (DMs carry no tracked link) |
| `DM_HOURLY_CAP` | no | default 600, at most 750 |
| `DM_DAILY_CAP` | no | default 3000 |
| `IG_PAGE_ID`, `IG_ACCOUNT_ID`, `IG_GRAPH_BASE` | no | default to the @recallengine Page, its Instagram account, and Graph v25.0 |

The bot (GitHub repository settings) needs `BOT_DM_ROUTE=engine` and `ENGINE_URL` (variables) plus `ENGINE_TRIGGER_KEY` (secret).

## Deploy (phase 1, after the owner's OK)

1. Run `supabase/migrations/20261216120000_dm_engine.sql` in the SQL editor of the target project. Do not use `supabase db push` against a project whose migrations live in another repo (deploy.ps1 only pushes with `-ApplyMigration`).
2. Run `dm-webhook/deploy.ps1 -ProjectRef <project-ref>`. It exchanges the user token for the Page token, sets the secrets with `DM_ENGINE=off`, checks that its temporary secrets file is gone, and deploys with `--no-verify-jwt`.
3. Run `supabase/migrations/20261217000000_dm_cron.sql` the same way. It needs no manual step: the key is generated inside the database and the job runs every 5 minutes.
4. Set `DM_ENGINE=on`. Prove one real send: a test comment with the keyword from a test account, POSTed to `/trigger`, must answer `sent` and the DM must arrive. Then open `/report` and type the key.
5. Only then set the bot's `BOT_DM_ROUTE=engine`, `ENGINE_URL`, and `ENGINE_TRIGGER_KEY`.

Phase 2 (gate mode) also needs the Meta webhook: callback URL `https://<project-ref>.supabase.co/functions/v1/ig-dm-webhook`, the verify token, and the Instagram fields `messages`, `messaging_postbacks`, `comments`, and the referral field for ig.me links (its exact name in the dashboard list is not verified). Then subscribe the Page with `POST /{PAGE_ID}/subscribed_apps?subscribed_fields=messages,messaging_postbacks` (Page token in the Authorization header).

## Rollback

- Bot first: set `BOT_DM_ROUTE=direct` (or delete it). The bot sends today's DM again.
- Then the engine: set `DM_ENGINE=drain`. `/cron` sends the comments the bot already handed over. Wait until the report shows 0 queued and 0 pending.
- Then set `DM_ENGINE=off`. Webhooks are still answered 200 (opt-outs are recorded). `/trigger` answers 503. Tracked links keep redirecting.

## Not verified (test live)

- `campaigns.json` sits outside the function folder. If `supabase functions deploy` does not bundle it, copy it next to `index.ts` and change the import.
- Supabase may serve `text/html` from `*.supabase.co` as plain text. If the report or its form shows raw HTML, call it with the header: `curl -H "x-report-key: <REPORT_KEY>" "<callback URL>/report?format=text"`.
- Whether Supabase's invocation logs keep the query string (check one log row after deploy). The key is never in the URL now.
- That `GET /{igsid}?fields=username` works under Standard Access for someone who messaged us (used for the warm list and the opt-out HMAC; without it opt-outs match by IGSID only).
- The Graph error codes treated as token or permission faults are inferred from Meta's error pages, not tested. So is 80002 as a throttle.
- Whether a Page token can post public comment replies (set `IG_COMMENT_TOKEN` if not).
- That a private reply's answer carries `recipient_id`. Without it, replies cannot be matched to the lead (the engine logs it).
- That a comment webhook's `from.id` equals the IGSID (used only for opt-out and person dedupe before sending).
- Everything in SPEC.md section 9.
