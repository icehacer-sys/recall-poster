// In-memory stand-ins for the engine's database and Meta's Graph API. They follow the same rules as the
// migration (unique comment_id, one comment lead per campaign, post, and commenter_key, one DM-started lead per
// campaign and person, unique event ref, unique opt-out) and as index.ts (claims are one conditional UPDATE,
// the queue is read nearest deadline first, and the purge goes by last activity).
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadCampaigns, type Campaign } from "../supabase/functions/ig-dm-webhook/campaigns.ts";
import type { Db, Deps, Expect, FunnelRow, Lead, LeadPatch, NewEvent, NewLead } from "../supabase/functions/ig-dm-webhook/handler.ts";

const tick = () => new Promise((r) => setTimeout(r, 1));

/** The repo seed as a LINK-mode fixture: the default world tests link mode. The live seed may be gate mode (17 Dec 2026). */
export function seedCampaigns(): unknown {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../campaigns.json", import.meta.url)), "utf8")) as { campaigns: Record<string, any>[] };
  for (const c of raw.campaigns) c.mode = "link";
  return raw;
}

/** The repo file exactly as shipped (clinical gate and active, 30k gate and inactive). patch may switch 30k on. */
export function realCampaigns(patch: (list: Record<string, any>[]) => void = () => {}): unknown {
  const raw = JSON.parse(readFileSync(fileURLToPath(new URL("../campaigns.json", import.meta.url)), "utf8")) as { campaigns: Record<string, any>[] };
  patch(raw.campaigns);
  return raw;
}

export class FakeDb implements Db {
  leads = new Map<string, Lead>();
  events: Array<NewEvent & { id: number; at: string }> = [];
  suppressed = new Set<string>();
  suppressHashes = new Map<string, string>(); // igsid -> username HMAC
  /** Set to make the next N updateLead calls throw (a PostgREST failure). */
  failUpdates = 0;
  writes = 0;
  private seq = 0;
  constructor(private clock: () => number) {}
  private iso = () => new Date(this.clock()).toISOString();

  async insertLead(l: NewLead): Promise<Lead | null> {
    await tick();
    const all = [...this.leads.values()];
    if (l.comment_id && all.some((x) => x.comment_id === l.comment_id)) return null;
    if (!l.comment_id && l.igsid && all.some((x) => !x.comment_id && x.campaign_id === l.campaign_id && x.igsid === l.igsid)) return null;
    if (l.commenter_key && all.some((x) => x.commenter_key === l.commenter_key && x.campaign_id === l.campaign_id && x.media_id === l.media_id)) return null;
    const row: Lead = {
      id: crypto.randomUUID(),
      igsid: null,
      comment_id: null,
      media_id: null,
      comment_at: null,
      commenter_key: null,
      username: null,
      attempts: 0,
      variant: null,
      follow_retries: 0,
      is_following: null,
      follow_error: null,
      year: null,
      needs_human: false,
      opted_out: false,
      link_sent_at: null,
      link_clicked_at: null,
      voice_sent_at: null,
      followup_due_at: null,
      followup_sent_at: null,
      last_user_message_at: null,
      created_at: this.iso(),
      updated_at: this.iso(),
      ...l,
    };
    this.leads.set(row.id, row);
    this.writes++;
    return { ...row };
  }
  async getLead(id: string) {
    await tick();
    const r = this.leads.get(id);
    return r ? { ...r } : null;
  }
  async findLead(campaignId: string, igsid: string, mediaId: string | null) {
    await tick();
    const r = [...this.leads.values()].reverse().find((x) => x.campaign_id === campaignId && x.igsid === igsid && (mediaId ? x.media_id === mediaId : !x.comment_id));
    return r ? { ...r } : null;
  }
  async latestLeadByIgsid(igsid: string) {
    await tick();
    const r = [...this.leads.values()].reverse().find((x) => x.igsid === igsid);
    return r ? { ...r } : null;
  }
  async claimLead(id: string, expect: Expect, patch: LeadPatch, staleBefore?: string) {
    await tick();
    const r = this.leads.get(id); // check and set with no await between them, like one SQL UPDATE
    if (!r) return false;
    for (const [k, v] of Object.entries(expect)) if ((r as unknown as Record<string, unknown>)[k] !== v) return false;
    if (staleBefore && !(Date.parse(r.updated_at) < Date.parse(staleBefore))) return false;
    Object.assign(r, patch);
    this.writes++;
    return true;
  }
  async updateLead(id: string, patch: LeadPatch) {
    await tick();
    if (this.failUpdates > 0) {
      this.failUpdates--;
      throw new Error("db update lead: 57014 canceling statement due to statement timeout");
    }
    const r = this.leads.get(id);
    if (r) Object.assign(r, patch);
    this.writes++;
  }
  async leadsInStage(stages: string[], limit: number, updatedBefore?: string) {
    await tick();
    return [...this.leads.values()]
      .filter((r) => stages.includes(r.stage) && (!updatedBefore || Date.parse(r.updated_at) < Date.parse(updatedBefore)))
      .sort((a, b) => (a.comment_at ?? "~").localeCompare(b.comment_at ?? "~") || a.created_at.localeCompare(b.created_at))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async dueFollowups(nowIso: string, limit: number) {
    await tick();
    return [...this.leads.values()]
      .filter((r) => r.stage === "link_sent" && r.followup_due_at && r.followup_due_at <= nowIso && !r.followup_sent_at)
      .sort((a, b) => (a.followup_due_at ?? "").localeCompare(b.followup_due_at ?? ""))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async warmLeads(limit: number) {
    await tick();
    return [...this.leads.values()]
      .filter((r) => r.needs_human || r.year !== null)
      .sort((a, b) => (b.last_user_message_at ?? "").localeCompare(a.last_user_message_at ?? ""))
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }
  async addEvent(e: NewEvent) {
    await tick();
    if (e.ref && this.events.some((x) => x.ref === e.ref)) return false;
    this.events.push({ ...e, id: ++this.seq, at: this.iso() });
    this.writes++;
    return true;
  }
  async countEvents(type: string, sinceIso: string) {
    await tick();
    return this.events.filter((e) => e.type === type && e.at >= sinceIso).length;
  }
  /** The key the fake database holds (null: none). cronKeyError makes the check throw. */
  dbCronKey: string | null = null;
  cronKeyError = false;
  async cronKeyOk(key: string): Promise<boolean> {
    await tick();
    if (this.cronKeyError) throw new Error("rpc failed");
    return this.dbCronKey !== null && key === this.dbCronKey;
  }
  async funnel(sinceIso: string | null): Promise<FunnelRow[]> {
    await tick();
    const m = new Map<string, Set<string>>();
    for (const e of this.events) {
      if (sinceIso && e.at < sinceIso) continue;
      const k = `${e.campaign_id}|${e.variant ?? ""}|${e.type}`;
      if (!m.has(k)) m.set(k, new Set());
      m.get(k)!.add(e.lead_id ?? `e${e.id}`);
    }
    return [...m].map(([k, s]) => {
      const [campaign_id, variant, type] = k.split("|");
      return { campaign_id, variant, type, leads: s.size };
    });
  }
  async isSuppressed(igsid: string) {
    await tick();
    return this.suppressed.has(igsid);
  }
  async isSuppressedHash(userHash: string) {
    await tick();
    return [...this.suppressHashes.values()].includes(userHash);
  }
  async setSuppressHash(igsid: string, userHash: string) {
    await tick();
    if (this.suppressed.has(igsid)) this.suppressHashes.set(igsid, userHash);
    this.writes++;
  }
  async countStages(stages: string[]) {
    await tick();
    const out: Record<string, number> = {};
    for (const r of this.leads.values()) if (stages.includes(r.stage)) out[r.stage] = (out[r.stage] ?? 0) + 1;
    return out;
  }
  async suppress(igsid: string) {
    await tick();
    if (this.suppressed.has(igsid)) return false;
    this.suppressed.add(igsid);
    this.writes++;
    return true;
  }
  async purge(beforeIso: string) {
    await tick();
    let leads = 0;
    for (const [id, r] of this.leads)
      if (r.updated_at < beforeIso) {
        this.leads.delete(id);
        leads++;
      }
    const before = this.events.length;
    this.events = this.events.filter((e) => e.at >= beforeIso && (!e.lead_id || this.leads.has(e.lead_id)));
    return { leads, events: before - this.events.length };
  }
  types(leadId?: string): string[] {
    return this.events.filter((e) => !leadId || e.lead_id === leadId).map((e) => e.type);
  }
}

export interface Call {
  url: string;
  method: string;
  auth: string;
  body: Record<string, any> | null;
  kind: "private" | "send" | "public" | "follow" | "profile" | "other";
}
/** status -1 makes the fake fetch throw a TimeoutError (the call left but no answer came). */
export type Reply = { status: number; json: unknown };

export interface WorldOpts {
  env?: Record<string, string | undefined>;
  campaigns?: unknown;
  /** Answer for each Graph call kind. n counts calls of that kind. */
  follow?: (n: number, igsid: string) => Reply;
  /** The user profile API (username). Default: user_<last 4 digits>. */
  profile?: (igsid: string) => Reply;
  send?: (body: Record<string, any>, n: number) => Reply;
  privateReply?: (body: Record<string, any>, n: number) => Reply;
  publicReply?: (body: Record<string, any>, n: number) => Reply;
  background?: boolean;
  delayMs?: number;
  /** comment id -> IGSID that Meta returns as recipient_id */
  recipients?: Record<string, string>;
}

export const SECRET = "test-app-secret";
export const TOKEN = "test-page-token-not-real";
export const KEYS = { verify: "verify-me", trigger: "trigger-key-123", cron: "cron-key-123", report: "report-key-123" };
export const BASE = "https://example-ref.supabase.co/functions/v1/ig-dm-webhook";
export const OURS = "17841433632292886";

export function world(o: WorldOpts = {}) {
  let now = Date.parse("2026-12-16T12:00:00.000Z");
  const clock = () => now;
  const db = new FakeDb(clock);
  const calls: Call[] = [];
  const logs: string[] = [];
  const sleeps: number[] = [];
  const pending: Promise<unknown>[] = [];
  const counts = { follow: 0, send: 0, private: 0, public: 0 };
  const hooks: { onPrivate?: (body: Record<string, any>) => void } = {};
  const env: Record<string, string | undefined> = {
    META_APP_SECRET: SECRET,
    META_VERIFY_TOKEN: KEYS.verify,
    IG_PAGE_TOKEN: TOKEN,
    DM_ENGINE: "on",
    ENGINE_TRIGGER_KEY: KEYS.trigger,
    CRON_KEY: KEYS.cron,
    REPORT_KEY: KEYS.report,
    SUPABASE_URL: "https://example-ref.supabase.co",
    ...o.env,
  };
  const campaigns = loadCampaigns(o.campaigns ?? seedCampaigns());
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    const kind: Call["kind"] = url.includes("fields=is_user_follow_business") ? "follow" : url.includes("fields=username") ? "profile" : url.endsWith("/replies") ? "public" : url.endsWith("/messages") ? (body?.recipient?.comment_id ? "private" : "send") : "other";
    calls.push({ url, method: init?.method ?? "GET", auth: headers.get("authorization") ?? "", body, kind });
    if (kind === "private" && hooks.onPrivate) hooks.onPrivate(body!); // before the delay: the hook runs while the call is in flight
    if (o.delayMs) await new Promise((r) => setTimeout(r, o.delayMs));
    let reply: Reply;
    const who = url.split("/").pop()!.split("?")[0];
    if (kind === "profile") reply = o.profile ? o.profile(who) : { status: 200, json: { username: `user_${who.slice(-4)}`, id: who } };
    else if (kind === "follow") reply = o.follow ? o.follow(counts.follow++, url.split("/").pop()!.split("?")[0]) : { status: 200, json: { is_user_follow_business: true } };
    else if (kind === "private") {
      const rid = o.recipients?.[body!.recipient.comment_id] ?? `55500${body!.recipient.comment_id}`.slice(0, 17);
      reply = o.privateReply ? o.privateReply(body!, counts.private++) : { status: 200, json: { recipient_id: rid, message_id: "m.p" } };
    } else if (kind === "send") reply = o.send ? o.send(body!, counts.send++) : { status: 200, json: { recipient_id: body?.recipient?.id, message_id: "m.s" } };
    else if (kind === "public") reply = o.publicReply ? o.publicReply(body!, counts.public++) : { status: 200, json: { id: "r1" } };
    else reply = { status: 404, json: { error: { code: 803, message: "unknown path" } } };
    if (reply.status === -1) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    return new Response(JSON.stringify(reply.json), { status: reply.status, headers: { "Content-Type": "application/json" } });
  };
  const deps: Deps = {
    env: (n) => env[n],
    fetch,
    db,
    campaigns,
    now: clock,
    log: (l) => void logs.push(l),
    sleep: async (ms) => void sleeps.push(ms),
    waitUntil: o.background ? (p) => void pending.push(p) : undefined,
  };
  return {
    db,
    calls,
    logs,
    sleeps,
    pending,
    env,
    deps,
    campaigns,
    hooks,
    advance: (ms: number) => void (now += ms),
    now: () => now,
    of: (kind: Call["kind"]) => calls.filter((c) => c.kind === kind),
  };
}

export const sign = (raw: string, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(Buffer.from(raw, "utf8")).digest("hex");

export function metaPost(payload: unknown, opts: { sig?: string | null; secret?: string } = {}): Request {
  const raw = typeof payload === "string" ? payload : JSON.stringify(payload);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const sig = opts.sig === undefined ? sign(raw, opts.secret) : opts.sig;
  if (sig !== null) headers["X-Hub-Signature-256"] = sig;
  return new Request(BASE, { method: "POST", headers, body: raw });
}

export const messaging = (...events: Record<string, unknown>[]) => ({ object: "instagram", entry: [{ id: OURS, time: 1, messaging: events }] });
export const commentChange = (v: Record<string, unknown>) => ({ object: "instagram", entry: [{ id: OURS, time: 1, changes: [{ field: "comments", value: v }] }] });

let midSeq = 0;
export function msg(sender: string, message: Record<string, unknown>, ts = Date.parse("2026-12-16T11:59:59.000Z")) {
  return { sender: { id: sender }, recipient: { id: OURS }, timestamp: ts, message: { mid: `mid.${++midSeq}`, ...message } };
}

export function trigger(body: Record<string, unknown>, key: string | null = KEYS.trigger): Request {
  return new Request(`${BASE}/trigger`, { method: "POST", headers: { "Content-Type": "application/json", ...(key === null ? {} : { "x-engine-key": key }) }, body: JSON.stringify(body) });
}
export const cron = (key: string | null = KEYS.cron) => new Request(`${BASE}/cron`, { method: "POST", headers: key === null ? {} : { "x-cron-key": key }, body: "{}" });

export function campaignWith(patch: (c: Record<string, any>) => void): unknown {
  const raw = seedCampaigns() as { campaigns: Record<string, any>[] };
  patch(raw.campaigns[0]);
  return raw;
}

export type { Campaign };
