// 16 Dec 2026 full-frame fix (owner: "update all the upcoming reels including todays one so that these screens show in full").
// Points each case's Instagram reel and YouTube cut at the full-frame render (case-reels-audit-20261109/caseNN-*/out/
// reel-case-NN-full.mp4 and -full-yt.mp4). Instagram: copies the mp4 over READY-TO-SCHEDULE/<folder>/<video> (the old one
// stays as out/reel-case-NN-semi.mp4) and updates videoBytes and videoSha256. YouTube: youtube.json video.file, bytes, sha256.
// Then run: npm run reels:upload -- <slugs> and npm run yt:media -- <slugs> (both upload to the private bucket and sign).
// usage: node scripts/fullframe-swap-20261216.mjs NN [NN ...]
import { readFileSync, writeFileSync, copyFileSync, statSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
const SRC = "W:/Recall Engine Review/reels-week1-20261023/READY-TO-SCHEDULE";
const CASES = "W:/Recall Engine Promo/case-reels-audit-20261109";
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
for (const n of process.argv.slice(2)) {
  const slug = readdirSync("reels").find((d) => d.startsWith(n + "-"));
  const cdir = readdirSync(CASES).find((d) => d.startsWith(`case${n}-`) && d.endsWith("-v11"));
  const ig = `${CASES}/${cdir}/out/reel-case-${n}-full.mp4`, yt = `${CASES}/${cdir}/out/reel-case-${n}-full-yt.mp4`;
  if (!existsSync(ig) || !existsSync(yt)) throw new Error(`${n}: full renders missing`);
  const rf = `reels/${slug}/reel.json`; const r = JSON.parse(readFileSync(rf, "utf8"));
  const dst = `${SRC}/${r.sourceFolder}/${r.video}`;
  copyFileSync(ig, dst);
  r.videoBytes = statSync(dst).size; r.videoSha256 = sha(dst).slice(0, 16);
  writeFileSync(rf, JSON.stringify(r, null, 2) + "\n");
  const yf = `reels/${slug}/youtube.json`; const y = JSON.parse(readFileSync(yf, "utf8"));
  y.video.file = yt; y.video.bytes = statSync(yt).size; y.video.sha256 = sha(yt);
  y.note = (y.note || "") + " 16 Dec 2026: full-frame render (diagram and scan screens fill the frame, owner order).";
  writeFileSync(yf, JSON.stringify(y, null, 2) + "\n");
  console.log(`${slug}: IG ${r.videoBytes} bytes ${r.videoSha256}; YT ${y.video.bytes} bytes`);
}
