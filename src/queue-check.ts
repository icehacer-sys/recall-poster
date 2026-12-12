// Queue runway check (owner, 12 Dec 2026). The YouTube queue ran dry after case 40 and every run stayed
// green with "nothing due", so 10 to 12 Dec were missed with no warning. This counts how many days in a row,
// from tomorrow (Cairo), each queue holds a post that will really go out, and fails when either is short,
// so GitHub emails the owner. It reads files only: no token, no network.
//
// Instagram counts a reel when it is not a draft, manual, or trial reel, is not posted yet, and its signed
// media link still works at its slot. YouTube counts an approved, not skipped youtube.json whose video is
// already uploaded, or whose signed link still works when the uploader picks it up (24 h before the slot).
//
//   npm run queue:check                 exit 1 when a runway is under QUEUE_MIN_DAYS (default 3)
//   QUEUE_NOW=2026-12-20T12:00:00Z ...   pretend it is another time (tests)

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, cairoLabel, loadReelsFrom, localYmd } from "./reels-manifest.js";
import type { Reel, ReelYoutube } from "./types.js";

const dir = process.env.REELS_DIR ?? "./reels";
const minDays = Number(process.env.QUEUE_MIN_DAYS ?? 3);
const warnDays = Number(process.env.QUEUE_WARN_DAYS ?? 7);
const leadHours = Number(process.env.YT_LEAD_HOURS ?? 24);
const now = process.env.QUEUE_NOW ? Date.parse(process.env.QUEUE_NOW) : Date.now();
const gha = !!process.env.GITHUB_ACTIONS;

const readJson = <T>(f: string): T | null => (existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as T) : null);
const igState = readJson<Record<string, { postedAt?: string }>>(join(dir, "state.json")) ?? {};
const ytState = readJson<Record<string, { videoId?: string; slotAt?: string }>>(join(dir, "youtube-state.json")) ?? {};
const reels = loadReelsFrom(dir);

const problems: string[] = [];
const igDays = new Set<string>();
const ytDays = new Set<string>();

for (const r of reels) {
  const at = Date.parse(r.postAt);
  if (r.draft || r.manual || r.trial || at <= now || igState[`reel:${r.slug}`]?.postedAt) continue;
  const exp = r.media?.expiresAt ? Date.parse(r.media.expiresAt) : NaN;
  if (!r.media?.videoUrl || !(exp >= at)) {
    problems.push(`Instagram ${r.slug} (${cairoLabel(r.postAt)}): ${r.media ? `media link expires ${cairoLabel(r.media.expiresAt)}, before its slot` : "no signed media"}. Run npm run reels:upload -- ${r.slug}`);
    continue;
  }
  igDays.add(localYmd(at));
}

for (const r of reels as Reel[]) {
  const y = readJson<ReelYoutube>(join(dir, r.slug, "youtube.json"));
  if (!y || !y.approved || y.skip || r.draft) continue;
  const at = Date.parse(y.publishAt);
  if (!(at > now)) continue;
  const sent = ytState[`yt:${r.slug}`];
  if (!sent?.videoId) {
    const media = y.video ? y.video.media : r.media;
    const exp = media?.expiresAt ? Date.parse(media.expiresAt) : NaN;
    const pickUp = Math.max(now, at - leadHours * 3_600_000);
    if (!media?.videoUrl || !(exp > pickUp)) {
      problems.push(`YouTube ${r.slug} (${cairoLabel(y.publishAt)}): ${media ? `media link expires ${cairoLabel(media.expiresAt)}, before the upload` : "no signed media"}. Run npm run yt:media -- ${r.slug}`);
      continue;
    }
  }
  ytDays.add(localYmd(at));
}

/** Days in a row from tomorrow (Cairo) that hold a post, and the first empty day. */
function runway(days: Set<string>): { n: number; gap: string } {
  let day = addDays(localYmd(now), 1);
  let n = 0;
  while (days.has(day)) {
    n++;
    day = addDays(day, 1);
  }
  return { n, gap: day };
}

let failed = false;
for (const [name, days] of [["Instagram", igDays], ["YouTube", ytDays]] as const) {
  const { n, gap } = runway(days);
  const line = `${name}: ${n} day${n === 1 ? "" : "s"} queued in a row from tomorrow; first empty day ${gap}.`;
  if (n < minDays) {
    failed = true;
    console.log(gha ? `::error::${line} Queue more posts before it runs dry.` : `FAIL ${line} Queue more posts before it runs dry.`);
  } else if (n < warnDays) {
    console.log(gha ? `::warning::${line}` : `WARN ${line}`);
  } else console.log(`OK   ${line}`);
}
for (const p of problems) {
  failed = true;
  console.log(gha ? `::error::${p}` : `FAIL ${p}`);
}
process.exit(failed ? 1 : 0);
