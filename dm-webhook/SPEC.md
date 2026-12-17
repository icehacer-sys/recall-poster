# Recall DM engine: spec v1 (16 Dec 2026)

Goal: a free comment-to-DM engine for @recallengine that matches the paid tools and works for every reel.

Sources: Meta docs (private replies, quick replies, user profile, ice breakers, ig.me links, webhooks, and rate limits) and vendor playbooks (Inro, ManyChat). Vendor numbers are claims, marked as such.

## 1. Principles

1. **Free and ours.** Our own Meta app, one Supabase Edge Function (`ig-dm-webhook`), and Postgres tables. No paid tool.
2. **One sender.** Only the engine sends DMs. Once the engine is live (`BOT_DM_ROUTE=engine`) the GitHub comment bot stops sending private replies itself. It forwards keyword comments to the engine's `/trigger` route instead. One place decides and dedupes, so nobody gets two DMs.
3. **Works today, grows later.** `link` mode runs under Standard Access (one private reply per comment). `gate` mode (opener, follow check, link, voice note, and follow-up) switches on when Meta allows it (Path A test or Advanced Access). Both are the same code path with a campaign flag.
4. **Every reel can have its own campaign.** Each reel can get its own keyword and lead magnet. One "all posts" campaign holds the evergreen keyword.
5. **Private by default.** Logs never hold names or message text. We store the minimum, purge after 90 days, and honour opt-out.
6. **No secrets in the public repo.** The GitHub bot never gets the Supabase service key. It calls `/trigger` with a narrow secret (`ENGINE_TRIGGER_KEY`) that can only create triggers.

## 2. Campaigns (`dm-webhook/campaigns.json`, bundled at deploy, reviewed in git)

```
{
  "id": "clinical",
  "active": true,
  "priority": 0,                   // optional whole number, default 0. The higher one wins when a comment names two campaigns
  "keywords": ["clinical", "clinicals", "كلينيكال", "كلينكال", "كلينيكل", "كلينكل", "كلنيكال", "كلنكال"],
  "match": "bare",                 // "bare" = the comment is only the keyword (see the matching rules below); "contains" = the keyword appears as a whole word
  "scope": { "media": "all" },     // or { "media": ["<media id>", "<shortcode>"] }
  "mode": "link",                  // "link" today; "gate" after Meta allows it
  "public_replies": ["...", "...", "..."],  // 3 to 5, each tells non-followers to check message requests
  "opener": { "text": "...", "quick_reply": "تم ✅", "style": "text" },  // style "quick_reply" only after the live render test passes
  "link": { "url": "https://recallengine.app/clinical", "display": "recallengine.app/clinical", "button": "افتح الـ clinical", "text": "...", "extra_buttons": [{ "title": "...", "url": "https://..." }] },  // {link} in any message becomes display. extra_buttons is optional
  "voice_note_url": "",            // empty = no voice note
  "followup": { "delay_minutes": 180, "text": "", "only_if_not_clicked": true },
  "ask_year": false,
  "variants": []                   // optional A/B: [{ "id": "A", "weight": 50, "opener": {...} }, ...]
}
```

Rules checked at load (and in tests): every button and quick-reply title is at most 20 characters; every Arabic message is at most 1000 bytes (Meta's limit, about 500 Arabic letters); the first message is at most 120 characters with at most one emoji and one question (Inro claim: short first messages convert best); at most 2 buttons in all (link.button plus link.extra_buttons); priority is a whole number; keywords normalised the same way as `comments/src/keywords.ts`.

Owner style rules (16 Dec 2026), checked on every message after `{link}` is filled in:

- No `,` or `،` anywhere.
- No `.` except inside a URL, a domain such as recallengine.app, or an @handle.
- An emoji ends its line. Nothing but more emoji may follow it on the same line.
- No «دكتور» and no «أنا مصطفى». Only the voice note says who he is.

**Links in messages.** `{link}` always becomes `link.display` (a clean domain and path). DMs never carry the per-lead `/go/<lead id>` link. The `/go` route stays so old links keep working. The button template's `web_url` is `link.url`. The cost: no per-lead click tracking or utm tags for new DMs.

**Extra buttons.** `link.extra_buttons` adds link buttons after the main one in the gate-mode template (same `web_url` type and the same 20-character title limit). The total stays at 2 (`MAX_BUTTONS`). If Meta refuses the template the text-only fallback lists every link on its own line: the main one (`link.display`, unless the text already holds `{link}`) and then each extra button's URL without the scheme.

**Second campaign "30k" (Easter egg, owner-approved 17 Dec 2026).** A paper in the 20K reel tells people to comment 30K. The campaign is in `campaigns.json` with `"active": false` and switches on only on posting day when the discount code exists. Gate mode, all posts, the same voice note as clinical, priority 10. Keywords are `30k` and `30ك`. Arabic-Indic digits become Latin digits before any match. That is why ٣٠K, ٣٠k, ٣٠ك, and "30 K" all match. Its gift message has two buttons: pricing first and the clinical page second. The follow-up (180 minutes) does not wait on clicks because DMs carry clean links and clicks are not tracked. The comment bot (`comments/src/keywords.ts`) knows only the clinical keywords. Meta delivers 30K comments to the engine directly. The engine is the source of truth for this campaign.

**Third campaign "recall" (owner-approved 17 Dec 2026).** The 20K reel's call to action is now «اكتب recall في الكومنت». The campaign is active in gate mode on all posts with priority 0 and the same voice note as clinical. Keywords are `recall`, `recallengine`, and the Arabic spellings ريكول, ريكال, ريكوول, and ريكل. Latin typos within one edit are handled by the shared rule. The opener asks for the follow and «تم». The link message opens `https://www.recallengine.app/signup?utm_source=instagram&utm_medium=dm&utm_campaign=20k_recall` and shows `recallengine.app`. Its follow-up is empty. The brand written out matches: "Recall Engine" and "recallengine" join into one word `recallengine`. A mention of our own account does not match: the engine removes `@recallengine` from the text before any match, so a bare "@recallengine" (a tag or a mention) sends no DM. The same removal applies to every campaign and to DMs. "@recallengine_x" and other accounts are not touched. "clinical recall" in one comment sends exactly one DM. Both campaigns match at priority 0, so the first one in the file wins (clinical). "recall 30K" goes to 30k when it is active. The comment bot (`comments/src/keywords.ts`) knows only the clinical keywords and is unchanged. Meta delivers recall comments to the engine directly.

**Two keywords in one comment.** When a comment holds the keywords of more than one campaign (for example "clinical 30K" or "30K clinical 🔥") the keywords of the other campaigns count as allowed words in the bare match. The other campaigns' keywords count even when those campaigns are inactive. That is why "clinical 30K" reaches clinical while 30k is off. Only active campaigns can win. The highest `priority` wins. On a tie a campaign scoped to the post beats an all-posts campaign. The same order applies to DM keywords. One comment still gets exactly one private reply. With 30k off, "30K" alone matches nothing.

**Keyword matching** (comments and DMs, same rules in `comments/src/keywords.ts` and `campaigns.ts`, same cases in `dm-webhook/test/keyword-cases.json`). After the normalisation (NFKC, lower case, letters and digits only) a comment matches a campaign when it is:

1. only a keyword (the bare match), or
2. a word one typo away from a Latin keyword of 6 or more letters (an edit distance of 1: clincal, clinicl, clinica, cllinical), or
3. a keyword (or typo) plus only these filler words (and the keywords of other campaigns, see above): عايز, عاوز, ابعت, ابعتلي, ابعتهولي, ممكن, لو سمحت, اللينك, لينك, link, please, pls, plz, send, me, the, تم, done, and emoji or punctuation. At most 8 words.

A number followed by a one-letter word is read as one word ("30 K" is 30k). A longer sentence that merely mentions the keyword ("the clinical presentation is classic") does not match. A DM or story reply uses the whole-word "contains" match with the same typo rule.

## 3. Triggers

| Trigger | Source | Notes |
|---|---|---|
| Comment keyword | webhook `comments` field (the GitHub bot forwards to `/trigger` as the fallback) | Meta may not deliver comment webhooks for non-role users under Standard Access. The bot covers that gap |
| DM keyword | webhook `messages` (text matches a campaign keyword, typos included) | lets stories say "ابعتلي clinical" |
| Story reply | webhook `messages` with a story reply (payload shape not verified: log it on first sight) | same keyword match |
| ig.me ref link | webhook `messaging_referrals` with `ref=<campaign id>` | for the bio and story links; also resets the 24-hour window |
| Ice breaker | webhook `messaging_postbacks` payload `CAMPAIGN:<id>` | up to 4 questions, set once with the API (phase 3) |

## 4. The flow

### link mode (works today)
1. Dedupe on the comment ID and on (campaign, person, post) with database keys. Skip opted-out people. The person is known by an HMAC of the username (keyed with `ENGINE_TRIGGER_KEY`) on both the bot and the webhook path, or by the webhook's `from.id`. An opt-out stores that HMAC too. The bot's `/trigger` (which carries no IGSID) is then checked as well.
2. Private reply: the link text with the clean `link.display` link plus the follow ask and the year question. No tracked link.
3. Public reply from the pool, only after the private reply succeeded.

### gate mode (after Meta allows it)
1. Dedupe as above.
2. Opener private reply: under 120 characters, one emoji, one question, and no link (Inro claim: link-second converts better). Asks them to follow and reply «تم».
3. Public reply from the pool.
4. Their next message opens the 24-hour window and gives consent. **For a lead waiting on the follow (stages awaiting_follow, link_failed, and new), ANY inbound message runs the follow check:** any text in any wording or language («تم», «تمام», «done», Franco like "3amalt follow", emoji only), a quick-reply tap, a postback, a sticker, an image, or an audio attachment. «stop», «وقف», and «الغاء» still win first. If the text looks like a real question (it has ؟ or ?, or more than 8 words) the lead is also marked `needs_human` so the owner reads it. Then the follow check (`is_user_follow_business`):
   - true: send the link as a button template with one button (`web_url` is `link.url`). Next send the voice note (an audio attachment: Instagram shows it as an audio message, not a voice-note bubble; aac, m4a, wav, or mp4 up to 25 MB). Last, schedule the follow-up.
   - false: wait 20 s and check once more. New follows may lag (not documented by Meta). Still false: the `follow_retry` text with «تم ✅». After 3 tries it fails open: it sends the link with a soft follow ask.
   - error (for example 230): fail open. Send the link and log `follow_error`.
   - **The voice note goes out only when the check returned true.** It says «شكرا إنك تابعتنا», so it is never sent on the fail-open path (a follow error or the third failed try, which is the soft-follow path) and never in link mode.
5. Year question (when `ask_year`): quick replies سنة 1 to سنة 6 and «مش طالب طب». The answer is tagged on the lead.
6. Follow-up: one message at `delay_minutes`, only inside 24 hours of their last message, and only if they have not clicked when `only_if_not_clicked`. Empty text means no follow-up.
7. Anything else they write after the link is sent: a year answer is tagged, the rest is marked `needs_human` and shown in the owner report. The owner answers by hand (and sends his voice note by hand in link mode).
8. «stop», «وقف», or «الغاء»: suppress for good and confirm once.

## 5. Data (Postgres, RLS on, no client policies, service role only)

- `dm_leads` columns: id (uuid), campaign_id, igsid (null until known), comment_id (unique when present), media_id, comment_at, commenter_key (unique per campaign and post), username, attempts, source, stage, variant, follow_retries, is_following, follow_error, year, needs_human, opted_out, link_sent_at, link_clicked_at, voice_sent_at, followup_due_at, followup_sent_at, last_user_message_at, created_at, and updated_at. Source is one of comment, dm, story, ref, and icebreaker.
- A username is stored only for people who messaged us (so the owner can reply). It is never logged.
- `dm_events`: lead_id, campaign_id, type, variant, at. Types: triggered, queued, expired, private_reply_sent, private_reply_failed, private_reply_unclear, public_reply_sent, replied, follow_pass, follow_fail, follow_error, link_sent, link_unclear, link_clicked, voice_sent, voice_failed, year_tagged, followup_sent, followup_skipped_window, followup_failed, opted_out, and needs_human.
- `dm_suppress`: igsid, user_hash (the username HMAC, when Meta gives the username), and at (opt-outs).
- A purge job deletes leads with no activity (updated_at) for 90 days and events older than 90 days.

## 6. Routes (one Edge Function, `--no-verify-jwt`)

| Route | Auth | Does |
|---|---|---|
| GET `/` | verify token | Meta's webhook handshake |
| POST `/` | `X-Hub-Signature-256` with the app secret, checked before parsing | webhook events (idempotent on Meta retries) |
| POST `/trigger` | `x-engine-key` (constant-time) | the GitHub bot forwards a keyword comment: comment_id, media_id, keyword (or campaign_id), and optional comment_at, shortcode, and user_hash. Answers 200 with a status (sent, queued, duplicate, suppressed, failed, expired, or no_campaign), or 503 when the engine is off or draining or when a token or permission fault pauses sending, so the bot keeps the comment |
| GET `/go/<lead id>` | none (the id is an unguessable uuid) | kept for old links (new DMs carry no `/go` link). Logs `link_clicked` and redirects (302) to the campaign link with `utm_source=instagram&utm_medium=dm&utm_campaign=<campaign>&utm_content=<short lead id>` |
| POST `/cron` | `x-cron-key`: the env `CRON_KEY` (manual calls) or a key the database approves through `dm_cron_key_ok` | due follow-ups, retries, and the 90-day purge. Called every 5 minutes by pg_cron through pg_net. The migration `20261217000000_dm_cron.sql` generates the key inside the database and keeps it in Vault. Nobody types or prints it. A database error answers 401 and never opens the route. A positive answer is cached for 60 seconds per isolate |
| GET or POST `/report` | `REPORT_KEY` (long random) in the form's POST body or the `x-report-key` header, never in the URL | GET with no header shows a key form. Then an HTML page for the owner: the funnel per campaign and variant for today, 7 days, and all time (triggered, DM sent, DM failed, DM unclear, replied, follow pass, link sent, clicked, follow-up sent, opted out), the queued, pending, and checking counts, plus the warm leads list with the username (needs_human or year given) |

Kill switch: `DM_ENGINE=off` sends nothing. Webhooks answer 200 and only record opt-outs (no confirmation). `/trigger` answers 503 so the bot keeps the comment. `/cron` does nothing. `DM_ENGINE=drain` is the same, except `/cron` still sends the queue and resets stale claims, for a rollback. Caps: 600 private replies an hour (Meta allows 750) plus a daily cap. Triggers over the cap wait as `queued`. `/cron` drains them inside the 7-day private-reply window, nearest deadline first, with a 90-second budget a run.

Graph errors fall in four classes. Token or permission faults (codes 190, 102, 463, 467, and 10 or 200 with no subcode) pause the queue and stop the run: no lead fails. Rate limits (429, 4, 17, 32, 613, and 80002) and network failures stop the run. Server errors (5xx, codes 1 and 2, is_transient) make only that lead wait, at most 6 tries. Anything else is final for that lead. A retry refused after a timeout or server error counts as sent and is flagged as unclear, because the first try most likely arrived.

## 7. Safety checks (tests must cover each)

Signature rejected when missing or wrong; an oversized body stops at 1 MB before the signature check; handshake; kill switch (and opt-outs recorded while off); echoes and our own account ignored; Meta retry of the same event does nothing twice; never DMs anyone who did not trigger; respects the 24-hour window; caps and queue; opt-out on every path (webhook, DM, and `/trigger`); one DM per person per post; the 1000-byte check; fail-open on follow errors; a crash after a tap is finished by `/cron`; no token (even one Meta echoes), name, or message text in any log line; `/trigger`, `/cron`, and `/report` reject wrong keys; and `/go` with an unknown id redirects to the plain campaign link.

## 8. Rollout

1. **Phase 0 (now):** build and test, nothing deployed.
2. **Phase 1 (owner's OK plus the App Secret):** deploy in link mode with the Page token (deploy.ps1 exchanges the user token for it). Prove one real `/trigger` send on a test comment. Then the bot switches to `BOT_DM_ROUTE=engine`. Gains today under Standard Access: per-lead click tracking, the owner report, the queue, and opt-out.
3. **Phase 2 (Path A test):** subscribe the webhooks. Test gate mode with a test account that has no role on the app. Also test whether a quick reply renders inside a private reply. Measure how long a new follow takes to show. Gate mode goes on only if the window opens.
4. **Phase 3:** ice breakers, ig.me ref links for the bio and stories, and A/B variants.
5. **If Meta refuses gate mode:** stay in link mode and follow the Advanced Access kit (`exec/L1/META-MESSAGING-ACCESS-KIT-20261216.md`).

## 9. Not verified (test live, never assume)

- Buttons or quick replies inside a private reply (ManyChat users report blank DMs).
- Whether webhooks alone open the 24-hour window under Standard Access.
- Story reply and story mention payload shapes.
- How long `is_user_follow_business` takes after a new follow.
- The `typing_on` sender action for Instagram.
