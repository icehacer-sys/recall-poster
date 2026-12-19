// 19 Dec 2026 Recallin end card (owner: "yes, upload the end cards"). Reads the per-reel file, bytes, sha256 from
// .work/endcard-recallin/UPLOAD-PLAN.md, verifies them, checks each Instagram original is byte-identical to the READY file,
// copies the new Instagram mp4 over READY-TO-SCHEDULE, and updates only videoBytes and videoSha256 (reel.json) and
// video.file, video.bytes, video.sha256 (youtube.json). Then run reels:upload and yt:media.
// usage: node scripts/endcard-swap-20261219.mjs [--check]
import { readFileSync, writeFileSync, copyFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
const SRC = "W:/Recall Engine Review/reels-week1-20261023/READY-TO-SCHEDULE";
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const plan = readFileSync("W:/Projects/recall-poster/.work/endcard-recallin/UPLOAD-PLAN.md", "utf8");
const items = [];
for (const [platform, body] of [["ig", plan.split("## Instagram")[1].split("## YouTube")[0]], ["yt", plan.split("## YouTube")[1].split("## Not changed")[0]]]) {
  for (const sec of body.split(/^### /m).slice(1)) {
    const slug = sec.match(/\(`([^`]+)`\)/)[1];
    const file = sec.match(/New file: `([^`]+)`/)[1];
    const bytes = Number(sec.match(/Bytes: (\d+)/)[1]);
    const hash = sec.match(/sha256: `([0-9a-f]{64})`/)[1];
    const orig = (sec.match(/Original kept at: `([^`]+)`/) || [])[1];
    items.push({ platform, slug, file, bytes, hash, orig });
  }
}
let bad = 0;
for (const it of items) {
  const ok = statSync(it.file).size === it.bytes && sha(it.file) === it.hash;
  if (!ok) { bad++; console.log("MISMATCH new file", it.platform, it.slug); }
  if (it.platform === "ig") {
    const r = JSON.parse(readFileSync(`reels/${it.slug}/reel.json`, "utf8"));
    const ready = `${SRC}/${r.sourceFolder}/${r.video}`;
    if (sha(it.orig) !== sha(ready)) { bad++; console.log("MISMATCH original vs READY", it.slug); }
  }
}
console.log(`${items.length} items checked, ${bad} problems`);
if (bad) process.exit(1);
if (process.argv.includes("--check")) process.exit(0);
for (const it of items) {
  if (it.platform === "ig") {
    const rf = `reels/${it.slug}/reel.json`; const r = JSON.parse(readFileSync(rf, "utf8"));
    const dst = `${SRC}/${r.sourceFolder}/${r.video}`;
    copyFileSync(it.file, dst);
    if (sha(dst) !== it.hash) throw new Error(`copy mismatch ${it.slug}`);
    r.videoBytes = it.bytes; r.videoSha256 = it.hash.slice(0, 16);
    writeFileSync(rf, JSON.stringify(r, null, 2) + "\n");
  } else {
    const yf = `reels/${it.slug}/youtube.json`; const y = JSON.parse(readFileSync(yf, "utf8"));
    y.video.file = it.file; y.video.bytes = it.bytes; y.video.sha256 = it.hash;
    writeFileSync(yf, JSON.stringify(y, null, 2) + "\n");
  }
}
console.log("swap done");
