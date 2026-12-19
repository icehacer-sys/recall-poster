// 19 Dec 2026 @recallinapp watermark and card handle (owner: "yes"). Reads the per-reel file, bytes, sha256 from
// .work/handle-recallinapp/UPLOAD-PLAN.md, verifies them, keeps the current READY file as a copy with a .pre-handle suffix,
// copies the new Instagram mp4 over READY-TO-SCHEDULE, and updates only videoBytes and videoSha256 (reel.json).
// Then run reels:upload (REELS_SIGN_DAYS=30). usage: node scripts/handle-swap-20261219.mjs [--check]
import { readFileSync, writeFileSync, copyFileSync, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
const SRC = "W:/Recall Engine Review/reels-week1-20261023/READY-TO-SCHEDULE";
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const plan = readFileSync("W:/Projects/recall-poster/.work/handle-recallinapp/UPLOAD-PLAN.md", "utf8");
const items = [];
for (const sec of plan.split("## Instagram")[1].split(/^### /m).slice(1)) {
  const slug = sec.match(/\(`([^`]+)`\)/)[1];
  const file = sec.match(/New file: `([^`]+)`/)[1];
  const bytes = Number(sec.match(/Bytes: (\d+)/)[1]);
  const hash = sec.match(/sha256: `([0-9a-f]{64})`/)[1];
  items.push({ slug, file, bytes, hash });
}
let bad = 0;
for (const it of items) {
  if (statSync(it.file).size !== it.bytes || sha(it.file) !== it.hash) { bad++; console.log("MISMATCH new file", it.slug); }
  const r = JSON.parse(readFileSync(`reels/${it.slug}/reel.json`, "utf8"));
  const ready = `${SRC}/${r.sourceFolder}/${r.video}`;
  if (!existsSync(ready)) { bad++; console.log("MISSING READY file", it.slug); }
  else if (statSync(ready).size !== r.videoBytes) console.log("note: READY size differs from reel.json (queued value)", it.slug, statSync(ready).size, r.videoBytes);
}
console.log(`${items.length} items checked, ${bad} problems`);
if (bad || items.length !== 13) process.exit(1);
if (process.argv.includes("--check")) process.exit(0);
for (const it of items) {
  const rf = `reels/${it.slug}/reel.json`; const r = JSON.parse(readFileSync(rf, "utf8"));
  const dst = `${SRC}/${r.sourceFolder}/${r.video}`;
  const bak = `${dst}.pre-handle`;
  if (!existsSync(bak)) { copyFileSync(dst, bak); if (sha(bak) !== sha(dst)) throw new Error(`backup mismatch ${it.slug}`); }
  copyFileSync(it.file, dst);
  if (sha(dst) !== it.hash) throw new Error(`copy mismatch ${it.slug}`);
  r.videoBytes = it.bytes; r.videoSha256 = it.hash.slice(0, 16);
  writeFileSync(rf, JSON.stringify(r, null, 2) + "\n");
}
console.log("swap done");
