#!/usr/bin/env bash
# Offline test of the reel live path with a faked Graph API and a faked Supabase Storage.
# Proves: stage (upload video + cover) -> HEAD -> container -> status -> media_publish ->
# delete staged files, the state record, that a second run never re-posts, and that the
# second latch refuses. Uses a temp state file and a temp copy of one reel due 10 minutes ago.
# Nothing here can reach Instagram, Supabase, or the internet (the mock throws on anything else).
set -euo pipefail
cd "$(dirname "$0")/.."
TMP="$(mktemp -d)"
SLUG=03-anaphylaxis
mkdir -p "$TMP/reels/$SLUG"
node -e '
const fs=require("fs");const r=JSON.parse(fs.readFileSync("reels/'"$SLUG"'/reel.json","utf8"));
r.postAt=new Date(Date.now()-10*60e3).toISOString();delete r.manual;delete r.draft;
fs.writeFileSync(process.argv[1]+"/reels/'"$SLUG"'/reel.json",JSON.stringify(r));
process.stdout.write(String(r.videoBytes));' "$TMP" > "$TMP/bytes"
export MOCK_VIDEO_BYTES="$(cat "$TMP/bytes")"
# A fake source folder so the test runs anywhere (CI has no W: drive): an mp4 of the same byte size,
# a tiny cover, and the caption file.
export REELS_SOURCE_DIR="$TMP/src"
node -e '
const fs=require("fs");const r=JSON.parse(fs.readFileSync("reels/'"$SLUG"'/reel.json","utf8"));const d=process.argv[1]+"/src/"+r.sourceFolder;
fs.mkdirSync(d,{recursive:true});const fd=fs.openSync(d+"/"+r.video,"w");fs.ftruncateSync(fd,r.videoBytes);fs.closeSync(fd);
fs.writeFileSync(d+"/cover.jpg",Buffer.alloc(1000));fs.writeFileSync(d+"/"+r.captionFile,r.caption);' "$TMP"
export REELS_DIR="$TMP/reels" BOT_STATE_FILE="$TMP/state.json" REELS_STATE_FILE="$TMP/state.json"
export REELS_HOSTING=supabase SUPABASE_URL="https://sb.test" SUPABASE_SECRET_KEY="fake-test-key"
export IG_ACCESS_TOKEN="fake-test-token" BOT_CONFIRM_LIVE=yes REELS_CONFIRM_LIVE=yes
echo "--- run 1 (stage, publish once, delete staged files)"
npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live | tee "$TMP/run1.txt"
echo "--- run 2 (must NOT publish again)"
npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live | tee "$TMP/run2.txt"
echo "--- latch check (REELS_CONFIRM_LIVE unset must refuse)"
if REELS_CONFIRM_LIVE= npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > /dev/null 2>&1; then echo "FAIL: latch did not refuse"; exit 1; fi
node -e '
const fs=require("fs");const s=JSON.parse(fs.readFileSync(process.argv[1]+"/state.json","utf8"))["reel:'"$SLUG"'"];
const r1=fs.readFileSync(process.argv[1]+"/run1.txt","utf8"), r2=fs.readFileSync(process.argv[1]+"/run2.txt","utf8");
const checks=[
 ["uploaded video and cover", (r1.match(/POST \/storage\/v1\/object\/ig-reel-staging\//g)||[]).length===2],
 ["published exactly once", (r1.match(/POST \/v21\.0\/me\/media_publish/g)||[]).length===1],
 ["deleted staged files", /DELETE \/storage\/v1\/object\/ig-reel-staging/.test(r1)],
 ["state has postedAt, media id, and cleanedAt", !!(s.postedAt && s.igMediaId && s.cleanedAt)],
 ["run 2 posted nothing", /0 reel\(s\) published/.test(r2) && !/media_publish/.test(r2)],
 ["latch refused", true],
];
let bad=0;for(const [n,ok] of checks){console.log((ok?"ok   ":"FAIL ")+n);if(!ok)bad++;}
process.exit(bad?1:0);' "$TMP"
echo "--- failure path: publish fails, files stay for the retry window, then are deleted"
rm -f "$TMP/state.json"
MOCK_PUBLISH_FAIL=1 npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/fail1.txt" 2>&1 || true
node -e '
const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
r.postAt=new Date(Date.now()-4*3600e3).toISOString();fs.writeFileSync(f,JSON.stringify(r));' "$TMP"
npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/fail2.txt" 2>&1
node -e '
const fs=require("fs");const d=process.argv[1];const s=JSON.parse(fs.readFileSync(d+"/state.json","utf8"))["reel:'"$SLUG"'"];
const f1=fs.readFileSync(d+"/fail1.txt","utf8"), f2=fs.readFileSync(d+"/fail2.txt","utf8");
const checks=[
 ["failed publish keeps the files (no delete)", /FAILED to publish/.test(f1) && !/DELETE/.test(f1) && !s.postedAt],
 ["after the window the files are deleted and nothing posts", /DELETE \/storage\/v1\/object\/ig-reel-staging/.test(f2) && !/media_publish/.test(f2) && !!s.cleanedAt],
];
let bad=0;for(const [n,ok] of checks){console.log((ok?"ok   ":"FAIL ")+n);if(!ok)bad++;}
process.exit(bad?1:0);' "$TMP"
echo "--- cloud mode: signed URLs, no Supabase key, lost-state guard, expiry"
rm -f "$TMP/state.json"
node -e '
const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
r.postAt=new Date(Date.now()-10*60e3).toISOString();
r.media={bucket:"ig-reel-media",videoPath:"x.mp4",coverPath:"c.jpg",videoUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/x.mp4?token=t",coverUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/c.jpg?token=t",videoBytes:r.videoBytes,uploadedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400e3).toISOString()};
fs.writeFileSync(f,JSON.stringify(r));' "$TMP"
CLOUD="env -u SUPABASE_URL -u SUPABASE_SECRET_KEY REELS_SUPABASE_ENV_FILE=$TMP/none.env REELS_HOSTING=signed"
$CLOUD npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/c1.txt" 2>&1 || { cat "$TMP/c1.txt"; exit 1; }
$CLOUD npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/c2.txt" 2>&1 || true
rm -f "$TMP/state.json"
CAPTION="$(node -e 'process.stdout.write(JSON.stringify([{id:"LIVE-1",caption:require(process.argv[1]+"/reels/'"$SLUG"'/reel.json").caption,timestamp:new Date().toISOString()}]))' "$TMP")"
MOCK_IG_MEDIA="$CAPTION" $CLOUD npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/c3.txt" 2>&1 || true
# Two reels may share a caption (followers and trial cuts of one case): a live post that the state
# already credits to the other reel must not block this one.
node -e '
const fs=require("fs");const d=process.argv[1];const r=JSON.parse(fs.readFileSync(d+"/reels/'"$SLUG"'/reel.json","utf8"));
const o={...r,slug:"00-same-caption",sourceFolder:"00-same-caption",postAt:new Date(Date.now()-86400e3).toISOString()};
fs.mkdirSync(d+"/reels/00-same-caption",{recursive:true});fs.writeFileSync(d+"/reels/00-same-caption/reel.json",JSON.stringify(o));
fs.writeFileSync(d+"/state.json",JSON.stringify({"reel:00-same-caption":{postedAt:new Date(Date.now()-86000e3).toISOString(),igMediaId:"LIVE-1",recordedFrom:"published"}}));' "$TMP"
MOCK_IG_MEDIA="$CAPTION" $CLOUD npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/c5.txt" 2>&1 || true
rm -rf "$TMP/reels/00-same-caption"
rm -f "$TMP/state.json"
node -e '
const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
r.media.expiresAt=new Date(Date.now()-60e3).toISOString();fs.writeFileSync(f,JSON.stringify(r));' "$TMP"
if $CLOUD npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/c4.txt" 2>&1; then EXP=0; else EXP=1; fi
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");

const c1=rd("c1.txt"),c2=rd("c2.txt"),c3=rd("c3.txt"),c4=rd("c4.txt"),c5=rd("c5.txt");
const checks=[
 ["signed: published exactly once with no Supabase key", (c1.match(/POST \/v21\.0\/me\/media_publish/g)||[]).length===1 && !/storage\/v1\/object\/ig-reel/.test(c1)],
 ["signed: container used the signed video_url", /HEAD \/storage\/v1\/object\/sign\/ig-reel-media/.test(c1)],
 ["signed: second run posted nothing", !/media_publish/.test(c2)],
 ["lost state + reel already on Instagram: recorded, not reposted", /already live on Instagram as LIVE-1/.test(c3) && !/media_publish/.test(c3) && !/POST \/v21\.0\/me\/media$/m.test(c3)],
 ["same caption, live post credited to another reel: this reel still publishes once", !/already live/.test(c5) && (c5.match(/POST \/v21\.0\/me\/media_publish/g)||[]).length===1],
 ["expired signed URL: refused and the job fails", /expired/.test(c4) && !/media_publish/.test(c4) && process.argv[2]==="1"],
];
let bad=0;for(const [n,ok] of checks){console.log((ok?"ok   ":"FAIL ")+n);if(!ok)bad++;}
process.exit(bad?1:0);' "$TMP" "$EXP"
echo "--- first comment: posted once after publish, failure is recorded and never fails the publish, rerun never reposts"
export REELS_COMMENT_RETRY_MS=0
FC_TEXT="Pin this: the one rule to remember. Secret-marker-1234"
setup_fc() { # $1 = with | without
  rm -f "$TMP/state.json"
  node -e '
  const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
  delete r.media;r.postAt=new Date(Date.now()-10*60e3).toISOString();
  if(process.argv[2]==="with")r.firstComment=process.argv[3];else delete r.firstComment;
  fs.writeFileSync(f,JSON.stringify(r));' "$TMP" "$1" "$FC_TEXT"
}
LIVE="npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live"
setup_fc with
$LIVE > "$TMP/f1.txt" 2>&1
cp "$TMP/state.json" "$TMP/state-ok.json"
$LIVE > "$TMP/f2.txt" 2>&1
setup_fc with
F3=0; MOCK_COMMENT_FAIL=500 $LIVE > "$TMP/f3.txt" 2>&1 || F3=$?
cp "$TMP/state.json" "$TMP/state-fail.json"
MOCK_COMMENT_FAIL=400 $LIVE > "$TMP/f4.txt" 2>&1 || true
setup_fc without
$LIVE > "$TMP/f5.txt" 2>&1
echo "--- first comment dry run"
setup_fc with
npx tsx src/reels.ts --dry-run > "$TMP/f6.txt" 2>&1
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");
const [f1,f2,f3,f4,f5,f6]=["f1","f2","f3","f4","f5","f6"].map((n)=>rd(n+".txt"));
const ok=JSON.parse(rd("state-ok.json"))["reel:'"$SLUG"'"], bad=JSON.parse(rd("state-fail.json"))["reel:'"$SLUG"'"];
const n=(t,re)=>(t.match(re)||[]).length;
const checks=[
 ["comment posted once after the publish", n(f1,/POST \/v21\.0\/M-PUBLISHED-1\/comments/g)===1 && f1.indexOf("media_publish")<f1.indexOf("/comments") && ok.firstCommentId==="COMMENT-1"],
 ["rerun does not post the comment twice", !/comments/.test(f2) && !/media_publish/.test(f2)],
 ["5xx retried once, failure recorded, publish still succeeded", n(f3,/POST \/v21\.0\/M-PUBLISHED-1\/comments/g)===2 && !!bad.postedAt && !!bad.firstCommentError && !bad.firstCommentId && process.argv[2]==="0"],
 ["failed comment is not retried by a rerun", n(f4,/\/comments/g)===0],
 ["no comment call when firstComment is absent", n(f5,/\/comments/g)===0 && /published as/.test(f5)],
 ["logs never show the comment text or the token", ![f1,f3].some((t)=>t.includes("Secret-marker-1234")||t.includes("fake-test-token")) && /first comment posted as COMMENT-1 \(\d+ chars\)/.test(f1)],
 ["dry run shows the planned comment and posts nothing", /POST \/<media-id>\/comments .*\d+ chars, starts "Pin this/.test(f6) && !/MOCK CALLS/.test(f6)],
];
let b=0;for(const [m,o] of checks){console.log((o?"ok   ":"FAIL ")+m);if(!o)b++;}
if(b){for(const n of ["f1","f3"])console.log("----- "+n+"\n"+rd(n+".txt"));}
process.exit(b?1:0);' "$TMP" "$F3"
echo "--- secret guard: BOM stripped, hidden characters refused without printing the value"
npx tsx test/env-guard-test.ts
echo "--- exact-minute posting (fake clock, signed media, no real waiting)"
export REELS_TEST_CLOCK=fake REELS_EXACT=yes
setup_exact() { # $1 = minutes from now for the reel's postAt, $2 = with | without a first comment
  rm -f "$TMP/state.json"; rm -rf "$TMP/reels/04-second"
  node -e '
  const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
  r.postAt=new Date(Date.now()+Number(process.argv[2])*60e3).toISOString();
  r.media={bucket:"ig-reel-media",videoPath:"x.mp4",coverPath:"c.jpg",videoUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/x.mp4?token=t",coverUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/c.jpg?token=t",videoBytes:r.videoBytes,uploadedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400e3).toISOString()};
  if(process.argv[3]==="with")r.firstComment=process.argv[4];else delete r.firstComment;
  fs.writeFileSync(f,JSON.stringify(r));' "$TMP" "$1" "$2" "$FC_TEXT"
}
EX="env -u SUPABASE_URL -u SUPABASE_SECRET_KEY REELS_SUPABASE_ENV_FILE=$TMP/none.env REELS_HOSTING=signed"
# E1: postAt in 50 minutes: container at postAt minus 8, publish at postAt to the second, then the first comment.
setup_exact 50 with
$EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e1.txt" 2>&1 || { cat "$TMP/e1.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-e1.json"; cp "$TMP/reels/$SLUG/reel.json" "$TMP/reel-e1.json"
# E2: a reel 120 minutes away is outside the 65 minute window: nothing is touched.
setup_exact 120 without
$EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e2.txt" 2>&1 || { cat "$TMP/e2.txt"; exit 1; }
# E2b: exact mode off: a reel 50 minutes away is not published early (old behaviour).
setup_exact 50 without
REELS_EXACT= $EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e2b.txt" 2>&1 || { cat "$TMP/e2b.txt"; exit 1; }
# E3: the container errors in the early path: nothing is posted and the container id stays in state.
setup_exact 50 without
E3=0; MOCK_STATUS=ERROR $EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e3.txt" 2>&1 || E3=$?
cp "$TMP/state.json" "$TMP/state-e3.json"
# Fallback: the slot has passed (late path, no exact mode needed): the next run reuses the FINISHED container.
node -e '
const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
r.postAt=new Date(Date.now()-60e3).toISOString();fs.writeFileSync(f,JSON.stringify(r));' "$TMP"
env -u REELS_TEST_CLOCK $EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e3b.txt" 2>&1 || { cat "$TMP/e3b.txt"; exit 1; }
# E4: two reels inside the window: only the earlier one is published, the other is left for its own run.
setup_exact 50 without
node -e '
const fs=require("fs");const d=process.argv[1];const r=JSON.parse(fs.readFileSync(d+"/reels/'"$SLUG"'/reel.json","utf8"));
const o={...r,slug:"04-second",sourceFolder:"04-second",caption:"A different caption for the second reel\nmore",postAt:new Date(Date.parse(r.postAt)+5*60e3).toISOString()};
delete o.firstComment;fs.mkdirSync(d+"/reels/04-second",{recursive:true});fs.writeFileSync(d+"/reels/04-second/reel.json",JSON.stringify(o));' "$TMP"
$EX npx tsx --import ./test/reels-mock-fetch.mjs src/reels.ts --live > "$TMP/e4.txt" 2>&1 || { cat "$TMP/e4.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-e4.json"
rm -rf "$TMP/reels/04-second"
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");
const [e1,e2,e2b,e3,e3b,e4]=["e1","e2","e2b","e3","e3b","e4"].map((n)=>rd(n+".txt"));
const reel=JSON.parse(rd("reel-e1.json")), post=Date.parse(reel.postAt);
const s1=JSON.parse(rd("state-e1.json"))["reel:'"$SLUG"'"], s3=JSON.parse(rd("state-e3.json"))["reel:'"$SLUG"'"], s4=JSON.parse(rd("state-e4.json"));
const n=(t,re)=>(t.match(re)||[]).length;
const at=(t,re)=>{const m=re.exec(t);return m?Date.parse(m[1]):NaN;};
const cAt=at(e1,/container C\d+ created at (\S+) UTC/), pAt=at(e1,/Publishing reel \S+ \(container C\d+\) at (\S+) UTC/);
const checks=[
 ["exact: container created at postAt minus 8 minutes", cAt===post-8*60e3],
 ["exact: published at postAt to the second", pAt===post && Date.parse(s1.postedAt)===post && /published at \S+ UTC, .* Cairo \(planned .* 0\.0 s after\)/.test(e1)],
 ["exact: one container, one publish, in order, then the first comment", n(e1,/POST \/v21\.0\/me\/media$/gm)===1 && n(e1,/media_publish/g)===1 && e1.indexOf("fields=status_code")<e1.indexOf("media_publish") && e1.indexOf("media_publish")<e1.indexOf("/comments") && s1.firstCommentId==="COMMENT-1"],
 ["exact: state recorded as in the late path", !!(s1.reelContainerId && s1.igMediaId && s1.recordedFrom==="published")],
 ["outside the window: no container, no publish, no state", !/me\/media$/m.test(e2) && !/media_publish/.test(e2) && /0 reel\(s\) published/.test(e2)],
 ["exact off: a reel 50 minutes away is not touched", !/me\/media$/m.test(e2b) && !/media_publish/.test(e2b)],
 ["early failure: container error posts nothing, keeps the container id, fails the job", /FAILED to publish/.test(e3) && !/media_publish/.test(e3) && !s3.postedAt && !!s3.reelContainerId && process.argv[2]!=="0"],
 ["fallback after the slot: reuses the FINISHED container and posts once", n(e3b,/media_publish/g)===1 && !/POST \/v21\.0\/me\/media$/m.test(e3b)],
 ["two reels in the window: only one publish", n(e4,/media_publish/g)===1 && /1 reel\(s\) published/.test(e4)],
 ["two reels in the window: the earlier one posted, the later one untouched", !!s4["reel:'"$SLUG"'"]?.postedAt && !s4["reel:04-second"]],
 ["logs never show the token or the comment text", ![e1,e3].some((t)=>t.includes("fake-test-token")||t.includes("Secret-marker-1234"))],
];
let b=0;for(const [m,o] of checks){console.log((o?"ok   ":"FAIL ")+m);if(!o)b++;}
if(b){for(const x of ["e1","e3","e4"])console.log("----- "+x+"\n"+rd(x+".txt"));}
process.exit(b?1:0);' "$TMP" "$E3"
unset REELS_TEST_CLOCK REELS_EXACT
rm -rf "$TMP"
echo "reels:test passed"
