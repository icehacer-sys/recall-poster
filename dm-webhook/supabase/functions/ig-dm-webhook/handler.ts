// Recall DM engine: the logic behind the ig-dm-webhook Edge Function (dm-webhook/SPEC.md).
//
// Routes match on the last path segments. That way they work under /functions/v1/ig-dm-webhook:
//   GET  /            Meta's webhook handshake (verify token)
//   POST /            Meta events, signed with X-Hub-Signature-256 (checked on the raw bytes before parsing)
//   POST /trigger     the GitHub comment bot forwards a keyword comment (x-engine-key)
//   GET  /go/<lead>   old tracked links only (new DMs carry none): records link_clicked and answers 302 with utm tags
//   POST /cron        stale claims, the private-reply queue, follow-ups, and the 90-day purge (x-cron-key)
//   GET  /report      a key form; POST /report (form field key) or GET with x-report-key shows the funnel
//
// No Deno APIs here: Node tests drive it with a fake fetch and a fake db (dm-webhook/test). index.ts wires it
// to Deno.serve, Deno.env, campaigns.json, and Supabase. Logs never carry message text, names, tokens, or a
// full IGSID (last 6 digits only).

import { type Campaign, type Variant, YEAR_CHOICES, bare, extraLinkDisplays, inScope, linkButtons, matchComment, matchDm, matchKeyword, pickVariant, usablePublicReplies } from "./campaigns.ts";

export const GRAPH_BASE_DEFAULT = "https://graph.facebook.com/v25.0";
export const PAGE_ID_DEFAULT = "1478463088680593";
export const IG_ACCOUNT_ID_DEFAULT = "17841433632292886";
export const SITE_FALLBACK = "https://www.recallengine.app";

export const FOLLOWED = "FOLLOWED";
export const MAX_FOLLOW_TRIES = 3; // the third failed check fails open
export const FOLLOW_RECHECK_MS = 3_000; // a new follow may take a moment to show (owner, 17 Dec 2026: replies must feel instant)
export const WINDOW_HOURS = 23; // Meta's standard window is 24 hours; one hour of margin
export const PRIVATE_REPLY_DAYS = 7;
export const HOURLY_CAP_DEFAULT = 600; // Meta allows 750 private replies an hour
export const DAILY_CAP_DEFAULT = 3000;
export const CRON_BATCH = 50;
export const CRON_BUDGET_MS = 90_000; // a run takes no new lead after 90 s. It ends before the next 5-minute run and inside the 150 s wall clock
export const STALE_CLAIM_MS = 2 * 60_000;
export const MAX_SEND_ATTEMPTS = 6; // retryable failures of one private reply before it counts as failed
export const MAX_TRANSIENT_IN_A_ROW = 2; // two leads in a row with a server error: Meta is down, stop the run
export const RETENTION_DAYS = 90;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_BODY_BYTES = 1_000_000;
const MAX_TRIGGER_BYTES = 10_000;
const MAX_EVENTS = 50;
const EVENT_WORKERS = 4; // people in one payload are handled side by side; one person's events stay in order
const GRAPH_TIMEOUT_MS = 10_000;
const OPT_OUT_WORDS = new Set(["stop", "وقف", "الغاء"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREVIEW_BOTS = /facebookexternalhit|facebot|meta-externalagent|whatsapp|telegrambot|twitterbot|slackbot|discordbot|bot\b|crawler|spider|preview/i;

// ---------------------------------------------------------------- types

export type Source = "comment" | "dm" | "story" | "ref" | "icebreaker";

/** One row of public.dm_leads (see the migration). */
export interface Lead {
  id: string;
  campaign_id: string;
  igsid: string | null;
  comment_id: string | null;
  media_id: string | null;
  comment_at: string | null;
  /** The commenter: "u:<hmac of the username>" or "i:<from id>". One DM per campaign, post, and commenter (a unique key). */
  commenter_key: string | null;
  /** Only for people who messaged us (SPEC 5): the owner uses it to find the thread. Never logged. */
  username: string | null;
  /** Retryable private-reply failures so far. */
  attempts: number;
  source: Source;
  stage: string;
  variant: string | null;
  follow_retries: number;
  is_following: boolean | null;
  follow_error: string | null;
  year: number | null;
  needs_human: boolean;
  opted_out: boolean;
  link_sent_at: string | null;
  link_clicked_at: string | null;
  voice_sent_at: string | null;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  last_user_message_at: string | null;
  created_at: string;
  updated_at: string;
}
export type NewLead = Pick<Lead, "campaign_id" | "source" | "stage"> & Partial<Pick<Lead, "igsid" | "comment_id" | "media_id" | "comment_at" | "commenter_key" | "variant" | "opted_out" | "last_user_message_at">>;
export type LeadPatch = Partial<Omit<Lead, "id" | "created_at">>;
export type Expect = Partial<Record<keyof Lead, string | number | boolean | null>>;
export interface NewEvent {
  lead_id: string | null;
  campaign_id: string;
  type: string;
  variant: string | null;
  ref?: string | null;
}
export interface FunnelRow {
  campaign_id: string;
  variant: string;
  type: string;
  leads: number;
}

/**
 * Stages: queued (over the cap or a retryable failure; /cron sends it), pending (claimed for the private
 * reply), new (a DM-started lead), awaiting_follow (gate: opener or ask sent), checking (claimed for the
 * follow check), link_sent, link_failed, dm_failed, expired (7-day private-reply window passed), cancelled
 * (campaign switched off), and opted_out. pending and checking are short claims that stop double sends.
 * A stale checking claim is finished by /cron. A crash after a tap never loses it.
 */
export interface Db {
  /** Null when a unique key already exists (comment_id, campaign plus post plus commenter_key, or campaign plus igsid for a DM-started lead). */
  insertLead(l: NewLead): Promise<Lead | null>;
  getLead(id: string): Promise<Lead | null>;
  /** mediaId null means a DM-started lead (no comment). */
  findLead(campaignId: string, igsid: string, mediaId: string | null): Promise<Lead | null>;
  latestLeadByIgsid(igsid: string): Promise<Lead | null>;
  /** Applies `patch` only while every `expect` field still holds (and updated_at is older than staleBefore when given). */
  claimLead(id: string, expect: Expect, patch: LeadPatch, staleBefore?: string): Promise<boolean>;
  updateLead(id: string, patch: LeadPatch): Promise<void>;
  /** Nearest private-reply deadline first (comment_at, then created_at). With updatedBefore, only rows last updated before it. */
  leadsInStage(stages: string[], limit: number, updatedBefore?: string): Promise<Lead[]>;
  /** stage link_sent, followup_due_at <= now, followup_sent_at null. Oldest due first. */
  dueFollowups(nowIso: string, limit: number): Promise<Lead[]>;
  /** needs_human or a year given, latest message first. */
  warmLeads(limit: number): Promise<Lead[]>;
  /** False when `ref` was already recorded (a Meta retry). */
  addEvent(e: NewEvent): Promise<boolean>;
  countEvents(type: string, sinceIso: string): Promise<number>;
  /** Distinct leads per campaign, variant, and event type since the given time (all time when null). */
  funnel(sinceIso: string | null): Promise<FunnelRow[]>;
  isSuppressed(igsid: string): Promise<boolean>;
  /** An opt-out matched by the HMAC of the username (the bot's /trigger carries no IGSID). */
  isSuppressedHash(userHash: string): Promise<boolean>;
  /** True when newly added. */
  suppress(igsid: string): Promise<boolean>;
  setSuppressHash(igsid: string, userHash: string): Promise<void>;
  /** Leads per stage, for the report. */
  countStages(stages: string[]): Promise<Record<string, number>>;
  /** Deletes leads with no activity (updated_at) since beforeIso and events older than it. */
  purge(beforeIso: string): Promise<{ leads: number; events: number }>;
  /** True when the database holds this /cron key (pg_cron sends a key generated inside the database). May throw. */
  cronKeyOk(key: string): Promise<boolean>;
}

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface Deps {
  env: (name: string) => string | undefined;
  fetch: FetchLike;
  db: Db;
  campaigns: { campaigns: Campaign[]; errors: string[] };
  now?: () => number;
  log?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  /** Edge runtime background work: answer Meta at once, finish the sends after. Absent means await inline. */
  waitUntil?: (p: Promise<unknown>) => void;
}

/**
 * A failed Graph call. retry: worth trying again. stop: the whole run should stop (a rate limit, a network
 * failure, or an account-wide fault). system: the token or a permission is broken, not this person.
 * unclear: the call timed out after it was sent. Meta may have delivered it.
 */
export type SendFailure = { ok: false; retry: boolean; why: string; stop?: boolean; system?: boolean; unclear?: boolean };
export type SendResult = { ok: true; igsid?: string } | SendFailure;
/** paused: an account-wide Graph error. The lead waits in the queue and /trigger answers 503 so the bot retries. */
export type TriggerStatus = "sent" | "queued" | "paused" | "duplicate" | "suppressed" | "failed" | "expired";

// ---------------------------------------------------------------- small helpers

const enc = new TextEncoder();

/** Constant-time string compare (timing depends only on the lengths). Empty never matches. */
export function safeEqual(a: string, b: string): boolean {
  const x = enc.encode(a);
  const y = enc.encode(b);
  if (x.length === 0 || y.length === 0) return false;
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function hmacSha256Hex(secret: string, body: BufferSource): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** X-Hub-Signature-256 must be "sha256=" + hex HMAC-SHA256 of the raw body with the app secret. */
export async function validSignature(raw: ArrayBuffer, header: string, secret: string): Promise<boolean> {
  if (!secret || !header.startsWith("sha256=")) return false;
  return safeEqual(header, "sha256=" + (await hmacSha256Hex(secret, raw)));
}

/**
 * The commenter key the bot and the webhook share: hex HMAC-SHA256 of the lower-case username (no @) with
 * ENGINE_TRIGGER_KEY. comments/src/dmflow.ts computes the same value. Null without a key or a username.
 */
export async function personHash(username: string, key: string): Promise<string | null> {
  const u = username.trim().replace(/^@/, "").toLowerCase();
  return key && u ? hmacSha256Hex(key, enc.encode(u)) : null;
}

export const tail = (id: string | null | undefined) => (id ? `…${id.slice(-6)}` : "…none");
const short = (leadId: string) => leadId.slice(0, 8);

/** Masks any long digit run (an IGSID or other id) to its last 6 digits and caps the length. */
export function scrub(s: string): string {
  return s.replace(/\d{7,}/g, (m) => tail(m)).slice(0, 300);
}

const isId = (v: unknown): v is string => typeof v === "string" && /^\d{5,40}$/.test(v);

function hashIndex(key: string, n: number): number {
  let h = 0x811c9dc5;
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0)!, 0x01000193) >>> 0;
  return n > 0 ? h % n : 0;
}

/** Arabic for matching: NFKC, lower case, no marks or tatweel, one alef, one ya, Western digits. */
function normArabic(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
}

/** A real question for the owner: a question mark (? or ؟) or more than 8 words. */
export function looksLikeQuestion(text: string): boolean {
  return /[?؟]/.test(text) || text.split(/\s+/).filter(Boolean).length > 8;
}

/** The whole message is «stop», «وقف», or «الغاء» (any case, hamza, emoji, or punctuation). */
export function isOptOut(text: string): boolean {
  return OPT_OUT_WORDS.has(bare(normArabic(text)));
}

const ORDINALS: Record<string, number> = {
  اولي: 1, تانيه: 2, ثانيه: 2, تانية: 2, ثانية: 2, تالته: 3, تالتة: 3, ثالثه: 3, ثالثة: 3, رابعه: 4, رابعة: 4, خامسه: 5, خامسة: 5, سادسه: 6, سادسة: 6,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6,
};

/**
 * A year from a short free-text answer ("سنة رابعة", "4th year", "٣"). Ordinal words count only next to
 * "سنة" or "year" or when they are the whole message, because «تانية» also means "again". 0 = not a medical
 * student. Null when unclear: the owner reads it instead.
 */
export function parseYear(text: string): number | null {
  const t = normArabic(text).trim();
  if (!t || Array.from(t).length > 40) return null;
  if (/مش\s*طالب|not\s+a?\s*med/.test(t)) return 0;
  const tokens = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const context = /سنه|سنة|year|فرقه|فرقة/.test(t) || tokens.length <= 1;
  const hits = new Set<number>();
  for (const m of t.matchAll(/(?<![0-9])([1-6])(?![0-9])/g)) hits.add(Number(m[1]));
  if (context)
    for (const w of tokens) {
      const n = ORDINALS[w.replace(/^ال/, "")];
      if (n) hits.add(n);
    }
  return hits.size === 1 ? [...hits][0] : null;
}

const yearFromPayload = (p: unknown): number | null => (typeof p === "string" && /^YEAR:[0-6]$/.test(p) ? Number(p.slice(5)) : null);

type GraphError = { code?: number; error_subcode?: number; message?: string; is_transient?: boolean };
// Token or permission faults (inferred from Meta's error pages): no single person is at fault. 10 and 200 count
// only with no subcode, because 10/2534022 (outside the window) and 200/1545041 (person not available) are per person.
const SYSTEM_CODES = [102, 190, 463, 467];
const THROTTLE_CODES = [4, 17, 32, 613, 80002]; // 80002 is the Instagram throttle (recalled, not verified in Meta's docs today)
const TRANSIENT_CODES = [1, 2];

/**
 * Four classes. System (token or permission): retry, stop the run, and tell the bot to retry. Throttle (429 and
 * the rate-limit codes) and network failures: retry and stop the run. Transient (5xx, codes 1 and 2, or
 * is_transient): retry for this lead only. Anything else is final for this lead.
 */
export function classifySendError(status: number, e: GraphError | undefined, timedOut = false): SendFailure {
  const code = e?.code ?? -1;
  const why = scrub(`HTTP ${status} (#${e?.code ?? "?"}${e?.error_subcode ? `/${e.error_subcode}` : ""}) ${e?.message ?? ""}`.trim());
  const system = SYSTEM_CODES.includes(code) || ((code === 10 || code === 200) && !e?.error_subcode);
  const throttle = status === 429 || THROTTLE_CODES.includes(code);
  const network = status === 0 && !system;
  const transient = status >= 500 || TRANSIENT_CODES.includes(code) || e?.is_transient === true;
  return { ok: false, retry: system || throttle || network || transient, why, stop: system || throttle || network, system, unclear: network && timedOut };
}

/** Graph error text never carries a token: our own values become [token]. Anything token-shaped does too. */
export function redactTokens(message: string, tokens: string[]): string {
  let m = message;
  for (const t of tokens) if (t.length >= 8) m = m.split(t).join("[token]");
  return m.replace(/EA[A-Za-z0-9]{20,}/g, "[token]");
}

const SECURITY_HEADERS = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
function textResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", ...SECURITY_HEADERS } });
}
function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...SECURITY_HEADERS } });
}
function redirect(url: string): Response {
  return new Response(null, { status: 302, headers: { Location: url, ...SECURITY_HEADERS } });
}

// ---------------------------------------------------------------- context

type GraphReply = { status: number; json: Record<string, unknown> & { error?: GraphError }; timedOut?: boolean };

class Ctx {
  constructor(readonly d: Deps) {}
  get db(): Db {
    return this.d.db;
  }
  get list(): Campaign[] {
    return this.d.campaigns.campaigns;
  }
  env(name: string): string {
    return (this.d.env(name) ?? "").replace(/^﻿/, "").trim();
  }
  now(): number {
    return this.d.now ? this.d.now() : Date.now();
  }
  iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }
  log(line: string): void {
    (this.d.log ?? console.log)(line);
  }
  sleep(ms: number): Promise<void> {
    return this.d.sleep ? this.d.sleep(ms) : new Promise((r) => setTimeout(r, ms));
  }
  /**
   * DM_ENGINE: "on" acts. "drain" only lets /cron send what is already queued (for a rollback). Anything else is
   * off. An invalid campaigns.json is off. Off and drain still record opt-outs.
   */
  mode(): "on" | "drain" | "off" {
    if (this.d.campaigns.errors.length) {
      this.log(`! campaigns.json is invalid (${this.d.campaigns.errors.length} problem(s)): the engine does nothing. First: ${this.d.campaigns.errors[0]}`);
      return "off";
    }
    const v = this.env("DM_ENGINE").toLowerCase();
    return v === "on" ? "on" : v === "drain" ? "drain" : "off";
  }
  enabled(): boolean {
    return this.mode() === "on";
  }
  campaign(id: string | null | undefined): Campaign | null {
    return this.list.find((c) => c.id === id) ?? null;
  }
  pageId(): string {
    const v = this.env("IG_PAGE_ID");
    return /^\d+$/.test(v) ? v : PAGE_ID_DEFAULT;
  }
  igAccountId(): string {
    const v = this.env("IG_ACCOUNT_ID");
    return /^\d+$/.test(v) ? v : IG_ACCOUNT_ID_DEFAULT;
  }
  graphBase(): string {
    const v = this.env("IG_GRAPH_BASE");
    return v.startsWith("https://") ? v.replace(/\/+$/, "") : GRAPH_BASE_DEFAULT;
  }
  cap(name: string, fallback: number, max: number): number {
    const n = Number(this.env(name));
    return Number.isInteger(n) && n > 0 ? Math.min(n, max) : fallback;
  }

  // ---- Graph API (tokens in the Authorization header only)
  async graph(path: string, init: RequestInit, tokenName = "IG_PAGE_TOKEN"): Promise<GraphReply> {
    const token = this.env(tokenName) || this.env("IG_PAGE_TOKEN");
    if (!token) return { status: 0, json: { error: { code: 190, message: "IG_PAGE_TOKEN is not set" } } };
    try {
      const res = await this.d.fetch(this.graphBase() + path, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
      });
      const json = (await res.json().catch(() => ({}))) as GraphReply["json"];
      const err = json?.error;
      if (err && typeof err === "object") {
        // Meta may echo a malformed token back. Code 190 gets a fixed text. Others lose any token they carry.
        err.message = err.code === 190 ? "invalid or expired access token" : redactTokens(String(err.message ?? ""), [token, this.env("IG_PAGE_TOKEN"), this.env("IG_COMMENT_TOKEN")]);
      }
      return { status: res.status, json };
    } catch (e) {
      const name = (e as Error).name;
      return { status: 0, json: { error: { message: `network ${name}` } }, timedOut: name === "TimeoutError" || name === "AbortError" };
    }
  }
  private result(r: GraphReply): SendResult {
    if (r.status === 200 && !r.json.error) {
      const rid = r.json.recipient_id;
      return isId(rid) ? { ok: true, igsid: rid } : { ok: true };
    }
    return classifySendError(r.status, r.json.error, r.timedOut);
  }
  /** A normal DM inside the 24-hour window. */
  async send(igsid: string, message: Record<string, unknown>): Promise<SendResult> {
    const body = { recipient: { id: igsid }, messaging_type: "RESPONSE", message };
    return this.result(await this.graph(`/${this.pageId()}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  }
  /** The one private reply Meta allows per comment. Its answer carries recipient_id (the IGSID). */
  async privateReply(commentId: string, message: Record<string, unknown>): Promise<SendResult> {
    const body = { recipient: { comment_id: commentId }, message };
    return this.result(await this.graph(`/${this.pageId()}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  }
  async publicReply(commentId: string, text: string): Promise<SendResult> {
    return this.result(await this.graph(`/${commentId}/replies`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: text }) }, "IG_COMMENT_TOKEN"));
  }
  async checkFollow(igsid: string): Promise<{ ok: true; following: boolean } | { ok: false; why: string }> {
    const r = await this.graph(`/${igsid}?fields=is_user_follow_business`, { method: "GET" });
    const v = r.json.is_user_follow_business;
    if (r.status === 200 && !r.json.error && typeof v === "boolean") return { ok: true, following: v };
    if (r.status === 200 && !r.json.error) return { ok: false, why: "HTTP 200 without is_user_follow_business" };
    return { ok: false, why: classifySendError(r.status, r.json.error, r.timedOut).why };
  }
  /** The username of someone who messaged us (Instagram user profile API). Null when Meta does not give it. */
  async username(igsid: string): Promise<string | null> {
    const r = await this.graph(`/${igsid}?fields=username`, { method: "GET" });
    const u = r.json.username;
    return r.status === 200 && !r.json.error && typeof u === "string" && /^[A-Za-z0-9._]{1,30}$/.test(u) ? u : null;
  }

  // ---- db shorthands
  async patch(lead: Lead, p: LeadPatch): Promise<void> {
    Object.assign(lead, p, { updated_at: this.iso() });
    await this.db.updateLead(lead.id, { ...p, updated_at: lead.updated_at });
  }
  event(lead: Lead, type: string, ref?: string): Promise<boolean> {
    return this.db.addEvent({ lead_id: lead.id, campaign_id: lead.campaign_id, type, variant: lead.variant, ref: ref ?? null });
  }
  async blocked(lead: Lead): Promise<boolean> {
    return lead.opted_out || (!!lead.igsid && (await this.db.isSuppressed(lead.igsid))) || (await this.commenterBlocked(lead));
  }
  /** The commenter opted out (matched by the from id or the username HMAC). */
  async commenterBlocked(lead: Lead): Promise<boolean> {
    const k = lead.commenter_key ?? "";
    if (k.startsWith("i:")) return this.db.isSuppressed(k.slice(2));
    if (k.startsWith("u:")) return this.db.isSuppressedHash(k.slice(2));
    return false;
  }
  inWindow(lead: Lead): boolean {
    const t = lead.last_user_message_at ? Date.parse(lead.last_user_message_at) : NaN;
    return this.now() - t < WINDOW_HOURS * HOUR;
  }
  /** Under the hourly cap in the last hour and under the daily cap in the last 24 hours. */
  async capacityLeft(): Promise<boolean> {
    const hourly = this.cap("DM_HOURLY_CAP", HOURLY_CAP_DEFAULT, 750);
    const daily = this.cap("DM_DAILY_CAP", DAILY_CAP_DEFAULT, 18_000);
    if ((await this.db.countEvents("private_reply_sent", this.iso(this.now() - HOUR))) >= hourly) return false;
    return (await this.db.countEvents("private_reply_sent", this.iso(this.now() - DAY))) < daily;
  }
}

/** The campaign link with utm tags (utm_content is the short lead id when there is a lead). */
export function destination(c: Campaign, lead: Lead | null): string {
  const u = new URL(c.link.url);
  u.searchParams.set("utm_source", "instagram");
  u.searchParams.set("utm_medium", "dm");
  u.searchParams.set("utm_campaign", c.id);
  if (lead) u.searchParams.set("utm_content", short(lead.id));
  return u.toString();
}

const variantOf = (c: Campaign, lead: Lead): Variant | null => c.variants.find((v) => v.id === lead.variant) ?? null;
/** {link} becomes the clean display link. DMs never carry the per-lead /go link (the /go route still serves old ones). */
const fillLink = (text: string, c: Campaign) => text.split("{link}").join(c.link.display);

// ---------------------------------------------------------------- entry

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const c = new Ctx(deps);
  try {
    const url = new URL(req.url);
    const parts = url.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] ?? "";
    const nope = () => textResponse(405, "method not allowed");
    if (parts[parts.length - 2] === "go") return req.method === "GET" || req.method === "HEAD" ? await goRoute(last, url, req, c) : nope();
    if (last === "trigger") return req.method === "POST" ? await triggerRoute(req, c) : nope();
    if (last === "cron") return req.method === "POST" ? await cronRoute(req, c) : nope();
    if (last === "report") return req.method === "GET" || req.method === "POST" ? await reportRoute(url, req, c) : nope();
    if (req.method === "GET") return verifyHandshake(url, c);
    if (req.method === "POST") return await metaRoute(req, c);
    return nope();
  } catch (e) {
    c.log(`! dm engine: ${scrub((e as Error).message ?? String(e))}`);
    return textResponse(500, "error");
  }
}

function verifyHandshake(url: URL, c: Ctx): Response {
  const q = url.searchParams;
  const want = c.env("META_VERIFY_TOKEN");
  const challenge = q.get("hub.challenge") ?? "";
  if (q.get("hub.mode") === "subscribe" && want && safeEqual(q.get("hub.verify_token") ?? "", want) && challenge && challenge.length <= 256) {
    c.log("handshake: verified");
    return textResponse(200, challenge);
  }
  c.log("! handshake: refused");
  return textResponse(403, "forbidden");
}

/** Reads the body but never more than `max` bytes: a longer stream is cancelled (null), declared length or not. */
async function readRaw(req: Request, max: number): Promise<ArrayBuffer | null> {
  if (Number(req.headers.get("content-length") ?? "0") > max) return null; // fast path only: the header can lie or be missing
  if (!req.body) return new ArrayBuffer(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const ch of chunks) {
    out.set(ch, at);
    at += ch.byteLength;
  }
  return out.buffer;
}

// ---------------------------------------------------------------- POST /  (Meta events)

async function metaRoute(req: Request, c: Ctx): Promise<Response> {
  const secret = c.env("META_APP_SECRET");
  if (!secret) {
    c.log("! META_APP_SECRET is not set: every event is refused");
    return textResponse(500, "not configured");
  }
  const raw = await readRaw(req, MAX_BODY_BYTES);
  if (!raw) return textResponse(413, "too large");
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256") ?? "", secret))) {
    c.log("! rejected a POST with a missing or bad signature");
    return textResponse(401, "bad signature");
  }
  const on = c.enabled();
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    c.log("! signed body is not JSON");
    return textResponse(on ? 400 : 200, on ? "bad json" : "EVENT_RECEIVED");
  }
  // Off (or drain): no flow runs and nothing is sent. A stop is still recorded. Meta never resends an event that got 200.
  if (!on) c.log("event received while the engine is off: opt-outs recorded, nothing sent");
  const work = (on ? processPayload(body, c) : optOutsOnly(body, c)).catch((e) => c.log(`! processing failed: ${scrub((e as Error).message ?? String(e))}`));
  if (c.d.waitUntil) c.d.waitUntil(work);
  else await work;
  return textResponse(200, "EVENT_RECEIVED");
}

interface MessagingEvent {
  sender?: { id?: unknown };
  recipient?: { id?: unknown };
  timestamp?: unknown;
  message?: {
    mid?: unknown;
    is_echo?: boolean;
    is_deleted?: boolean;
    text?: unknown;
    quick_reply?: { payload?: unknown };
    attachments?: Array<{ type?: unknown }>;
    reply_to?: { story?: unknown; mid?: unknown };
    referral?: { ref?: unknown };
  };
  postback?: { mid?: unknown; payload?: unknown; referral?: { ref?: unknown } };
  referral?: { ref?: unknown };
}
interface CommentValue {
  id?: unknown;
  text?: unknown;
  from?: { id?: unknown; username?: unknown };
  media?: { id?: unknown };
}

async function processPayload(body: unknown, c: Ctx): Promise<void> {
  const b = body as { object?: unknown; entry?: unknown };
  if (b?.object !== "instagram") {
    c.log(`ignored a payload for object ${scrub(String(b?.object)).slice(0, 20)}`);
    return;
  }
  const entries = Array.isArray(b.entry) ? (b.entry as Array<{ id?: unknown; messaging?: unknown; changes?: unknown }>) : [];
  const run = async (what: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (e) {
      c.log(`! a ${what} event failed (the rest go on): ${scrub((e as Error).message ?? String(e))}`); // one bad event never blocks the others
    }
  };
  const items: Array<{ who: string; go: () => Promise<void> }> = [];
  for (const entry of entries) {
    const entryId = typeof entry?.id === "string" ? entry.id : "";
    for (const ev of Array.isArray(entry?.messaging) ? (entry.messaging as MessagingEvent[]) : []) items.push({ who: `s:${String(ev?.sender?.id)}`, go: () => run("message", () => onMessaging(ev, entryId, c)) });
    for (const ch of Array.isArray(entry?.changes) ? (entry.changes as Array<{ field?: unknown; value?: unknown }>) : [])
      if (ch?.field === "comments") {
        const v = (ch.value ?? {}) as CommentValue;
        items.push({ who: `c:${String(v.from?.id ?? v.id)}`, go: () => run("comment", () => onComment(v, c)) });
      }
  }
  if (items.length > MAX_EVENTS) {
    c.log(`! more than ${MAX_EVENTS} events in one payload: the rest are ignored`);
    items.length = MAX_EVENTS;
  }
  // One person's events run in order. Different people run side by side. One 3 s follow recheck never holds up the rest.
  const byWho = new Map<string, Array<() => Promise<void>>>();
  for (const it of items) byWho.set(it.who, [...(byWho.get(it.who) ?? []), it.go]);
  const queue = [...byWho.values()];
  const worker = async () => {
    for (let g = queue.shift(); g; g = queue.shift()) for (const go of g) await go();
  };
  await Promise.all(Array.from({ length: Math.min(EVENT_WORKERS, queue.length) }, worker));
}

/** The engine is off or draining: record «stop» and nothing else. No confirmation is sent. */
async function optOutsOnly(body: unknown, c: Ctx): Promise<void> {
  const b = body as { object?: unknown; entry?: unknown };
  if (b?.object !== "instagram" || !Array.isArray(b.entry)) return;
  let n = 0;
  for (const entry of b.entry as Array<{ id?: unknown; messaging?: unknown }>) {
    const entryId = typeof entry?.id === "string" ? entry.id : "";
    for (const ev of Array.isArray(entry?.messaging) ? (entry.messaging as MessagingEvent[]) : []) {
      if (++n > MAX_EVENTS) return;
      const igsid = ev?.sender?.id;
      const text = ev?.message?.text;
      if (ev?.message?.is_echo || !isId(igsid) || igsid === c.igAccountId() || igsid === entryId || typeof text !== "string" || !isOptOut(text)) continue;
      const mid = typeof ev.message?.mid === "string" ? ev.message.mid : null;
      const at = c.iso(typeof ev.timestamp === "number" && Number.isFinite(ev.timestamp) ? Math.min(ev.timestamp, c.now()) : c.now());
      try {
        await optOut(c, igsid, mid ? `mid:${mid}` : `ts:${igsid}:${String(ev.timestamp)}`, at, true);
      } catch (e) {
        c.log(`! an opt-out failed while off: ${scrub((e as Error).message ?? String(e))}`);
      }
    }
  }
}

// ---- comment keyword (webhook comments field)

async function onComment(v: CommentValue, c: Ctx): Promise<void> {
  const commentId = v.id;
  const mediaId = v.media?.id;
  if (!isId(commentId) || !isId(mediaId) || typeof v.text !== "string") return;
  const from = isId(v.from?.id) ? (v.from!.id as string) : null;
  if (from && from === c.igAccountId()) return; // our own comment
  const campaign = matchComment(c.list, v.text, mediaId);
  if (!campaign) return;
  const userHash = typeof v.from?.username === "string" ? await personHash(v.from.username, c.env("ENGINE_TRIGGER_KEY")) : null;
  const status = await commentTrigger(c, { campaign, commentId, mediaId, commentAt: c.now(), fromId: from, userHash });
  c.log(`comment ${tail(commentId)} on media ${tail(mediaId)}: ${campaign.id} ${status}`);
}

/**
 * A keyword comment from the webhook or from the bot's /trigger. It checks opt-outs, dedupes, and checks the
 * caps before the private reply. The commenter is known by the username HMAC (bot and webhook) or the
 * webhook's from id (not verified to equal the IGSID).
 */
async function commentTrigger(c: Ctx, t: { campaign: Campaign; commentId: string; mediaId: string; commentAt: number; fromId?: string | null; userHash?: string | null }): Promise<TriggerStatus> {
  if (c.now() - t.commentAt > PRIVATE_REPLY_DAYS * DAY - HOUR) return "expired";
  const base = {
    campaign_id: t.campaign.id,
    source: "comment" as const,
    comment_id: t.commentId,
    media_id: t.mediaId,
    comment_at: c.iso(t.commentAt),
    igsid: t.fromId ?? null, // replaced by Meta's recipient_id after the private reply
    commenter_key: t.userHash ? `u:${t.userHash}` : t.fromId ? `i:${t.fromId}` : null,
  };
  if ((t.fromId && (await c.db.isSuppressed(t.fromId))) || (t.userHash && (await c.db.isSuppressedHash(t.userHash)))) {
    await c.db.insertLead({ ...base, commenter_key: null, stage: "opted_out", opted_out: true }); // holds the comment id: forwarding it again is a duplicate
    return "suppressed";
  }
  const variant = pickVariant(t.campaign, t.commentId);
  // The unique keys dedupe: the same comment, or the same person on the same post (campaign, media, commenter_key).
  const lead = await c.db.insertLead({ ...base, stage: "pending", variant: variant?.id ?? null });
  if (!lead) return "duplicate";
  await c.event(lead, "triggered", `comment:${t.commentId}`);
  if (!(await c.capacityLeft())) {
    await c.patch(lead, { stage: "queued" });
    await c.event(lead, "queued");
    c.log(`lead ${short(lead.id)}: over the private-reply cap, queued`);
    return "queued";
  }
  return (await sendPrivate(c, lead, t.campaign)).status;
}

/**
 * The private reply for a claimed (pending) comment lead. The public reply follows it. stop tells /cron to end
 * its run (a rate limit, a network failure, or an account-wide fault).
 */
async function sendPrivate(c: Ctx, lead: Lead, campaign: Campaign): Promise<{ status: TriggerStatus; stop: boolean }> {
  if (await c.commenterBlocked(lead)) {
    await c.patch(lead, { stage: "opted_out", opted_out: true });
    c.log(`lead ${short(lead.id)}: the commenter opted out: nothing sent`);
    return { status: "suppressed", stop: false };
  }
  const v = variantOf(campaign, lead);
  const gate = campaign.mode === "gate";
  let message: Record<string, unknown>;
  if (gate) {
    const op = v?.opener ?? campaign.opener;
    message = op.style === "quick_reply" ? { text: op.text, quick_replies: [{ content_type: "text", title: op.quick_reply, payload: FOLLOWED }] } : { text: op.text };
  } else {
    message = { text: fillLink(v?.private_reply ?? campaign.private_reply, campaign) };
  }
  const r = await c.privateReply(lead.comment_id!, message);
  if (!r.ok) {
    if (r.system) {
      // The token or a permission is broken. No person is at fault: keep the lead queued and stop.
      await c.patch(lead, { stage: "queued" });
      c.log(`! lead ${short(lead.id)}: account-wide Graph error (token or permission), the queue waits until it is fixed: ${r.why}`);
      return { status: "paused", stop: true };
    }
    if (r.retry) {
      // Rate limits and network failures that never reached Meta do not count. Server errors and timeouts do.
      const attempts = lead.attempts + (r.stop && !r.unclear ? 0 : 1);
      if (attempts >= MAX_SEND_ATTEMPTS) {
        await c.patch(lead, { stage: "dm_failed", attempts });
        await c.event(lead, "private_reply_failed");
        c.log(`! lead ${short(lead.id)}: private reply failed ${attempts} times, given up: ${r.why}`);
        return { status: "failed", stop: false };
      }
      await c.patch(lead, { stage: "queued", attempts });
      c.log(`! lead ${short(lead.id)}: private reply will be retried by /cron: ${r.why}`);
      return { status: "queued", stop: !!r.stop };
    }
    if (lead.attempts > 0) {
      // An earlier try timed out or hit a server error. Meta now refuses another reply to this comment.
      // The earlier one most likely arrived: count it as sent, flagged as unclear for the owner.
      c.log(`! lead ${short(lead.id)}: a retry was refused after an unclear first try, counted as sent: ${r.why}`);
      return { status: await afterPrivateReply(c, lead, campaign, undefined, true), stop: false };
    }
    await c.patch(lead, { stage: "dm_failed" });
    await c.event(lead, "private_reply_failed");
    c.log(`! lead ${short(lead.id)}: private reply refused: ${r.why}`);
    return { status: "failed", stop: false };
  }
  return { status: await afterPrivateReply(c, lead, campaign, r.igsid, false), stop: false };
}

async function afterPrivateReply(c: Ctx, lead: Lead, campaign: Campaign, igsid: string | undefined, unclear: boolean): Promise<TriggerStatus> {
  const gate = campaign.mode === "gate";
  const now = c.now();
  const p: LeadPatch = { stage: gate ? "awaiting_follow" : "link_sent", igsid: igsid ?? lead.igsid };
  if (!gate) Object.assign(p, { link_sent_at: c.iso(now), ...followupPatch(c, campaign, now) });
  await c.patch(lead, p);
  await c.event(lead, "private_reply_sent");
  if (unclear) await c.event(lead, "private_reply_unclear");
  if (!gate) await c.event(lead, "link_sent");
  if (!igsid && !unclear) c.log(`! lead ${short(lead.id)}: Meta returned no recipient_id: replies cannot be matched to this lead`);

  const replies = usablePublicReplies(campaign);
  const pr = await c.publicReply(lead.comment_id!, replies[hashIndex(lead.comment_id!, replies.length)]);
  if (pr.ok) await c.event(lead, "public_reply_sent");
  else c.log(`! lead ${short(lead.id)}: public reply failed (the DM went out): ${pr.why}`);
  c.log(`lead ${short(lead.id)}: private reply sent to ${tail(igsid)} (${campaign.id}, ${campaign.mode})`);
  return "sent";
}

function followupPatch(c: Ctx, campaign: Campaign, now: number): LeadPatch {
  return campaign.followup.text.trim() ? { followup_due_at: c.iso(now + campaign.followup.delay_minutes * 60_000), followup_sent_at: null } : { followup_due_at: null };
}

// ---- messages, postbacks, and referrals

let storyShapeLogged = false;

async function onMessaging(ev: MessagingEvent, entryId: string, c: Ctx): Promise<void> {
  if (ev?.message?.is_echo) return;
  const igsid = ev?.sender?.id;
  if (!isId(igsid) || igsid === c.igAccountId() || igsid === entryId) return; // echoes and our own account
  const m = ev.message;
  const pb = ev.postback;
  if (m?.is_deleted) return;
  if (!m && !pb && !ev.referral) return; // reads, reactions, and the like

  const mid = typeof m?.mid === "string" ? m.mid : typeof pb?.mid === "string" ? pb.mid : null;
  const ref = mid ? `mid:${mid}` : `ts:${igsid}:${String(ev.timestamp)}`;
  const at = c.iso(typeof ev.timestamp === "number" && Number.isFinite(ev.timestamp) ? Math.min(ev.timestamp, c.now()) : c.now());
  const text = typeof m?.text === "string" ? m.text : "";
  const payload = m?.quick_reply?.payload ?? pb?.payload;
  const story = !!m?.reply_to?.story || !!m?.attachments?.some((a) => a?.type === "story_mention");
  if (story && !storyShapeLogged) {
    storyShapeLogged = true; // SPEC 9: the shape is not verified. Log its keys (never values) once
    c.log(`story event seen: message keys [${Object.keys(m ?? {}).join(",")}], reply_to keys [${Object.keys(m?.reply_to ?? {}).join(",")}], attachment types [${(m?.attachments ?? []).map((a) => String(a?.type)).join(",")}]`);
  }

  // ig.me ref links and ice breakers name their campaign
  const refId = ev.referral?.ref ?? pb?.referral?.ref ?? m?.referral?.ref;
  if (typeof refId === "string") {
    const camp = c.campaign(refId);
    if (camp?.active) return dmTrigger(c, camp, igsid, "ref", ref, at);
  }
  if (typeof payload === "string" && payload.startsWith("CAMPAIGN:")) {
    const camp = c.campaign(payload.slice("CAMPAIGN:".length));
    if (camp?.active) return dmTrigger(c, camp, igsid, "icebreaker", ref, at);
  }
  if (text && isOptOut(text)) return optOut(c, igsid, ref, at);
  if (text) {
    const camp = matchDm(c.list, text);
    if (camp) return dmTrigger(c, camp, igsid, story ? "story" : "dm", ref, at);
  }

  const lead = await c.db.latestLeadByIgsid(igsid);
  if (!lead) return; // never DM anyone who did not trigger
  const campaign = c.campaign(lead.campaign_id);
  // Gate: a lead waiting on the follow sends ANYTHING (any text or language, a tap, a postback, a sticker, an
  // image, or audio) and that is the signal to run the follow check. A real question also goes to the owner.
  const anyMessage = !!(m || pb);
  const waiting = anyMessage && campaign?.mode === "gate" && !lead.opted_out;
  if (waiting && CHECKABLE.includes(lead.stage)) {
    // Claim first, then record the reply. If anything fails after the claim, the stale checking claim is
    // finished by /cron. Meta already has its 200 and will not resend the tap.
    const back = lead.stage;
    if (await c.db.claimLead(lead.id, { stage: back }, { stage: "checking", last_user_message_at: at, updated_at: c.iso() })) {
      Object.assign(lead, { stage: "checking", last_user_message_at: at });
      if (!(await c.event(lead, "replied", ref))) {
        await c.db.claimLead(lead.id, { stage: "checking" }, { stage: back }); // a Meta retry: already handled
        return;
      }
      if (text && looksLikeQuestion(text)) await markHuman(c, lead);
      return runFollowCheck(c, lead, campaign!, back, true);
    }
  }
  if (!(await c.event(lead, "replied", ref))) return; // a Meta retry: already handled
  await c.patch(lead, { last_user_message_at: at });
  if (!campaign || lead.opted_out) return markHuman(c, lead); // the owner decides

  if (waiting && [...CHECKABLE, "checking"].includes(lead.stage)) {
    if (text && looksLikeQuestion(text)) await markHuman(c, lead);
    return followedFlow(c, lead, campaign);
  }
  const year = yearFromPayload(payload) ?? (text ? parseYear(text) : null);
  if (year !== null) {
    if (lead.year !== year) {
      await c.patch(lead, { year });
      await c.event(lead, "year_tagged");
    }
    c.log(`lead ${short(lead.id)}: year tagged`);
    return rememberName(c, lead);
  }
  return markHuman(c, lead);
}

const CHECKABLE = ["awaiting_follow", "link_failed", "new"];

async function markHuman(c: Ctx, lead: Lead): Promise<void> {
  if (lead.needs_human) return;
  await c.patch(lead, { needs_human: true });
  await c.event(lead, "needs_human");
  c.log(`lead ${short(lead.id)}: needs the owner`);
  await rememberName(c, lead);
}

/** SPEC 5: keep the username of someone who messaged us so the owner can find the thread. Best effort, never logged. */
async function rememberName(c: Ctx, lead: Lead): Promise<void> {
  if (lead.username || !lead.igsid) return;
  try {
    const u = await c.username(lead.igsid);
    if (u) await c.patch(lead, { username: u });
  } catch (e) {
    c.log(`! lead ${short(lead.id)}: username lookup failed: ${scrub((e as Error).message ?? String(e))}`);
  }
}

/** A DM keyword, story reply, ig.me ref link, or ice breaker. They wrote first. The window is open. */
async function dmTrigger(c: Ctx, campaign: Campaign, igsid: string, source: Source, ref: string, at: string): Promise<void> {
  if (await c.db.isSuppressed(igsid)) return;
  let lead = await c.db.findLead(campaign.id, igsid, null);
  if (!lead) {
    const v = pickVariant(campaign, igsid);
    lead = (await c.db.insertLead({ campaign_id: campaign.id, source, stage: "new", igsid, variant: v?.id ?? null, last_user_message_at: at })) ?? (await c.db.findLead(campaign.id, igsid, null));
    if (!lead) return;
  }
  if (campaign.mode === "gate" && !lead.link_sent_at && CHECKABLE.includes(lead.stage)) {
    // Claim first (like a tap): a crash after this point leaves a stale checking claim that /cron finishes.
    const back = lead.stage;
    if (!(await c.db.claimLead(lead.id, { stage: back }, { stage: "checking", last_user_message_at: at, updated_at: c.iso() }))) return c.log(`lead ${short(lead.id)}: already being checked`);
    Object.assign(lead, { stage: "checking", last_user_message_at: at });
    if (!(await c.event(lead, "triggered", ref))) {
      await c.db.claimLead(lead.id, { stage: "checking" }, { stage: back }); // a Meta retry: already handled
      return;
    }
    c.log(`lead ${short(lead.id)}: ${source} trigger for ${campaign.id} from ${tail(igsid)}`);
    return runFollowCheck(c, lead, campaign, back, true);
  }
  if (!(await c.event(lead, "triggered", ref))) return; // a Meta retry: already handled
  await c.patch(lead, { last_user_message_at: at });
  c.log(`lead ${short(lead.id)}: ${source} trigger for ${campaign.id} from ${tail(igsid)}`);
  if (campaign.mode === "gate" && !lead.link_sent_at) return followedFlow(c, lead, campaign);
  return deliverLink(c, lead, campaign, { soft: false, voice: false, back: lead.stage });
}

/** Gate mode: they said they followed (or wrote first). Check, wait 3 s, and check again. Then send the link or ask again. */
async function followedFlow(c: Ctx, lead: Lead, campaign: Campaign): Promise<void> {
  const stale = lead.stage === "checking" && Date.parse(lead.updated_at) < c.now() - STALE_CLAIM_MS;
  if (lead.stage === "checking" && !stale) return c.log(`lead ${short(lead.id)}: already being checked`);
  const back = lead.stage === "checking" ? "awaiting_follow" : lead.stage;
  if (!(await c.db.claimLead(lead.id, { stage: lead.stage }, { stage: "checking", updated_at: c.iso() }, stale ? c.iso(c.now() - STALE_CLAIM_MS) : undefined))) return;
  lead.stage = "checking";
  return runFollowCheck(c, lead, campaign, back, true);
}

/** The follow check for a lead already claimed as checking. recheck: wait 3 s and check once more when not following. */
async function runFollowCheck(c: Ctx, lead: Lead, campaign: Campaign, back: string, recheck: boolean): Promise<void> {
  const igsid = lead.igsid!;
  let f = await c.checkFollow(igsid);
  if (f.ok && !f.following && recheck) {
    await c.sleep(FOLLOW_RECHECK_MS);
    f = await c.checkFollow(igsid);
  }
  if (!f.ok) {
    await c.patch(lead, { is_following: null, follow_error: f.why });
    await c.event(lead, "follow_error");
    c.log(`! lead ${short(lead.id)}: follow check failed (${f.why}): sending the link anyway (no voice note)`);
    return deliverLink(c, lead, campaign, { soft: false, voice: false, back });
  }
  if (f.following) {
    await c.patch(lead, { is_following: true, follow_error: null });
    await c.event(lead, "follow_pass");
    return deliverLink(c, lead, campaign, { soft: false, voice: true, back });
  }
  await c.event(lead, "follow_fail");
  const tries = lead.follow_retries + 1;
  if (tries >= MAX_FOLLOW_TRIES) {
    await c.patch(lead, { is_following: false, follow_retries: tries });
    c.log(`lead ${short(lead.id)}: still not following after ${tries} checks: sending the link with a soft ask`);
    return deliverLink(c, lead, campaign, { soft: true, voice: false, back });
  }
  if (await c.blocked(lead)) return c.patch(lead, { stage: "opted_out" });
  const op = variantOf(campaign, lead)?.opener ?? campaign.opener;
  const r = await c.send(igsid, { text: campaign.texts.follow_retry, quick_replies: [{ content_type: "text", title: op.quick_reply, payload: FOLLOWED }] });
  await c.patch(lead, r.ok ? { stage: "awaiting_follow", follow_retries: tries, is_following: false } : { stage: back, is_following: false });
  c.log(r.ok ? `lead ${short(lead.id)}: not following yet, asked again (${tries}/${MAX_FOLLOW_TRIES})` : `! lead ${short(lead.id)}: the follow ask failed: ${r.why}`);
}

/**
 * The link. Link mode: the private-reply text. Gate mode: a one-button template. voice: the follow check came back
 * true. The voice note says «شكرا إنك تابعتنا», so it goes out only then (never fail-open, never soft-follow).
 */
async function deliverLink(c: Ctx, lead: Lead, campaign: Campaign, o: { soft: boolean; voice: boolean; back: string }): Promise<void> {
  const igsid = lead.igsid!;
  if (await c.blocked(lead)) return c.patch(lead, { stage: "opted_out" });
  const v = variantOf(campaign, lead);
  let r: SendResult;
  if (campaign.mode === "link") {
    r = await c.send(igsid, { text: fillLink(v?.private_reply ?? campaign.private_reply, campaign) });
  } else {
    const base = v?.link_text ?? campaign.link.text;
    const raw = o.soft ? `${base}\n${campaign.texts.soft_follow_ask}` : base;
    const text = fillLink(raw, campaign);
    r = await c.send(igsid, { attachment: { type: "template", payload: { template_type: "button", text, buttons: linkButtons(campaign, campaign.link.url) } } });
    if (!r.ok && !r.retry) {
      c.log(`! lead ${short(lead.id)}: button refused (${r.why}): sending the link as text`);
      // Every button's link goes on its own line (the first is link.display unless the text already holds {link}).
      const links = [...(raw.includes("{link}") ? [] : [campaign.link.display]), ...extraLinkDisplays(campaign)];
      r = await c.send(igsid, { text: [text, ...links].join("\n") });
    }
  }
  if (!r.ok && !r.unclear) {
    await c.patch(lead, { stage: r.retry ? (o.back === "checking" ? "awaiting_follow" : o.back) : "link_failed" });
    c.log(`! lead ${short(lead.id)}: the link was not sent: ${r.why}${r.retry ? " (their next message retries)" : ""}`);
    return;
  }
  const now = c.now();
  await c.patch(lead, { stage: "link_sent", link_sent_at: c.iso(now), ...followupPatch(c, campaign, now) });
  await c.event(lead, "link_sent");
  if (!r.ok) {
    // The send timed out after it left: Meta may have delivered it. Counted as sent so their next message
    // cannot send the link twice. If it never arrived, their next message reaches the owner's list.
    await c.event(lead, "link_unclear");
    c.log(`! lead ${short(lead.id)}: the link send timed out, counted as sent: ${r.why}`);
    return;
  }
  c.log(`lead ${short(lead.id)}: link sent${o.soft ? " (fail-open)" : ""}`);

  if (campaign.voice_note_url && o.voice) {
    const vr = await c.send(igsid, { attachment: { type: "audio", payload: { url: campaign.voice_note_url } } });
    if (vr.ok) {
      await c.patch(lead, { voice_sent_at: c.iso() });
      await c.event(lead, "voice_sent");
    } else {
      await c.event(lead, "voice_failed");
      c.log(`! lead ${short(lead.id)}: voice note (audio message) failed: ${vr.why}`);
    }
  }
  if (campaign.mode === "gate" && campaign.ask_year && lead.year === null) {
    const yr = await c.send(igsid, { text: campaign.texts.year_question, quick_replies: YEAR_CHOICES.map((y) => ({ content_type: "text", title: y.title, payload: y.payload })) });
    if (!yr.ok) c.log(`! lead ${short(lead.id)}: year question failed: ${yr.why}`);
  }
}

/** «stop», «وقف», or «الغاء»: never message them again. Confirm once (quiet: no confirmation, the engine is off). */
async function optOut(c: Ctx, igsid: string, ref: string, at: string, quiet = false): Promise<void> {
  const fresh = await c.db.suppress(igsid);
  if (fresh) await rememberOptOutName(c, igsid);
  const lead = await c.db.latestLeadByIgsid(igsid);
  if (!lead) return c.log(`opt-out from ${tail(igsid)} (not a lead): suppressed, no reply`);
  if (!(await c.event(lead, "opted_out", ref))) return;
  await c.patch(lead, { opted_out: true, stage: "opted_out", followup_due_at: null, last_user_message_at: at });
  c.log(`lead ${short(lead.id)}: opted out`);
  if (!fresh || quiet) return;
  const camp = c.campaign(lead.campaign_id) ?? c.list[0];
  if (camp) {
    const r = await c.send(igsid, { text: camp.texts.opt_out_confirm });
    if (!r.ok) c.log(`! lead ${short(lead.id)}: opt-out confirmation failed: ${r.why}`);
  }
}

/**
 * The bot's /trigger knows the commenter only by the username HMAC. Store that HMAC with the opt-out so a later
 * comment by the same person is suppressed too. Best effort: the IGSID opt-out always holds.
 */
async function rememberOptOutName(c: Ctx, igsid: string): Promise<void> {
  const key = c.env("ENGINE_TRIGGER_KEY");
  if (!key) return;
  try {
    const u = await c.username(igsid);
    const h = u ? await personHash(u, key) : null;
    if (h) await c.db.setSuppressHash(igsid, h);
    else c.log(`! opt-out from ${tail(igsid)}: no username from Meta, only the IGSID is suppressed`);
  } catch (e) {
    c.log(`! opt-out from ${tail(igsid)}: username lookup failed: ${scrub((e as Error).message ?? String(e))}`);
  }
}

// ---------------------------------------------------------------- POST /trigger  (the comment bot)

async function triggerRoute(req: Request, c: Ctx): Promise<Response> {
  const want = c.env("ENGINE_TRIGGER_KEY");
  if (!want || !safeEqual(req.headers.get("x-engine-key") ?? "", want)) {
    c.log("! trigger: refused a call with a bad key");
    return jsonResponse(401, { error: "unauthorized" });
  }
  // Off answers 503 (not 200) so the bot keeps the comment and retries, or sends it itself after a rollback.
  if (!c.enabled()) return jsonResponse(503, { status: "off" });
  const raw = await readRaw(req, MAX_TRIGGER_BYTES);
  if (!raw) return jsonResponse(413, { error: "too large" });
  let b: Record<string, unknown>;
  try {
    b = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { error: "bad json" });
  }
  const commentId = b?.comment_id;
  const mediaId = b?.media_id;
  if (!isId(commentId) || !isId(mediaId)) return jsonResponse(400, { error: "comment_id and media_id must be numeric ids" });
  const at = typeof b.comment_at === "string" ? Date.parse(b.comment_at) : NaN;
  const commentAt = Number.isFinite(at) ? Math.min(at, c.now()) : c.now();
  const shortcode = typeof b.shortcode === "string" && /^[A-Za-z0-9_-]{5,40}$/.test(b.shortcode) ? b.shortcode : null;
  const userHash = typeof b.user_hash === "string" && /^[0-9a-f]{64}$/.test(b.user_hash) ? b.user_hash : null;
  let campaign: Campaign | null = null;
  if (typeof b.campaign_id === "string") {
    const cand = c.campaign(b.campaign_id);
    campaign = cand?.active && inScope(cand, mediaId, shortcode) ? cand : null;
  } else if (typeof b.keyword === "string") campaign = matchKeyword(c.list, b.keyword, mediaId, shortcode);
  if (!campaign) return jsonResponse(200, { status: "no_campaign" });
  const status = await commentTrigger(c, { campaign, commentId, mediaId, commentAt, fromId: isId(b.from_id) ? b.from_id : null, userHash });
  c.log(`trigger: comment ${tail(commentId)} on media ${tail(mediaId)}: ${campaign.id} ${status}`);
  // paused: the token or a permission is broken. 503 makes the bot keep the comment and retry next run.
  return jsonResponse(status === "paused" ? 503 : 200, { status, campaign: campaign.id });
}

// ---------------------------------------------------------------- GET /go/<lead id>

async function goRoute(id: string, url: URL, req: Request, c: Ctx): Promise<Response> {
  const named = c.campaign(url.searchParams.get("c"));
  const plain = (named ?? c.list[0])?.link.url ?? SITE_FALLBACK;
  if (!UUID.test(id)) return redirect(plain);
  try {
    const lead = await c.db.getLead(id.toLowerCase());
    const camp = lead ? c.campaign(lead.campaign_id) : null;
    if (!lead || !camp) return redirect(plain);
    // Link previews (Meta fetches URLs in DMs) and HEAD requests are not clicks.
    const bot = req.method !== "GET" || PREVIEW_BOTS.test(req.headers.get("user-agent") ?? "");
    if (!bot && !lead.link_clicked_at && (await c.db.claimLead(lead.id, { link_clicked_at: null }, { link_clicked_at: c.iso(), updated_at: c.iso() }))) {
      await c.event(lead, "link_clicked");
      c.log(`lead ${short(lead.id)}: link clicked`);
    }
    return redirect(destination(camp, lead));
  } catch (e) {
    c.log(`! go: ${scrub((e as Error).message ?? String(e))}: sent to the plain link`);
    return redirect(plain); // a click must never break
  }
}

// ---------------------------------------------------------------- POST /cron

async function cronRoute(req: Request, c: Ctx): Promise<Response> {
  const got = req.headers.get("x-cron-key") ?? "";
  const want = c.env("CRON_KEY");
  let ok = !!want && safeEqual(got, want); // the env key stays for manual calls
  if (!ok && got) {
    try {
      ok = await c.db.cronKeyOk(got); // pg_cron's key lives in the database
    } catch {
      ok = false; // a database error never opens the route
    }
  }
  if (!ok) {
    c.log("! cron: refused a call with a bad key");
    return jsonResponse(401, { error: "unauthorized" });
  }
  const mode = c.mode();
  if (mode === "off") return jsonResponse(200, { skipped: "off" });
  // drain (a rollback): stale claims, the queue, and the purge only. No follow-up and no follow check.
  const now = c.now();
  const deadline = now + CRON_BUDGET_MS;
  const overBudget = () => c.now() >= deadline;
  const staleBefore = c.iso(now - STALE_CLAIM_MS);
  const out = { mode, reset: 0, resumed: 0, sent: 0, queued: 0, expired: 0, cancelled: 0, suppressed: 0, failed: 0, followups: 0, skippedWindow: 0, skippedClicked: 0, outOfTime: false, purgedLeads: 0, purgedEvents: 0 };

  // 1. Claims left by a run that died. A follow check that died is finished now (gate, inside the window, no
  // 3 s wait). Otherwise pending goes back to the queue and checking back to awaiting_follow.
  for (const l of await c.db.leadsInStage(["pending", "checking"], CRON_BATCH, staleBefore)) {
    const camp = c.campaign(l.campaign_id);
    if (mode === "on" && l.stage === "checking" && camp?.active && camp.mode === "gate" && l.igsid && c.inWindow(l) && !overBudget()) {
      if (!(await c.db.claimLead(l.id, { stage: "checking" }, { updated_at: c.iso() }, staleBefore))) continue;
      out.resumed++;
      try {
        await runFollowCheck(c, l, camp, "awaiting_follow", false);
      } catch (e) {
        c.log(`! cron: the follow check for lead ${short(l.id)} failed again: ${scrub((e as Error).message ?? String(e))}`);
      }
      continue;
    }
    const to = l.stage === "checking" ? "awaiting_follow" : l.comment_id ? "queued" : "new";
    if (await c.db.claimLead(l.id, { stage: l.stage }, { stage: to, updated_at: c.iso() }, staleBefore)) out.reset++;
  }

  // 2. The private-reply queue, nearest deadline first, inside the caps, the 7-day window, and the time budget.
  // One lead's server error never blocks the rest: it waits (at most MAX_SEND_ATTEMPTS tries) and the run goes on.
  let transientInARow = 0;
  for (const l of await c.db.leadsInStage(["queued"], CRON_BATCH)) {
    const camp = c.campaign(l.campaign_id);
    if (!camp || !camp.active || !l.comment_id) {
      await c.patch(l, { stage: "cancelled" });
      out.cancelled++;
      continue;
    }
    if (now - Date.parse(l.comment_at ?? l.created_at) > PRIVATE_REPLY_DAYS * DAY - HOUR) {
      await c.patch(l, { stage: "expired" });
      await c.event(l, "expired");
      out.expired++;
      continue;
    }
    if (overBudget()) {
      out.outOfTime = true;
      break;
    }
    if (!(await c.capacityLeft())) break;
    // The claim carries the time it is made (not the run's start). A slow run never looks stale to the next one.
    if (!(await c.db.claimLead(l.id, { stage: "queued" }, { stage: "pending", updated_at: c.iso() }))) continue;
    l.stage = "pending";
    const s = await sendPrivate(c, l, camp);
    if (s.status === "sent") {
      out.sent++;
      transientInARow = 0;
    } else if (s.status === "queued" || s.status === "paused") {
      out.queued++;
      if (s.stop || ++transientInARow >= MAX_TRANSIENT_IN_A_ROW) break; // a rate limit, an outage, or a token fault: stop this call
    } else if (s.status === "suppressed") out.suppressed++;
    else out.failed++;
  }

  // 3. Follow-ups: one each, inside the window, and only if they have not clicked when the campaign says so.
  for (const l of mode === "on" ? await c.db.dueFollowups(c.iso(now), CRON_BATCH) : []) {
    if (l.stage !== "link_sent" || l.followup_sent_at || !l.followup_due_at || Date.parse(l.followup_due_at) > now) continue;
    const camp = c.campaign(l.campaign_id);
    const text = camp?.followup.text.trim() ?? "";
    if (!camp || !text || !l.igsid || (await c.blocked(l))) {
      await c.patch(l, { followup_due_at: null }); // no IGSID (Meta gave no recipient_id) can never be reached: clear it
      continue;
    }
    if (camp.followup.only_if_not_clicked && l.link_clicked_at) {
      await c.patch(l, { followup_due_at: null });
      out.skippedClicked++;
      continue;
    }
    if (!c.inWindow(l)) {
      await c.patch(l, { followup_due_at: null });
      await c.event(l, "followup_skipped_window");
      out.skippedWindow++;
      continue;
    }
    if (overBudget()) {
      out.outOfTime = true;
      break;
    }
    const claimedAt = c.iso();
    if (!(await c.db.claimLead(l.id, { stage: "link_sent", followup_sent_at: null }, { followup_sent_at: claimedAt, updated_at: claimedAt }))) continue;
    const r = await c.send(l.igsid, { text });
    if (r.ok) {
      await c.event(l, "followup_sent");
      out.followups++;
      continue;
    }
    out.failed++;
    c.log(`! cron: follow-up to lead ${short(l.id)} failed: ${r.why}`);
    if (r.retry) {
      await c.patch(l, { followup_sent_at: null }); // tried again next run while the window lasts
      if (r.stop) break;
      continue;
    }
    await c.patch(l, { followup_sent_at: null, followup_due_at: null });
    await c.event(l, "followup_failed");
  }

  // 4. Keep 90 days from the last activity. Opt-outs (dm_suppress) are kept for good.
  const purged = await c.db.purge(c.iso(now - RETENTION_DAYS * DAY));
  out.purgedLeads = purged.leads;
  out.purgedEvents = purged.events;
  c.log(`cron: ${JSON.stringify(out)}`);
  return jsonResponse(200, out);
}

// ---------------------------------------------------------------- GET /report

export const FUNNEL_STEPS: Array<[string, string]> = [
  ["triggered", "Triggered"],
  ["private_reply_sent", "DM sent"],
  ["private_reply_failed", "DM failed"],
  ["private_reply_unclear", "DM unclear"],
  ["replied", "Replied"],
  ["follow_pass", "Follow pass"],
  ["link_sent", "Link sent"],
  ["link_clicked", "Clicked"],
  ["followup_sent", "Follow-up sent"],
  ["opted_out", "Opted out"],
];

/** Cairo midnight today, as a UTC instant. */
export function cairoMidnight(now: number): number {
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const p = Object.fromEntries(fmt.formatToParts(new Date(now)).map((x) => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  const offset = Math.round((wall - Math.floor(now / 60_000) * 60_000) / 60_000) * 60_000;
  return Date.UTC(+p.year, +p.month - 1, +p.day) - offset;
}
const cairoTime = (iso: string | null) =>
  iso ? new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)) : "";
const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const PAGE_STYLE = `body{font:14px/1.4 system-ui,sans-serif;background:#0b1220;color:#e6edf6;margin:16px}h1{font-size:18px}h2{font-size:15px;margin-top:24px;color:#67e8f9}table{border-collapse:collapse;width:100%;margin-top:6px}th,td{border-bottom:1px solid #1f2a3d;padding:6px 8px;text-align:left;white-space:nowrap}th{color:#94a3b8;font-weight:600}.wrap{overflow-x:auto}.muted{color:#94a3b8}input,select,button{font:inherit;padding:8px;margin:4px 0;border-radius:8px;border:1px solid #1f2a3d;background:#111a2e;color:#e6edf6}button{background:#0e7490;border:0}`;

/** The key form. The key travels in a POST body, never in the URL. It stays out of browser history and request logs. */
function reportForm(): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>DM engine report</title><style>${PAGE_STYLE}</style></head><body>
<h1>Recall DM engine</h1><form method="post"><p><label>Report key<br><input type="password" name="key" autocomplete="current-password" required></label></p><p><label>Format<br><select name="format"><option value="html">Page</option><option value="text">Text</option><option value="json">JSON</option></select></label></p><button type="submit">Open the report</button></form>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'", ...SECURITY_HEADERS },
  });
}

async function reportRoute(url: URL, req: Request, c: Ctx): Promise<Response> {
  const want = c.env("REPORT_KEY");
  const header = req.headers.get("x-report-key");
  // GET with no header: the key form. A key in the query string is ignored on purpose.
  if (req.method === "GET" && header === null) return reportForm();
  let form = new URLSearchParams();
  if (req.method === "POST") {
    const raw = await readRaw(req, MAX_TRIGGER_BYTES);
    if (!raw) return textResponse(413, "too large");
    form = new URLSearchParams(new TextDecoder().decode(raw));
  }
  const got = header ?? form.get("key") ?? "";
  if (!want || !safeEqual(got, want)) {
    c.log("! report: refused a call with a bad key");
    return textResponse(401, "unauthorized");
  }
  const now = c.now();
  const windows: Array<[string, string | null]> = [
    ["Today (Cairo)", c.iso(cairoMidnight(now))],
    ["Last 7 days", c.iso(now - 7 * DAY)],
    [`All (${RETENTION_DAYS}-day retention)`, null],
  ];
  const funnels = await Promise.all(windows.map(([, since]) => c.db.funnel(since)));
  const warm = await c.db.warmLeads(100);
  const waiting = await c.db.countStages(["queued", "pending", "checking"]);
  const waitLine = `Waiting: ${waiting.queued ?? 0} queued, ${waiting.pending ?? 0} pending, ${waiting.checking ?? 0} checking.`;
  const keys = new Set<string>();
  for (const rows of funnels) for (const r of rows) keys.add(`${r.campaign_id}\u0000${r.variant ?? ""}`);
  const groups = [...keys].sort().map((k) => k.split("\u0000") as [string, string]);
  const count = (rows: FunnelRow[], camp: string, variant: string, type: string) => rows.find((r) => r.campaign_id === camp && (r.variant ?? "") === variant && r.type === type)?.leads ?? 0;
  const tables = windows.map(([label], i) => ({
    label,
    rows: groups.map(([camp, variant]) => ({ campaign: camp, variant: variant || "all", counts: FUNNEL_STEPS.map(([t]) => count(funnels[i], camp, variant, t)) })),
  }));
  const warmRows = warm.map((l) => ({ username: l.username ? `@${l.username}` : "", igsid: tail(l.igsid), year: l.year === null ? "" : l.year === 0 ? "not med" : String(l.year), time: cairoTime(l.last_user_message_at ?? l.updated_at), campaign: l.campaign_id, needs_reply: l.needs_human }));
  const engine = c.mode();
  const format = form.get("format") ?? url.searchParams.get("format");
  if (format === "json") return jsonResponse(200, { engine, generated: c.iso(now), waiting, steps: FUNNEL_STEPS.map(([, l]) => l), funnel: tables, warm: warmRows });

  const head = ["Campaign", "Variant", ...FUNNEL_STEPS.map(([, l]) => l)];
  if (format === "text") {
    const lines = [`Recall DM engine report (${cairoTime(c.iso(now))} Cairo). Engine ${engine}. ${waitLine}`];
    for (const t of tables) {
      lines.push("", t.label, head.join(" | "));
      for (const r of t.rows) lines.push([r.campaign, r.variant, ...r.counts].join(" | "));
    }
    lines.push("", "Warm leads (username | IGSID tail | year | time | campaign | needs reply)");
    for (const w of warmRows) lines.push([w.username, w.igsid, w.year, w.time, w.campaign, w.needs_reply ? "yes" : ""].join(" | "));
    return textResponse(200, lines.join("\n"));
  }
  const th = (cells: string[]) => `<tr>${cells.map((x) => `<th>${esc(x)}</th>`).join("")}</tr>`;
  const td = (cells: Array<string | number>) => `<tr>${cells.map((x) => `<td>${esc(String(x))}</td>`).join("")}</tr>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>DM engine report</title>
<style>${PAGE_STYLE}</style></head><body>
<h1>Recall DM engine</h1><p class="muted">${esc(cairoTime(c.iso(now)))} Cairo. Engine ${engine}. ${esc(waitLine)} Counts are people (leads), not messages.</p>
${tables.map((t) => `<h2>${esc(t.label)}</h2><div class="wrap"><table>${th(head)}${t.rows.map((r) => td([r.campaign, r.variant, ...r.counts])).join("") || td(["No activity yet"])}</table></div>`).join("\n")}
<h2>Warm leads</h2><p class="muted">People who asked something or gave their year. Answer them in the Instagram inbox.</p><div class="wrap"><table>${th(["Username", "IGSID tail", "Year", "Time", "Campaign", "Needs reply"])}${warmRows.map((w) => td([w.username, w.igsid, w.year, w.time, w.campaign, w.needs_reply ? "yes" : ""])).join("") || td(["None yet"])}</table></div>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'", ...SECURITY_HEADERS },
  });
}
