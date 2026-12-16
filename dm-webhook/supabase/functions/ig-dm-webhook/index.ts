// Supabase Edge Function entry (Deno) for the Recall DM engine. All logic is in handler.ts and campaigns.ts
// so it can be tested offline in Node. Deploy with --no-verify-jwt: Meta cannot send a Supabase JWT. The
// signature check, ENGINE_TRIGGER_KEY, CRON_KEY, and REPORT_KEY are the auth. See ../../../README.md.
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by the Edge runtime. The tables have RLS on and no
// policies. Only this service-role client can read or write them.

import { createClient } from "jsr:@supabase/supabase-js@2";
import campaignsJson from "../../../campaigns.json" with { type: "json" };
import { loadCampaigns } from "./campaigns.ts";
import { handle, type Db, type FunnelRow, type Lead } from "./handler.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const campaigns = loadCampaigns(campaignsJson);
for (const e of campaigns.errors) console.log(`! campaigns.json: ${e}`);

const supabase = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
});
const LEADS = "dm_leads";
const EVENTS = "dm_events";
const SUPPRESS = "dm_suppress";
const UNIQUE = "23505";

const fail = (what: string, e: { code?: string; message?: string }) => new Error(`db ${what}: ${e.code ?? ""} ${e.message ?? ""}`.trim());

/** A positive dm_cron_key_ok answer, kept 60 s per isolate so a tick does not cost a database call. */
let cronKeyCache: { key: string; until: number } | null = null;

const db: Db = {
  async insertLead(l) {
    const { data, error } = await supabase.from(LEADS).insert(l).select("*").single();
    if (error?.code === UNIQUE) return null;
    if (error) throw fail("insert lead", error);
    return data as Lead;
  },
  async getLead(id) {
    const { data, error } = await supabase.from(LEADS).select("*").eq("id", id).maybeSingle();
    if (error) throw fail("read lead", error);
    return (data as Lead | null) ?? null;
  },
  async findLead(campaignId, igsid, mediaId) {
    let q = supabase.from(LEADS).select("*").eq("campaign_id", campaignId).eq("igsid", igsid);
    q = mediaId ? q.eq("media_id", mediaId) : q.is("comment_id", null);
    const { data, error } = await q.order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw fail("find lead", error);
    return (data as Lead | null) ?? null;
  },
  async latestLeadByIgsid(igsid) {
    const { data, error } = await supabase.from(LEADS).select("*").eq("igsid", igsid).order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (error) throw fail("lead by igsid", error);
    return (data as Lead | null) ?? null;
  },
  async claimLead(id, expect, patch, staleBefore) {
    let q = supabase.from(LEADS).update(patch).eq("id", id);
    for (const [k, v] of Object.entries(expect)) q = v === null ? q.is(k, null) : q.eq(k, v as string | number | boolean);
    if (staleBefore) q = q.lt("updated_at", staleBefore);
    const { data, error } = await q.select("id");
    if (error) throw fail("claim", error);
    return (data?.length ?? 0) > 0;
  },
  async updateLead(id, patch) {
    const { error } = await supabase.from(LEADS).update(patch).eq("id", id);
    if (error) throw fail("update lead", error);
  },
  async leadsInStage(stages, limit, updatedBefore) {
    let q = supabase.from(LEADS).select("*").in("stage", stages);
    if (updatedBefore) q = q.lt("updated_at", updatedBefore);
    // Nearest private-reply deadline first: a comment forwarded late must not expire behind newer ones.
    const { data, error } = await q.order("comment_at", { ascending: true, nullsFirst: false }).order("created_at", { ascending: true }).limit(limit);
    if (error) throw fail("leads in stage", error);
    return (data as Lead[] | null) ?? [];
  },
  async dueFollowups(nowIso, limit) {
    const { data, error } = await supabase
      .from(LEADS)
      .select("*")
      .eq("stage", "link_sent")
      .lte("followup_due_at", nowIso)
      .is("followup_sent_at", null)
      .order("followup_due_at", { ascending: true })
      .limit(limit);
    if (error) throw fail("due follow-ups", error);
    return (data as Lead[] | null) ?? [];
  },
  async warmLeads(limit) {
    const { data, error } = await supabase
      .from(LEADS)
      .select("*")
      .or("needs_human.is.true,year.not.is.null")
      .order("last_user_message_at", { ascending: false, nullsFirst: false })
      .limit(limit);
    if (error) throw fail("warm leads", error);
    return (data as Lead[] | null) ?? [];
  },
  async addEvent(e) {
    const { error } = await supabase.from(EVENTS).insert(e);
    if (error?.code === UNIQUE) return false;
    if (error) throw fail("add event", error);
    return true;
  },
  async countEvents(type, sinceIso) {
    const { count, error } = await supabase.from(EVENTS).select("id", { count: "exact", head: true }).eq("type", type).gte("at", sinceIso);
    if (error) throw fail("count events", error);
    return count ?? 0;
  },
  async funnel(sinceIso) {
    const { data, error } = await supabase.rpc("dm_funnel", { since: sinceIso });
    if (error) throw fail("funnel", error);
    return ((data as FunnelRow[] | null) ?? []).map((r) => ({ ...r, leads: Number(r.leads) }));
  },
  async cronKeyOk(key) {
    if (cronKeyCache && cronKeyCache.key === key && cronKeyCache.until > Date.now()) return true;
    const { data, error } = await supabase.rpc("dm_cron_key_ok", { k: key });
    if (error) throw fail("cron key check", error);
    if (data === true) cronKeyCache = { key, until: Date.now() + 60_000 }; // only a positive answer is kept, for 60 s
    return data === true;
  },
  async isSuppressed(igsid) {
    const { data, error } = await supabase.from(SUPPRESS).select("igsid").eq("igsid", igsid).maybeSingle();
    if (error) throw fail("suppress read", error);
    return !!data;
  },
  async isSuppressedHash(userHash) {
    const { data, error } = await supabase.from(SUPPRESS).select("igsid").eq("user_hash", userHash).limit(1).maybeSingle();
    if (error) throw fail("suppress hash read", error);
    return !!data;
  },
  async suppress(igsid) {
    const { error } = await supabase.from(SUPPRESS).insert({ igsid });
    if (error?.code === UNIQUE) return false;
    if (error) throw fail("suppress", error);
    return true;
  },
  async setSuppressHash(igsid, userHash) {
    const { error } = await supabase.from(SUPPRESS).update({ user_hash: userHash }).eq("igsid", igsid);
    if (error) throw fail("suppress hash", error);
  },
  async countStages(stages) {
    const out: Record<string, number> = {};
    for (const stage of stages) {
      const { count, error } = await supabase.from(LEADS).select("id", { count: "exact", head: true }).eq("stage", stage);
      if (error) throw fail("count stage", error);
      out[stage] = count ?? 0;
    }
    return out;
  },
  async purge(beforeIso) {
    // Last activity, not creation: a DM-started lead is reused for good and must not vanish the day it is used again.
    const leads = await supabase.from(LEADS).delete({ count: "exact" }).lt("updated_at", beforeIso);
    if (leads.error) throw fail("purge leads", leads.error);
    const events = await supabase.from(EVENTS).delete({ count: "exact" }).lt("at", beforeIso);
    if (events.error) throw fail("purge events", events.error);
    return { leads: leads.count ?? 0, events: events.count ?? 0 };
  },
};

Deno.serve((req: Request) =>
  handle(req, {
    env: (name) => Deno.env.get(name),
    fetch: (url, init) => fetch(url, init),
    db,
    campaigns,
    waitUntil: typeof EdgeRuntime !== "undefined" && EdgeRuntime ? (p) => EdgeRuntime!.waitUntil(p) : undefined,
  }),
);
