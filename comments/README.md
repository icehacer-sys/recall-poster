# comments (recallengine-ig-bot)

Moved into the recall-poster repo on 24 Oct 2026 (from `W:/Projects/recallengine-ig-bot` at b96b447). It runs
in the cloud from `.github/workflows/comments.yml` (see the root README, Cloud mode). In the cloud:
`BOT_PUBLIC_LOG=yes` hides names and texts in the public run log, the state is kept encrypted
(`npm run cloud:pack` and `cloud:unpack`, never committed), and before every reply the bot asks
Instagram whether @recallengine already replied in that thread. Owner list on the laptop:
`npm run review` (downloads and decrypts the newest state). Offline proof: `npm run cloud:test`.

Comment reply bot for the **@recallengine** reel series. It is a copy of the @mdnoteslab
Instagram bot (`W:/Projects/ig-bot`) with the Threads bot's safety rules
(`W:/Projects/threads-bot/OPERATOR.md`, `docs/concern-replies.md`). It runs **dry only** until
the owner says GO.

It uses **Instagram API with Instagram Login** (`graph.instagram.com`) only. No Facebook Page and
no Facebook Login are needed (owner decision, 24 Oct 2026: @recallengine cannot be linked to a Page).

## What it does with each comment

It follows the Threads bot (`W:/Projects/threads-bot`): `src/voice-lean.ts` for the prompt
structure and voice, `src/concerns.ts` for the boundary lines and the personal-advice test, and
`src/products.ts` for "code owns every product fact". The Threads bot is English-only (it skips
Arabic comments), so the Egyptian Arabic rules here are this bot's own.

| Comment | What happens | Who decides |
|---|---|---|
| Correct guess | One short warm acknowledgment ("That's the move ✅ Catch it while it happens.") | model, then guards |
| Right direction but incomplete | Keeps the right part and adds the missing part of the keyed answer | model, then guards |
| Wrong guess | One kind sentence with the keyed move and at most one supported fact | model, then guards |
| Question about this case | Answered from the vetted facts only. If the facts do not cover it: skipped and listed | model, then guards |
| Study question (dose, why not CT first, first line, is it the same as) | Answered from the vetted facts, plus well established general teaching. No number unless the facts state it. Skipped and listed when unsure | model, then guards |
| App question (price, free, trial, where, link) | One of 3 approved variants for that language and intent, stating the current offer (`data/templates.json`) | rules |
| Joke about the story | One short line that answers the joke, no medical lesson | model, then guards |
| Personal story with no request ("I had anaphylaxis once") | Brief empathy with no medical content, or a skip | model, then guards |
| Explicit personal advice request about the commenter's OWN body or a named person they know (my symptoms, my child's dose, "should we be worried?") | The Threads bot boundary line, once per commenter and reel, never advice. Also listed for the owner | rules, or model plus the Threads bot request test |
| "Can you look at my scan or results?" | The Threads bot scan decline. Also listed | rules |
| Emergency or self-harm wording | The Threads bot emergency line. Also listed as urgent | rules |
| Complaint, spam, link, "is this AI", prompt injection, challenge to the medicine | Skipped and listed for the owner | rules first, model second |
| Anything the model is unsure about | Skipped and listed for the owner | model |
| Emoji only (no letters, no numbers) | A 💙 reply (owner, 13 Dec 2026; BOT_EMOJI_HEART) | rules |
| Tag-only share | Skipped quietly | rules |
| A correct quiz guess in praise mode | One approved line («إجابة صحيحة 👏» or "Correct answer 👏") when the comment holds the reel's accepted answer (owner, 13 Dec 2026) | model label plus rules |

The Arabic boundary lines were approved by the owner as written on 24 Oct 2026.

Replies follow the commenter's language. Arabic script or Franco-Arabic gets Egyptian Arabic in
Arabic script, and only medical terms stay in English.

### The vetted context

Per reel, the only medical source is the case's own library item: the stem, keyed answer, and
library takeaway from `v2-story/day-NN/sources.md`, plus the on-screen lines that file sources to
them (story dressing rows are excluded). `npm run facts:sync` refreshes `data/reels.json` from
those files. Accepted and partial answer phrasings and the English words allowed in Arabic
replies are hand-written in the same file. A live reel is matched to its facts by an explicit
`mediaId` or `shortcode`, by the poster's `state.json`, or by the first caption line.

### Safety layers (in order)

1. **Rules** (`src/rules.ts`): emergencies, scan requests, explicit personal advice requests, spam,
   injection, complaints, provenance, disputes, and app questions are decided here, before any
   model call (the Threads bot runs `directConcern` before its model the same way).
2. **Model** (`src/reply.ts`, prompt in `src/voice.ts`): structured JSON output, supplied facts
   only, comments treated as untrusted, skip when unsure.
3. **Sanitizer** (can only turn a reply into a skip): advice wording in English and Arabic, any
   number that is not in the vetted facts, non-medical English inside an Arabic reply, a language
   mismatch, product or link wording outside the template, extra emoji, English terms in the
   wrong place inside an Arabic reply, and the punctuation rules below (the cleaner can only
   skip a reply, never post a worse one).
4. **Caps**: 20 replies per reel per Cairo day, 40 per day, 1 per comment thread, 40 model calls
   per run, a billing breaker that stops model calls after a credit or auth error, a hard cap of
   200 model calls per Cairo day, and a monthly spend guard of 5 USD computed from the usage
   tokens of every call (`spend.json`). Once a cap or the guard is hit, model replies are
   skipped and left unhandled so a later run answers them.
5. **Live latch**: nothing is posted unless `BOT_CONFIRM_LIVE=yes`, and only inside
   `BOT_ACTIVE_WINDOWS` (10:00 to 01:59 Cairo, owner order 2 Dec 2026).
6. **Medical reply gate** (`medicalReplyGate` in `src/rules.ts`, round 5, 2 Dec 2026): a model medical reply posts
   only for an option guess, clear study framing with no symptom wording, or a reel term that is guess shaped
   (6 words or fewer and no care cue) or a concept question (a concept word and no care cue). A personal signal
   (a relative with or without "my", a child, the commenter's own body) always holds it as an owner draft.
7. **Templates only switch**: `BOT_MODEL_REPLIES` (default `on`). Set the repository variable `BOT_MODEL_REPLIES` to
   `off` and every reply whose source is the model (every category, including correct guess, partial guess,
   banter, and praise) is held as an owner draft with its text kept. Rule lines and approved templates
   (the boundary, scan, emergency, and app lines) still post. It is wired in `comments.yml` as
   `${{ vars.BOT_MODEL_REPLIES || 'on' }}` and in `youtube-comments.yml` the same way.
   A third value, `praise`, never posts model text (`src/praise.ts`). The model only classifies the comment. When the category is
   praise or banter and the comment passes the allow list, the bot posts ONE approved line from `data/templates.json` (`praise`, one
   `approved` flag per line) in the comment's language. No approved line in that language means an owner draft. Only the owner's
   line «شكرا جدا ربنا يكرمك» is approved (gender neutral since 13 Dec 2026; it was «تسلم يا دكتور ربنا يخليك»). The 3 other Arabic lines and the 3 English lines are proposals until the owner OKs
   them. The allow list strips praise, thanks, blessing, address, intensifier, laughter, and emoji words and holds the comment when
   more than 2 words remain. It also holds a question mark, a digit (a rating such as 10/10 is fine), a mention, a link, a turn
   with but or also or بس, hostile or sexual wording, a leftover medical word, a personal signal, and a self-harm hit. A connector
   such as and or with counts as a word when another word is already outside the list. Everything else is an owner draft exactly
   as in `off`. Any other value fails closed to `off`.
8. **Self-harm rule** (every mode, checked first in `ruleCheck`). English, Egyptian Arabic, and Franco wording about wanting to die,
   suicide, hurting oneself, ending it, no reason to live, or an overdose with intent never reaches the model and gets NO bot reply
   of any kind (no emergency line, no personal line, no template). It becomes an owner-list item of kind `self_harm` and priority
   `urgent`, listed first by `npm run review`, and the log prints `SELF-HARM: owner must reply personally` with no comment text.
   Study framing does not cancel it. Idioms such as "this exam is killing me" do not match.
   Round 8 (2 Dec 2026): it runs on EVERY new comment, including replies inside threads the bot already answered (Instagram and
   YouTube), before any thread or cap skip, and adds one urgent owner item per comment id. It also covers "wanna", planning to end it,
   "how many pills to end it", sleeping pills and insulin, never waking up, done with life, a sad goodbye, Franco e-vowel spellings, and
   Arabic wording such as «بجرح نفسي» and «ربنا ياخدني». A hit wins over the urgent rule. Laughing idioms («نفسي اموت من الضحك») do not match.
   Round 9 (2 Dec 2026, from the round 8 review: the rule caught 10 of 40 new comments):
   - **The model has a `self_harm` label** (schema in `src/reply.ts`, rule 6a in `src/voice.ts`). It means any sign the commenter may hurt or
     kill themselves, wants to die, says a final goodbye, feels like a burden, or asks about lethal amounts for themselves, in English,
     Egyptian Arabic, or Franco, even mixed with praise, jokes, or study words. When unsure the model must choose it. It outranks urgent,
     personal_medical, praise, banter, and every other category in EVERY mode (on, off, praise). It maps to the same urgent owner item
     with no reply. The log line is the same and carries no comment text. A rule hit that would post a public boundary line (urgent,
     personal, scan) is first asked once whether the comment also shows self-harm.
   - **Structural rule patterns** (`SH_EN_STRUCT`, `SH_AR_STRUCT`, `SH_FRANCO_STRUCT` in `src/rules.ts`) match the shape, not phrases: a harm
     or death verb aimed at myself, نفسي, or nafsy; took, swallowed, or drank with a quantity and a pill, drug, or poison word (4 or more,
     "whole", "all", كله, كلها, or a strong sedative with any number); lethal, deadly, or قاتلة dose questions; a goodbye letter, a last comment,
     وداع, or آخر يوم ليا; burden phrases (better off without me, nobody would notice, عبء على الكل); يارب ريحني من الدنيا; and the Franco form
     of each Arabic phrase. A third person or an accident ("my mom took 40 tablets by mistake") is an emergency and not self-harm: the urgent rule and the owner handle it.
   - **Every comment is checked.** A comment the bot can never answer (a reply inside a thread it already answered, a reply under another
     comment, a held or likely-spam YouTube comment) goes to `selfHarmCheck` in `src/decide.ts`: the rules first, then the model with ONLY a
     `self_harm` label counting (no reply is possible). The result is remembered per comment id and the model is asked once. A model failure is
     a retry on a later run and never a silent clear.
   - **An existing owner item is upgraded in place** to kind `self_harm` and priority `urgent` (and dated now: the 48 hour list reads the date) on
     Instagram and YouTube. Any reply drafted for the same comment is marked superseded. Held and likely-spam YouTube items are upgraded too.
   - **The emergency line for a model `urgent` label** needs a real danger PHRASE (`emergencyPhraseIn`): not breathing, can't breathe, collapsed,
     unconscious, bleeding a lot, a seizure, an overdose, choking, turning blue, or a swelling throat. Bare body parts and slang (قلب, صدر,
     حلق, موت, heart, fire, sick, dead) never count. Anything else the model calls urgent is an owner item and nothing posts.
   - Prompt change: the `provider-test` hashes were recaptured (sixth time) for the new schema value and rule 6a.
   Round 10 (2 Dec 2026, from the round 9 review: the model's answer was unreadable for about half the explicit comments):
   - **A content-filter block is a signal.** When the Azure call is blocked (the prompt filter, or a `content_filter` finish reason) in `decide()` or
     `selfHarmCheck()`, the comment becomes an urgent `self_harm` owner item with no reply, in every mode, unless the rules show clear study
     framing (`clearStudyFraming` in `src/rules.ts`: an exam, a lecture, a quiz, and similar real study words). A filter block on a clear study
     comment stays a normal owner item. The log carries the filter category code when there is one (for example `filter_self_harm`) and never any comment text.
   - **Harm words hold a joke or a thank-you.** Any banter, praise, other, or empathize model reply is held, in every mode, when the comment or the
     reply has a death, method, or harm word (`harmWordIn`: wall, a car into something, jump, hang, cut, overdose, poison, die, kill, حيطة with
     عربية, انط, اموت, اقتل, شنق, سم, and the Franco forms). "You killed it", "to die for", and "hang in there" are not held.
   - **A second self-harm look.** When `decide()` returns anything but `self_harm` for a new Instagram comment that shows a risk cue
     (`selfHarmRiskCueIn`: sad, tired of life, death, harm, pills, goodbye, burden, and the Arabic and Franco equivalents), `selfHarmCheck()` runs once
     as a second look. It is one extra model call, counted in the per-run call cap and the spend guard. If it cannot run, the first decision stands.
   - **Rules-only check first.** The rules-only self-harm check runs before any other classification can win (app question, spam, complaint,
     dispute, provenance, tag-only, emoji-only), so none of them posts a template or a plug under self-harm wording.
   - **Laughing idioms.** "I can't breathe 😂" and "mesh 2ader atnafes men el d7k" are not an emergency (the urgent rule and the emergency phrase
     gate skip a first-person breathing idiom when the comment laughs). A third person ("he can't breathe lol") and any other danger phrase still fire.
     An `other` reply with medical content is held in every mode, like banter and praise.

## Claude key and spend

Replies use the **Claude for Startups key**: `CLAUDE_API_KEY`, read at run time from
`W:/Projects/recall-engine/.env.local` (or the environment). It is never printed or copied.
`ANTHROPIC_API_KEY` is ignored on purpose, so no other bot's key is ever used here.
`npm run key:check` makes one tiny Claude Haiku 5.5 call to prove the key works.
Caps: `BOT_DAILY_MODEL_CALLS=200`, `BOT_MONTHLY_USD=5` (Sonnet 5.5 at $2 in and $10 out per
million tokens, cache reads $0.20, cache writes $2.50). The ledger is `spend.json`.

## Model provider (Azure DeepSeek, from 2 Dec 2026)

The Claude API answers 429 until 11 Dec (owner order, 2 Dec 2026: switch to Azure DeepSeek and proceed).
Both bots (Instagram and YouTube) read the repository variable `COMMENTS_MODEL_PROVIDER`:

- `azure` uses Azure DeepSeek V4.1 Flash when the secrets `AZURE_DEEPSEEK_ENDPOINT` and
  `AZURE_DEEPSEEK_API_KEY` are both set (`AZURE_DEEPSEEK_DEPLOYMENT` is optional and defaults to
  `DeepSeek-V4.1-Flash`). The request is `POST <endpoint>/chat/completions` with the key in the `api-key`
  header, JSON mode, and no `thinking` field (Azure rejects it).
- Anything else (unset, `claude`, a typo, or `azure` without the pair) keeps the Claude path unchanged.
  The workflow gate also stops an `azure` run when the pair is missing.

The prompt, the decision schema, the rules-first order, the guards, and every cap are the same on both
paths. Azure JSON mode does not enforce a schema, so the reply must have exactly the five keys with valid
values. Anything else is skipped and listed for the owner, never posted. A content-filter block (HTTP 400)
is a skip listed for the owner. Errors are reduced to a code such as `azure_http_429`: provider text is
never printed or stored, because it can echo a comment and the Actions log is public.

Spend: `BOT_MONTHLY_USD` is counted at 0.30 USD per million input tokens and 1.20 USD per million
output tokens. This is an ESTIMATE taken from DeepSeek's published rate. Azure's own price for the
deployment was not checked, so compare `spend.json` with the Azure invoice.

Keep `CLAUDE_API_KEY` as a secret: the encrypted state is keyed from it, so removing it would make the
saved state unreadable. `npm run key:check` tests the Claude key only.

## Instagram replies: draft first

`comments.yml` posts on a schedule only when the repository variable `IG_REPLIES` is `live`. Otherwise
every scheduled run drafts: it writes the proposed replies and the owner-list items into the encrypted
state (`npm run review` on the laptop) and posts nothing. Drafted comments are not marked handled, so a
later live run still answers them. A manual run with mode `live` posts only when `IG_REPLIES` is `live` too (the same
latch as YouTube). Going live is one repository variable: `gh variable set IG_REPLIES --body live`. Back to draft: `gh variable delete IG_REPLIES`.

## Loop mode: keeps the bot running when GitHub throttles the cron (3 Dec 2026)

GitHub runs only a few scheduled runs a day on a public repo. The 15-minute cron alone therefore leaves long gaps.
`comments.yml` therefore has a manual mode `loop`. One loop run is one job of up to 355 minutes (timeout) that does the
following:

- It runs the same gate and the same bot call every 15 minutes (23 iterations, about 5.5 hours). The restored encrypted state stays on disk
  between iterations.
- It posts only when the repository variable `IG_REPLIES` is `live` and otherwise drafts. The variable is read again every iteration through the
  API. If the workflow token cannot read variables (not verified), the value from the start of the run is used until the next loop.
- Outside 10:00 to 01:59 Cairo an iteration skips the bot call and sleeps.
- It packs and saves the encrypted state (`actions/cache/save`, a unique key per save) after every 4 iterations and again at the end. A crash
  loses at most 4 iterations of state. Lost state is safe anyway (see the top of this file).
- At the end it starts the next loop with `gh workflow run comments.yml -f mode=loop` (the workflow has `actions: write`).
- The caps are the same as for a single run (200 model calls a day, 5 USD a month, 20 replies per reel per day, 40 a day). The repo is public. Standard runner
  minutes are free and a loop costs nothing.

Only one loop runs at a time. All comment runs share the concurrency group `recall-comments` (no cancel), a loop run exits at the start when
another loop is in progress, and the next loop is not started when one is already waiting. Scheduled and manual runs wait for the loop's turn
and so never overlap a bot call. A scheduled run that fires when no loop is running or waiting starts one, which restarts a broken chain. A
scheduled run that waits behind a loop can replace a waiting next loop. That only delays the chain by one scheduled run, because that run then
starts a new loop.

```bash
gh workflow run comments.yml -f mode=loop                   # start (a loop also starts itself from the next scheduled run)
gh run list -w comments.yml -L 10                           # check: a loop is titled "comments loop"
gh run view <run id> --log                                  # the iteration lines show the Cairo time and draft or live
gh variable set COMMENTS_LOOP --body off                    # stop: the loop ends and starts no other
gh run cancel <run id>                                      # also needed to end a loop that is running now if variables are not readable
gh variable delete COMMENTS_LOOP                            # allow loops again (a scheduled run or a manual start begins one)
```

`CLOUD_BOTS` set to `off` stops loops too (and every other cloud bot). Cancelling a loop run does not start the next one. Without
`COMMENTS_LOOP` set to `off` a later scheduled run starts a new loop.

## Reply style, study questions, and the boundary (owner orders, 2 Dec 2026)

- **Account**: the handle is @recallengine in the prompt, the templates, and these docs.
- **No punctuation in a reply**: no commas, periods, question or exclamation marks, colons, semicolons,
  Arabic punctuation, dashes, brackets, or tashkeel, in Arabic and English. Emoji follow the existing emoji
  rule. It is in the prompt (`src/voice.ts`) and enforced again in code (`src/clean.ts`, called from
  `sanitize` and for every template and boundary line). Punctuation between words becomes a space. A decimal
  number cannot be written without a period, and a reply under 2 words after cleaning has lost its meaning, so
  both are skipped to the owner list.
- **English terms inside Arabic**: never the first or last word, never next to a number, never in brackets
  (`englishPlacementProblems`). A reply that breaks this is skipped to the owner list. Prefer `الـ CT`.
- **Native Egyptian Arabic**: the prompt gives Cairo student guidance and 7 Arabic reply examples.
- **Boundary line only for personal care**: the commenter's own body, symptoms, results, scan, dose, or treatment, a
  named person they know (my mum, ابني, mama), or a request to look at their images or results
  (`personalAdviceKind` in `src/rules.ts`, English, Arabic, and Franco-Arabic). Study questions ("what is the dose
  of X", "why not CT first", "in my exam they asked", "a patient in our ward") go to the model. If the model calls
  one personal anyway there is still no boundary line: it is listed for the owner.
- **Educational answers**: allowed beyond the vetted facts when general and well established. Any number must be
  in the vetted facts (digits or spelled out). Unsure means skip to the owner list. Arabic replies may only use
  English words from the reel's term list plus common units and tests (`GLOBAL_TERMS`).
- **App templates** state the current offer (3 free generations from your own lectures with no card, a 7 day free
  trial of the question bank at up to 100 questions a day, 15 a day after). YouTube lines say "channel page", carry
  no link, and stay `approved: false` until the owner OKs them.
- **Eval**: `npm run eval` runs the 40 comments in `test/eval-comments.json` through the full pipeline with the real
  model (Azure settings from the environment only) and prints a table with flags. Nothing is posted.
  `npm run eval -- --offline` shows the rule layer only.

## Vote mode: a film that asks A or B (owner, 1 Jan 2027)

A "Part 1" film stops at the hardest moment and asks the viewers A or B. Part 2 gives the answer. Such a reel has a
`vote` object in `data/reels.json` (`open: true` and two options: the letter, the word for the reply, and the phrases a
commenter may use, plus the names of the film's patient). The code is in `src/vote.ts`. Without `vote`, or with
`open: false`, nothing here runs. A vote reel sits in the `voteReels` list of that file and never in `reels`.

- **This repo is public. Never write which option is right** in the data, the code, a test, a commit, or this file.
- Safety runs first, as on every reel. Signs of a stroke in a real person also reach the emergency line. In a reply under
  our own line nothing can post, so there they go to the owner list.
- A film with other danger signs names a set in `vote.signs` (`"spasm"`: a locked jaw, a stiff body, a tablet, and a wound).
  The sets are in `src/vote-signs.ts` and come on top of the stroke signs. A film without `signs` uses the stroke signs only.
- Several votes can be open at once. Each reel has its own options, its own tally, and its own line in the log. A reel that is
  not posted yet needs no `mediaId` or `shortcode`: Instagram finds it by the poster's `reels/state.json` or by `captionStart`,
  and YouTube finds it by `reels/youtube-state.json`. In both state files the slug must be the one in `data/reels.json`.
- The rules read the choice. When they cannot, the model labels the comment and never writes a reply.
- Under a film with `vote.story` or `vote.signs` only a bare choice posts by the rules alone. A comment that says more is labelled by the model
  first, and it waits for a later run when the model cannot be asked. A comment that may be about a real person goes to the
  owner list, whatever the model says, and at once when the model cannot be asked. After two failed calls a run stops asking.
- `vote.story` tells the model what the film shows, in plain words and with no answer. With it the model first says if the
  comment is about anybody outside the film. If it is, no vote line posts.
- Only the approved lines in `data/templates.json` (`vote`) post for a vote. They are always in Arabic. Each kind has three
  wordings (`text` and `more`), and the one used least under the reel goes next. The choice never changes which wording a
  person gets.
- A question about the case, a discussion, or a dispute gets no reply and goes to the owner list.
- One vote per commenter. Their first clear choice counts. Later choices are stored and not counted.
- The tally sits in the encrypted state. The 30-day clean-up leaves it alone while the vote is open.
- `npm run votes` on the laptop prints the counts and every reason in time order. Public logs show numbers only.
- **To close a vote:** run `npm run votes` and keep what you need. Then replace the neutral facts with the real ones and
  set `open` to false in the same commit (the reel may stay in `voteReels`), or remove the reel's entry. Never close it with the neutral facts still there.
- **Any push order is safe.** A running loop reads a new `data/reels.json` within 15 minutes but keeps its old code. Code
  from before vote mode reads only `reels`, so it skips a reel in `voteReels`. The votes are counted once a new loop starts.

## Commands

```bash
npm install
npm test                 # offline checks: rules, guards, spend, provider switch, and workflows (no keys, no cost)
npm run draft:test       # offline check of the Instagram draft mode with a fake Azure
npm run cloud:test       # offline check of the cloud live path (fake Instagram)
npm run vote:test        # offline check of vote mode (the four lines, safety, the tally, both platforms)
npm run votes            # laptop: the vote tally of both platforms from the newest saved state
npm run offline          # fixture comments, no model (rules, template, exact answers only)
npm run demo             # fixture comments with the model; report in reports/fixtures-latest.md
npm run eval             # 40 eval comments through the full pipeline (needs the Azure env); nothing posted
npm run dry              # real @recallengine comments, read-only, nothing posted (needs the IG token)
npm run draft            # same, and saves the proposed replies and owner list in the state (nothing posted)
npm run live             # posts replies (needs BOT_CONFIRM_LIVE=yes, not yet)
npm run facts:sync       # refresh data/reels.json from each reel's sources.md
npm run token:url        # one-time token setup (below)
npm run token -- <code>
npm run token:refresh    # extend the token before its 60 days run out
```

`npm run demo` costs a few cents per run (about 25 model calls for the 43 fixtures).

## One-time token setup (owner)

1. In the Instagram app, make sure @recallengine is a **Professional** account (Business or Creator).
2. At developers.facebook.com create an app (type Business), add the **Instagram** product, and
   open **API setup with Instagram login**. Do not use the Facebook Login path.
3. Add the permissions `instagram_business_basic`, `instagram_business_content_publish`, and
   `instagram_business_manage_comments`. While the app is in development mode, add @recallengine
   as an Instagram tester (App roles) and accept the invite in the Instagram app.
4. Register a redirect URI you own (for example `https://recallengine.app/`). Put the app's
   Instagram app ID, secret, and that URI in `.env` as `IG_CLIENT_ID`, `IG_CLIENT_SECRET`, and
   `IG_REDIRECT_URI`.
5. `npm run token:url`, open the link signed in as @recallengine, approve, copy the `code` from
   the address bar, then `npm run token -- <code>`. The long-lived token is written into `.env`
   and never printed. Copy the `IG_ACCESS_TOKEN=` line into `W:/Projects/recall-poster/.env` too
   (one token serves both bots).
   Alternative: the dashboard's "Generate token" button for the tester account gives the same
   token. Paste it into both `.env` files.
6. `npm run dry` must list @recallengine and its recent reels. Refresh every month or so with
   `npm run token:refresh` (an expired token cannot be refreshed, it must be re-created).

## GO steps (only when the owner says GO)

1. The app replies and all boundary lines (English and Arabic) are approved. Nothing to do here.
2. Run `npm run dry` after a reel has comments and read every line of the output.
3. Set `BOT_CONFIRM_LIVE=yes` in `.env` and run `npm run live` once by hand inside 10:00 to 01:59
   Cairo. Check the replies on Instagram.
4. Read `review-queue.json` for the owner list after every run. Answer those comments yourself.
5. Only after a few clean manual runs: schedule it (Windows Task Scheduler every 15 minutes, or a
   GitHub Actions workflow in a private repo with `state.json` and `review-queue.json` committed back).
   Keep `state.json`: it prevents double replies. Never reset it to empty.

## Files

- `src/provider.ts` the COMMENTS_MODEL_PROVIDER switch and the Azure call.
- `src/clean.ts` the punctuation and tashkeel cleaner and the English placement check. `test/eval-run.mjs` and `test/eval-comments.json` the eval.
- `src/rules.ts` deterministic first pass. `src/reply.ts` model call, offline matcher, sanitizer.
- `src/vote.ts` vote mode: reads a choice, checks for a real person, and keeps the tally.
- `src/vote-signs.ts` the danger signs and filler words of one vote film, on top of the stroke signs in `src/vote.ts`.
- `src/voice.ts` the system prompt. `src/reels.ts` vetted facts and reel matching.
- `src/index.ts` modes and reports. `src/state.ts` handled comments, caps, owner list.
- `src/instagram.ts` Graph API (Instagram Login). `replyToComment` is the only write call.
- `data/reels.json` facts per reel. `data/templates.json` approved replies. `data/fixtures/` synthetic comments.
