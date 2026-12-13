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
export REELS_AUTO_FIRST_COMMENT=1   # off in production (owner, 4 Dec 2026); the test turns it on to keep the comment path covered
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
echo "--- first comment stays off by default (production setting)"
unset REELS_AUTO_FIRST_COMMENT
setup_fc with
$LIVE > "$TMP/f7.txt" 2>&1
node -e '
const t=require("fs").readFileSync(process.argv[1]+"/f7.txt","utf8");
const ok=!/\/comments/.test(t) && /published as/.test(t);
console.log((ok?"ok   ":"FAIL ")+"with the switch unset a published reel posts no first comment");
process.exit(ok?0:1);' "$TMP"
echo "--- secret guard: BOM stripped, hidden characters refused without printing the value"
npx tsx test/env-guard-test.ts
echo "--- poll rules (validation, caption, route choice)"
npx tsx test/poll-test.ts
echo "--- exact-minute posting (fake clock, signed media, no real waiting)"
export REELS_TEST_CLOCK=fake REELS_EXACT=yes
export REELS_AUTO_FIRST_COMMENT=1   # E1 checks the comment that follows an exact publish (the path is off in production)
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
echo "--- polls: Facebook Login path, fallback, resume, no poll unchanged, dry run, poll test"
export REELS_COMMENT_RETRY_MS=0
FB="env IG_FB_ACCESS_TOKEN=fake-fb-token IG_FB_USER_ID=17841433632292886 IG_FB_GRAPH_BASE=https://graph.facebook.com/v25.0"
NOFB="env IG_FB_ACCESS_TOKEN= IG_FB_USER_ID= IG_FB_GRAPH_BASE="
MOCK="--import ./test/reels-mock-fetch.mjs"
GOOD_POLL='{"question":"Which one is it?","options":["Option A","Option B","Option C"],"extended":true}'
BAD_POLL='{"question":"Which one is it?","options":["only one"],"extended":false}'
LATE="-10"
setup_poll() { # $1 = poll JSON or none, $2 = minutes from now for postAt (negative = late), $3 = with | without a first comment
  rm -f "$TMP/state.json"; rm -rf "$TMP/reels/04-second"
  node -e '
  const fs=require("fs");const f=process.argv[1]+"/reels/'"$SLUG"'/reel.json";const r=JSON.parse(fs.readFileSync(f,"utf8"));
  r.postAt=new Date(Date.now()+Number(process.argv[3])*60e3).toISOString();
  r.media={bucket:"ig-reel-media",videoPath:"x.mp4",coverPath:"c.jpg",videoUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/x.mp4?token=t",coverUrl:"https://sb.test/storage/v1/object/sign/ig-reel-media/'"$SLUG"'/c.jpg?token=t",videoBytes:r.videoBytes,uploadedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+86400e3).toISOString()};
  if(process.argv[2]==="none")delete r.poll;else r.poll=JSON.parse(process.argv[2]);
  if(process.argv[4]==="with")r.firstComment="Pin this: poll test comment";else delete r.firstComment;
  fs.writeFileSync(f,JSON.stringify(r));' "$TMP" "$1" "$2" "$3"
}
seed_state() { # $1 = state JSON for the slug
  node -e 'require("fs").writeFileSync(process.argv[1]+"/state.json",JSON.stringify({"reel:'"$SLUG"'":JSON.parse(process.argv[2])}))' "$TMP" "$1"
}
# P1: valid poll, both env values: container and publish on the Facebook host, first comment on the Instagram host, add-on status logged.
setup_poll "$GOOD_POLL" $LATE with
$FB MOCK_ADDON=POLL_CREATION_FAILURE $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p1.txt" 2>&1 || { cat "$TMP/p1.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p1.json"
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p1b.txt" 2>&1 || { cat "$TMP/p1b.txt"; exit 1; }
# P3: the Facebook create call fails: the reel still posts on the Instagram Login path, without the poll and with the plain caption.
setup_poll "$GOOD_POLL" $LATE without
P3=0; $FB MOCK_FB_CREATE_FAIL=1 $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p3.txt" 2>&1 || P3=$?
cp "$TMP/state.json" "$TMP/state-p3.json"
# P4: a saved container made by the Facebook API is resumed on the Facebook host (no second container, no second post).
setup_poll "$GOOD_POLL" $LATE without
seed_state '{"reelContainerId":"FB-C9","api":"fb","reelContainerCreatedAt":"2026-12-02T18:50:00.000Z"}'
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p4.txt" 2>&1 || { cat "$TMP/p4.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p4.json"
# P4b: a saved container with no api (the old Instagram path) is resumed on the Instagram host even though the reel now has a poll.
setup_poll "$GOOD_POLL" $LATE without
seed_state '{"reelContainerId":"C9","reelContainerCreatedAt":"2026-12-02T18:50:00.000Z"}'
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p4b.txt" 2>&1 || { cat "$TMP/p4b.txt"; exit 1; }
# P5: poll but no Facebook values: Instagram path, no poll, plain caption.
setup_poll "$GOOD_POLL" $LATE without
$NOFB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p5.txt" 2>&1 || { cat "$TMP/p5.txt"; exit 1; }
# P5b: only one of the two values set: still the Instagram path.
setup_poll "$GOOD_POLL" $LATE without
env IG_FB_ACCESS_TOKEN=fake-fb-token IG_FB_USER_ID= $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p5b.txt" 2>&1 || { cat "$TMP/p5b.txt"; exit 1; }
# P6: an invalid poll is a warning: the reel posts on the Instagram path with its plain caption.
setup_poll "$BAD_POLL" $LATE without
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p6.txt" 2>&1 || { cat "$TMP/p6.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p6.json"
# P7: no poll: identical calls, output, and state with or without the Facebook values.
setup_poll none $LATE with
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p7a.txt" 2>&1 || { cat "$TMP/p7a.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p7a.json"
setup_poll none $LATE with
$NOFB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p7b.txt" 2>&1 || { cat "$TMP/p7b.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p7b.json"
# P8: exact-minute posting with a poll (fake clock): container 8 minutes before, publish at postAt, both on the Facebook host.
setup_poll "$GOOD_POLL" 50 without
cp "$TMP/reels/$SLUG/reel.json" "$TMP/reel-p8.json"
REELS_TEST_CLOCK=fake REELS_EXACT=yes $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p8.txt" 2>&1 || { cat "$TMP/p8.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p8.json"
# P9: dry run shows the poll and the API it would use.
setup_poll "$GOOD_POLL" $LATE with
$FB $EX npx tsx src/reels.ts --dry-run > "$TMP/p9a.txt" 2>&1 || { cat "$TMP/p9a.txt"; exit 1; }
$NOFB $EX npx tsx src/reels.ts --dry-run > "$TMP/p9b.txt" 2>&1 || { cat "$TMP/p9b.txt"; exit 1; }
setup_poll "$BAD_POLL" $LATE without
$FB $EX npx tsx src/reels.ts --dry-run > "$TMP/p9c.txt" 2>&1 || { cat "$TMP/p9c.txt"; exit 1; }
# P10: poll test: refuses without its latch, creates but never publishes, reports ERROR and a timeout.
setup_poll none $LATE without
PT_A=0; $FB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-a.txt" 2>&1 || PT_A=$?
REELS_CONFIRM_POLL_TEST=yes REELS_TEST_CLOCK=fake MOCK_FB_STATUS_SEQ=IN_PROGRESS,FINISHED $FB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-b.txt" 2>&1 || { cat "$TMP/pt-b.txt"; exit 1; }
setup_poll "$GOOD_POLL" $LATE without
REELS_CONFIRM_POLL_TEST=yes REELS_TEST_CLOCK=fake $FB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-c.txt" 2>&1 || { cat "$TMP/pt-c.txt"; exit 1; }
PT_D=0; REELS_CONFIRM_POLL_TEST=yes REELS_TEST_CLOCK=fake MOCK_FB_STATUS=ERROR $FB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-d.txt" 2>&1 || PT_D=$?
PT_E=0; REELS_CONFIRM_POLL_TEST=yes REELS_TEST_CLOCK=fake MOCK_FB_STATUS=IN_PROGRESS $FB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-e.txt" 2>&1 || PT_E=$?
PT_F=0; REELS_CONFIRM_POLL_TEST=yes $NOFB $EX npx tsx $MOCK src/reels.ts --poll-test $SLUG > "$TMP/pt-f.txt" 2>&1 || PT_F=$?
# P11: the Facebook container exists but its publish fails (500): the next run must post once on the Instagram host (no poll), a third run nothing.
setup_poll "$GOOD_POLL" $LATE without
MOCK_PUBLISH_FAIL=1 $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p11a.txt" 2>&1 || true
cp "$TMP/state.json" "$TMP/state-p11a.json"
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p11b.txt" 2>&1 || { cat "$TMP/p11b.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p11b.json"
$FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p11c.txt" 2>&1 || { cat "$TMP/p11c.txt"; exit 1; }
# P12: a saved Facebook container whose status is ERROR: the run posts once on the Instagram host (no poll) and never makes a second Facebook container.
setup_poll "$GOOD_POLL" $LATE without
seed_state '{"reelContainerId":"FB-C9","api":"fb","reelContainerCreatedAt":"2026-12-02T18:50:00.000Z"}'
MOCK_FB_STATUS=ERROR $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p12a.txt" 2>&1 || { cat "$TMP/p12a.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p12a.json"
MOCK_FB_STATUS=ERROR $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p12b.txt" 2>&1 || { cat "$TMP/p12b.txt"; exit 1; }
# P13: two reels share a poll question. An older post with the same question but another caption must not make this reel look live. The same question plus this caption does.
setup_poll "$GOOD_POLL" $LATE without
SAMEQ_OTHER="$(node -e 'process.stdout.write(JSON.stringify([{id:"OLD-POLL-1",caption:"Which one is it?\n\nAn older reel with another first line\n\n#tag",timestamp:new Date().toISOString()}]))')"
MOCK_IG_MEDIA="$SAMEQ_OTHER" $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p13a.txt" 2>&1 || { cat "$TMP/p13a.txt"; exit 1; }
setup_poll "$GOOD_POLL" $LATE without
SAMEQ_SAME="$(node -e 'process.stdout.write(JSON.stringify([{id:"OWN-POLL-1",caption:"Which one is it?\n\n"+require(process.argv[1]+"/reels/'"$SLUG"'/reel.json").caption,timestamp:new Date().toISOString()}]))' "$TMP")"
MOCK_IG_MEDIA="$SAMEQ_SAME" $FB $EX npx tsx $MOCK src/reels.ts --live > "$TMP/p13b.txt" 2>&1 || { cat "$TMP/p13b.txt"; exit 1; }
cp "$TMP/state.json" "$TMP/state-p13b.json"
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");
const [x1,x1b,x3,x4,x4b,x5,x5b,x6,x7a,x7b,x8]=["p1","p1b","p3","p4","p4b","p5","p5b","p6","p7a","p7b","p8"].map((n)=>rd(n+".txt"));
const [x11a,x11b,x11c,x12a,x12b,x13a,x13b]=["p11a","p11b","p11c","p12a","p12b","p13a","p13b"].map((n)=>rd(n+".txt"));
const st=(n)=>JSON.parse(rd(n+".json"))["reel:'"$SLUG"'"];
const [s1,s3,s4,s6,s7a,s7b,s8,s11a,s11b,s12a,s13b]=["state-p1","state-p3","state-p4","state-p6","state-p7a","state-p7b","state-p8","state-p11a","state-p11b","state-p12a","state-p13b"].map(st);
const n=(t,re)=>(t.match(re)||[]).length;
const at=(t,re)=>{const m=re.exec(t);return m?Date.parse(m[1]):NaN;};
const norm=(t)=>t.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g,"T").replace(/\d{1,2} \w{3} \d{4}, \d\d:\d\d:\d\d/g,"CAIRO");
const secrets=(t)=>t.includes("fake-fb-token")||t.includes("fake-test-token");
const callsOf=(t)=>t.replace(/^[\s\S]*MOCK CALLS:/,"");
const noFb=(t)=>!/^\s*FB/m.test(callsOf(t));
const FBMEDIA=/FB POST \/v25\.0\/17841433632292886\/media$/gm, FBPUB=/FB POST \/v25\.0\/17841433632292886\/media_publish/g;
const expectBody=/FB-BODY auth=header poll_attachment=\{"option_a":"Option A","option_b":"Option B","option_c":"Option C"\} extended=true cover=yes video=yes share=true caption1="Which one is it\?" captionLines=\d+/;
const checks=[
 ["fb path: container made on the Facebook host with the poll, question first, extended, token in the header only", n(x1,FBMEDIA)===1 && expectBody.test(x1) && !/FB-BODY auth=BAD|FB-AUTH BAD/.test(x1)],
 ["fb path: no Instagram Login container and no Instagram Login publish", !/POST \/v21\.0\/me\/media$/m.test(x1) && !/POST \/v21\.0\/me\/media_publish/.test(x1) && !/IG-BODY/.test(x1)],
 ["fb path: published once on the Facebook host", n(x1,FBPUB)===1 && /published as M-FB-1/.test(x1)],
 ["fb path: state records api fb with the container, media id, and add-on status", s1.api==="fb" && /^FB-C\d+$/.test(s1.reelContainerId) && s1.igMediaId==="M-FB-1" && s1.captionAddOnStatus==="POLL_CREATION_FAILURE" && !!s1.postedAt],
 ["fb path: add-on status is logged and says the poll was not created", /caption_add_on_attachment_status POLL_CREATION_FAILURE \(the reel is live but the poll was NOT created\)/.test(x1)],
 ["fb path: the first comment still goes through the Instagram Login host", /POST \/v21\.0\/M-FB-1\/comments/.test(x1) && !/FB POST .*comments/.test(x1) && s1.firstCommentId==="COMMENT-1"],
 ["fb path: rerun posts nothing and makes no container", !/media_publish/.test(x1b) && !/media$/m.test(x1b) && /0 reel\(s\) published/.test(x1b)],
 ["fb fallback: create failure is logged and the reel still posts once on the Instagram host", /poll container \(Facebook Login\) failed: .*mock poll create failure.*Falling back to the Instagram Login path without the poll/.test(x3) && n(x3,/POST \/v21\.0\/me\/media$/gm)===1 && n(x3,/POST \/v21\.0\/me\/media_publish/g)===1 && n(x3,FBPUB)===0 && process.argv[2]==="0"],
 ["fb fallback: the Instagram container has no poll and the plain caption", /IG-BODY poll_attachment=- caption1="[^"]*" captionLines=\d+/.test(x3) && !/IG-BODY[^\n]*Which one is it/.test(x3)],
 ["fb fallback: state has no api (Instagram path) and is posted", s3.api===undefined && !!s3.postedAt && s3.igMediaId==="M-PUBLISHED-1" && /^C\d+$/.test(s3.reelContainerId)],
 ["resume: a saved fb container is checked and published on the Facebook host, with no new container", /FB GET \/v25\.0\/FB-C9\?fields=status_code/.test(x4) && n(x4,FBPUB)===1 && n(x4,FBMEDIA)===0 && !/POST \/v21\.0\/me\/media/.test(x4) && s4.igMediaId==="M-FB-1" && s4.api==="fb"],
 ["resume: a saved container without api stays on the Instagram host, with no new container", /GET \/v21\.0\/C9\?fields=status_code/.test(x4b) && noFb(x4b) && n(x4b,/POST \/v21\.0\/me\/media_publish/g)===1 && !/POST \/v21\.0\/me\/media$/m.test(x4b)],
 ["no fb values: poll reel posts on the Instagram path without the poll", noFb(x5) && /IG-BODY poll_attachment=- /.test(x5) && /poll skipped/.test(x5) && n(x5,/POST \/v21\.0\/me\/media_publish/g)===1],
 ["only one fb value: still the Instagram path", noFb(x5b) && /IG-BODY poll_attachment=- /.test(x5b) && n(x5b,/POST \/v21\.0\/me\/media_publish/g)===1],
 ["invalid poll: warning only, the reel posts on the Instagram path with the plain caption", /warn: poll has 1 options/.test(x6) && /posts without it/.test(x6) && noFb(x6) && /IG-BODY poll_attachment=- /.test(x6) && !/IG-BODY[^\n]*Which one is it/.test(x6) && !!s6.postedAt],
 ["no poll: output, calls, and state are identical with or without the fb values", norm(x7a)===norm(x7b) && JSON.stringify(Object.keys(s7a).sort())===JSON.stringify(Object.keys(s7b).sort()) && s7a.api===undefined && s7a.captionAddOnStatus===undefined && /POST \/v21\.0\/me\/media_publish/.test(x7a)],
 ["no poll: no Facebook call at all even with the fb values set", noFb(x7a)],
 ["exact + poll: container 8 minutes before postAt, publish at postAt, both on the Facebook host", at(x8,/container FB-C\d+ created at (\S+) UTC/)===Date.parse(JSON.parse(rd("reel-p8.json")).postAt)-8*60e3 && at(x8,/Publishing reel \S+ \(container FB-C\d+\) at (\S+) UTC/)===Date.parse(JSON.parse(rd("reel-p8.json")).postAt) && n(x8,FBMEDIA)===1 && n(x8,FBPUB)===1 && s8.api==="fb" && !/POST \/v21\.0\/me\/media/.test(x8)],
 ["logs never show a token", ![x1,x3,x4,x5,x6,x8].some(secrets)],
 ["fb publish 500: the failed run keeps the Facebook container and marks it failed, posts nothing", /FAILED to publish/.test(x11a) && n(x11a,FBPUB)===1 && !/POST \/v21\.0\/me\/media_publish/.test(x11a) && s11a.api==="fb" && !!s11a.fbFailedAt && !s11a.postedAt],
 ["fb publish 500: the next run posts once on the Instagram host without the poll and makes no Facebook post", n(x11b,/POST \/v21\.0\/me\/media_publish/g)===1 && n(x11b,/POST \/v21\.0\/me\/media$/gm)===1 && n(x11b,FBPUB)===0 && n(x11b,FBMEDIA)===0 && /IG-BODY poll_attachment=- /.test(x11b) && !!s11b.postedAt && s11b.igMediaId==="M-PUBLISHED-1" && s11b.api===undefined],
 ["fb publish 500: a third run posts nothing", !/media_publish/.test(x11c) && !/media$/m.test(x11c) && /0 reel\(s\) published/.test(x11c)],
 ["fb status ERROR: posts once on the Instagram host without the poll, no Facebook container or Facebook post", n(x12a,/POST \/v21\.0\/me\/media_publish/g)===1 && n(x12a,/POST \/v21\.0\/me\/media$/gm)===1 && n(x12a,FBMEDIA)===0 && n(x12a,FBPUB)===0 && /IG-BODY poll_attachment=- /.test(x12a) && !!s12a.fbFailedAt && s12a.igMediaId==="M-PUBLISHED-1"],
 ["fb status ERROR: the rerun posts nothing", !/media_publish/.test(x12b) && !/media$/m.test(x12b) && /0 reel\(s\) published/.test(x12b)],
 ["same poll question on an older post with another caption: this reel still posts", n(x13a,FBPUB)===1 && !/already live on Instagram/.test(x13a) && /published as M-FB-1/.test(x13a)],
 ["same poll question plus the reel own caption is recognised as already live: no post", /already live on Instagram as OWN-POLL-1/.test(x13b) && !/media_publish/.test(x13b) && s13b.igMediaId==="OWN-POLL-1"],
];
let b=0;for(const [m,o] of checks){console.log((o?"ok   ":"FAIL ")+m);if(!o)b++;}
if(b){for(const x of ["p1","p3","p4","p4b","p5","p6","p7a","p8"])console.log("----- "+x+"\n"+rd(x+".txt"));}
process.exit(b?1:0);' "$TMP" "$P3"
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");
const [a,b,c]=["p9a","p9b","p9c"].map((x)=>rd(x+".txt"));
const checks=[
 ["dry run (fb): shows the question, options, and the Facebook API", /poll: question "Which one is it\?"  options \["Option A","Option B","Option C"\]  extended/.test(a) && /api: fb \(Instagram API with Facebook Login\)/.test(a) && /POST <IG_FB_USER_ID>\/media on the Facebook Login host/.test(a)],
 ["dry run (fb): shows poll_attachment and a caption that starts with the question", /"poll_attachment": "\{\\"option_a\\":\\"Option A\\"/.test(a) && /--- caption ---\nWhich one is it\?\n\n/.test(a)],
 ["dry run (no fb values): says the Instagram API is used without the poll, and the caption is plain", /api: ig \(Instagram Login\), NO poll this run: IG_FB_ACCESS_TOKEN or IG_FB_USER_ID is not set/.test(b) && !/"poll_attachment"/.test(b) && !/--- caption ---\nWhich one is it/.test(b)],
 ["dry run (invalid poll): warns and uses the Instagram API", /warn: poll has 1 options/.test(c) && /api: ig \(Instagram Login\), NO poll this run: the poll failed its checks/.test(c)],
 ["dry run posts nothing and never shows a token", [a,b,c].every((t)=>!/MOCK CALLS/.test(t) && !t.includes("fake-fb-token") && !t.includes("fake-test-token"))],
];
let bad=0;for(const [m,o] of checks){console.log((o?"ok   ":"FAIL ")+m);if(!o)bad++;}
if(bad)console.log(a);
process.exit(bad?1:0);' "$TMP"
node -e '
const fs=require("fs");const d=process.argv[1];const rd=(n)=>fs.readFileSync(d+"/"+n,"utf8");
const [pa,pb,pc,pd,pe,pf]=["pt-a","pt-b","pt-c","pt-d","pt-e","pt-f"].map((x)=>rd(x+".txt"));
const n=(t,re)=>(t.match(re)||[]).length;
const calls=(t)=>t.replace(/^[\s\S]*MOCK CALLS:/,"");
const checks=[
 ["poll test: refuses without REELS_CONFIRM_POLL_TEST=yes and calls nothing", process.argv[2]!=="0" && /REELS_CONFIRM_POLL_TEST=yes/.test(pa) && !/FB POST/.test(pa)],
 ["poll test: creates one Facebook container with the poll, polls to FINISHED, never publishes", n(pb,/FB POST \/v25\.0\/17841433632292886\/media$/gm)===1 && n(pb,/FB GET \/v25\.0\/FB-C\d+\?fields=status_code,status/g)===2 && !/media_publish/.test(calls(pb)) && /poll test: PASS/.test(pb) && /status_code IN_PROGRESS/.test(pb) && /status_code FINISHED/.test(pb)],
 ["poll test: with no poll on the reel it says so and uses the sample", /built-in sample poll/.test(pb) && /FB-BODY auth=header poll_attachment=\{"option_a":"Yes","option_b":"No"\} extended=- .* caption1="Poll test"/.test(pb)],
 ["poll test: with the reel poll it uses it", /using the reel.s poll/.test(pc) && /poll_attachment=\{"option_a":"Option A","option_b":"Option B","option_c":"Option C"\} extended=true/.test(pc) && !/media_publish/.test(calls(pc))],
 ["poll test: ERROR is printed with Meta text and the exit code is not 0", process.argv[3]!=="0" && /poll test: FAIL\. status_code ERROR: Error: mock video problem/.test(pd) && !/media_publish/.test(calls(pd))],
 ["poll test: gives up after 24 checks (about 6 minutes) and exits not 0", process.argv[4]!=="0" && n(pe,/FB GET \/v25\.0\/FB-C\d+\?fields=status_code,status/g)===24 && /Not FINISHED after 24 checks/.test(pe) && !/media_publish/.test(calls(pe))],
 ["poll test: needs both Facebook values", process.argv[5]!=="0" && /IG_FB_ACCESS_TOKEN and IG_FB_USER_ID must both be set/.test(pf) && !/FB POST/.test(pf)],
 ["poll test: no token in any output", [pa,pb,pc,pd,pe,pf].every((t)=>!t.includes("fake-fb-token")&&!t.includes("fake-test-token")) && ![pb,pc,pd,pe].some((t)=>/FB-BODY auth=BAD|FB-AUTH BAD/.test(t))],
];
let bad=0;for(const [m,o] of checks){console.log((o?"ok   ":"FAIL ")+m);if(!o)bad++;}
if(bad){for(const x of ["pt-a","pt-b","pt-d"])console.log("----- "+x+"\n"+rd(x+".txt"));}
process.exit(bad?1:0);' "$TMP" "$PT_A" "$PT_D" "$PT_E" "$PT_F"
rm -rf "$TMP"
echo "reels:test passed"
