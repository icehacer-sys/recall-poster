// Offline tests for the Recall DM engine (handler.ts). No network and no database: fetch and the db are fakes.
// Covers every safety check in SPEC.md section 7 plus the flows, /go, /report, and the queue.
// Run: npx tsx dm-webhook/test/handler-test.ts (from the repo root)
import { createHmac } from "node:crypto";
import { FOLLOWED, FOLLOW_RECHECK_MS, MAX_SEND_ATTEMPTS, cairoMidnight, classifySendError, handle, isOptOut, parseYear, looksLikeQuestion, personHash, safeEqual, scrub } from "../supabase/functions/ig-dm-webhook/handler.ts";
import { BASE, KEYS, OURS, SECRET, TOKEN, campaignWith, commentChange, cron, messaging, metaPost, msg, realCampaigns, sign, trigger, world, type WorldOpts } from "./fakes.ts";

let fails = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passes++;
  else fails++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}

const C1 = "1800000000000001";
const C2 = "1800000000000002";
const C3 = "1800000000000003";
const M1 = "1790000000000001";
const A = "1234567890123456"; // made-up IGSIDs
const B = "2234567890123456";
const STRANGER = "9876543210987654";
const H = 3_600_000;
const D = 24 * H;
const GO = new RegExp(`${BASE.replace(/[.]/g, "\\.")}/go/([0-9a-f-]{36})`);

const allLogs: string[] = [];
const worlds: Array<ReturnType<typeof world>> = [];
function w0(o: WorldOpts = {}) {
  const w = world({ recipients: { [C1]: A, [C2]: B, [C3]: STRANGER }, ...o });
  worlds.push(w);
  return w;
}
const post = (w: ReturnType<typeof world>, payload: unknown) => handle(metaPost(payload), w.deps);
const lead = (w: ReturnType<typeof world>, pred: (l: any) => boolean = () => true) => [...w.db.leads.values()].find(pred)!;
const gateCampaign = (extra: (c: Record<string, any>) => void = () => {}) =>
  campaignWith((c) => {
    c.mode = "gate";
    c.voice_note_url = "https://cdn.example.com/voice.m4a";
    c.followup.text = "رسالة متابعة";
    c.ask_year = true;
    extra(c);
  });
const tap = (who = A) => msg(who, { text: "تم ✅", quick_reply: { payload: FOLLOWED } });
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
const report = (w: ReturnType<typeof world>, fields: Record<string, string> = { key: KEYS.report }) =>
  handle(new Request(`${BASE}/report`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form(fields) }), w.deps);
const messagesOut = (w: ReturnType<typeof world>) => w.of("send").length + w.of("private").length + w.of("public").length;

(async () => {
  // ---------------------------------------------------------------- helpers
  check("safeEqual: equal, different, different length, and empty", safeEqual("abc", "abc") && !safeEqual("abc", "abd") && !safeEqual("abc", "abcd") && !safeEqual("", ""));
  check("looksLikeQuestion: ؟ or ? or more than 8 words", looksLikeQuestion("هو ده مجاني؟") && looksLikeQuestion("is it free?") && looksLikeQuestion("one two three four five six seven eight nine") && !looksLikeQuestion("one two three four five six seven eight") && !looksLikeQuestion("تم") && !looksLikeQuestion("تم المتابعة"));
  check("opt-out words: stop, وقف, الغاء, and إلغاء", isOptOut("STOP") && isOptOut("وقف!") && isOptOut("الغاء") && isOptOut("إلغاء 🙏"));
  check("opt-out needs the whole message (a question about cancelling is not one)", !isOptOut("ازاي الغاء الاشتراك؟") && !isOptOut("stop sending me cases"));
  check("parseYear: Arabic words, digits, Arabic digits, and English", parseYear("سنة رابعة") === 4 && parseYear("رابعة") === 4 && parseYear("٣") === 3 && parseYear("4th year") === 4 && parseYear("مش طالب طب") === 0);
  check("parseYear: «تانية» alone in a sentence is not a year", parseYear("ابعتلي اللينك تانية") === null && parseYear("سنة 2 ولا 3") === null);
  check("scrub masks long ids", scrub(`id ${A}`) === "id …123456");
  check("Cairo midnight is 22:00 UTC the day before in winter", new Date(cairoMidnight(Date.parse("2026-12-16T12:00:00Z"))).toISOString() === "2026-12-15T22:00:00.000Z");

  // ---------------------------------------------------------------- handshake and signatures
  {
    const w = w0();
    const ok = await handle(new Request(`${BASE}?hub.mode=subscribe&hub.verify_token=${KEYS.verify}&hub.challenge=1158201444`), w.deps);
    check("handshake: right token returns the challenge", ok.status === 200 && (await ok.text()) === "1158201444");
    check("handshake: wrong token is 403", (await handle(new Request(`${BASE}?hub.mode=subscribe&hub.verify_token=no&hub.challenge=1`), w.deps)).status === 403);
    const unset = w0({ env: { META_VERIFY_TOKEN: "" } });
    check("handshake: an unset verify token never matches", (await handle(new Request(`${BASE}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`), unset.deps)).status === 403);
  }
  {
    const w = w0();
    const p = messaging(msg(STRANGER, { text: "clinical" }));
    check("signature: missing is 401", (await handle(metaPost(p, { sig: null }), w.deps)).status === 401);
    check("signature: wrong secret is 401", (await handle(metaPost(p, { secret: "other" }), w.deps)).status === 401);
    const raw = JSON.stringify(p);
    check("signature: a different body is 401", (await handle(metaPost(raw.replace("clinical", "clinicals"), { sig: sign(raw) }), w.deps)).status === 401);
    check("signature: no sha256= prefix is 401", (await handle(metaPost(raw, { sig: sign(raw).slice(7) }), w.deps)).status === 401);
    check("rejected posts touch neither Meta nor the db", w.calls.length === 0 && w.db.writes === 0);
    const r = await post(w, p);
    check("signature: a valid one is accepted (200)", r.status === 200 && w.of("send").length === 1);
    const noSecret = w0({ env: { META_APP_SECRET: "" } });
    check("no app secret configured: refused, nothing sent", (await handle(metaPost(p, { secret: "" }), noSecret.deps)).status >= 400 && noSecret.calls.length === 0);
    check("an oversized body is 413", (await handle(new Request(BASE, { method: "POST", headers: { "content-length": "2000000" }, body: "x".repeat(2_000_001) }), w.deps)).status === 413);
  }

  // ---------------------------------------------------------------- kill switch
  {
    for (const [label, o] of [
      ["DM_ENGINE=off", { env: { DM_ENGINE: "off" } }],
      ["DM_ENGINE unset", { env: { DM_ENGINE: undefined } }],
      ["an invalid campaigns.json", { campaigns: campaignWith((c) => (c.link.button = "x".repeat(21))) }],
    ] as Array<[string, WorldOpts]>) {
      const w = w0(o);
      const r = await post(w, messaging(msg(STRANGER, { text: "clinical" })));
      const t = await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      const cr = await handle(cron(), w.deps);
      check(`kill switch (${label}): webhook 200, trigger 503, cron skipped, nothing sent or written`, r.status === 200 && t.status === 503 && cr.status === 200 && w.calls.length === 0 && w.db.writes === 0);
    }
  }

  // ---------------------------------------------------------------- echoes, our account, and strangers
  {
    const w = w0();
    await post(w, messaging(msg(OURS, { text: "clinical" }), msg(A, { text: "clinical", is_echo: true })));
    check("echoes and our own account are ignored", w.calls.length === 0 && w.db.writes === 0);
    await post(w, messaging(msg(STRANGER, { text: "hello" }), msg(STRANGER, { text: "تابعت" }), msg(STRANGER, { quick_reply: { payload: FOLLOWED } })));
    check("never DMs anyone who did not trigger (hello, تابعت, a FOLLOWED tap)", w.calls.length === 0 && w.db.leads.size === 0);
    await post(w, messaging(msg(STRANGER, { text: "stop" })));
    check("a stranger's stop is recorded silently (no message, only the username lookup for the opt-out key)", messagesOut(w) === 0 && w.of("profile").length === 1 && w.db.suppressed.has(STRANGER) && w.db.suppressHashes.has(STRANGER));
    const before = w.calls.length;
    await post(w, messaging({ sender: { id: B }, recipient: { id: OURS }, timestamp: 1, read: { mid: "x" } }));
    check("read receipts and the like are ignored", w.calls.length === before);
  }

  // ---------------------------------------------------------------- link mode (today): the bot forwards a comment
  {
    const w = w0();
    const r = await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical", comment_at: new Date(w.now() - H).toISOString() }), w.deps);
    const body = (await r.json()) as Record<string, string>;
    const l = lead(w);
    const pr = w.of("private")[0];
    const id = pr?.body?.message?.text?.match(GO)?.[1];
    check("trigger: 200 sent for clinical", r.status === 200 && body.status === "sent" && body.campaign === "clinical", JSON.stringify(body));
    check("link mode: one private reply to the comment with the approved text", w.of("private").length === 1 && pr.body?.recipient?.comment_id === C1 && pr.body.message.text.startsWith("أهلا 👋\nشكرا إنك كتبت clinical\nده لينك الـ clinical skills 👇\nrecallengine.app/clinical\n"));
    check("link mode: the link is the clean display link, never the tracked /go link", !id && pr.body!.message.text.includes("\nrecallengine.app/clinical\n") && !pr.body!.message.text.includes("{link}") && !pr.body!.message.text.includes("/go/") && !pr.body!.message.text.includes("http"));
    check("link mode: the Page token rides in the header, never the URL", pr.auth === `Bearer ${TOKEN}` && w.calls.every((x) => !x.url.includes(TOKEN)));
    const order = w.calls.map((x) => x.kind).join(",");
    check("the public reply comes after the private reply", order === "private,public", order);
    check("the public reply is from the campaign pool", w.campaigns.campaigns[0].public_replies.includes(w.of("public")[0].body?.message));
    check("the lead has the IGSID from recipient_id and is link_sent", l.igsid === A && l.stage === "link_sent" && !!l.link_sent_at && l.source === "comment" && l.media_id === M1);
    check("events: triggered, private_reply_sent, link_sent, public_reply_sent", w.db.types(l.id).join(",") === "triggered,private_reply_sent,link_sent,public_reply_sent", w.db.types(l.id).join(","));
    check("no follow-up is scheduled while the follow-up text is empty", l.followup_due_at === null);

    const again = await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    check("the same comment forwarded again is a duplicate", ((await again.json()) as Record<string, string>).status === "duplicate" && w.of("private").length === 1);
    await post(w, commentChange({ id: C1, text: "clinical", from: { id: A }, media: { id: M1 } }));
    check("the same comment from the webhook too: still one DM", w.of("private").length === 1);

    // replies
    const yr = msg(A, { text: "سنة رابعة" });
    await post(w, messaging(yr));
    check("a year answer is tagged and nothing is sent", lead(w).year === 4 && w.db.types(l.id).includes("year_tagged") && w.of("send").length === 0);
    await post(w, messaging(yr));
    check("Meta retrying the same reply records it once", w.db.types(l.id).filter((t) => t === "replied").length === 1);
    await post(w, messaging(msg(A, { text: "عندي سؤال عن الاشتراك" })));
    check("anything else marks needs_human and sends nothing", lead(w).needs_human && w.db.types(l.id).includes("needs_human") && w.of("send").length === 0);

    // /go
    const go = await handle(new Request(`${BASE}/go/${l.id}`, { headers: { "user-agent": "Mozilla/5.0 Instagram" } }), w.deps);
    const loc = new URL(go.headers.get("location") ?? "x:");
    check("/go (old links keep working): 302 to the campaign link with utm tags", go.status === 302 && loc.origin + loc.pathname === "https://recallengine.app/clinical" && loc.searchParams.get("utm_source") === "instagram" && loc.searchParams.get("utm_medium") === "dm" && loc.searchParams.get("utm_campaign") === "clinical" && loc.searchParams.get("utm_content") === l.id.slice(0, 8));
    check("/go: the click is recorded once", !!lead(w).link_clicked_at && w.db.types(l.id).filter((t) => t === "link_clicked").length === 1);
    await handle(new Request(`${BASE}/go/${l.id}`), w.deps);
    check("/go: a second click adds no event", w.db.types(l.id).filter((t) => t === "link_clicked").length === 1);
    const unknown = await handle(new Request(`${BASE}/go/${crypto.randomUUID()}`), w.deps);
    check("/go: an unknown id goes to the plain campaign link", unknown.status === 302 && unknown.headers.get("location") === "https://recallengine.app/clinical");
    const junk = await handle(new Request(`${BASE}/go/not-a-uuid'or'1`), w.deps);
    check("/go: a malformed id goes to the plain campaign link", junk.status === 302 && junk.headers.get("location") === "https://recallengine.app/clinical");

    // report
    check("/report: POST with no key is 401", (await report(w, {})).status === 401);
    check("/report: POST with a wrong key is 401", (await report(w, { key: "nope" })).status === 401);
    check("/report: a wrong x-report-key header is 401", (await handle(new Request(`${BASE}/report`, { headers: { "x-report-key": "nope" } }), w.deps)).status === 401);
    const formPage = await handle(new Request(`${BASE}/report?key=${KEYS.report}`), w.deps);
    const formHtml = await formPage.text();
    check("/report: GET shows only the key form, even with the right ?key= (the key never belongs in a URL)", formPage.status === 200 && formHtml.includes('<form method="post">') && formHtml.includes('type="password"') && !formHtml.includes("Triggered") && (formPage.headers.get("content-security-policy") ?? "").includes("form-action 'self'"));
    const rep = await report(w);
    const html = await rep.text();
    check("/report: an HTML page with the funnel and the warm lead", rep.status === 200 && (rep.headers.get("content-type") ?? "").startsWith("text/html") && html.includes("Triggered") && html.includes("Clicked") && html.includes("DM failed") && html.includes("…123456"));
    check("/report: the warm lead shows the username so the owner can find the thread", html.includes("@user_3456") && lead(w).username === "user_3456");
    check("/report: no full IGSID, no message text", !html.includes(A) && !html.includes("سؤال") && !html.includes("رابعة"));
    const js = (await (await report(w, { key: KEYS.report, format: "json" })).json()) as any;
    const all = js.funnel[2].rows[0];
    check("/report json: all-time counts for clinical", all.campaign === "clinical" && all.counts.join(",") === "1,1,0,0,1,0,1,1,0,0", all.counts.join(","));
    check("/report json: the warm lead shows the tail, the year, and the time", js.warm.length === 1 && js.warm[0].igsid === "…123456" && js.warm[0].year === "4" && !!js.warm[0].time && js.warm[0].needs_reply === true);
    check("/report json: queued, pending, and checking counts", js.waiting && (js.waiting.queued ?? 0) === 0);
    const txt = await (await report(w, { key: KEYS.report, format: "text" })).text();
    check("/report text: plain table", txt.includes("Warm leads") && txt.includes("clinical | all | 1 | 1") && txt.includes("Waiting: 0 queued"));
    const viaHeader = await handle(new Request(`${BASE}/report?format=text`, { headers: { "x-report-key": KEYS.report } }), w.deps);
    check("/report: the x-report-key header works for scripts", viaHeader.status === 200 && (await viaHeader.text()).includes("Warm leads"));
  }
  {
    const w = w0();
    const p = await handle(new Request(`${BASE}/go/${crypto.randomUUID()}`), { ...w.deps, db: { ...w.db, getLead: async () => { throw new Error("db down 1234567890123"); } } as any });
    check("/go: a db error still redirects to the plain link", p.status === 302 && p.headers.get("location")!.startsWith("https://recallengine.app/clinical"));
  }
  {
    const w = w0();
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const l = lead(w);
    await handle(new Request(`${BASE}/go/${l.id}`, { headers: { "user-agent": "facebookexternalhit/1.1" } }), w.deps);
    check("/go: Meta's link preview is not counted as a click", !lead(w).link_clicked_at && !w.db.types().includes("link_clicked"));
  }

  // ---------------------------------------------------------------- /trigger input
  {
    const w = w0();
    check("/trigger: no key is 401", (await handle(trigger({ comment_id: C1, media_id: M1 }, null), w.deps)).status === 401);
    check("/trigger: a wrong key is 401", (await handle(trigger({ comment_id: C1, media_id: M1 }, "nope"), w.deps)).status === 401);
    const unset = w0({ env: { ENGINE_TRIGGER_KEY: "" } });
    check("/trigger: an unset key never matches", (await handle(trigger({ comment_id: C1, media_id: M1 }, ""), unset.deps)).status === 401);
    check("/trigger: non-numeric ids are 400", (await handle(trigger({ comment_id: "abc", media_id: M1, keyword: "clinical" }), w.deps)).status === 400);
    const none = await handle(trigger({ comment_id: C1, media_id: M1, keyword: "osce" }), w.deps);
    check("/trigger: an unknown keyword is 200 no_campaign", none.status === 200 && ((await none.json()) as any).status === "no_campaign");
    const old = await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical", comment_at: new Date(w.now() - 8 * D).toISOString() }), w.deps);
    check("/trigger: a comment older than 7 days is expired, never sent", ((await old.json()) as any).status === "expired" && w.calls.length === 0);
    check("rejected triggers send nothing", w.calls.length === 0 && w.db.leads.size === 0);
  }

  // ---------------------------------------------------------------- DM keyword, story reply, ref link, ice breaker
  {
    const w = w0();
    const ev = msg(A, { text: "ابعتلي clinical لو سمحت" });
    await Promise.all([post(w, messaging(ev)), post(w, messaging(ev))]);
    const l = lead(w);
    check("a DM keyword starts the campaign (link mode: the text with the clean link)", l.source === "dm" && l.igsid === A && w.of("send").length === 1 && (w.of("send")[0].body?.message?.text ?? "").includes("\nrecallengine.app/clinical\n") && !GO.test(w.of("send")[0].body?.message?.text ?? ""));
    check("Meta delivering the same DM twice at once sends once", w.db.leads.size === 1 && w.db.types().filter((t) => t === "triggered").length === 1);
    check("a DM send is RESPONSE inside the window", w.of("send")[0].body?.messaging_type === "RESPONSE" && !!l.last_user_message_at);

    const story = msg(B, { text: "clinical", reply_to: { story: { url: "https://cdn.example.com/story-secret.jpg", id: "99" } } });
    await post(w, messaging(story));
    check("a story reply with the keyword starts the campaign as source story", lead(w, (x) => x.igsid === B).source === "story");
    const shape = w.logs.find((x) => x.includes("story event seen")) ?? "";
    check("the story payload shape is logged as keys only", shape.includes("reply_to keys [story]") && !w.logs.some((x) => x.includes("story-secret")), shape);

    await post(w, messaging({ sender: { id: STRANGER }, recipient: { id: OURS }, timestamp: 1700000000001, referral: { ref: "clinical", source: "IGME_SOURCE_LINK", type: "OPEN_THREAD" } }));
    check("an ig.me ref link starts the campaign as source ref", lead(w, (x) => x.igsid === STRANGER)?.source === "ref" && w.of("send").length === 3);
    const ice = { sender: { id: "3334567890123456" }, recipient: { id: OURS }, timestamp: 1700000000002, postback: { mid: "pb.1", title: "x", payload: "CAMPAIGN:clinical" } };
    await post(w, messaging(ice));
    await post(w, messaging(ice));
    check("an ice breaker starts the campaign once as source icebreaker", lead(w, (x) => x.igsid === "3334567890123456")?.source === "icebreaker" && w.of("send").length === 4);
  }

  // ---------------------------------------------------------------- gate mode
  {
    const w = w0({ campaigns: gateCampaign() });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const op = w.of("private")[0]?.body?.message;
    const l0 = lead(w);
    check("gate: the opener is the private reply and has no link", op?.text === w.campaigns.campaigns[0].opener.text && !/https?:/.test(op.text) && !op.quick_replies);
    check("gate: the public reply never says the link is in the messages", !w.of("public")[0].body?.message.includes("لينك"));
    check("gate: the lead waits for the follow", l0.stage === "awaiting_follow" && !l0.link_sent_at && l0.igsid === A);
    await post(w, messaging(tap()));
    const l = lead(w);
    const [follow, link, voice, year] = w.calls.slice(2);
    check("gate: «تابعت» runs the follow check", follow?.kind === "follow" && follow.url.endsWith(`/${A}?fields=is_user_follow_business`));
    const btn = link?.body?.message?.attachment?.payload?.buttons;
    check("gate: following gets a one-button template whose button is the plain link.url", link?.body?.message?.attachment?.payload?.template_type === "button" && btn?.length === 1 && btn[0].title === "افتح الـ clinical" && btn[0].url === "https://recallengine.app/clinical");
    check("gate: the template text carries no written link (the button opens it) and one emoji", link?.body?.message?.attachment?.payload?.text === "تسلم 🙏\n\nاضغط على الزرار تحت وافتح الـ clinical skills\nوالـ Library كلها مفتوحة لك 7 أيام ببلاش من غير اشتراك");
    check("gate: then the voice note", voice?.body?.message?.attachment?.type === "audio" && voice.body.message.attachment.payload.url === "https://cdn.example.com/voice.m4a");
    const qr = year?.body?.message?.quick_replies ?? [];
    check("gate: then the year question with سنة 1 to سنة 6 and «مش طالب طب»", qr.length === 7 && qr[0].title === "سنة 1" && qr[6].title === "مش طالب طب" && qr.every((q: any) => q.title.length <= 20));
    check("gate: the lead is link_sent and following and has the voice note and a follow-up in 180 minutes", l.stage === "link_sent" && l.is_following === true && !!l.voice_sent_at && l.followup_due_at === new Date(w.now() + 180 * 60_000).toISOString());
    check("gate: events follow_pass, link_sent, voice_sent", ["follow_pass", "link_sent", "voice_sent"].every((t) => w.db.types(l.id).includes(t)));
    check("gate: no 20-second wait when the first check passes", w.sleeps.length === 0);
    await post(w, messaging(msg(A, { text: "سنة 3", quick_reply: { payload: "YEAR:3" } })));
    check("gate: the year quick reply is tagged", lead(w).year === 3);
    const sends = w.calls.length;
    await post(w, messaging(tap()));
    check("gate: «تابعت» after the link sends nothing more", w.calls.length === sends && lead(w).needs_human);

    // follow-up
    w.advance(181 * 60_000);
    w.db.leads.get(l.id)!.last_user_message_at = new Date(w.now() - 2 * H).toISOString();
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    const fu = w.calls[w.calls.length - 1];
    check("cron: the follow-up goes out inside the window", r.followups === 1 && fu.body?.message?.text === "رسالة متابعة" && !!lead(w).followup_sent_at && w.db.types(l.id).includes("followup_sent"));
    await handle(cron(), w.deps);
    check("cron: never a second follow-up", w.db.types(l.id).filter((t) => t === "followup_sent").length === 1);
  }
  {
    const w = w0({ campaigns: gateCampaign(), follow: () => ({ status: 200, json: { is_user_follow_business: false } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    const ask = w.of("send")[0]?.body?.message;
    check("not following: waits 20 s and checks once more", w.sleeps.join(",") === String(FOLLOW_RECHECK_MS) && w.of("follow").length === 2);
    check("not following: «لسه مش ظاهرلي إنك متابع جرب تاني وابعتلي تم 🙂» with «تم ✅»", ask?.text === "لسه مش ظاهرلي إنك متابع جرب تاني وابعتلي تم 🙂" && ask.quick_replies?.[0]?.title === "تم ✅" && ask.quick_replies[0].payload === FOLLOWED);
    check("not following: 1 try, still waiting, no link", lead(w).follow_retries === 1 && lead(w).stage === "awaiting_follow" && !lead(w).link_sent_at);
    await post(w, messaging(tap()));
    check("second try: asked again", lead(w).follow_retries === 2 && w.of("send").length === 2);
    await post(w, messaging(tap()));
    const last = w.of("send")[2]?.body?.message?.attachment?.payload;
    check("third try fails open: the link with a soft follow ask", lead(w).stage === "link_sent" && last?.template_type === "button" && last.text.includes("ولو لسه مش متابعنا") && lead(w).follow_retries === 3);
  }
  {
    const w = w0({ campaigns: gateCampaign(), follow: (n) => ({ status: 200, json: { is_user_follow_business: n > 0 } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    check("a follow that shows on the second check gets the link", lead(w).stage === "link_sent" && lead(w).follow_retries === 0 && w.sleeps.length === 1);
  }
  {
    const w = w0({ campaigns: gateCampaign(), follow: () => ({ status: 200, json: { is_user_follow_business: false } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const once = tap();
    await post(w, messaging(once));
    await post(w, messaging(once));
    check("Meta retrying a not-following tap asks only once", w.of("send").length === 1 && lead(w).follow_retries === 1 && w.of("follow").length === 2);
  }
  {
    const w = w0({ campaigns: gateCampaign(), follow: () => ({ status: 400, json: { error: { code: 230, message: "User consent is required" } } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    const l = lead(w);
    check("fail-open: (#230) on the follow check still sends the link", l.stage === "link_sent" && w.of("send")[0]?.body?.message?.attachment?.payload?.template_type === "button");
    check("fail-open: follow_error is logged on the lead and as an event", (l.follow_error ?? "").includes("#230") && l.is_following === null && w.db.types(l.id).includes("follow_error"));
  }
  {
    const w = w0({ campaigns: gateCampaign((c) => (c.voice_note_url = "")), send: (b) => (b.message?.attachment ? { status: 400, json: { error: { code: 100, message: "Invalid parameter" } } } : { status: 200, json: {} }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    const txt = w.of("send")[1]?.body?.message?.text ?? "";
    check("a refused button falls back to text with the clean link", txt.endsWith("\nrecallengine.app/clinical") && !GO.test(txt) && lead(w).stage === "link_sent");
  }
  {
    const w = w0({ campaigns: gateCampaign(), delayMs: 3 });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await Promise.all([post(w, messaging(tap())), post(w, messaging(tap()))]);
    check("two taps at once send one link (the claim)", w.of("send").filter((x) => x.body?.message?.attachment?.type === "template").length === 1);
    const ev = tap();
    const w2 = w0({ campaigns: gateCampaign() });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w2.deps);
    await post(w2, messaging(ev));
    await post(w2, messaging(ev));
    check("Meta retrying the same tap does nothing twice", w2.of("follow").length === 1);
  }

  // ---------------------------------------------------------------- gate: ANY message runs the follow check (16 Dec 2026)
  {
    const inbound: Array<[string, () => Record<string, unknown>]> = [
      ["تم", () => msg(A, { text: "تم" })],
      ["تمام", () => msg(A, { text: "تمام" })],
      ["تم المتابعة", () => msg(A, { text: "تم المتابعة" })],
      ["done", () => msg(A, { text: "done" })],
      ["Franco «3amalt follow»", () => msg(A, { text: "3amalt follow" })],
      ["an unrelated word", () => msg(A, { text: "ايوه" })],
      ["emoji only", () => msg(A, { text: "👍" })],
      ["a quick-reply tap", () => tap()],
      ["a postback", () => ({ sender: { id: A }, recipient: { id: OURS }, timestamp: Date.parse("2026-12-16T11:59:59.000Z"), postback: { mid: "pb.gate.1", title: "x", payload: "SOMETHING" } })],
      ["a sticker", () => msg(A, { attachments: [{ type: "like_heart", payload: { url: "https://cdn.example.com/s.png" } }] })],
      ["an image", () => msg(A, { attachments: [{ type: "image", payload: { url: "https://cdn.example.com/i.jpg" } }] })],
      ["an audio attachment", () => msg(A, { attachments: [{ type: "audio", payload: { url: "https://cdn.example.com/a.m4a" } }] })],
    ];
    for (const [label, make] of inbound) {
      const w = w0({ campaigns: gateCampaign() });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      await post(w, messaging(make()));
      const l = lead(w);
      check(`gate: ${label} runs the follow check and sends the link and the voice note`, w.of("follow").length === 1 && l.stage === "link_sent" && w.of("send").some((x) => x.body?.message?.attachment?.type === "template") && w.of("send").some((x) => x.body?.message?.attachment?.type === "audio"), `${w.of("follow").length} follow checks, stage ${l.stage}`);
      check(`gate: ${label} is not a question for the owner`, !l.needs_human);
    }
    for (const stage of ["link_failed", "new"]) {
      const w = w0({ campaigns: gateCampaign() });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      w.db.leads.get(lead(w).id)!.stage = stage;
      await post(w, messaging(msg(A, { text: "اوك" })));
      check(`gate: a lead in stage ${stage} also gets the check on any message`, w.of("follow").length === 1 && lead(w).stage === "link_sent");
    }
    // a question: the check still runs AND the owner gets it
    for (const [label, text] of [["a question mark", "هو الـ library مجانية؟"], ["a Latin question mark", "is it free?"], ["more than 8 words", "انا تابعتكم من امبارح وعايز اعرف اللينك هيفتح على الموبايل"]] as const) {
      const w = w0({ campaigns: gateCampaign() });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      await post(w, messaging(msg(A, { text })));
      const l = lead(w);
      check(`gate: ${label} runs the check and marks needs_human`, w.of("follow").length === 1 && l.stage === "link_sent" && l.needs_human && w.db.types(l.id).includes("needs_human"));
    }
    {
      const w = w0({ campaigns: gateCampaign() });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      await post(w, messaging(msg(A, { text: "stop" })));
      check("gate: «stop» still wins first: opted out, no follow check, no link", w.of("follow").length === 0 && lead(w).opted_out && !w.of("send").some((x) => x.body?.message?.attachment));
    }
    {
      const w = w0({ campaigns: gateCampaign(), follow: () => ({ status: 200, json: { is_user_follow_business: false } }) });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      await post(w, messaging(msg(A, { text: "ايه ده؟" })));
      check("gate: not following plus a question: asked again and the owner still sees it", lead(w).follow_retries === 1 && lead(w).stage === "awaiting_follow" && lead(w).needs_human);
    }
    {
      const w = w0({ campaigns: gateCampaign() });
      await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
      await post(w, messaging(tap()));
      const sends = w.calls.length;
      await post(w, messaging(msg(A, { text: "شكرا" })));
      check("after the link is sent a message behaves as before (the owner reads it, no second check or link)", w.calls.filter((x) => x.kind !== "profile").length === sends && lead(w).needs_human && w.of("follow").length === 1);
    }
  }

  // ---------------------------------------------------------------- gate: the voice note only after a passed follow check
  {
    const audio = (w: ReturnType<typeof world>) => w.of("send").filter((x) => x.body?.message?.attachment?.type === "audio").length;
    const passed = w0({ campaigns: gateCampaign() });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), passed.deps);
    await post(passed, messaging(tap()));
    check("voice: a passed follow check sends the voice note", audio(passed) === 1 && !!lead(passed).voice_sent_at && passed.db.types().includes("voice_sent"));

    const failOpen = w0({ campaigns: gateCampaign(), follow: () => ({ status: 400, json: { error: { code: 230, message: "User consent is required" } } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), failOpen.deps);
    await post(failOpen, messaging(tap()));
    check("voice: a follow-check ERROR (fail-open) sends the link but never the voice note", lead(failOpen).stage === "link_sent" && audio(failOpen) === 0 && !lead(failOpen).voice_sent_at && !failOpen.db.types().some((t) => t.startsWith("voice_")));

    const soft = w0({ campaigns: gateCampaign(), follow: () => ({ status: 200, json: { is_user_follow_business: false } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), soft.deps);
    await post(soft, messaging(tap()));
    await post(soft, messaging(tap()));
    await post(soft, messaging(tap()));
    check("voice: retries exhausted (the soft-follow link) never sends the voice note", lead(soft).stage === "link_sent" && lead(soft).follow_retries === 3 && audio(soft) === 0 && !soft.db.types().some((t) => t.startsWith("voice_")));

    const viaDm = w0({ campaigns: gateCampaign() });
    await post(viaDm, messaging(msg(A, { text: "ابعتلي clinical" })));
    check("voice: a DM keyword in gate mode runs the check and the voice note follows a pass", audio(viaDm) === 1);

    const linkMode = w0({ campaigns: campaignWith((c) => (c.voice_note_url = "https://cdn.example.com/voice.m4a")) });
    await post(linkMode, messaging(msg(A, { text: "ابعتلي clinical" })));
    check("voice: link mode (no follow check ran) never sends the voice note", linkMode.of("send").length === 1 && audio(linkMode) === 0);
  }

  // ---------------------------------------------------------------- caps and the queue
  {
    const w = w0({ env: { DM_HOURLY_CAP: "2" } });
    const st: string[] = [];
    for (const id of [C1, C2, C3]) st.push(((await (await handle(trigger({ comment_id: id, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any).status);
    check("caps: over the hourly cap the trigger waits as queued", st.join(",") === "sent,sent,queued" && w.of("private").length === 2, st.join(","));
    let r = (await (await handle(cron(), w.deps)).json()) as any;
    check("cron: the queue waits while the hour is full", r.sent === 0 && lead(w, (x) => x.comment_id === C3).stage === "queued");
    w.advance(61 * 60_000);
    r = (await (await handle(cron(), w.deps)).json()) as any;
    check("cron: the queue drains when the hour frees up", r.sent === 1 && lead(w, (x) => x.comment_id === C3).stage === "link_sent" && w.of("private").length === 3);
  }
  {
    const w = w0({ env: { DM_DAILY_CAP: "1" } });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const s = ((await (await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any).status;
    check("caps: the daily cap queues too", s === "queued");
    w.advance(6 * D + 23 * H + 60_000);
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("cron: a queued comment past the 7-day window expires, never sent", r.expired === 1 && lead(w, (x) => x.comment_id === C2).stage === "expired" && w.of("private").length === 1);
  }
  {
    const w = w0({ privateReply: () => ({ status: 500, json: {} }) });
    const s = ((await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any).status;
    check("a retryable private-reply failure is queued for /cron", s === "queued" && lead(w).stage === "queued");
    const w2 = w0({ privateReply: () => ({ status: 400, json: { error: { code: 10, error_subcode: 2534022, message: "outside of allowed window" } } }) });
    const s2 = ((await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w2.deps)).json()) as any).status;
    check("a final refusal is failed and gets no public reply", s2 === "failed" && lead(w2).stage === "dm_failed" && w2.of("public").length === 0 && w2.db.types().includes("private_reply_failed"));
  }

  // ---------------------------------------------------------------- opt-out
  {
    const w = w0({ campaigns: campaignWith((c) => (c.followup.text = "رسالة متابعة")) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const stop = msg(A, { text: "إلغاء" });
    await post(w, messaging(stop));
    await post(w, messaging(stop));
    const confirms = w.of("send").filter((x) => x.body?.message?.text === "تمام مش هنبعتلك رسايل تاني 💙");
    check("opt-out: suppressed for good and confirmed once (Meta retry included)", w.db.suppressed.has(A) && confirms.length === 1 && lead(w).opted_out && lead(w).stage === "opted_out");
    await post(w, messaging(msg(A, { text: "وقف" })));
    check("opt-out: a second stop sends no second confirmation", w.of("send").length === 1);
    await post(w, messaging(msg(A, { text: "clinical" })));
    check("opt-out: a later keyword DM gets nothing", w.of("send").length === 1);
    w.db.leads.get(lead(w).id)!.stage = "link_sent";
    w.db.leads.get(lead(w).id)!.followup_due_at = new Date(w.now() - 60_000).toISOString();
    w.db.leads.get(lead(w).id)!.last_user_message_at = new Date(w.now() - H).toISOString();
    await handle(cron(), w.deps);
    check("opt-out: no follow-up ever", w.of("send").length === 1 && !w.db.types().includes("followup_sent"));
  }

  // ---------------------------------------------------------------- the 24-hour window and follow-up rules
  {
    const w = w0({ campaigns: campaignWith((c) => (c.followup.text = "رسالة متابعة")) });
    for (const id of [C1, C2, C3]) await handle(trigger({ comment_id: id, media_id: M1, keyword: "clinical" }), w.deps);
    const [l1, l2, l3] = [C1, C2, C3].map((id) => lead(w, (x) => x.comment_id === id));
    check("link mode schedules a follow-up when the campaign has text", !!l1.followup_due_at);
    w.advance(181 * 60_000);
    w.db.leads.get(l1.id)!.last_user_message_at = new Date(w.now() - 2 * H).toISOString(); // wrote back 2 h ago
    w.db.leads.get(l2.id)!.last_user_message_at = new Date(w.now() - 30 * H).toISOString(); // 30 h ago
    // l3 never wrote back
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("window: only the person who wrote within 23 hours gets the follow-up", r.followups === 1 && w.of("send").length === 1 && w.of("send")[0].body?.recipient?.id === A, JSON.stringify(r));
    check("window: the others are skipped and recorded", r.skippedWindow === 2 && w.db.types(l2.id).includes("followup_skipped_window") && w.db.types(l3.id).includes("followup_skipped_window") && lead(w, (x) => x.id === l3.id).followup_due_at === null);
  }
  {
    const w = w0({ campaigns: campaignWith((c) => (c.followup.text = "رسالة متابعة")) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const l = lead(w);
    await handle(new Request(`${BASE}/go/${l.id}`), w.deps);
    w.advance(181 * 60_000);
    w.db.leads.get(l.id)!.last_user_message_at = new Date(w.now() - H).toISOString();
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("only_if_not_clicked: a clicker gets no follow-up", r.skippedClicked === 1 && w.of("send").length === 0);
  }

  // ---------------------------------------------------------------- cron housekeeping
  {
    const w = w0();
    check("/cron: no key is 401", (await handle(cron(null), w.deps)).status === 401);
    check("/cron: a wrong key is 401", (await handle(cron("nope"), w.deps)).status === 401);
    const unset = w0({ env: { CRON_KEY: "" } });
    check("/cron: an unset key never matches", (await handle(cron(""), unset.deps)).status === 401);
    check("/cron: the env key is 200", (await handle(cron(KEYS.cron), w.deps)).status === 200);
    const dbKey = w0({ env: { CRON_KEY: "" } });
    dbKey.db.dbCronKey = "db-generated-key";
    check("/cron: a key the database approves is 200", (await handle(cron("db-generated-key"), dbKey.deps)).status === 200);
    check("/cron: a key the database does not know is 401", (await handle(cron("wrong-key"), dbKey.deps)).status === 401);
    check("/cron: no header is 401 even when the database holds a key", (await handle(cron(null), dbKey.deps)).status === 401);
    dbKey.db.cronKeyError = true;
    check("/cron: a database error is 401 (never open)", (await handle(cron("db-generated-key"), dbKey.deps)).status === 401);
    check("/cron: the env key still works when the database errors", (await handle(cron(KEYS.cron), w0({ env: { CRON_KEY: KEYS.cron } }).deps)).status === 200);
    check("/cron: no log line holds a key", dbKey.logs.every((l) => !l.includes("db-generated-key")));
    const p = (await w.db.insertLead({ campaign_id: "clinical", source: "comment", stage: "pending", comment_id: C1, media_id: M1, comment_at: new Date(w.now()).toISOString() }))!;
    const k = (await w.db.insertLead({ campaign_id: "clinical", source: "dm", stage: "checking", igsid: B }))!;
    w.advance(10 * 60_000);
    w.env.DM_HOURLY_CAP = "1";
    w.db.events.push({ id: 999, lead_id: null, campaign_id: "clinical", type: "private_reply_sent", variant: null, at: new Date(w.now()).toISOString() });
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("/cron: a dead run's claims are taken back (pending to queued, checking to awaiting_follow)", r.reset === 2 && w.db.leads.get(p.id)!.stage === "queued" && w.db.leads.get(k.id)!.stage === "awaiting_follow", JSON.stringify(r));
    w.advance(91 * D);
    const r2 = (await (await handle(cron(), w.deps)).json()) as any; // the queued one expires now (fresh activity), the other is purged
    w.advance(91 * D);
    const r3 = (await (await handle(cron(), w.deps)).json()) as any;
    check("/cron: leads with no activity for 90 days are purged", r2.purgedLeads + r3.purgedLeads === 2 && w.db.leads.size === 0, JSON.stringify([r2, r3]));
  }
  {
    const w = w0({ background: true });
    const r = await post(w, messaging(msg(A, { text: "clinical" })));
    check("with waitUntil the 200 comes before the sends", r.status === 200 && w.pending.length === 1 && w.calls.length === 0);
    await Promise.all(w.pending);
    check("and the background work then sends", w.of("send").length === 1);
  }
  {
    const w = w0();
    const realGet = w.db.latestLeadByIgsid.bind(w.db);
    w.db.latestLeadByIgsid = async (id: string) => {
      if (id === STRANGER) throw new Error(`db read: timeout for ${STRANGER}`);
      return realGet(id);
    };
    const r = await post(w, messaging(msg(STRANGER, { text: "hi" }), msg(A, { text: "clinical" })));
    check("a failing event does not block the next one", r.status === 200 && w.of("send").length === 1);
  }


  // ---------------------------------------------------------------- review fixes (16 Dec): body cap, opt-out while off, token echo
  {
    const w = w0();
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024);
    const stream = new ReadableStream<Uint8Array>({ pull: (ctl) => (pulled++ >= 200 ? ctl.close() : ctl.enqueue(chunk)) });
    const r = await handle(new Request(BASE, { method: "POST", body: stream, duplex: "half" } as RequestInit), w.deps);
    check("a streamed body with no Content-Length stops at 1 MB: 413 and the rest is never read", r.status === 413 && pulled < 40 && w.db.writes === 0, `pulled ${pulled} chunks`);
  }
  {
    const w = w0({ campaigns: campaignWith((c) => (c.followup.text = "رسالة متابعة")) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    w.env.DM_ENGINE = "off";
    const r = await post(w, messaging(msg(A, { text: "stop" }), msg(B, { text: "clinical" })));
    check("engine off: a stop is still recorded. No confirmation and no other flow", r.status === 200 && w.db.suppressed.has(A) && lead(w).opted_out && lead(w).followup_due_at === null && w.of("send").length === 0 && w.db.leads.size === 1);
    w.env.DM_ENGINE = "on";
    w.advance(181 * 60_000);
    await handle(cron(), w.deps);
    await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical", user_hash: createHmac("sha256", KEYS.trigger).update("user_3456").digest("hex") }), w.deps);
    check("engine back on: the person who said stop while it was off gets nothing more", w.of("send").length === 0 && w.of("private").length === 1);
  }
  {
    const longToken = `EAAB${"x".repeat(40)}`;
    const w = w0({
      campaigns: gateCampaign(),
      follow: () => ({ status: 400, json: { error: { code: 190, message: `Malformed access token ${TOKEN}` } } }),
      send: (b) => (b.message?.attachment?.type === "audio" ? { status: 400, json: { error: { code: 100, message: `Invalid parameter near ${TOKEN} and ${longToken}` } } } : { status: 200, json: {} }),
    });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    const l = lead(w);
    check("a Graph error that echoes the token never reaches the lead or the log", (l.follow_error ?? "").includes("#190") && !(l.follow_error ?? "").includes(TOKEN) && !w.logs.some((x) => x.includes(TOKEN) || x.includes(longToken)));
    const wv = w0({
      campaigns: gateCampaign(),
      send: (b) => (b.message?.attachment?.type === "audio" ? { status: 400, json: { error: { code: 100, message: `Invalid parameter near ${TOKEN} and ${longToken}` } } } : { status: 200, json: {} }),
    });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), wv.deps);
    await post(wv, messaging(tap()));
    const lv = lead(wv);
    check("a refused voice note is recorded as voice_failed (and its error never shows the token)", wv.db.types(lv.id).includes("voice_failed") && !wv.db.types(lv.id).includes("voice_sent") && !wv.logs.some((x) => x.includes(TOKEN) || x.includes(longToken)) && wv.logs.some((x) => x.includes("[token]")));
  }

  // ---------------------------------------------------------------- error classes and the queue
  check("errors: #190, #102, and a bare #200 or #10 are account-wide; 10/2534022 and 200/1545041 are per person", [190, 102, 200, 10].every((code) => classifySendError(400, { code }).system) && !classifySendError(400, { code: 10, error_subcode: 2534022 }).retry && !classifySendError(400, { code: 200, error_subcode: 1545041 }).retry);
  check("errors: throttles stop the run, server errors and is_transient retry this lead only", !!classifySendError(400, { code: 80002 }).stop && !!classifySendError(429, undefined).stop && classifySendError(500, undefined).retry && !classifySendError(500, undefined).stop && classifySendError(400, { code: 9999, is_transient: true }).retry);
  {
    let broken = true;
    const w = w0({ privateReply: (b) => (broken ? { status: 400, json: { error: { code: 190, error_subcode: 463, message: "Error validating access token" } } } : { status: 200, json: { recipient_id: b.recipient.comment_id === C1 ? A : B } }) });
    const r = await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const body = (await r.json()) as any;
    check("token error (#190): /trigger answers 503 so the bot keeps the comment, the lead waits queued", r.status === 503 && body.status === "paused" && lead(w).stage === "queued" && !w.db.types().includes("private_reply_failed"), JSON.stringify(body));
    await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical" }), w.deps);
    const again = (await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any;
    check("token error: the bot's retry of a waiting comment is a duplicate (the engine owns it)", again.status === "duplicate");
    const calls = w.of("private").length;
    const r1 = (await (await handle(cron(), w.deps)).json()) as any;
    check("token error: /cron tries once, stops, and fails no lead", w.of("private").length === calls + 1 && r1.failed === 0 && [...w.db.leads.values()].every((x) => x.stage === "queued" && x.attempts === 0), JSON.stringify(r1));
    broken = false;
    const r2 = (await (await handle(cron(), w.deps)).json()) as any;
    check("token fixed: /cron sends every waiting comment", r2.sent === 2 && [...w.db.leads.values()].every((x) => x.stage === "link_sent"), JSON.stringify(r2));
  }
  const fill = (w: ReturnType<typeof world>) => w.db.events.push({ id: 990, lead_id: null, campaign_id: "clinical", type: "private_reply_sent", variant: null, at: new Date(w.now()).toISOString() });
  const queueAll = async (w: ReturnType<typeof world>, ids: Array<[string, number]>) => {
    w.env.DM_HOURLY_CAP = "1";
    fill(w);
    for (const [id, hoursAgo] of ids) await handle(trigger({ comment_id: id, media_id: M1, keyword: "clinical", comment_at: new Date(w.now() - hoursAgo * H).toISOString() }), w.deps);
    w.env.DM_HOURLY_CAP = "100";
    w.advance(61 * 60_000);
  };
  const C4 = "1800000000000004";
  const C5 = "1800000000000005";
  {
    const w = w0({ privateReply: (b) => (b.recipient.comment_id === C1 ? { status: 500, json: { error: { code: 2, message: "Service temporarily unavailable" } } } : { status: 200, json: { recipient_id: `44${b.recipient.comment_id.slice(-14)}` } }) });
    await queueAll(w, [[C1, 3], [C2, 2], [C3, 1]]);
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("queue: one lead that keeps failing never blocks the others", r.sent === 2 && lead(w, (x) => x.comment_id === C1).stage === "queued" && lead(w, (x) => x.comment_id === C1).attempts === 1, JSON.stringify(r));
    for (let i = 0; i < MAX_SEND_ATTEMPTS; i++) await handle(cron(), w.deps);
    const l1 = lead(w, (x) => x.comment_id === C1);
    check(`queue: after ${MAX_SEND_ATTEMPTS} tries the stuck lead is failed and counted`, l1.stage === "dm_failed" && w.db.types(l1.id).includes("private_reply_failed") && w.of("private").filter((x) => x.body?.recipient?.comment_id === C1).length === MAX_SEND_ATTEMPTS);
  }
  {
    const w = w0();
    await queueAll(w, [[C2, 1], [C3, 5 * 24]]); // C3 was forwarded later but is older
    await handle(cron(), w.deps);
    const order = w.of("private").map((x) => x.body?.recipient?.comment_id).join(",");
    check("queue: the nearest 7-day deadline goes first", order === `${C3},${C2}`, order);
  }
  {
    const w = w0();
    await queueAll(w, [[C1, 1]]);
    w.env.DM_ENGINE = "drain";
    const t = await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(msg(STRANGER, { text: "clinical" })));
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("drain: /trigger 503 and webhooks send nothing. /cron still sends the queue", t.status === 503 && w.of("send").length === 0 && r.sent === 1 && lead(w, (x) => x.comment_id === C1).stage === "link_sent", JSON.stringify(r));
    w.env.DM_ENGINE = "off";
    check("off: /cron is skipped", ((await (await handle(cron(), w.deps)).json()) as any).skipped === "off");
  }
  {
    const w = w0({ delayMs: 40 }); // each Graph call is in flight for a while, like a real one
    await queueAll(w, [[C2, 2], [C3, 1]]);
    let runB: Promise<Response> | null = null;
    w.hooks.onPrivate = (b) => {
      if (b.recipient.comment_id === C2) w.advance(80_000); // a slow first send
      if (b.recipient.comment_id === C3 && !runB) {
        w.advance(45_000);
        runB = handle(cron(), w.deps); // the next cron call starts while this send is in flight
      }
    };
    await handle(cron(), w.deps);
    const b = (await (await runB!).json()) as any;
    check("cron: an overlapping run never takes back a lead that is mid-send", w.of("private").filter((x) => x.body?.recipient?.comment_id === C3).length === 1 && b.reset === 0, JSON.stringify(b));
  }
  {
    const w = w0();
    await queueAll(w, [[C1, 5], [C2, 4], [C3, 3], [C4, 2], [C5, 1]]);
    w.hooks.onPrivate = () => w.advance(40_000);
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("cron: a run takes no new lead after its 90-second budget", r.sent === 3 && r.outOfTime === true && [...w.db.leads.values()].filter((x) => x.stage === "queued").length === 2, JSON.stringify(r));
  }

  // ---------------------------------------------------------------- gate work survives a crash after the 200
  {
    const w = w0({ campaigns: gateCampaign() });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    w.db.failUpdates = 1;
    const t = tap();
    await post(w, messaging(t));
    await post(w, messaging(t)); // Meta never resends after a 200. Even a resend must not double up
    check("a db error right after the tap leaves a checking claim, not a lost tap", lead(w).stage === "checking");
    w.advance(3 * 60_000);
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("cron finishes the follow check and sends the link once", r.resumed === 1 && lead(w).stage === "link_sent" && w.of("send").filter((x) => x.body?.message?.attachment?.type === "template").length === 1, JSON.stringify(r));
  }
  {
    const w = w0({ campaigns: gateCampaign(), background: true, follow: (n) => ({ status: 200, json: { is_user_follow_business: n > 0 } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    w.deps.sleep = () => new Promise(() => {}); // the worker is stopped during the 20 s wait
    await post(w, messaging(tap()));
    for (let i = 0; i < 100 && w.sleeps.length === 0 && w.of("follow").length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20)); // the background work is now parked in the wait
    w.advance(3 * 60_000);
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("a worker stopped during the 20 s wait: cron checks again and sends the link", r.resumed === 1 && lead(w).stage === "link_sent", JSON.stringify(r));
  }
  {
    const w = w0({ campaigns: gateCampaign(), follow: () => ({ status: 200, json: { is_user_follow_business: false } }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    const l = w.db.leads.get(lead(w).id)!;
    Object.assign(l, { stage: "checking", updated_at: new Date(w.now()).toISOString() }); // another worker holds a fresh claim
    await post(w, messaging(tap()));
    check("a second tap while another check holds the claim starts no second check", w.of("follow").length === 0 && w.of("send").length === 0);
  }

  // ---------------------------------------------------------------- unclear outcomes
  {
    const w = w0({ privateReply: (_b, n) => (n === 0 ? { status: 504, json: {} } : { status: 400, json: { error: { code: 100, error_subcode: 2534025, message: "invalid for a private reply" } } }) });
    const s1 = ((await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any).status;
    await handle(cron(), w.deps);
    const l = lead(w);
    check("a retry refused after an unclear first try counts as sent (flagged unclear, public reply posted)", s1 === "queued" && l.stage === "link_sent" && w.db.types(l.id).includes("private_reply_unclear") && !w.db.types(l.id).includes("private_reply_failed") && w.of("public").length === 1);
  }
  {
    const w = w0({ campaigns: gateCampaign(), privateReply: (_b, n) => (n === 0 ? { status: 504, json: {} } : { status: 400, json: { error: { code: 100, error_subcode: 2534025, message: "invalid" } } }) });
    await post(w, commentChange({ id: C1, text: "clinical", from: { id: A, username: "ali_rk" }, media: { id: M1 } }));
    await handle(cron(), w.deps);
    await post(w, messaging(tap()));
    check("gate: after an unclear private reply the person's tap is still matched (the commenter id was kept)", lead(w).igsid === A && w.of("follow").length === 1);
  }
  {
    const w = w0({ campaigns: gateCampaign(), send: (b) => (b.message?.attachment?.type === "template" ? { status: -1, json: {} } : { status: 200, json: {} }) });
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(tap()));
    await post(w, messaging(tap()));
    const l = lead(w);
    check("a link send that timed out counts as sent: the next tap cannot send it twice", l.stage === "link_sent" && w.db.types(l.id).includes("link_unclear") && w.of("send").filter((x) => x.body?.message?.attachment?.type === "template").length === 1);
  }

  // ---------------------------------------------------------------- the commenter: dedupe and opt-out on every path
  {
    const w = w0();
    const one = commentChange({ id: C1, text: "clinical", from: { id: A, username: "ali_rk" }, media: { id: M1 } });
    const two = commentChange({ id: C2, text: "clinical!", from: { id: A, username: "ali_rk" }, media: { id: M1 } });
    await Promise.all([post(w, one), post(w, two)]);
    check("webhook: two comments by one person on one post at once get one DM", w.of("private").length === 1);
    const h = createHmac("sha256", KEYS.trigger).update("ali_rk").digest("hex");
    const viaBot = (await (await handle(trigger({ comment_id: C3, media_id: M1, keyword: "clinical", user_hash: h }), w.deps)).json()) as any;
    check("trigger: the same person (username HMAC) on the same post is a duplicate", viaBot.status === "duplicate" && w.of("private").length === 1);
    check("the engine's username HMAC matches the bot's (node:crypto)", (await personHash("@Ali_RK ", KEYS.trigger)) === h);
  }
  {
    const w = w0();
    await post(w, messaging(msg(A, { text: "stop" })));
    const h = createHmac("sha256", KEYS.trigger).update("user_3456").digest("hex");
    const r = (await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical", user_hash: h }), w.deps)).json()) as any;
    check("trigger: a person who said stop is suppressed by the username HMAC (not even counted as triggered)", r.status === "suppressed" && w.of("private").length === 0 && !w.db.types().includes("triggered"));
    await post(w, messaging(msg(B, { text: "stop" })));
    await post(w, commentChange({ id: C2, text: "clinical", from: { id: B }, media: { id: M1 } }));
    const later = (await (await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical" }), w.deps)).json()) as any;
    check("webhook: a suppressed from id gets nothing. The bot forwarding that comment later is a duplicate", later.status === "duplicate" && w.of("private").length === 0);
    await post(w, commentChange({ id: C3, text: "clinical", from: { id: OURS }, media: { id: M1 } }));
    check("webhook: our own account's keyword comment gets nothing", w.of("private").length === 0 && !lead(w, (x) => x.comment_id === C3));
    const size = w.db.leads.size;
    await post(w, messaging(msg(A, { text: "clinical" })));
    check("a suppressed person's DM keyword creates no lead and sends nothing", w.db.leads.size === size && w.of("send").length === 0);
  }
  {
    const w = w0();
    w.db.suppressed.add(B);
    w.db.suppressHashes.set(B, createHmac("sha256", KEYS.trigger).update("user_3456").digest("hex"));
    await queueAll(w, [[C2, 1]]);
    Object.assign(w.db.leads.get(lead(w).id)!, { commenter_key: `u:${w.db.suppressHashes.get(B)}` });
    await handle(cron(), w.deps);
    check("queue: a commenter who opted out while queued is never sent", w.of("private").length === 0 && lead(w).stage === "opted_out");
  }
  {
    const camp = campaignWith((c) => (c.scope = { media: ["DEx1y2z3abc"] }));
    const w = w0({ campaigns: camp });
    const on = (await (await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical", shortcode: "DEx1y2z3abc" }), w.deps)).json()) as any;
    const off = (await (await handle(trigger({ comment_id: C2, media_id: M1, keyword: "clinical", shortcode: "Other12345" }), w.deps)).json()) as any;
    const byId = (await (await handle(trigger({ comment_id: C3, media_id: M1, campaign_id: "clinical", shortcode: "DEx1y2z3abc" }), w.deps)).json()) as any;
    check("a campaign scoped by shortcode matches when the bot sends the shortcode", on.status === "sent" && off.status === "no_campaign" && byId.status === "sent", JSON.stringify([on, off, byId]));
  }

  {
    const w = w0();
    await handle(trigger({ comment_id: C1, media_id: M1, keyword: "clinical" }), w.deps);
    await post(w, messaging(msg(A, { text: "عندي سؤال عن الاشتراك" })));
    check("a question alone (no year) also stores the username for the owner, and no log shows it", lead(w).needs_human && lead(w).username === "user_3456" && !w.logs.some((x) => x.includes("user_3456")));
  }

  // ---------------------------------------------------------------- purge and follow-ups
  {
    const w = w0();
    await post(w, messaging(msg(A, { text: "clinical" })));
    w.advance(91 * D);
    await post(w, messaging(msg(A, { text: "clinical" }, w.now() - 1000)));
    const r = (await (await handle(cron(), w.deps)).json()) as any;
    check("purge: a lead used again today is kept with today's events", r.purgedLeads === 0 && w.db.leads.size === 1 && w.of("send").length === 2 && w.db.types().filter((t) => t === "link_sent").length >= 1, JSON.stringify(r));
  }
  {
    const w = w0({ campaigns: campaignWith((c) => (c.followup.text = "رسالة متابعة")) });
    const due = new Date(w.now() - 60_000).toISOString();
    for (let i = 0; i < 60; i++) await w.db.insertLead({ campaign_id: "clinical", source: "comment", stage: "link_sent", comment_id: `17${String(i).padStart(14, "0")}`, media_id: M1 });
    for (const l of w.db.leads.values()) Object.assign(l, { followup_due_at: due, last_user_message_at: new Date(w.now() - H).toISOString() });
    const reach = (await w.db.insertLead({ campaign_id: "clinical", source: "dm", stage: "link_sent", igsid: A }))!;
    Object.assign(w.db.leads.get(reach.id)!, { followup_due_at: new Date(w.now() - 30_000).toISOString(), last_user_message_at: new Date(w.now() - H).toISOString() });
    await handle(cron(), w.deps);
    await handle(cron(), w.deps);
    check("follow-ups: due rows with no IGSID are cleared and never block a reachable one", w.of("send").length === 1 && w.of("send")[0].body?.recipient?.id === A && [...w.db.leads.values()].every((l) => l.igsid || l.followup_due_at === null));
  }

  // ---------------------------------------------------------------- the 30k campaign (Easter egg) and two keywords in one comment
  {
    const live = (list: Record<string, any>[]) => (list.find((c) => c.id === "30k")!.active = true);
    const w = w0({ campaigns: realCampaigns(live) });
    await post(w, commentChange({ id: C1, text: "clinical 30K", from: { id: A }, media: { id: M1 } }));
    const l = lead(w);
    check("30k on: «clinical 30K» goes to 30k (higher priority) with exactly one private reply", w.of("private").length === 1 && l.campaign_id === "30k" && w.db.leads.size === 1 && w.of("private")[0].body?.message?.text.startsWith("عينك حلوة 👀\nلو عايز الهدية"));
    await post(w, messaging(tap()));
    const link = w.of("send").find((k) => k.body?.message?.attachment?.payload?.template_type === "button");
    const btns = link?.body?.message?.attachment?.payload?.buttons ?? [];
    check("30k gift: one template with two buttons, pricing first then clinical", btns.length === 2 && btns[0].title === "افتح الاشتراكات" && btns[0].url === "https://recallengine.app/pricing" && btns[1].title === "افتح الـ clinical" && btns[1].url === "https://recallengine.app/clinical");
    check("30k gift: the template text is the approved three lines", link?.body?.message?.attachment?.payload?.text === "مبروك 🎉\nده كود 30K بخصم 30% على أي اشتراك\nوالكود شغال 3 أيام بس");
    check("30k: the follow-up is 180 minutes and is not skipped for clicks", lead(w).stage === "link_sent" && lead(w).followup_due_at === new Date(w.now() + 180 * 60_000).toISOString() && w.campaigns.campaigns.find((c) => c.id === "30k")!.followup.only_if_not_clicked === false);
    await post(w, commentChange({ id: C2, text: "30K clinical 🔥", from: { id: B }, media: { id: M1 } }));
    check("30k on: «30K clinical 🔥» goes to 30k too", lead(w, (x) => x.comment_id === C2)?.campaign_id === "30k" && w.of("private").length === 2);
    await post(w, commentChange({ id: C3, text: "30k", from: { id: STRANGER }, media: { id: M1 } }));
    check("30k on: «30k» alone goes to 30k", lead(w, (x) => x.comment_id === C3)?.campaign_id === "30k");
    const c4 = "1800000000000004";
    await post(w, commentChange({ id: c4, text: "clinical", from: { id: "4434567890123456" }, media: { id: M1 } }));
    check("30k on: «clinical» alone still goes to clinical", lead(w, (x) => x.comment_id === c4)?.campaign_id === "clinical");
    await post(w, messaging(msg("5534567890123456", { text: "ابعتلي clinical 30K" })));
    check("30k on: a DM naming both keywords goes to 30k", lead(w, (x) => x.igsid === "5534567890123456")?.campaign_id === "30k");
  }
  {
    const w = w0({ campaigns: realCampaigns((l) => (l.find((c) => c.id === "30k")!.active = true)), send: (b) => (b.message?.attachment ? { status: 400, json: { error: { code: 100, message: "Invalid parameter" } } } : { status: 200, json: {} }) });
    await post(w, commentChange({ id: C1, text: "٣٠K", from: { id: A }, media: { id: M1 } }));
    await post(w, messaging(tap()));
    const txt = w.of("send").map((k) => k.body?.message?.text).find((t) => typeof t === "string" && t.includes("مبروك")) ?? "";
    check("30k fallback: when Meta refuses the template the text lists both links, each on its own line", txt.endsWith("\nrecallengine.app/pricing\nrecallengine.app/clinical") && lead(w).stage === "link_sent");
  }
  {
    const w = w0({ campaigns: realCampaigns() });
    await post(w, commentChange({ id: C1, text: "clinical 30K", from: { id: A }, media: { id: M1 } }));
    check("30k off: «clinical 30K» goes to clinical", lead(w)?.campaign_id === "clinical" && w.of("private").length === 1 && w.of("private")[0].body?.message?.text.includes("clinical skills"));
    await post(w, commentChange({ id: C2, text: "30K", from: { id: B }, media: { id: M1 } }));
    check("30k off: «30K» alone matches nothing", w.db.leads.size === 1 && w.of("private").length === 1);
    await post(w, messaging(msg(STRANGER, { text: "30K" })));
    check("30k off: a DM «30K» matches nothing either", !lead(w, (x) => x.igsid === STRANGER));
  }

  // ---------------------------------------------------------------- the recall campaign (20K reel call to action, 17 Dec 2026)
  {
    const w = w0({ campaigns: realCampaigns() });
    const texts = ["recall", "ريكول", "Recall 🔥", "عايز recall", "recall engine"];
    for (let i = 0; i < texts.length; i++) await post(w, commentChange({ id: `19000000000000${10 + i}`, text: texts[i], from: { id: `70000000000000${10 + i}` }, media: { id: M1 } }));
    const rl = [...w.db.leads.values()];
    check("recall: five comments make five leads on the recall campaign with one opener each", rl.length === 5 && rl.every((x) => x.campaign_id === "recall") && w.of("private").length === 5 && w.of("private").every((k) => k.body?.message?.text.startsWith("أهلا 👋\nعايز لينك الموقع؟\nتابع @recallengine")));
    check("recall: each comment gets one public reply that is not the 'link is in your messages' line", w.of("public").length === 5 && w.of("public").every((k) => !String(k.body?.message).includes("لينك")));
    await post(w, commentChange({ id: "1900000000000030", text: "@recallengine", from: { id: "7000000000000030" }, media: { id: M1 } }));
    check("recall: a bare @recallengine mention sends no DM and makes no lead", w.db.leads.size === 5 && w.of("private").length === 5);
    await post(w, commentChange({ id: "1900000000000031", text: "clinical recall", from: { id: "7000000000000031" }, media: { id: M1 } }));
    check("recall: «clinical recall» sends exactly one DM (clinical, the first of two equal campaigns)", w.db.leads.size === 6 && w.of("private").length === 6 && [...w.db.leads.values()].filter((x) => x.comment_id === "1900000000000031").length === 1 && lead(w, (x) => x.comment_id === "1900000000000031")?.campaign_id === "clinical");
  }
  {
    const w = w0({ campaigns: realCampaigns((l) => (l.find((c) => c.id === "30k")!.active = true)) });
    await post(w, commentChange({ id: C1, text: "recall 30K", from: { id: A }, media: { id: M1 } }));
    check("recall and 30k on: «recall 30K» goes to 30k with one DM", lead(w)?.campaign_id === "30k" && w.of("private").length === 1);
  }
  {
    const w = w0({ campaigns: realCampaigns() });
    await post(w, commentChange({ id: C1, text: "recall", from: { id: A }, media: { id: M1 } }));
    await post(w, messaging(tap()));
    const link = w.of("send").find((k) => k.body?.message?.attachment?.payload?.template_type === "button");
    const pl = link?.body?.message?.attachment?.payload;
    check("recall: after the follow tap the button template opens the signup link with the 20K utm", pl?.buttons?.length === 1 && pl.buttons[0].title === "افتح Recall Engine" && pl.buttons[0].url === "https://www.recallengine.app/signup?utm_source=instagram&utm_medium=dm&utm_campaign=20k_recall" && pl.text.startsWith("تسلم 🙏\n\nاضغط على الزرار تحت وافتح Recall Engine") && lead(w).stage === "link_sent");
    check("recall: the voice note follows the link (same file as clinical)", w.of("send").some((k) => k.body?.message?.attachment?.type === "audio"));
  }

  // ---------------------------------------------------------------- logs (every world above)
  for (const w of worlds) allLogs.push(...w.logs);
  const secrets = [TOKEN, SECRET, KEYS.trigger, KEYS.cron, KEYS.report, KEYS.verify];
  const texts = ["سنة رابعة", "عندي سؤال", "لو سمحت", "رسالة متابعة", "لسه مش ظاهرلي", "شكرا إنك كتبت", "هو الـ library مجانية", "3amalt follow", "user_3456", "ali_rk"];
  const ids = [A, B, STRANGER, "3334567890123456"];
  check(`no token, key, name, message text, or full IGSID in any of ${allLogs.length} log lines`, allLogs.length > 50 && allLogs.every((l) => !secrets.some((s) => l.includes(s)) && !texts.some((t) => l.includes(t)) && !ids.some((i) => l.includes(i))), allLogs.find((l) => secrets.some((s) => l.includes(s)) || texts.some((t) => l.includes(t)) || ids.some((i) => l.includes(i))));

  const sentBodies = worlds.flatMap((x) => x.calls.filter((k) => k.kind === "send" || k.kind === "private").map((k) => JSON.stringify(k.body)));
  check(`no DM in any of ${sentBodies.length} sent messages carries a /go link or an unfilled {link}`, sentBodies.length > 50 && sentBodies.every((b) => !b.includes("/go/") && !b.includes("{link}")));

  console.log(fails ? `\n${fails} of ${fails + passes} engine check(s) FAILED` : `\nall ${passes} engine checks passed`);
  process.exitCode = fails ? 1 : 0;
})();
