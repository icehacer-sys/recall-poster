// File-backed state: which comments were handled, per-reel and per-day reply counts (Cairo day),
// and the owner review queue. Only live mode writes either file. Dry runs read them.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { config } from "./config";
import { loadReels } from "./reels";

interface StateShape {
  handledCommentIds: string[];
  /** "<cairoDate>|<reelSlug>" -> replies posted that day under that reel. */
  reelDayCounts: Record<string, number>;
  /** "<cairoDate>" -> replies posted that day in total. */
  dayCounts: Record<string, number>;
  /** "<reel>|<username>|<kind>" boundary lines already given (threads-bot: once per commenter and post). */
  boundaries?: string[];
  /** YouTube draft mode: comments already drafted for the owner (not handled, so a live run still answers them). */
  draftedCommentIds?: string[];
  /** Only with BOT_RETENTION_DAYS: when each id or boundary key was stored ("h:", "d:", "b:", "m:", or "u:" + key). */
  storedAt?: Record<string, string>;
  /** DM flow (dmflow.ts): comments that got the clinical DM, or whose DM Meta refused for good. */
  dmCommentIds?: string[];
  /** DM flow: "<mediaId>|<username>", one DM per person per post. */
  dmUserKeys?: string[];
  /** DM flow: "<cairoDate>" -> DMs sent that day. */
  dmDayCounts?: Record<string, number>;
  /** Vote mode (vote.ts): "<reelSlug>|<platform>" -> every stored vote. Encrypted with the rest of this file, never in a log. */
  votes?: Record<string, VoteEntry[]>;
}

/** One comment in the vote tally. Which one counts per person is worked out when it is read (vote.ts countedVotes). */
export interface VoteEntry {
  commentId: string;
  /** Username on Instagram, channel id on YouTube. */
  user: string;
  name?: string;
  /** When the comment was written, not when the bot read it. */
  at: string;
  /** Null for a reason sent after the vote. */
  choice: string | null;
  reason: boolean;
  /** The comment text, kept only when it says more than the choice. */
  text?: string;
}

/** Days stored comment data may be kept (0 = no limit). The YouTube bot keeps 30 (API Developer Policies III.E.4). */
export function retentionDays(): number {
  return Math.max(0, Number(process.env.BOT_RETENTION_DAYS) || 0);
}

export interface ReviewItem {
  at: string;
  reel: string;
  mediaId: string;
  commentId: string;
  username: string;
  text: string;
  category: string;
  reason: string;
  resolved?: boolean;
  /** "self_harm" for a self-harm comment (round 7). Other items have none. */
  kind?: string;
  /** "urgent" for a self-harm comment. The owner reads these first. */
  priority?: string;
}

function voteMayBeOpen(slug: string): boolean {
  try {
    return loadReels().reels.some((r) => r.slug === slug && r.vote?.open === true);
  } catch {
    return true;
  }
}

export function cairoDate(ms = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: config.activeTz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}

export class State {
  private s: StateShape;
  private review: ReviewItem[];

  constructor(private readonly persist: boolean) {
    this.s = { handledCommentIds: [], reelDayCounts: {}, dayCounts: {} };
    if (existsSync(config.stateFile)) {
      try {
        this.s = { ...this.s, ...(JSON.parse(readFileSync(config.stateFile, "utf8")) as StateShape) };
      } catch {
        throw new Error(`state file ${config.stateFile} is unreadable. Restore it; never reset it to empty (it prevents double replies).`);
      }
    }
    this.review = existsSync(config.reviewFile) ? (JSON.parse(readFileSync(config.reviewFile, "utf8")) as ReviewItem[]) : [];
  }

  handled(commentId: string): boolean {
    return this.s.handledCommentIds.includes(commentId);
  }

  /** Mark a comment as done (replied, or listed for the owner) so it is never processed twice. */
  markHandled(commentId: string): void {
    if (!this.handled(commentId)) this.s.handledCommentIds.push(commentId);
    this.stamp(`h:${commentId}`);
    this.save();
  }

  dmDone(commentId: string): boolean {
    return (this.s.dmCommentIds ?? []).includes(commentId);
  }

  dmUserDone(key: string): boolean {
    return (this.s.dmUserKeys ?? []).includes(key);
  }

  /** Record a DM attempt that must not repeat: sent (counts toward the day) or refused for good. */
  markDm(commentId: string, userKey: string, sent: boolean): void {
    (this.s.dmCommentIds ??= []).includes(commentId) || this.s.dmCommentIds.push(commentId);
    (this.s.dmUserKeys ??= []).includes(userKey) || this.s.dmUserKeys.push(userKey);
    this.stamp(`m:${commentId}`);
    this.stamp(`u:${userKey}`);
    if (sent) {
      const day = cairoDate();
      (this.s.dmDayCounts ??= {})[day] = (this.s.dmDayCounts[day] ?? 0) + 1;
    }
    this.save();
  }

  dmToday(): number {
    return this.s.dmDayCounts?.[cairoDate()] ?? 0;
  }

  private stamp(key: string): void {
    if (!retentionDays()) return;
    this.s.storedAt ??= {};
    this.s.storedAt[key] ??= new Date().toISOString();
  }

  /**
   * BOT_RETENTION_DAYS: delete comment data older than the limit (review items by "at", handled and
   * drafted ids, boundary keys, and day counts). Entries stored before stamping existed get stamped now.
   * Safe: before every reply the bot re-checks the thread on YouTube and only reads the last few days.
   */
  prune(now = Date.now()): { removed: number } {
    const days = retentionDays();
    if (!days) return { removed: 0 };
    const cutoff = now - days * 86_400_000;
    const stamps = (this.s.storedAt ??= {});
    const old = (key: string) => {
      stamps[key] ??= new Date(now).toISOString();
      return Date.parse(stamps[key]) < cutoff;
    };
    let removed = 0;
    const keep = <T>(list: T[], key: (x: T) => string) =>
      list.filter((x) => {
        if (!old(key(x))) return true;
        delete stamps[key(x)];
        removed++;
        return false;
      });
    this.s.handledCommentIds = keep(this.s.handledCommentIds, (id) => `h:${id}`);
    if (this.s.draftedCommentIds) this.s.draftedCommentIds = keep(this.s.draftedCommentIds, (id) => `d:${id}`);
    if (this.s.boundaries) this.s.boundaries = keep(this.s.boundaries, (k) => `b:${k}`);
    if (this.s.dmCommentIds) this.s.dmCommentIds = keep(this.s.dmCommentIds, (id) => `m:${id}`);
    if (this.s.dmUserKeys) this.s.dmUserKeys = keep(this.s.dmUserKeys, (k) => `u:${k}`);
    const day = (k: string) => Date.parse(`${k.slice(0, 10)}T23:59:59Z`);
    for (const counts of [this.s.dayCounts, this.s.reelDayCounts, this.s.dmDayCounts ?? {}]) for (const k of Object.keys(counts)) if (day(k) < cutoff) delete counts[k];
    // Vote mode: the tally is kept whole while the vote is open, because Part 2 needs the first right answer. After that the same limit applies.
    // An unreadable reels file keeps every vote: a lost tally cannot be rebuilt.
    for (const [k, list] of Object.entries(this.s.votes ?? {})) {
      if (voteMayBeOpen(k.split("|")[0])) continue;
      this.s.votes![k] = list.filter((v) => !(Date.parse(v.at) < cutoff));
      removed += list.length - this.s.votes![k].length;
    }
    const before = this.review.length;
    this.review = this.review.filter((r) => !(Date.parse(r.at) < cutoff));
    removed += before - this.review.length;
    this.save();
    if (this.persist) writeFileSync(config.reviewFile, JSON.stringify(this.review, null, 2) + "\n");
    return { removed };
  }

  drafted(commentId: string): boolean {
    return (this.s.draftedCommentIds ?? []).includes(commentId);
  }

  /** Draft mode: never draft (and pay for) the same comment twice. */
  markDrafted(commentId: string): void {
    if (!this.drafted(commentId)) this.s.draftedCommentIds = [...(this.s.draftedCommentIds ?? []), commentId].slice(-2000);
    this.stamp(`d:${commentId}`);
    this.save();
  }

  countReply(reelSlug: string): void {
    const day = cairoDate();
    this.s.reelDayCounts[`${day}|${reelSlug}`] = (this.s.reelDayCounts[`${day}|${reelSlug}`] ?? 0) + 1;
    this.s.dayCounts[day] = (this.s.dayCounts[day] ?? 0) + 1;
    this.save();
  }

  repliesToday(reelSlug?: string): number {
    const day = cairoDate();
    return reelSlug ? this.s.reelDayCounts[`${day}|${reelSlug}`] ?? 0 : this.s.dayCounts[day] ?? 0;
  }

  votes(key: string): VoteEntry[] {
    return this.s.votes?.[key] ?? [];
  }

  hasVote(key: string, commentId: string): boolean {
    return this.votes(key).some((v) => v.commentId === commentId);
  }

  /** One entry per comment, whatever the number of runs. A second look can only add a reason the first one missed. */
  addVote(key: string, entry: VoteEntry): void {
    const list = ((this.s.votes ??= {})[key] ??= []);
    const old = list.find((v) => v.commentId === entry.commentId);
    if (old && (old.reason || !entry.reason)) return;
    if (old) Object.assign(old, { reason: true, text: old.text ?? entry.text });
    else list.push(entry);
    this.save();
  }

  boundaryKeys(): string[] {
    return this.s.boundaries ?? [];
  }

  /** Persist boundary keys given in this run (only after the reply really posted). */
  saveBoundaries(keys: Iterable<string>): void {
    this.s.boundaries = [...new Set([...(this.s.boundaries ?? []), ...keys])];
    for (const k of this.s.boundaries) this.stamp(`b:${k}`);
    this.save();
  }

  /**
   * Add an owner-list item. Deduped by comment AND kind: a drafted reply ("proposed_reply") is kind "draft",
   * every other category is kind "review". So a draft never swallows the owner-list item for the same comment
   * (a boundary line is both a reply and an owner item), and the same kind is still added only once.
   */
  addReview(item: ReviewItem): boolean {
    const kind = (r: { category: string }) => (r.category === "proposed_reply" ? "draft" : "review");
    // Round 7: a self-harm comment is an owner item of kind "self_harm" and priority "urgent".
    if (item.category === "self_harm") item = { ...item, kind: "self_harm", priority: "urgent" };
    const existing = this.review.find((r) => r.commentId === item.commentId && kind(r) === kind(item));
    if (existing) {
      // Round 9 (round 8 review, finding 4): an item listed earlier as anything else (uncertain, a held comment, a boundary line) is
      // upgraded IN PLACE the moment a rule or the model sees self-harm. It becomes urgent, unresolved, and dated now (the owner's
      // 48 hour list reads the date), and any reply drafted for the same comment is marked superseded so it is never sent.
      if (item.category === "self_harm" && !(existing.kind === "self_harm" && existing.priority === "urgent")) {
        Object.assign(existing, { at: item.at, category: "self_harm", kind: "self_harm", priority: "urgent", reason: `${item.reason} | upgraded from ${existing.category}`, resolved: false });
        for (const r of this.review) {
          if (r.commentId === item.commentId && r.category === "proposed_reply" && !r.resolved) Object.assign(r, { resolved: true, reason: `SUPERSEDED by an urgent self_harm item: do NOT send this reply. ${r.reason}` });
        }
        if (this.persist) writeFileSync(config.reviewFile, JSON.stringify(this.review, null, 2) + "\n");
        return true;
      }
      return false;
    }
    this.review.push(item);
    if (item.category === "self_harm") {
      for (const r of this.review) {
        if (r !== item && r.commentId === item.commentId && r.category === "proposed_reply" && !r.resolved) Object.assign(r, { resolved: true, reason: `SUPERSEDED by an urgent self_harm item: do NOT send this reply. ${r.reason}` });
      }
    }
    if (this.persist) writeFileSync(config.reviewFile, JSON.stringify(this.review, null, 2) + "\n");
    return true;
  }

  pendingReview(): ReviewItem[] {
    // Urgent items (self-harm) first, then the rest in the order they arrived.
    return [...this.review.filter((r) => !r.resolved && r.priority === "urgent"), ...this.review.filter((r) => !r.resolved && r.priority !== "urgent")];
  }

  private save(): void {
    if (this.persist) writeFileSync(config.stateFile, JSON.stringify(this.s, null, 2) + "\n");
  }
}
