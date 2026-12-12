// Offline tests for src/queue-check.ts: builds small fake reels folders and checks the exit code and output.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const NOW = "2026-12-12T20:00:00Z"; // 10 PM Cairo, so "tomorrow" is 13 Dec
const day = (d) => `2026-12-${String(d).padStart(2, "0")}`;
const media = (exp) => ({ bucket: "b", videoPath: "p", videoUrl: "https://x/v.mp4", videoBytes: 1, uploadedAt: NOW, expiresAt: exp });

function fixture({ ig = [], yt = [], igState = {}, ytState = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "queue-check-"));
  for (const r of ig) {
    mkdirSync(join(dir, r.slug), { recursive: true });
    writeFileSync(join(dir, r.slug, "reel.json"), JSON.stringify({ sourceFolder: r.slug, video: "v.mp4", cover: "", captionFile: "c.txt", caption: "x", ...r }));
  }
  for (const y of yt) {
    mkdirSync(join(dir, y.slug), { recursive: true });
    const { slug, ...rest } = y;
    writeFileSync(join(dir, slug, "youtube.json"), JSON.stringify({ title: "t", description: "d", tags: [], categoryId: "27", defaultLanguage: "ar", defaultAudioLanguage: "ar", madeForKids: false, containsSyntheticMedia: false, ...rest }));
  }
  writeFileSync(join(dir, "state.json"), JSON.stringify(igState));
  writeFileSync(join(dir, "youtube-state.json"), JSON.stringify(ytState));
  return dir;
}

function run(dir) {
  const r = spawnSync(process.execPath, ["--import", "tsx", "src/queue-check.ts"], { env: { ...process.env, REELS_DIR: dir, QUEUE_NOW: NOW, GITHUB_ACTIONS: "" }, encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { code: r.status, out: r.stdout + r.stderr };
}

/** n daily Instagram reels from 13 Dec at 19:00Z, each with a long-lived link, plus a YouTube cut at 17:00Z. */
function daily(n, opts = {}) {
  const ig = [];
  const yt = [];
  for (let i = 0; i < n; i++) {
    const slug = `${60 + i}-case`;
    const igAt = `${day(13 + i)}T19:00:00.000Z`;
    ig.push({ slug, postAt: igAt, media: media("2027-02-01T00:00:00.000Z"), ...(opts.ig?.[i] ?? {}) });
    yt.push({ slug, publishAt: `${day(13 + i)}T17:00:00.000Z`, approved: true, ...(opts.yt?.[i] ?? {}) });
  }
  return { ig, yt };
}

let failures = 0;
function check(name, cond, out) {
  console.log(`${cond ? "ok  " : "FAIL"} ${name}`);
  if (!cond) {
    failures++;
    console.log(out);
  }
}

{
  const r = run(fixture(daily(10)));
  check("10 days queued on both: passes", r.code === 0 && /Instagram: 10 days/.test(r.out) && /YouTube: 10 days/.test(r.out), r.out);
}
{
  const r = run(fixture(daily(2)));
  check("2 days queued: fails on both", r.code === 1 && /FAIL Instagram: 2 days/.test(r.out) && /FAIL YouTube: 2 days/.test(r.out), r.out);
}
{
  const r = run(fixture(daily(5)));
  check("5 days queued: warns but passes", r.code === 0 && /WARN Instagram: 5 days/.test(r.out), r.out);
}
{
  const f = daily(10, { ig: { 3: { draft: true } } });
  const r = run(fixture(f));
  check("a draft breaks the Instagram run at its day", r.code === 0 && /Instagram: 3 days .*2026-12-16/.test(r.out), r.out);
}
{
  const f = daily(10, { ig: { 1: { media: media("2026-12-13T00:00:00.000Z") } } });
  const r = run(fixture(f));
  check("an Instagram link that expires before its slot fails", r.code === 1 && /Instagram 61-case .*expires/.test(r.out), r.out);
}
{
  const f = daily(10, { yt: { 0: { approved: false } } });
  const r = run(fixture(f));
  check("an unapproved YouTube cut leaves tomorrow empty: fails", r.code === 1 && /FAIL YouTube: 0 days/.test(r.out), r.out);
}
{
  const f = daily(10);
  const ytState = { "yt:60-case": { videoId: "abc", slotAt: f.yt[0].publishAt } };
  const r = run(fixture({ ...f, ytState }));
  check("an already uploaded YouTube video counts", r.code === 0 && /YouTube: 10 days/.test(r.out), r.out);
}
{
  const f = daily(10);
  const igState = { "reel:60-case": { postedAt: NOW } };
  const r = run(fixture({ ...f, igState }));
  check("a reel already posted does not count", r.code === 1 && /FAIL Instagram: 0 days/.test(r.out), r.out);
}
{
  const f = daily(10, { yt: { 2: { video: { file: "x.mp4", bytes: 1, sha256: "a", media: media("2026-12-14T00:00:00.000Z") } } } });
  const r = run(fixture(f));
  check("a YouTube cut whose link dies before the upload fails", r.code === 1 && /YouTube 62-case .*before the upload/.test(r.out), r.out);
}

console.log(failures ? `\n${failures} queue-check test(s) failed` : "\nall queue-check tests passed");
process.exit(failures ? 1 : 0);
