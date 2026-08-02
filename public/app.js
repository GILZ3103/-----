const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

let currentStatusFilter = "";
let pendingImageFile = null;

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("err", isError);
  toast.classList.remove("hidden");
  clearTimeout(showToast._t);
  // Longer messages need more than a glance to read — scale with length
  // instead of cutting off mid-sentence at a fixed 3.5s.
  const duration = Math.min(7000, Math.max(3500, message.length * 60));
  showToast._t = setTimeout(() => toast.classList.add("hidden"), duration);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: options.body instanceof FormData ? undefined : { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (res.status === 401) {
    showApp(false);
    throw new Error("Not authenticated");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// ---------------- Auth ----------------

function showApp(loggedIn) {
  $("#login-screen").classList.toggle("hidden", loggedIn);
  $("#app-screen").classList.toggle("hidden", !loggedIn);
  if (loggedIn) {
    loadFacebookStatus();
    loadPauseBanner();
    loadGroupQueue();
    showView("dashboard");
  }
}

// ---------------- View router ----------------
//
// One place that owns which view is visible. This replaces three independent
// toggle handlers that disagreed about which siblings to hide — Photos and
// Groups could end up open at once, with the post list showing underneath.

const VIEWS = {
  dashboard: { el: "#dashboard-view", load: () => loadDashboard() },
  posts: { el: "#posts-view", load: () => loadPosts() },
  photos: { el: "#photos-view", load: () => loadFolders() },
  groups: { el: "#groups-view", load: () => loadGroupsView() },
  aihub: { el: "#aihub-view", load: () => loadAiHub() },
  activity: { el: "#activity-view", load: () => loadActivity() },
};

let currentView = "dashboard";

function showView(name) {
  if (!VIEWS[name]) name = "dashboard";
  currentView = name;
  for (const [key, v] of Object.entries(VIEWS)) {
    $(v.el).classList.toggle("hidden", key !== name);
  }
  $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  VIEWS[name].load();
}

$$(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => showView(btn.dataset.view));
});

// Dashboard tiles jump straight to the thing they count.
$$(".tile").forEach((tile) => {
  tile.addEventListener("click", () => {
    const status = tile.dataset.status;
    if (status !== undefined) {
      currentStatusFilter = status;
      $$("#post-filters .filter-btn").forEach((b) => b.classList.toggle("active", b.dataset.status === status));
    }
    showView(tile.dataset.goto);
  });
});

// ---------------- Dashboard ----------------

async function loadDashboard() {
  try {
    const d = await api("/api/dashboard");
    $("#t-pending").textContent = d.pending_review;
    $("#t-approved").textContent = d.approved_waiting;
    $("#t-groups").textContent = d.groups_queued;
    $("#t-failed").textContent = d.failed;
    $("#t-prompts").textContent = d.prompts_due ?? 0;
    $(".tile-review").classList.toggle("dim", !d.prompts_due);
    $(".tile-warn").classList.toggle("dim", d.failed === 0);

    updatePostsCount(d.pending_review);
    updateGroupsCount(d.groups_queued);

    $("#d-folder").textContent = d.active_folder?.name || "None in rotation";
    $("#d-folder-sub").textContent = !d.active_folder
      ? "Tick a folder in Photos to start the rotation"
      : d.folder_pending
        ? "starts with the next post"
        : d.days_until_rotation === 0
          ? "switches on the next run"
          : `switches in ${d.days_until_rotation} day${d.days_until_rotation === 1 ? "" : "s"}`;

    $("#d-campaign").textContent = d.active_campaign?.name || "None running";
    $("#d-campaign-sub").textContent = d.active_campaign
      ? `until ${d.active_campaign.ends_on}`
      : "Posts use your default voice";

    renderSetup(d.setup);
  } catch (err) {
    showToast(err.message, true);
  }
}

// Only shown while something is genuinely missing — this is the setup flow.
function renderSetup(setup) {
  const steps = [
    { done: setup.brand_voice, label: "Write your brand voice", go: "aihub" },
    { done: setup.folders, label: "Create a photo folder and tick it into rotation", go: "photos" },
    { done: setup.photos, label: "Upload product photos", go: "photos" },
  ].filter((s) => !s.done);

  const card = $("#setup-card");
  card.classList.toggle("hidden", steps.length === 0);
  if (steps.length === 0) return;

  $("#setup-steps").innerHTML = steps
    .map((s, i) => `<li><button class="linkish" id="setup-${i}">${escapeHtml(s.label)}</button></li>`)
    .join("");
  steps.forEach((s, i) => $(`#setup-${i}`)?.addEventListener("click", () => showView(s.go)));
}

function updatePostsCount(n) {
  const pill = $("#posts-count");
  pill.textContent = n;
  pill.classList.toggle("hidden", !n);
}

async function checkSession() {
  try {
    const { authenticated } = await fetch("/api/session").then((r) => r.json());
    showApp(!!authenticated);
  } catch {
    showApp(false);
  }
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const password = $("#login-password").value;
  $("#login-error").textContent = "";
  try {
    await api("/api/login", { method: "POST", body: JSON.stringify({ password }) });
    $("#login-password").value = "";
    showApp(true);
  } catch (err) {
    $("#login-error").textContent = err.message;
  }
});

$("#logout-btn").addEventListener("click", async () => {
  await api("/api/logout", { method: "POST" }).catch(() => {});
  showApp(false);
});

// ---------------- Facebook status ----------------

async function loadFacebookStatus() {
  const badge = $("#fb-status");
  try {
    const status = await api("/api/facebook/status");
    badge.textContent = status.ok ? `✓ ${status.message}` : `✗ ${status.message}`;
    badge.classList.toggle("ok", status.ok);
    badge.classList.toggle("err", !status.ok);
  } catch (err) {
    badge.textContent = "✗ Could not reach backend";
    badge.classList.add("err");
  }
}

// ---------------- Posts list ----------------

function statusPill(status) {
  return `<span class="status-pill status-${status}">${status.replace("_", " ")}</span>`;
}

function renderPosts(posts) {
  const list = $("#posts-list");
  if (posts.length === 0) {
    list.innerHTML = `<div class="empty-state">No posts here yet.</div>`;
    return;
  }
  list.innerHTML = posts.map((p) => postCardHtml(p)).join("");

  posts.forEach((p) => {
    $(`#edit-${p.id}`)?.addEventListener("click", () => openModal(p));
    $(`#publish-${p.id}`)?.addEventListener("click", () => publishPost(p.id, p.status));
    $(`#delete-${p.id}`)?.addEventListener("click", () => deletePost(p.id));
    $(`#approve-${p.id}`)?.addEventListener("click", () => approvePost(p.id));
    $(`#reject-${p.id}`)?.addEventListener("click", () => rejectPost(p.id));
    $(`#reopen-${p.id}`)?.addEventListener("click", () => reopenPost(p.id));
  });
  $$("[data-goto-groups]").forEach((btn) => btn.addEventListener("click", () => showView("groups")));
}

function postCardHtml(p) {
  const canEdit = !p.fb_post_id;
  const canPublish = !p.fb_post_id && ["approved", "failed"].includes(p.status);
  const canApprove = ["draft", "pending_review"].includes(p.status);
  // Rejecting used to be a dead end — the copy was stuck and unusable.
  const canReopen = !p.fb_post_id && ["rejected", "failed"].includes(p.status);
  const canReject = ["draft", "pending_review", "approved"].includes(p.status);
  const media = p.media || [];
  const img = media.length
    ? `<div class="post-media">${media
        .map(
          (m) =>
            `<figure><img src="/api/images/${encodeURIComponent(m.r2_key)}" alt="" /><figcaption class="muted">${m.kind}</figcaption></figure>`
        )
        .join("")}</div>`
    : p.image_url
      ? `<img src="/api/images/${encodeURIComponent(p.image_url)}" alt="" />`
      : `<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3C/svg%3E" alt="" />`;
  return `
    <div class="post-card" data-id="${p.id}">
      ${img}
      <div class="post-body">
        <div class="post-meta">
          ${statusPill(p.status)}
          <span class="muted">#${p.id}</span>
          <span class="muted">${escapeHtml(p.content_type || "")}</span>
          <span class="muted">${new Date(p.scheduled_for).toLocaleString()}</span>
        </div>
        <h3>${escapeHtml(p.headline || "(no headline)")}</h3>
        <p>${escapeHtml(p.caption || p.subtext || "")}</p>
        ${p.status === "pending_review" && p.auto_approve_at ? `<p class="muted">Auto-approves at ${new Date(p.auto_approve_at).toLocaleString()}</p>` : ""}
        ${p.last_error ? `<p class="error">Last error: ${escapeHtml(p.last_error)}</p>` : ""}
        ${p.rejected_reason ? `<p class="error">Rejected: ${escapeHtml(p.rejected_reason)}</p>` : ""}
        ${p.fb_post_id ? `<p class="muted">Facebook post id: ${escapeHtml(p.fb_post_id)} · <button class="linkish" data-goto-groups="1">paste into your groups →</button></p>` : ""}
        <div class="post-actions">
          ${canReopen ? `<button id="reopen-${p.id}">Reopen &amp; edit</button>` : ""}
          ${canApprove ? `<button id="approve-${p.id}">Approve</button>` : ""}
          ${canReject ? `<button class="secondary danger" id="reject-${p.id}">Reject</button>` : ""}
          ${canEdit ? `<button class="secondary" id="edit-${p.id}">Edit</button>` : ""}
          ${canPublish ? `<button id="publish-${p.id}">Post to Facebook now</button>` : ""}
          ${canEdit ? `<button class="secondary danger" id="delete-${p.id}">Delete</button>` : ""}
        </div>
      </div>
    </div>`;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

async function loadPosts() {
  try {
    const path = currentStatusFilter ? `/api/posts?status=${encodeURIComponent(currentStatusFilter)}` : "/api/posts";
    const posts = await api(path);
    renderPosts(posts);
  } catch (err) {
    showToast(err.message, true);
  }
}

$$("#post-filters .filter-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    $$("#post-filters .filter-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    currentStatusFilter = btn.dataset.status;
    loadPosts();
  });
});

async function publishPost(id, status) {
  if (!confirm("Publish this post to your Facebook Page right now?")) return;
  try {
    const force = status !== "approved";
    await api(`/api/posts/${id}/publish`, { method: "POST", body: JSON.stringify({ force }) });
    showToast("Published to Facebook.");
  } catch (err) {
    showToast(`Publish failed: ${err.message}`, true);
  } finally {
    loadPosts();
  }
}

async function approvePost(id) {
  try {
    await api(`/api/posts/${id}/approve`, { method: "POST" });
    // Approving only changes status — the Page publish AND the group queueing
    // both happen on the next cron tick (every 5 min), not instantly. Saying
    // so here is the fix for "I approved it, now what?" — the group step is a
    // separate console (Groups), not a button on this card.
    showToast("Approved — publishes within 5 min, and queues to your groups too. Check Groups to paste it in.");
    loadPosts();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function rejectPost(id) {
  const reason = prompt("Reason for rejecting this post (optional):") || "";
  try {
    await api(`/api/posts/${id}/reject`, { method: "POST", body: JSON.stringify({ reason }) });
    showToast("Rejected.");
    loadPosts();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function reopenPost(id) {
  try {
    await api(`/api/posts/${id}/reopen`, { method: "POST" });
    showToast("Back in review — edit it, then approve.");
    loadPosts();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deletePost(id) {
  if (!confirm("Delete this draft post?")) return;
  try {
    await api(`/api/posts/${id}`, { method: "DELETE" });
    showToast("Deleted.");
    loadPosts();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------- New / edit modal ----------------

function toDatetimeLocalValue(isoString) {
  const d = new Date(isoString);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openModal(post = null) {
  $("#modal-title").textContent = post ? `Edit post #${post.id}` : "New Post";
  $("#post-id").value = post?.id || "";
  $("#f-headline").value = post?.headline || "";
  $("#f-subtext").value = post?.subtext || "";
  $("#f-caption").value = post?.caption || "";
  $("#f-hashtags").value = post?.hashtags || "";
  $("#f-scheduled-for").value = post?.scheduled_for ? toDatetimeLocalValue(post.scheduled_for) : "";
  $("#f-content-type").value = post?.content_type || "promo";
  $("#f-image").value = "";
  $("#form-error").textContent = "";
  pendingImageFile = null;
  $("#image-preview").innerHTML = post?.image_url
    ? `<img src="/api/images/${encodeURIComponent(post.image_url)}" alt="" />`
    : "";
  $("#post-modal").classList.remove("hidden");
}

function closeModal() {
  $("#post-modal").classList.add("hidden");
}

$("#new-post-btn").addEventListener("click", () => openModal());
$("#modal-cancel").addEventListener("click", closeModal);

$("#f-image").addEventListener("change", (e) => {
  pendingImageFile = e.target.files[0] || null;
  if (pendingImageFile) {
    $("#image-preview").innerHTML = `<img src="${URL.createObjectURL(pendingImageFile)}" alt="" />`;
  }
});

$("#post-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#post-id").value;
  const payload = {
    headline: $("#f-headline").value.trim(),
    subtext: $("#f-subtext").value.trim(),
    caption: $("#f-caption").value.trim(),
    hashtags: $("#f-hashtags").value.trim(),
    content_type: $("#f-content-type").value,
  };
  const scheduledForValue = $("#f-scheduled-for").value;
  if (scheduledForValue) {
    payload.scheduled_for = new Date(scheduledForValue).toISOString();
  }
  $("#form-error").textContent = "";

  try {
    let post;
    if (id) {
      post = await api(`/api/posts/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      post = await api("/api/posts", { method: "POST", body: JSON.stringify(payload) });
    }

    if (pendingImageFile) {
      const fd = new FormData();
      fd.set("image", pendingImageFile);
      await fetch(`/api/posts/${post.id}/image`, { method: "POST", body: fd }).then(async (r) => {
        if (!r.ok) {
          const d = await r.json().catch(() => ({}));
          throw new Error(d.error || "Image upload failed");
        }
      });
    }

    closeModal();
    showToast("Saved.");
    loadPosts();
  } catch (err) {
    $("#form-error").textContent = err.message;
  }
});

// ---------------- Activity ----------------

// Activity is a router view now — see showView().

// A glyph scans faster than a word down a long log.
function statusIcon(status) {
  const map = {
    ok: ["\u2713", "ok", "Succeeded"],
    error: ["\u2715", "err", "Failed"],
    noop: ["\u2013", "noop", "Nothing to do"],
  };
  const [glyph, cls, label] = map[status] || ["\u2022", "noop", status];
  return `<span class="act-icon act-${cls}" title="${label}" aria-label="${label}">${glyph}</span>`;
}

async function loadActivity() {
  try {
    const rows = await api("/api/run-log");
    const tbody = $("#activity-table tbody");
    tbody.innerHTML = rows
      .map(
        (r) => `
      <tr class="${r.message && r.message.startsWith("ALERT:") ? "alert-row" : ""}">
        <td>${new Date(r.created_at).toLocaleString()}</td>
        <td>${escapeHtml(r.run_type)}</td>
        <td>${r.post_id ?? ""}</td>
        <td>${statusIcon(r.status)}</td>
        <td>${escapeHtml(r.message || "")}</td>
      </tr>`
      )
      .join("");
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------- Generate ----------------

$("#generate-btn").addEventListener("click", async () => {
  const btn = $("#generate-btn");
  btn.disabled = true;
  btn.textContent = "Generating…";
  try {
    const result = await api("/api/generate", { method: "POST" });
    showToast(`Generated: ${result.headline || "new post"}`);
    loadPosts();
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "✨ Generate";
  }
});

// ---------------- Product photo library ----------------

// ---------------- Photo folders ----------------

let openFolder = null; // null = showing the folder list

function showFolderList() {
  openFolder = null;
  $("#folder-list-pane").classList.remove("hidden");
  $("#folder-detail-pane").classList.add("hidden");
  loadFolders();
}

$("#folder-back").addEventListener("click", showFolderList);

async function loadFolders() {
  if (openFolder) return loadFolderPhotos(openFolder);
  $("#folder-list-pane").classList.remove("hidden");
  $("#folder-detail-pane").classList.add("hidden");
  try {
    const [folders, settings] = await Promise.all([api("/api/folders"), api("/api/settings")]);
    $("#rot-days").textContent = settings.folder_rotation_days || "14";
    const grid = $("#folder-grid");
    if (folders.length === 0) {
      grid.innerHTML = `<div class="empty-state">No folders yet. Create one, upload photos into it, then tick it into rotation.</div>`;
      return;
    }
    grid.innerHTML = folders
      .map(
        (f) => `
      <div class="folder-card${f.is_rotation_active ? " folder-active" : ""}">
        ${f.is_rotation_active ? '<span class="folder-badge">In rotation now</span>' : ""}
        <label class="folder-tick">
          <input type="checkbox" id="fo-tick-${f.id}" ${f.is_enrolled ? "checked" : ""} />
          <span>Use in rotation</span>
        </label>
        <button class="folder-open" id="fo-open-${f.id}">
          <strong>${escapeHtml(f.name)}</strong>
          <span class="muted">${f.photo_count ? `${f.photo_count} photo${f.photo_count === 1 ? "" : "s"} — open` : "Empty — click to add photos"}</span>
        </button>
        ${f.photo_count > 0 && f.photo_count < 6 ? `<div class="folder-warn">Only ${f.photo_count} — posts will repeat</div>` : ""}
        <div class="folder-voice muted">${f.brand_voice ? 'own voice' : 'default voice'}</div>
        ${f.prompt_due ? '<div class="folder-review">Image prompt needs review</div>' : ""}
        <div class="folder-actions">
          <button class="secondary${f.prompt_due ? " attention" : ""}" id="fo-prompt-${f.id}">Image prompt</button>
          <button class="secondary" id="fo-edit-${f.id}">Edit</button>
          <button class="secondary danger" id="fo-del-${f.id}">Delete</button>
        </div>
      </div>`
      )
      .join("");

    folders.forEach((f) => {
      $(`#fo-open-${f.id}`)?.addEventListener("click", () => openFolderDetail(f));
      $(`#fo-prompt-${f.id}`)?.addEventListener("click", () => openPromptModal(f.id));
      $(`#fo-edit-${f.id}`)?.addEventListener("click", () => openFolderModal(f));
      $(`#fo-del-${f.id}`)?.addEventListener("click", () => deleteFolder(f));
      $(`#fo-tick-${f.id}`)?.addEventListener("change", async (e) => {
        try {
          await api(`/api/folders/${f.id}`, { method: "PUT", body: JSON.stringify({ is_enrolled: e.target.checked }) });
          showToast(e.target.checked ? `"${f.name}" is in the rotation.` : `"${f.name}" removed from the rotation.`);
          loadFolders();
        } catch (err) {
          e.target.checked = !e.target.checked;
          showToast(err.message, true);
        }
      });
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

function openFolderDetail(folder) {
  openFolder = folder;
  $("#folder-list-pane").classList.add("hidden");
  $("#folder-detail-pane").classList.remove("hidden");
  $("#folder-title").textContent = folder.name;
  $("#folder-desc").textContent = folder.description || "";
  loadFolderPhotos(folder);
}

function openFolderModal(folder = null) {
  $("#folder-modal-title").textContent = folder ? `Edit ${folder.name}` : "New folder";
  $("#folder-id").value = folder?.id || "";
  $("#fo-name").value = folder?.name || "";
  $("#fo-desc").value = folder?.description || "";
  $("#fo-voice").value = folder?.brand_voice || "";
  $("#fo-enrolled").checked = folder ? !!folder.is_enrolled : true;
  $("#folder-error").textContent = "";
  $("#folder-modal").classList.remove("hidden");
}

$("#new-folder-btn").addEventListener("click", () => openFolderModal());
$("#folder-cancel").addEventListener("click", () => $("#folder-modal").classList.add("hidden"));

$("#folder-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#folder-id").value;
  const payload = {
    name: $("#fo-name").value.trim(),
    description: $("#fo-desc").value.trim() || null,
    brand_voice: $("#fo-voice").value.trim() || null,
    is_enrolled: $("#fo-enrolled").checked,
  };
  $("#folder-error").textContent = "";
  try {
    if (id) {
      await api(`/api/folders/${id}`, { method: "PUT", body: JSON.stringify(payload) });
      $("#folder-modal").classList.add("hidden");
      showToast("Folder saved.");
      showFolderList();
    } else {
      // Drop straight into the new folder. Returning to the list left people
      // stuck: "+ Add photos" only exists inside a folder, and nothing said so.
      const created = await api("/api/folders", { method: "POST", body: JSON.stringify(payload) });
      $("#folder-modal").classList.add("hidden");
      showToast(`"${created.name}" created — add photos to it now.`);
      openFolderDetail(created);
    }
  } catch (err) {
    $("#folder-error").textContent = err.message;
  }
});

async function deleteFolder(folder) {
  if (!confirm(`Delete "${folder.name}"?`)) return;
  try {
    await api(`/api/folders/${folder.id}`, { method: "DELETE" });
    showToast("Folder deleted.");
    loadFolders();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadFolderPhotos(folder) {
  try {
    const photos = await api(`/api/folders/${folder.id}/photos`);
    if (photos.length === 0) {
      $("#photo-grid").innerHTML = `
        <div class="empty-state">
          <p>Nothing in this folder yet.</p>
          <button id="empty-add-photos">+ Add photos</button>
        </div>`;
      $("#empty-add-photos")?.addEventListener("click", () => $("#new-photo-btn").click());
      return;
    }
    const grid = $("#photo-grid");
    const missing = photos.filter((p) => !p.caption).length;
    grid.innerHTML =
      (missing
        ? `<div class="grid-note">${missing} photo${missing > 1 ? "s" : ""} still need a caption — the writer uses these to describe what's in frame.</div>`
        : "") +
      photos
        .map(
          (p) => `
      <div class="photo-card${p.caption ? "" : " needs-caption"}">
        <img src="/api/images/${encodeURIComponent(p.r2_key)}" alt="" />
        <div class="photo-meta">
          <input class="cap-input" id="ph-cap-${p.id}" value="${escapeHtml(p.caption || "")}"
                 placeholder="Describe this photo…" aria-label="Photo caption" />
          <span class="muted">used ${p.times_used}× · ${relativeDays(p.last_used_at)}</span>
          <button class="secondary danger" id="ph-del-${p.id}">Remove</button>
        </div>
      </div>`
        )
        .join("");

    photos.forEach((p) => {
      $(`#ph-del-${p.id}`)?.addEventListener("click", () => deletePhoto(p.id));
      const input = $(`#ph-cap-${p.id}`);
      // Save on blur so bulk-uploaded photos can be captioned straight down the grid.
      input?.addEventListener("blur", async () => {
        const next = input.value.trim();
        if (next === (p.caption || "")) return;
        try {
          await api(`/api/photos/${p.id}`, { method: "PUT", body: JSON.stringify({ caption: next }) });
          p.caption = next;
          input.closest(".photo-card")?.classList.toggle("needs-caption", !next);
          showToast("Caption saved.");
        } catch (err) {
          showToast(err.message, true);
        }
      });
      input?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") input.blur();
      });
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

let pendingPhotoFiles = [];

$("#new-photo-btn").addEventListener("click", () => {
  $("#photo-form").reset();
  $("#photo-preview").innerHTML = "";
  $("#photo-error").textContent = "";
  $("#p-bulk-hint").style.display = "none";
  $("#p-caption-row").style.display = "";
  pendingPhotoFiles = [];
  $("#photo-modal").classList.remove("hidden");
});

$("#photo-cancel").addEventListener("click", () => $("#photo-modal").classList.add("hidden"));

$("#p-file").addEventListener("change", (e) => {
  pendingPhotoFiles = Array.from(e.target.files || []);
  const bulk = pendingPhotoFiles.length > 1;
  // A single shared caption across many photos would be worse than none —
  // hide the field and let them caption each one in the grid instead.
  $("#p-caption-row").style.display = bulk ? "none" : "";
  $("#p-bulk-hint").style.display = bulk ? "" : "none";
  $("#photo-preview").innerHTML = pendingPhotoFiles.length
    ? `<div class="thumb-row">${pendingPhotoFiles
        .map((f) => `<img src="${URL.createObjectURL(f)}" alt="" />`)
        .join("")}</div>`
    : "";
  $("#photo-submit").textContent = bulk ? `Upload ${pendingPhotoFiles.length} photos` : "Upload";
});

$("#photo-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (pendingPhotoFiles.length === 0) {
    $("#photo-error").textContent = "Pick at least one photo first.";
    return;
  }
  const btn = $("#photo-submit");
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Uploading…";

  const fd = new FormData();
  for (const f of pendingPhotoFiles) fd.append("image", f);
  if (pendingPhotoFiles.length === 1) fd.set("caption", $("#p-caption").value.trim());
  fd.set("tags", $("#p-tags").value.trim());
  if (openFolder) fd.set("folder_id", openFolder.id);

  try {
    const res = await fetch("/api/photos", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Upload failed");

    $("#photo-modal").classList.add("hidden");
    const n = data.created?.length ?? 1;
    const bad = data.failed?.length ?? 0;
    showToast(
      bad ? `Added ${n}; ${bad} failed.` : `Added ${n} photo${n > 1 ? "s" : ""}. Writing captions…`,
      bad > 0
    );
    reloadPhotoView();
    // Captioning runs in the background after the upload responds.
    setTimeout(reloadPhotoView, 6000);
  } catch (err) {
    $("#photo-error").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

async function deletePhoto(id) {
  if (!confirm("Remove this photo from the library? Posts already using it keep it.")) return;
  try {
    await api(`/api/photos/${id}`, { method: "DELETE" });
    showToast("Photo removed.");
    reloadPhotoView();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------- Image prompt review ----------------
//
// The only route to a generated image. Whatever is in the textarea is sent to
// the model unchanged, so this popup is the last and only gate.

let promptFolderId = null;

async function openPromptModal(folderId) {
  promptFolderId = folderId;
  $("#prompt-error").textContent = "";
  $("#pr-text").value = "";
  $("#prompt-current").classList.add("hidden");
  $("#prompt-modal").classList.remove("hidden");

  try {
    const d = await api(`/api/folders/${folderId}/prompt`);
    $("#prompt-modal-title").textContent = `Image prompt — ${d.folder.name}`;
    $("#pr-text").value = d.folder.art_direction || "";
    $("#prompt-engine").textContent = `${d.engine} · reused for ${d.reuse_days} days`;

    if (d.current_image) {
      $("#pr-current-img").src = `/api/images/${encodeURIComponent(d.current_image.r2_key)}`;
      $("#pr-current-meta").textContent = `${d.current_image.provider || "unknown engine"} · ${new Date(d.current_image.created_at).toLocaleDateString()}`;
      $("#prompt-current").classList.remove("hidden");
    }
  } catch (err) {
    $("#prompt-error").textContent = err.message;
  }
}

$("#prompt-cancel").addEventListener("click", () => $("#prompt-modal").classList.add("hidden"));

$("#pr-redraft").addEventListener("click", async () => {
  const btn = $("#pr-redraft");
  btn.disabled = true;
  btn.textContent = "Drafting…";
  $("#prompt-error").textContent = "";
  try {
    const d = await api(`/api/folders/${promptFolderId}/prompt/redraft`, { method: "POST" });
    // Fills the box for editing — never saved or generated on its own.
    $("#pr-text").value = d.art_direction;
    showToast("Drafted from your brand voice. Edit it before generating.");
  } catch (err) {
    $("#prompt-error").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Redraft from brand voice";
  }
});

$("#pr-save").addEventListener("click", async () => {
  try {
    await api(`/api/folders/${promptFolderId}/prompt`, {
      method: "PUT",
      body: JSON.stringify({ art_direction: $("#pr-text").value }),
    });
    showToast("Prompt saved. No image generated.");
  } catch (err) {
    $("#prompt-error").textContent = err.message;
  }
});

$("#pr-generate").addEventListener("click", async () => {
  const text = $("#pr-text").value;
  if (!text.trim()) {
    $("#prompt-error").textContent = "Write a prompt before generating.";
    return;
  }
  const btn = $("#pr-generate");
  btn.disabled = true;
  btn.textContent = "Generating…";
  $("#prompt-error").textContent = "";
  try {
    const r = await api(`/api/folders/${promptFolderId}/generate-image`, {
      method: "POST",
      body: JSON.stringify({ art_direction: text }),
    });
    showToast(
      r.fallback_reason
        ? `Image made with the fallback engine (${r.provider}).`
        : `New image generated with ${r.provider}.`
    );
    await openPromptModal(promptFolderId); // show the result in place
    loadFolders();
  } catch (err) {
    $("#prompt-error").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Generate image";
  }
});

// Refreshes whichever photo pane is showing — a folder's contents, or the list.
function reloadPhotoView() {
  if (openFolder) loadFolderPhotos(openFolder);
  else loadFolders();
}

// ---------------- AI Hub ----------------

$$(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    $$(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    $("#tab-copy").classList.toggle("hidden", tab !== "copy");
    $("#tab-posters").classList.toggle("hidden", tab !== "posters");
    if (tab === "posters") loadPosters();
  });
});

async function loadAiHub() {
  try {
    const [settings, campaigns] = await Promise.all([api("/api/settings"), api("/api/campaigns")]);
    $("#h-brand-voice").value = settings.brand_voice_prompt || "";
    $("#h-post-times").value = settings.post_times_local || settings.post_time_local || "08:00";
    $("#reuse-days").textContent = settings.ai_image_reuse_days || "3";
    renderCampaigns(campaigns);
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#save-voice-btn").addEventListener("click", async () => {
  const btn = $("#save-voice-btn");
  btn.disabled = true;
  try {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        brand_voice_prompt: $("#h-brand-voice").value,
        post_times_local: $("#h-post-times").value.trim() || "08:00",
      }),
    });
    showToast("Saved. The next post uses this.");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

function renderCampaigns(campaigns) {
  const tbody = $("#campaigns-table tbody");
  const today = new Date().toISOString().slice(0, 10);
  if (campaigns.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="muted">No campaigns. Posts use your default voice year-round.</td></tr>`;
    return;
  }
  tbody.innerHTML = campaigns
    .map((c) => {
      const live = c.is_active && c.starts_on <= today && c.ends_on >= today;
      return `
      <tr class="${live ? "campaign-live" : ""}">
        <td>${escapeHtml(c.name)}${live ? ' <span class="live-dot">running</span>' : ""}</td>
        <td>${c.starts_on} → ${c.ends_on}</td>
        <td>${c.post_times_local ? c.post_times_local.split(",").length : "default"}</td>
        <td class="muted">${escapeHtml((c.occasion || "").slice(0, 60))}</td>
        <td>
          <button class="secondary" id="ca-edit-${c.id}">Edit</button>
          <button class="secondary danger" id="ca-del-${c.id}">Delete</button>
        </td>
      </tr>`;
    })
    .join("");
  campaigns.forEach((c) => {
    $(`#ca-edit-${c.id}`)?.addEventListener("click", () => openCampaignModal(c));
    $(`#ca-del-${c.id}`)?.addEventListener("click", () => deleteCampaign(c));
  });
}

function openCampaignModal(c = null) {
  $("#campaign-modal-title").textContent = c ? `Edit ${c.name}` : "New campaign";
  $("#campaign-id").value = c?.id || "";
  $("#ca-name").value = c?.name || "";
  $("#ca-occasion").value = c?.occasion || "";
  $("#ca-start").value = c?.starts_on || new Date().toISOString().slice(0, 10);
  $("#ca-end").value = c?.ends_on || "";
  $("#ca-times").value = c?.post_times_local || "";
  $("#campaign-error").textContent = "";
  $("#campaign-modal").classList.remove("hidden");
}

$("#new-campaign-btn").addEventListener("click", () => openCampaignModal());
$("#campaign-cancel").addEventListener("click", () => $("#campaign-modal").classList.add("hidden"));

$("#campaign-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#campaign-id").value;
  const payload = {
    name: $("#ca-name").value.trim(),
    occasion: $("#ca-occasion").value.trim() || null,
    starts_on: $("#ca-start").value,
    ends_on: $("#ca-end").value,
    post_times_local: $("#ca-times").value.trim() || null,
  };
  $("#campaign-error").textContent = "";
  try {
    if (id) await api(`/api/campaigns/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    else await api("/api/campaigns", { method: "POST", body: JSON.stringify(payload) });
    $("#campaign-modal").classList.add("hidden");
    showToast("Campaign saved.");
    loadAiHub();
  } catch (err) {
    $("#campaign-error").textContent = err.message;
  }
});

async function deleteCampaign(c) {
  if (!confirm(`Delete campaign "${c.name}"?`)) return;
  try {
    await api(`/api/campaigns/${c.id}`, { method: "DELETE" });
    showToast("Campaign deleted.");
    loadAiHub();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function loadPosters() {
  try {
    const posters = await api("/api/ai-posters");
    const grid = $("#poster-grid");
    if (posters.length === 0) {
      grid.innerHTML = `<div class="empty-state">No posters yet. One is generated automatically with the first post of each folder.</div>`;
      return;
    }
    grid.innerHTML = posters
      .map(
        (p) => `
      <div class="photo-card">
        <img src="/api/images/${encodeURIComponent(p.r2_key)}" alt="" />
        <div class="photo-meta">
          <p class="muted">${escapeHtml(p.folder_name || "no folder")} · ${escapeHtml(p.provider || "unknown")} · used ${p.times_used}×</p>
          <span class="muted small">${escapeHtml((p.art_direction || p.prompt || "").slice(0, 110))}</span>
          <button class="secondary danger" id="po-del-${p.id}">Remove</button>
        </div>
      </div>`
      )
      .join("");
    posters.forEach((p) => {
      $(`#po-del-${p.id}`)?.addEventListener("click", async () => {
        if (!confirm("Remove this poster? Posts already using it keep it.")) return;
        try {
          await api(`/api/ai-posters/${p.id}`, { method: "DELETE" });
          showToast("Poster removed.");
          loadPosters();
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

// Generation always goes through the prompt popup — there is no path that
// makes an image without the operator seeing the prompt first.
$("#gen-poster-btn").addEventListener("click", async () => {
  try {
    const folders = await api("/api/folders");
    const target = folders.find((f) => f.is_rotation_active) || folders.find((f) => f.is_enrolled) || folders[0];
    if (!target) {
      showToast("Create a photo folder first — prompts belong to a folder.", true);
      return;
    }
    openPromptModal(target.id);
  } catch (err) {
    showToast(err.message, true);
  }
});

// ---------------- Groups ----------------
//
// Nothing here posts to Facebook — Meta removed the Groups API in 2024.
// This is a work-queue for a human: copy, open, paste, mark done.

async function loadGroupsView() {
  await Promise.all([loadGroupQueue(), loadGroupRegistry()]);
}

function relativeDays(iso) {
  if (!iso) return "never";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  return `${days}d ago`;
}

async function loadGroupQueue() {
  try {
    const rows = await api("/api/group-queue");
    updateGroupsCount(rows.length);
    const container = $("#group-queue");
    if (rows.length === 0) {
      container.innerHTML = `<div class="empty-state">Nothing queued. Approved posts get queued here automatically.</div>`;
      return;
    }
    container.innerHTML = rows.map(groupQueueCardHtml).join("");

    rows.forEach((r) => {
      $(`#gq-copy-${r.id}`)?.addEventListener("click", () => copyGroupText(r.id));
      $(`#gq-done-${r.id}`)?.addEventListener("click", () => markGroupPosted(r.id));
      $(`#gq-skip-${r.id}`)?.addEventListener("click", () => skipGroupPost(r.id));
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

function composeGroupText(r) {
  return [r.headline, r.subtext, r.caption, r.hashtags].filter(Boolean).join("\n\n");
}

function groupQueueCardHtml(r) {
  return `
    <div class="group-card" data-id="${r.id}">
      <div class="group-card-head">
        <div>
          <strong>${escapeHtml(r.group_name)}</strong>
          <span class="muted">${r.member_count ? `${r.member_count.toLocaleString()} members` : ""}</span>
        </div>
        <span class="muted">last posted ${relativeDays(r.last_posted_at)}</span>
      </div>
      ${r.posting_notes ? `<div class="group-notes">⚠ ${escapeHtml(r.posting_notes)}</div>` : ""}
      <textarea id="gq-text-${r.id}" class="group-text" rows="6">${escapeHtml(composeGroupText(r))}</textarea>
      <div class="post-actions">
        <button id="gq-copy-${r.id}">Copy text</button>
        <a class="btn-link" href="${escapeHtml(r.group_url)}" target="_blank" rel="noopener noreferrer">Open group ↗</a>
        <button id="gq-done-${r.id}">Mark posted</button>
        <button class="secondary" id="gq-skip-${r.id}">Skip</button>
      </div>
    </div>`;
}

async function copyGroupText(id) {
  const text = $(`#gq-text-${id}`).value;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Copied — now paste it into the group.");
  } catch {
    // Clipboard API needs HTTPS + user gesture; select the text so Ctrl+C works.
    $(`#gq-text-${id}`).select();
    showToast("Press Ctrl+C to copy the selected text.", true);
  }
}

async function markGroupPosted(id) {
  try {
    await api(`/api/group-posts/${id}/posted`, { method: "POST" });
    showToast("Marked as posted.");
    loadGroupsView();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function skipGroupPost(id) {
  const reason = prompt("Why skip this one? (optional)") || "";
  try {
    await api(`/api/group-posts/${id}/skip`, { method: "POST", body: JSON.stringify({ reason }) });
    showToast("Skipped.");
    loadGroupsView();
  } catch (err) {
    showToast(err.message, true);
  }
}

function updateGroupsCount(n) {
  const pill = $("#groups-count");
  pill.textContent = n;
  pill.classList.toggle("hidden", n === 0);
}

async function loadGroupRegistry() {
  try {
    const groups = await api("/api/groups");
    const tbody = $("#groups-table tbody");
    if (groups.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6" class="muted">No groups yet — add one to start queueing.</td></tr>`;
      return;
    }
    tbody.innerHTML = groups
      .map(
        (g) => `
      <tr class="${g.is_active ? "" : "inactive-row"}">
        <td><a href="${escapeHtml(g.group_url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(g.name)}</a></td>
        <td>${g.member_count ?? ""}</td>
        <td>${g.cooldown_days}d</td>
        <td>${relativeDays(g.last_posted_at)}</td>
        <td>${g.times_posted}</td>
        <td>
          <button class="secondary" id="g-edit-${g.id}">Edit</button>
          ${g.is_active ? `<button class="secondary danger" id="g-del-${g.id}">Deactivate</button>` : ""}
        </td>
      </tr>`
      )
      .join("");

    groups.forEach((g) => {
      $(`#g-edit-${g.id}`)?.addEventListener("click", () => openGroupModal(g));
      $(`#g-del-${g.id}`)?.addEventListener("click", () => deactivateGroup(g.id, g.name));
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

function openGroupModal(group = null) {
  $("#group-modal-title").textContent = group ? `Edit ${group.name}` : "Add group";
  $("#group-id").value = group?.id || "";
  $("#g-name").value = group?.name || "";
  $("#g-url").value = group?.group_url || "";
  $("#g-members").value = group?.member_count ?? "";
  $("#g-notes").value = group?.posting_notes || "";
  $("#g-cooldown").value = group?.cooldown_days ?? 7;
  $("#group-error").textContent = "";
  $("#group-modal").classList.remove("hidden");
}

// ---------------- Bulk group import ----------------
//
// Meta removed the Groups API in 2024, so memberships can't be read
// programmatically. This parses whatever the operator pastes instead.

let bulkFound = [];

$("#bulk-group-btn").addEventListener("click", () => {
  $("#bulk-text").value = "";
  $("#bulk-preview").innerHTML = "";
  $("#bulk-preview").classList.add("hidden");
  $("#bulk-error").textContent = "";
  $("#bulk-import-btn").disabled = true;
  bulkFound = [];
  $("#bulk-group-modal").classList.remove("hidden");
});

$("#bulk-cancel").addEventListener("click", () => $("#bulk-group-modal").classList.add("hidden"));

// Preview runs client-side so nothing is written until the operator sees the
// list and confirms it.
// The server owns the parser. Duplicating the regex here would let the preview
// and the actual import quietly disagree about what gets created.
$("#bulk-preview-btn").addEventListener("click", async () => {
  const btn = $("#bulk-preview-btn");
  btn.disabled = true;
  $("#bulk-error").textContent = "";
  try {
    const r = await api("/api/groups/parse", {
      method: "POST",
      body: JSON.stringify({ text: $("#bulk-text").value }),
    });
    bulkFound = r.found;
    const box = $("#bulk-preview");
    box.classList.remove("hidden");

    if (bulkFound.length === 0) {
      box.innerHTML = `<p class="muted">No Facebook group links found in that text.</p>`;
      $("#bulk-import-btn").disabled = true;
      return;
    }
    const fresh = bulkFound.filter((g) => !g.duplicate).length;
    const dupes = bulkFound.length - fresh;
    box.innerHTML =
      `<p class="muted">Found <b>${bulkFound.length}</b> group${bulkFound.length === 1 ? "" : "s"} — ` +
      `<b>${fresh}</b> new${dupes ? `, ${dupes} already in your list` : ""}. ` +
      `Names are a best guess; rename any of them afterwards.</p>` +
      `<ul class="bulk-list">${bulkFound
        .map(
          (g) =>
            `<li class="${g.duplicate ? "dupe" : ""}"><b>${escapeHtml(g.name)}${g.duplicate ? " · already added" : ""}</b><span class="muted">${escapeHtml(g.group_url)}</span></li>`
        )
        .join("")}</ul>`;
    $("#bulk-import-btn").disabled = fresh === 0;
  } catch (err) {
    $("#bulk-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

$("#bulk-import-btn").addEventListener("click", async () => {
  const btn = $("#bulk-import-btn");
  btn.disabled = true;
  btn.textContent = "Importing…";
  try {
    const r = await api("/api/groups/bulk", {
      method: "POST",
      body: JSON.stringify({ text: $("#bulk-text").value, cooldown_days: $("#bulk-cooldown").value }),
    });
    $("#bulk-group-modal").classList.add("hidden");
    const skipped = r.skipped?.length || 0;
    showToast(`Imported ${r.created.length} group${r.created.length === 1 ? "" : "s"}${skipped ? ` · ${skipped} already there` : ""}.`);
    loadGroupsView();
  } catch (err) {
    $("#bulk-error").textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = "Import";
  }
});

$("#new-group-btn").addEventListener("click", () => openGroupModal());
$("#group-cancel").addEventListener("click", () => $("#group-modal").classList.add("hidden"));

$("#group-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = $("#group-id").value;
  const members = $("#g-members").value;
  const payload = {
    name: $("#g-name").value.trim(),
    group_url: $("#g-url").value.trim(),
    member_count: members === "" ? null : Number(members),
    posting_notes: $("#g-notes").value.trim() || null,
    cooldown_days: Number($("#g-cooldown").value || 7),
  };
  $("#group-error").textContent = "";
  try {
    if (id) {
      await api(`/api/groups/${id}`, { method: "PUT", body: JSON.stringify(payload) });
    } else {
      await api("/api/groups", { method: "POST", body: JSON.stringify(payload) });
    }
    $("#group-modal").classList.add("hidden");
    showToast("Group saved.");
    loadGroupsView();
  } catch (err) {
    $("#group-error").textContent = err.message;
  }
});

async function deactivateGroup(id, name) {
  if (!confirm(`Stop queueing posts to "${name}"? Its history is kept.`)) return;
  try {
    await api(`/api/groups/${id}`, { method: "DELETE" });
    showToast("Group deactivated.");
    loadGroupsView();
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------- Settings ----------------

async function loadPauseBanner() {
  try {
    const settings = await api("/api/settings");
    $("#paused-banner").classList.toggle("hidden", settings.publishing_enabled !== "false");
  } catch {
    // non-fatal — leave banner hidden
  }
}

$("#settings-btn").addEventListener("click", async () => {
  $("#settings-error").textContent = "";
  try {
    const settings = await api("/api/settings");
    $("#s-publishing-enabled").checked = settings.publishing_enabled === "true";
    $("#s-generation-enabled").checked = settings.generation_enabled === "true";
    $("#s-group-fanout-enabled").checked = settings.group_fanout_enabled === "true";
    $("#s-ai-generation-enabled").checked = settings.ai_generation_enabled === "true";
    $("#s-auto-approve-hours").value = settings.auto_approve_hours || "2";
    $("#s-ai-model").value = settings.ai_model || "deepseek-v4-flash";
    $("#s-ai-image-reuse-days").value = settings.ai_image_reuse_days || "3";
    $("#s-folder-rotation-days").value = settings.folder_rotation_days || "14";
    $("#settings-modal").classList.remove("hidden");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#settings-cancel").addEventListener("click", () => $("#settings-modal").classList.add("hidden"));

$("#settings-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#settings-error").textContent = "";
  try {
    await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({
        publishing_enabled: $("#s-publishing-enabled").checked ? "true" : "false",
        generation_enabled: $("#s-generation-enabled").checked ? "true" : "false",
        group_fanout_enabled: $("#s-group-fanout-enabled").checked ? "true" : "false",
        ai_generation_enabled: $("#s-ai-generation-enabled").checked ? "true" : "false",
        auto_approve_hours: $("#s-auto-approve-hours").value,
        ai_model: $("#s-ai-model").value,
        ai_image_reuse_days: $("#s-ai-image-reuse-days").value,
        folder_rotation_days: $("#s-folder-rotation-days").value,
      }),
    });
    $("#settings-modal").classList.add("hidden");
    showToast("Settings saved.");
    loadPauseBanner();
  } catch (err) {
    $("#settings-error").textContent = err.message;
  }
});

checkSession();
