// Instagram publishing client. Posts a carousel (or single image) via the
// Instagram Graph API:
//   1. create an item container per image, and wait for each to be FINISHED
//   2. create the carousel container referencing the item ids
//   3. poll the carousel container until status_code === "FINISHED"
//   4. media_publish the container -> published media id
//
// Reused from the proven xray-poster, hardened: child containers are polled before the
// carousel is assembled, the polling budget is larger (remote image fetches can be slow),
// and the access token is sent only via the Authorization header (never in the URL).
//
// Slide image URLs MUST be public at publish time (Meta fetches them server-side).

import { config, requireEnv } from "./config.js";
import { secretEnv } from "./env-guard.js";

// ~2 minutes of polling: remote raw.githubusercontent.com fetches of 6 images can be slow.
const STATUS_TRIES = 30;
const STATUS_DELAY_MS = 4000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Which Graph API a call goes to. "ig" = Instagram Login (graph.instagram.com, IG_ACCESS_TOKEN, /me/...), the path
 * every post used before polls. "fb" = Instagram API with Facebook Login (graph.facebook.com, IG_FB_ACCESS_TOKEN,
 * /<IG_FB_USER_ID>/...), the only API that accepts poll_attachment. The token is only ever sent in the Authorization header.
 */
export type GraphApi = "ig" | "fb";

/** True when both Facebook Login values are set (a bad token character counts as not set; the reel still posts on "ig"). */
export function fbConfigured(): boolean {
  try {
    return secretEnv("IG_FB_ACCESS_TOKEN") !== "" && (process.env.IG_FB_USER_ID ?? "").trim() !== "";
  } catch {
    return false;
  }
}

function target(api: GraphApi, path: string): { url: string; token: string } {
  if (api === "ig") return { url: `${config.igBase}${path}`, token: requireEnv("IG_ACCESS_TOKEN") };
  const id = (process.env.IG_FB_USER_ID ?? "").trim();
  if (!id) throw new Error("Missing required env var IG_FB_USER_ID.");
  return { url: `${config.igFbBase}${path.replace(/^\/me(?=\/|$)/, `/${encodeURIComponent(id)}`)}`, token: requireEnv("IG_FB_ACCESS_TOKEN") };
}

const apiLabel = (api: GraphApi) => (api === "fb" ? "Instagram (Facebook Login)" : "Instagram");

/** POST a form-encoded body to the IG Graph API and return the parsed JSON. */
async function igPost(path: string, params: Record<string, string>, api: GraphApi = "ig"): Promise<any> {
  const t = target(api, path);
  const res = await fetch(t.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${t.token}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(params).toString(),
    ...(api === "fb" ? { signal: AbortSignal.timeout(60_000) } : {}),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${apiLabel(api)} POST ${path} returned non-JSON (${res.status}): ${text}`);
  }
  if (!res.ok || json?.error) {
    throw new Error(`${apiLabel(api)} POST ${path} failed (${res.status}): ${json?.error?.message ?? text}`);
  }
  return json;
}

/** GET from the IG Graph API (Authorization header only) and return the parsed JSON. */
async function igGet(path: string, api: GraphApi = "ig"): Promise<any> {
  const t = target(api, path);
  const res = await fetch(t.url, {
    headers: { Authorization: `Bearer ${t.token}` },
    ...(api === "fb" ? { signal: AbortSignal.timeout(60_000) } : {}),
  });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${apiLabel(api)} GET ${path} returned non-JSON (${res.status}): ${text}`);
  }
  if (!res.ok || json?.error) {
    throw new Error(`${apiLabel(api)} GET ${path} failed (${res.status}): ${json?.error?.message ?? text}`);
  }
  return json;
}

/** Poll a container until it reports FINISHED, throwing on ERROR/EXPIRED/timeout. */
async function waitForContainer(containerId: string, tries = STATUS_TRIES, delayMs = STATUS_DELAY_MS, api: GraphApi = "ig"): Promise<void> {
  for (let i = 0; i < tries; i++) {
    const { status_code } = await igGet(`/${containerId}?fields=status_code`, api);
    if (status_code === "FINISHED") return;
    if (status_code === "ERROR" || status_code === "EXPIRED") {
      throw new Error(`Instagram container ${containerId} status ${status_code}`);
    }
    await sleep(delayMs);
  }
  throw new Error(`Instagram container ${containerId} not FINISHED after ${tries} tries`);
}

/** Publish a finished container and return the published media id. */
async function publishContainer(containerId: string): Promise<string> {
  await waitForContainer(containerId);
  const { id } = await igPost("/me/media_publish", { creation_id: containerId });
  return id;
}

/**
 * Publish a carousel post. Creates an item container per image (waiting for each to be ready),
 * then a CAROUSEL container referencing them, polls until ready, and publishes. Returns the id.
 */
export async function publishCarousel(imageUrls: string[], caption: string): Promise<string> {
  if (imageUrls.length < 2) {
    throw new Error(`publishCarousel needs 2-10 images, got ${imageUrls.length}`);
  }
  if (imageUrls.length > 10) {
    throw new Error(`publishCarousel accepts at most 10 images, got ${imageUrls.length}`);
  }
  const childIds: string[] = [];
  for (const image_url of imageUrls) {
    const { id } = await igPost("/me/media", { image_url, is_carousel_item: "true" });
    await waitForContainer(id); // each child must finish fetching its image before we reference it
    childIds.push(id);
  }
  const { id: containerId } = await igPost("/me/media", {
    media_type: "CAROUSEL",
    children: childIds.join(","),
    caption,
  });
  return publishContainer(containerId);
}

/** Publish a single image post (no carousel). Returns the published media id. */
export async function publishImage(imageUrl: string, caption: string): Promise<string> {
  const { id: containerId } = await igPost("/me/media", { image_url: imageUrl, caption });
  return publishContainer(containerId);
}

// ---------------------------------------------------------------------------
// Reels. A REELS container fetches the video from a public video_url (Meta does the
// download server-side), so the file must be reachable when the container is created.
// Video processing is slower than images: poll every 15 s for up to 10 minutes.

const REEL_STATUS_TRIES = 40;
const REEL_STATUS_DELAY_MS = 15_000;

/** The exact form fields sent to POST /me/media for a reel. Printed verbatim by the dry run. */
export interface ReelContainerParams {
  media_type: "REELS";
  video_url: string;
  caption: string;
  share_to_feed: "true" | "false";
  /** "true" = Instagram's AI label. Meta accepts it on both the Instagram and the Facebook login. */
  is_ai_generated?: "true";
  cover_url?: string;
  thumb_offset?: string;
  /** Trial reel: JSON, e.g. {"graduation_strategy":"MANUAL"}. */
  trial_params?: string;
  /** Poll caption add-on, JSON {"option_a":..,"option_b":..}. Facebook Login API only. The caption is the poll question. */
  poll_attachment?: string;
  /** "true" = the poll runs longer than 3 days. Only with poll_attachment. */
  is_poll_duration_extended?: "true";
}

/** Create a REELS container and return its id (does not publish). */
export async function createReelContainer(params: ReelContainerParams, api: GraphApi = "ig"): Promise<string> {
  const body: Record<string, string> = {};
  for (const [k, v] of Object.entries(params)) if (v != null && v !== "") body[k] = String(v);
  const { id } = await igPost("/me/media", body, api);
  return id;
}

/** Current status_code of a container (IN_PROGRESS | FINISHED | PUBLISHED | ERROR | EXPIRED). */
export async function containerStatus(containerId: string, api: GraphApi = "ig"): Promise<string> {
  const { status_code } = await igGet(`/${containerId}?fields=status_code`, api);
  return String(status_code ?? "");
}

/** status_code plus Meta's human-readable `status` text (the error detail on ERROR). Used by the poll test. */
export async function containerStatusDetail(containerId: string, api: GraphApi = "ig"): Promise<{ status_code: string; status?: string }> {
  // Some container types reject the `status` field. On any error retry with status_code alone before the caller reports FAIL.
  const j = await igGet(`/${containerId}?fields=status_code,status`, api).catch(() => igGet(`/${containerId}?fields=status_code`, api));
  return { status_code: String(j?.status_code ?? ""), ...(j?.status != null ? { status: String(j.status) } : {}) };
}

/** What media_publish returned: the media id, and Meta's poll verdict when a caption add-on was attached. */
export interface PublishResult {
  id: string;
  captionAddOnStatus?: string;
}

async function publishRaw(containerId: string, api: GraphApi): Promise<PublishResult> {
  const j = await igPost("/me/media_publish", { creation_id: containerId }, api);
  const s = j?.caption_add_on_attachment_status;
  return { id: j.id, ...(s != null && s !== "" ? { captionAddOnStatus: String(s) } : {}) };
}

/** Wait for a reel container to finish processing, then media_publish it. Returns the media id and any add-on status. */
export async function publishReelContainerEx(containerId: string, api: GraphApi = "ig"): Promise<PublishResult> {
  await waitForContainer(containerId, REEL_STATUS_TRIES, REEL_STATUS_DELAY_MS, api);
  return publishRaw(containerId, api);
}

/** Wait for a reel container to finish processing, then media_publish it. Returns the media id. */
export async function publishReelContainer(containerId: string, api: GraphApi = "ig"): Promise<string> {
  return (await publishReelContainerEx(containerId, api)).id;
}

/** Poll a reel container until FINISHED (throws on ERROR, EXPIRED, or timeout). Used by exact-minute posting. */
export async function waitReelContainer(containerId: string, api: GraphApi = "ig"): Promise<void> {
  await waitForContainer(containerId, REEL_STATUS_TRIES, REEL_STATUS_DELAY_MS, api);
}

/** media_publish a container that is already FINISHED, with no status poll first (exact-minute posting). */
export async function publishFinishedReelEx(containerId: string, api: GraphApi = "ig"): Promise<PublishResult> {
  return publishRaw(containerId, api);
}

/** media_publish a container that is already FINISHED, with no status poll first (exact-minute posting). */
export async function publishFinishedReel(containerId: string, api: GraphApi = "ig"): Promise<string> {
  return (await publishFinishedReelEx(containerId, api)).id;
}

/** Posts used in the current 24 h window, so a publish never runs into the API cap blind. */
export async function publishingQuotaUsage(): Promise<number | null> {
  try {
    const json = await igGet("/me/content_publishing_limit?fields=quota_usage");
    const usage = json?.data?.[0]?.quota_usage;
    return typeof usage === "number" ? usage : null;
  } catch {
    return null;
  }
}

/** Recent media on the account (newest first), used to spot a reel that is already live. */
export async function recentMedia(): Promise<Array<{ id: string; caption?: string; timestamp?: string; permalink?: string; media_product_type?: string }>> {
  const json = await igGet("/me/media?fields=id,caption,timestamp,permalink,media_product_type&limit=25");
  return Array.isArray(json?.data) ? json.data : [];
}

/**
 * Post a top-level comment on a published media item (used for a reel's first comment).
 * Same host, API version, and token as the publish calls. Never put the comment text in an error:
 * the thrown message carries the HTTP status and Meta's error message only, with any echo of the text removed.
 */
export async function postMediaComment(mediaId: string, message: string): Promise<{ id: string }> {
  const res = await fetch(`${config.igBase}/${encodeURIComponent(mediaId)}/comments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${requireEnv("IG_ACCESS_TOKEN")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ message }).toString(),
  });
  const text = await res.text();
  let json: any = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    /* non-JSON body: reported by status only */
  }
  if (!res.ok || json?.error || !json?.id) {
    const detail = String(json?.error?.message ?? "no detail").split(message).join("<comment>").slice(0, 200);
    const err = new Error(`comment failed (HTTP ${res.status}): ${detail}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return { id: String(json.id) };
}
