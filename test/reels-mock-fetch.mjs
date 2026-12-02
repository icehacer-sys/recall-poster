// Offline fake of the Instagram Graph API + public hosting for `npm run reels:test`.
// Every request is answered locally; anything unexpected throws, so the test can never
// reach Instagram or the internet.
const calls = [];
let container = 0;
globalThis.__reelCalls = calls;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  const method = init.method ?? "GET";
  // The Facebook Login host is tagged "FB " so tests can tell the two APIs apart; the Instagram Login host keeps today's format.
  calls.push(`${u.startsWith("https://graph.facebook.com/") ? "FB " : ""}${method} ${u.replace(/^https:\/\/[^/]+/, "")}`);
  const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
  // Fake Supabase Storage: uploads, deletes, and public HEADs for staged files.
  if (u.startsWith("https://sb.test/storage/v1/object/")) {
    const path = u.slice("https://sb.test/storage/v1/object/".length);
    if (method === "POST" && path.startsWith("ig-reel-staging/")) {
      globalThis.__staged = new Set([...(globalThis.__staged ?? []), decodeURIComponent(path.slice("ig-reel-staging/".length))]);
      return json({ Key: path });
    }
    if (method === "DELETE" && path === "ig-reel-staging") {
      const { prefixes } = JSON.parse(init.body);
      for (const p of prefixes) globalThis.__staged?.delete(p);
      return json(prefixes.map((name) => ({ name })));
    }
    if (method === "HEAD" && path.startsWith("public/ig-reel-staging/")) {
      const key = decodeURIComponent(path.slice("public/ig-reel-staging/".length));
      if (!globalThis.__staged?.has(key)) return new Response(null, { status: 400 });
      const size = key.endsWith(".mp4") ? process.env.MOCK_VIDEO_BYTES : "1000";
      return new Response(null, { status: 200, headers: { "content-length": size, "content-type": key.endsWith(".mp4") ? "video/mp4" : "image/jpeg" } });
    }
  }
  // Signed URLs to the private bucket (cloud mode): HEAD answers with the size, no key involved.
  if (u.startsWith("https://sb.test/storage/v1/object/sign/ig-reel-media/")) {
    if (method !== "HEAD" && method !== "GET") throw new Error(`mock: signed URL used with ${method}`);
    const size = u.includes(".mp4") ? process.env.MOCK_VIDEO_BYTES : "1000";
    return new Response(null, { status: 200, headers: { "content-length": size, "content-type": u.includes(".mp4") ? "video/mp4" : "image/jpeg" } });
  }
  if (u.startsWith("https://stage.test/")) {
    const size = u.endsWith(".mp4") ? process.env.MOCK_VIDEO_BYTES : "1000";
    return new Response(null, { status: 200, headers: { "content-length": size, "content-type": u.endsWith(".mp4") ? "video/mp4" : "image/jpeg" } });
  }
  // Fake Instagram API with Facebook Login (poll reels only). Never prints a token; logs only whether the header was right.
  if (u.startsWith("https://graph.facebook.com/v25.0/")) {
    const authOk = (init.headers?.Authorization ?? "") === "Bearer fake-fb-token" && !u.includes("fake-fb-token") && !String(init.body ?? "").includes("fake-fb-token");
    const path = u.slice("https://graph.facebook.com/v25.0".length);
    if (method === "POST" && path === "/17841433632292886/media") {
      const body = new URLSearchParams(init.body);
      calls.push(`FB-BODY auth=${authOk ? "header" : "BAD"} poll_attachment=${body.get("poll_attachment") ?? "-"} extended=${body.get("is_poll_duration_extended") ?? "-"} cover=${body.get("cover_url") ? "yes" : "no"} video=${body.get("video_url") ? "yes" : "no"} share=${body.get("share_to_feed")} caption1=${JSON.stringify((body.get("caption") ?? "").split("\n")[0])} captionLines=${(body.get("caption") ?? "").split("\n").length}`);
      if (process.env.MOCK_FB_CREATE_FAIL) return json({ error: { message: "mock poll create failure (Invalid parameter)" } }, 400);
      if (body.get("media_type") !== "REELS" || !body.get("video_url") || !body.get("poll_attachment")) return json({ error: { message: "bad params" } }, 400);
      return json({ id: `FB-C${++container}` });
    }
    if (method === "GET" && /^\/FB-C\d+\?fields=status_code(,status)?$/.test(path)) {
      calls.push(`FB-AUTH ${authOk ? "header" : "BAD"}`);
      const seq = (process.env.MOCK_FB_STATUS_SEQ ?? process.env.MOCK_FB_STATUS ?? "FINISHED").split(",");
      globalThis.__fbPolls = (globalThis.__fbPolls ?? 0) + 1;
      const code = seq[Math.min(globalThis.__fbPolls - 1, seq.length - 1)];
      return json(path.includes(",status") ? { status_code: code, status: code === "ERROR" ? "Error: mock video problem" : "mock status" } : { status_code: code });
    }
    if (method === "POST" && path === "/17841433632292886/media_publish") {
      calls.push(`FB-AUTH ${authOk ? "header" : "BAD"}`);
      if (process.env.MOCK_PUBLISH_FAIL) return json({ error: { message: "mock publish failure" } }, 500);
      return json({ id: "M-FB-1", ...(process.env.MOCK_ADDON ? { caption_add_on_attachment_status: process.env.MOCK_ADDON } : {}) });
    }
  }
  if (u.startsWith("https://graph.instagram.com/")) {
    if (u.includes("content_publishing_limit")) return json({ data: [{ quota_usage: 1 }] });
    if (u.includes("/me/media?") && method === "GET") return json({ data: JSON.parse(process.env.MOCK_IG_MEDIA ?? "[]") });
    if (u.endsWith("/me/media") && method === "POST") {
      const body = new URLSearchParams(init.body);
      calls.push(`IG-BODY poll_attachment=${body.get("poll_attachment") ?? "-"} caption1=${JSON.stringify((body.get("caption") ?? "").split("\n")[0])} captionLines=${(body.get("caption") ?? "").split("\n").length}`);
      if (body.get("media_type") !== "REELS" || !body.get("video_url")) return json({ error: { message: "bad params" } }, 400);
      return json({ id: `C${++container}` });
    }
    if (u.includes("fields=status_code")) return json({ status_code: process.env.MOCK_STATUS ?? "FINISHED" });
    if ((u.endsWith("/M-PUBLISHED-1/comments") || u.endsWith("/M-FB-1/comments")) && method === "POST") {
      const message = new URLSearchParams(init.body).get("message");
      if (!message) return json({ error: { message: "no message" } }, 400);
      if (process.env.MOCK_COMMENT_FAIL) {
        // Echo the text back in the error to prove the log never prints it.
        return json({ error: { message: `mock comment failure for ${message}` } }, Number(process.env.MOCK_COMMENT_FAIL));
      }
      return json({ id: "COMMENT-1" });
    }
    if (u.endsWith("/me/media_publish")) {
      if (process.env.MOCK_PUBLISH_FAIL) return json({ error: { message: "mock publish failure" } }, 500);
      return json({ id: "M-PUBLISHED-1" });
    }
  }
  throw new Error(`mock: unexpected request ${method} ${u}`);
};
process.on("exit", () => console.log("MOCK CALLS:\n  " + calls.join("\n  ")));
