// Thin wrapper around the Facebook Graph API. Kept isolated from the route
// handlers so the publish logic and its failure modes are easy to test/read
// in one place.

const GRAPH_VERSION = "v21.0";

export class FacebookError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "FacebookError";
    this.details = details;
  }
}

function assertConfigured(env) {
  if (!env.FB_PAGE_ID || !env.FB_PAGE_ACCESS_TOKEN) {
    throw new FacebookError(
      "Facebook is not configured yet. Set FB_PAGE_ID and FB_PAGE_ACCESS_TOKEN " +
        "(see FACEBOOK_SETUP.md) with `wrangler secret put`."
    );
  }
}

// Publishes a text-only post to the Page feed.
async function publishFeedPost(env, message) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.FB_PAGE_ID}/feed`;
  const body = new URLSearchParams({
    message,
    access_token: env.FB_PAGE_ACCESS_TOKEN,
  });
  const res = await fetch(url, { method: "POST", body });
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new FacebookError(json.error?.message || "Facebook feed post failed", json.error);
  }
  return json.id; // post id
}

// Publishes a photo (with caption) using raw image bytes — no public image
// URL required, so it works even before R2 public buckets are set up.
async function publishPhotoPost(env, imageBytes, contentType, caption) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.FB_PAGE_ID}/photos`;
  const form = new FormData();
  form.set("caption", caption || "");
  form.set("access_token", env.FB_PAGE_ACCESS_TOKEN);
  form.set("published", "true");
  form.set("source", new Blob([imageBytes], { type: contentType || "image/jpeg" }), "image.jpg");

  const res = await fetch(url, { method: "POST", body: form });
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new FacebookError(json.error?.message || "Facebook photo post failed", json.error);
  }
  return json.post_id || json.id;
}

// Uploads one photo WITHOUT publishing it and returns its media id. This is
// the first half of a multi-photo post — the ids get attached to a feed post.
async function uploadUnpublishedPhoto(env, imageBytes, contentType) {
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.FB_PAGE_ID}/photos`;
  const form = new FormData();
  form.set("access_token", env.FB_PAGE_ACCESS_TOKEN);
  form.set("published", "false");
  form.set("source", new Blob([imageBytes], { type: contentType || "image/jpeg" }), "image.jpg");

  const res = await fetch(url, { method: "POST", body: form });
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new FacebookError(json.error?.message || "Facebook photo upload failed", json.error);
  }
  return json.id;
}

// One feed post carrying several photos. Facebook has no single-call form for
// this: each photo is uploaded unpublished first, then referenced by id.
async function publishMultiPhotoPost(env, images, caption) {
  const mediaIds = [];
  for (const img of images) {
    mediaIds.push(await uploadUnpublishedPhoto(env, img.bytes, img.contentType));
  }

  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.FB_PAGE_ID}/feed`;
  const body = new URLSearchParams({ message: caption, access_token: env.FB_PAGE_ACCESS_TOKEN });
  mediaIds.forEach((id, i) => body.set(`attached_media[${i}]`, JSON.stringify({ media_fbid: id })));

  const res = await fetch(url, { method: "POST", body });
  const json = await res.json();
  if (!res.ok || json.error) {
    throw new FacebookError(json.error?.message || "Facebook multi-photo post failed", json.error);
  }
  return json.id;
}

// High-level entry point used by the publish route.
// `images` (array of {bytes, contentType}) takes precedence; `imageBytes` is
// the legacy single-image path kept for older rows.
export async function publishToFacebook(env, { caption, hashtags, imageBytes, contentType, images }) {
  assertConfigured(env);
  const fullCaption = [caption, hashtags].filter(Boolean).join("\n\n");

  if (images && images.length > 1) {
    return await publishMultiPhotoPost(env, images, fullCaption);
  }
  if (images && images.length === 1) {
    return await publishPhotoPost(env, images[0].bytes, images[0].contentType, fullCaption);
  }
  if (imageBytes) {
    return await publishPhotoPost(env, imageBytes, contentType, fullCaption);
  }
  return await publishFeedPost(env, fullCaption);
}

// Cheap connectivity/token check used by the dashboard's status badge.
export async function checkFacebookStatus(env) {
  if (!env.FB_PAGE_ID || !env.FB_PAGE_ACCESS_TOKEN) {
    return { configured: false, ok: false, message: "FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN not set" };
  }
  const url = `https://graph.facebook.com/${GRAPH_VERSION}/${env.FB_PAGE_ID}?fields=name&access_token=${encodeURIComponent(
    env.FB_PAGE_ACCESS_TOKEN
  )}`;
  try {
    const res = await fetch(url);
    const json = await res.json();
    if (!res.ok || json.error) {
      return { configured: true, ok: false, message: json.error?.message || "Token check failed" };
    }
    return { configured: true, ok: true, message: `Connected to Page "${json.name}"` };
  } catch (err) {
    return { configured: true, ok: false, message: String(err) };
  }
}
