// The free "comment clinical, get the link" DM flow (owner, 16 Dec 2026: "Build the free version").
//
// Meta lets a Standard Access app send ONE private reply per comment to a person with no role on the
// app. Every message after it, the follow check, and buttons are refused (tested 16 Dec: HTTP 200 for the
// private reply, then (#10) 2534022 "outside of allowed window" and (#230) "user consent is required").
// So this flow packs everything into that one DM: the tracked link, an optional code line, a follow ask,
// and a question that invites a reply the owner answers by hand (with his voice note). Then a short public
// reply goes under the comment, only after the DM went out.
//
// Off unless BOT_DM_FLOW=on and IG_FB_DM_TOKEN is set (a Facebook Login token with instagram_manage_messages
// and pages_messaging; the comment-reading token stays IG_FB_ACCESS_TOKEN). The public run log never shows
// usernames or comment text. One DM per comment and one per person per post. Caps: BOT_DM_RUN_CAP (60) and
// BOT_DM_DAILY_CAP (300); Meta's own limit is 750 private replies an hour.

import type { IgComment, IgMedia } from "./instagram";
import { dmKeywordIn } from "./keywords";
import type { State } from "./state";

const PRIVATE_REPLY_DAYS = 7; // Meta: a private reply must go out within 7 days of the comment

const env = (name: string) => (process.env[name] ?? "").replace(/^﻿/, "").trim();
const num = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};

export function dmFlowOn(): boolean {
  return env("BOT_DM_FLOW").toLowerCase() === "on" && !!env("IG_FB_DM_TOKEN");
}

export function dmLink(): string {
  return env("BOT_DM_LINK") || "https://www.recallengine.app/l/clinical";
}

/** The one DM. BOT_DM_CODE_LINE (Arabic, owner-approved) adds the discount line; empty means no code. */
export function buildDmText(): string {
  const lines = [
    "أهلا 👋 شكرا إنك كتبت clinical",
    "ده لينك الـ clinical skills 👇",
    dmLink(),
    "الـ Library كلها 7 أيام ببلاش من غير كارت",
  ];
  const code = env("BOT_DM_CODE_LINE");
  if (code) lines.push(code);
  lines.push("تابع @recallengine عشان توصلك حالة كل يوم الساعة 8 🔔", "وقولي إنت في سنة كام؟ 💙");
  return lines.join("\n");
}

const PUBLIC_REPLIES = ["بعتنالك على الخاص 💙", "شوف الرسايل 💙", "اللينك عندك في الرسايل 💙"];
export function publicReplyText(n: number): string {
  return PUBLIC_REPLIES[((n % PUBLIC_REPLIES.length) + PUBLIC_REPLIES.length) % PUBLIC_REPLIES.length];
}

/** Which comments get a DM: bare keyword, not ours, not hidden, inside the 7-day window, not done before. */
export function dmCandidates(comments: IgComment[], mediaId: string, me: string, state: Pick<State, "dmDone" | "dmUserDone">, now = Date.now()): IgComment[] {
  const seenUsers = new Set<string>();
  return comments
    .filter((c) => c.id && c.username && c.username !== me && !c.hidden && dmKeywordIn(c.text ?? ""))
    .filter((c) => !c.timestamp || now - Date.parse(c.timestamp) < PRIVATE_REPLY_DAYS * 86_400_000)
    .sort((a, b) => (a.timestamp ?? "").localeCompare(b.timestamp ?? ""))
    .filter((c) => {
      const key = `${mediaId}|${c.username}`;
      if (state.dmDone(c.id) || state.dmUserDone(key) || seenUsers.has(key)) return false;
      seenUsers.add(key);
      return true;
    });
}

// ---------------------------------------------------------------- Graph API (DM token only)

const graphBase = () => env("IG_FB_GRAPH_BASE") || "https://graph.facebook.com/v25.0";
let pageCache: { id: string; token: string } | null = null;

interface GraphError {
  code?: number;
  error_subcode?: number;
  message?: string;
}

async function graph(path: string, token: string, init: RequestInit = {}): Promise<{ status: number; json: { error?: GraphError } & Record<string, unknown> }> {
  const res = await fetch(graphBase() + path, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
  const json = (await res.json().catch(() => ({}))) as { error?: GraphError } & Record<string, unknown>;
  return { status: res.status, json };
}

/** The Page access token for the Page that owns our Instagram account (IG_FB_USER_ID), or IG_FB_PAGE_ID. */
async function pageToken(): Promise<{ id: string; token: string }> {
  if (pageCache) return pageCache;
  const r = await graph(`/me/accounts?fields=id,access_token,instagram_business_account`, env("IG_FB_DM_TOKEN"));
  if (r.json.error) throw new Error(`page lookup failed: (#${r.json.error.code}) ${r.json.error.message}`);
  const pages = (r.json.data as Array<{ id: string; access_token: string; instagram_business_account?: { id: string } }>) ?? [];
  const want = env("IG_FB_PAGE_ID");
  const igId = env("IG_FB_USER_ID");
  const p = pages.find((x) => (want ? x.id === want : x.instagram_business_account?.id === igId));
  if (!p) throw new Error("page lookup failed: no Page for this Instagram account in the DM token");
  pageCache = { id: p.id, token: p.access_token };
  return pageCache;
}

export type SendResult = { ok: true } | { ok: false; retry: boolean; why: string };

/** Rate limits and server errors are retried next run. Anything else is final for that comment. */
export function classifySendError(status: number, e: GraphError | undefined): SendResult {
  const code = e?.code;
  const why = `HTTP ${status} (#${code ?? "?"}${e?.error_subcode ? `/${e.error_subcode}` : ""}) ${e?.message ?? ""}`.trim();
  const retry = status >= 500 || status === 429 || [1, 2, 4, 17, 32, 613].includes(code ?? -1);
  return { ok: false, retry, why };
}

async function sendPrivateReply(commentId: string, text: string): Promise<SendResult> {
  const page = await pageToken();
  const r = await graph(`/${page.id}/messages`, page.token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
  });
  if (r.status === 200 && !r.json.error) return { ok: true };
  return classifySendError(r.status, r.json.error);
}

// ---------------------------------------------------------------- the pass

export interface DmDeps {
  media: IgMedia[];
  me: string;
  state: State;
  posting: boolean;
  getComments: (mediaId: string) => Promise<IgComment[]>;
  replyToComment: (commentId: string, text: string) => Promise<unknown>;
  send?: (commentId: string, text: string) => Promise<SendResult>;
}

export async function runDmFlow(d: DmDeps): Promise<{ sent: number; planned: number; failed: number }> {
  const send = d.send ?? sendPrivateReply;
  const runCap = num("BOT_DM_RUN_CAP", 60);
  const dayCap = num("BOT_DM_DAILY_CAP", 300);
  const text = buildDmText();
  let sent = 0;
  let planned = 0;
  let failed = 0;
  const tail = (id: string) => `…${id.slice(-6)}`;

  for (const m of d.media) {
    let comments: IgComment[];
    try {
      comments = await d.getComments(m.id);
    } catch (e) {
      console.error(`  ! dm: comments for media ${tail(m.id)}: ${(e as Error).message}`);
      continue;
    }
    for (const c of dmCandidates(comments, m.id, d.me, d.state)) {
      if (sent + planned >= runCap || d.state.dmToday() + sent >= dayCap) {
        console.log(`  dm: cap reached (${runCap} a run, ${dayCap} a day). The rest wait for the next run.`);
        return { sent, planned, failed };
      }
      if (!d.posting) {
        planned++;
        console.log(`  dm (dry): would DM comment ${tail(c.id)} on media ${tail(m.id)}`);
        continue;
      }
      let res: SendResult;
      try {
        res = await send(c.id, text);
      } catch (e) {
        res = { ok: false, retry: true, why: (e as Error).message };
      }
      if (!res.ok) {
        console.error(`  ! dm: comment ${tail(c.id)}: ${res.why}${res.retry ? " (retried next run)" : ""}`);
        if (res.retry) return { sent, planned, failed }; // rate limit or outage: stop the pass
        failed++;
        d.state.markDm(c.id, `${m.id}|${c.username}`, false);
        d.state.addReview({ at: new Date().toISOString(), reel: "dm-flow", mediaId: m.id, commentId: c.id, username: c.username ?? "", text: c.text ?? "", category: "dm_failed", reason: `the clinical DM was refused: ${res.why}. Send the link by hand.` });
        continue;
      }
      sent++;
      d.state.markDm(c.id, `${m.id}|${c.username}`, true);
      d.state.markHandled(c.id);
      try {
        await d.replyToComment(c.id, publicReplyText(d.state.dmToday()));
      } catch (e) {
        console.error(`  ! dm: public reply under ${tail(c.id)} failed (the DM went out): ${(e as Error).message}`);
      }
      console.log(`  dm: sent for comment ${tail(c.id)} on media ${tail(m.id)}`);
    }
  }
  return { sent, planned, failed };
}
