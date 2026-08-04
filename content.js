(() => {
  "use strict";

  const ROOT_ID = "media-shelf-extension-root";
  const VARIANT_QUERY_PARAMS = new Set([
    "w", "h", "width", "height", "q", "quality", "fit", "crop", "auto", "format", "fm",
    "dpr", "device_pixel_ratio", "resize", "scale", "rect", "aspect", "ar", "bg", "blur",
    "sharpen", "progressive", "lossless", "v", "ver", "version", "cache", "cachebuster", "cb",
    "token", "signature", "sig", "expires", "exp", "policy", "key-pair-id",
  ]);
  const SIZE_FILTERS = {
    any: null,
    "640": { longEdge: 640 },
    "1280": { longEdge: 1280 },
    fhd: { longEdge: 1920, shortEdge: 1080 },
    "4k": { longEdge: 3840, shortEdge: 2160 },
  };
  const existingRoot = document.getElementById(ROOT_ID);
  if (existingRoot) {
    existingRoot.dispatchEvent(new CustomEvent("media-shelf:rescan"));
    return;
  }

  const state = {
    items: [],
    filter: "all",
    sizeFilter: "any",
    scanning: true,
    downloading: new Set(),
    previousOverflow: document.documentElement.style.overflow,
  };

  const host = document.createElement("div");
  host.id = ROOT_ID;
  host.setAttribute("data-media-shelf", "");
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `${styles()}${shell()}`;
  document.documentElement.appendChild(host);
  document.documentElement.style.overflow = "hidden";

  const refs = {
    app: shadow.querySelector(".app"),
    list: shadow.querySelector(".media-list"),
    count: shadow.querySelector(".item-count"),
    filters: [...shadow.querySelectorAll("[data-filter]")],
    sizeFilter: shadow.querySelector("[data-size-filter]"),
    rescan: shadow.querySelector("[data-action='rescan']"),
    downloadAll: shadow.querySelector("[data-action='download-all']"),
    close: shadow.querySelector("[data-action='close']"),
    toast: shadow.querySelector(".toast"),
  };

  bindEvents();
  scanAndRender();

  async function scanAndRender() {
    state.scanning = true;
    refs.rescan.classList.add("is-spinning");
    refs.rescan.disabled = true;
    renderLoading();

    await nextPaint();
    state.items = collectMedia();
    state.scanning = false;
    refs.rescan.classList.remove("is-spinning");
    refs.rescan.disabled = false;
    render();
  }

  function collectMedia() {
    const found = new Map();

    const add = (rawUrl, kind, element = null, extra = {}) => {
      if (!rawUrl || typeof rawUrl !== "string") return;
      const trimmed = rawUrl.trim();
      if (!trimmed || trimmed.startsWith("javascript:") || trimmed.startsWith("#")) return;

      let url;
      try {
        url = new URL(trimmed, document.baseURI).href;
      } catch {
        return;
      }

      const normalized = url.split("#")[0];
      if (normalized === location.href.split("#")[0]) return;

      const inferred = inferKind(normalized, kind);
      if (!inferred) return;
      const mediaKey = canonicalMediaKey(normalized, inferred);
      if (found.has(mediaKey)) return;

      const metadata = readMetadata(element, inferred);
      found.set(mediaKey, {
        id: crypto.randomUUID?.() || `${Date.now()}-${found.size}`,
        url: normalized,
        kind: inferred,
        filename: filenameFromUrl(normalized, inferred),
        extension: extensionFromUrl(normalized, inferred),
        ...metadata,
        ...extra,
      });
    };

    document.querySelectorAll("img").forEach((img) => {
      add(img.currentSrc || img.src, "image", img);
    });

    document.querySelectorAll("video").forEach((video) => {
      const source = video.currentSrc || video.src || video.querySelector("source[src]")?.src;
      add(source, "video", video);
    });

    document.querySelectorAll("audio").forEach((audio) => {
      const source = audio.currentSrc || audio.src || audio.querySelector("source[src]")?.src;
      add(source, "audio", audio);
    });

    document.querySelectorAll("[src]").forEach((element) => {
      if (element.matches("img, video, audio, source")) return;
      add(element.getAttribute("src"), null, element);
    });

    document.querySelectorAll("a[href]").forEach((link) => add(link.href, null, link));

    const elements = [...document.querySelectorAll("body *")].slice(0, 4000);
    elements.forEach((element) => {
      const background = getComputedStyle(element).backgroundImage;
      if (!background || background === "none") return;
      for (const match of background.matchAll(/url\((?:["']?)(.*?)(?:["']?)\)/g)) add(match[1], "image", element);
    });

    try {
      performance.getEntriesByType("resource").forEach((entry) => {
        const kind = ({ img: "image", video: "video", audio: "audio" })[entry.initiatorType] || null;
        add(entry.name, kind);
      });
    } catch {
      // Performance resources are an enhancement; DOM scanning is the source of truth.
    }

    return [...found.values()];
  }

  function canonicalMediaKey(url, kind) {
    if (url.startsWith("data:") || url.startsWith("blob:")) return `${kind}:${url}`;

    try {
      const parsed = new URL(url);
      parsed.hash = "";

      const retainedParams = [];
      parsed.searchParams.forEach((value, key) => {
        const normalizedKey = key.toLowerCase();
        const isVariant = VARIANT_QUERY_PARAMS.has(normalizedKey)
          || normalizedKey.startsWith("utm_")
          || normalizedKey.startsWith("x-amz-")
          || normalizedKey.startsWith("x-goog-");
        if (!isVariant) retainedParams.push([key, value]);
      });

      retainedParams.sort(([leftKey, leftValue], [rightKey, rightValue]) =>
        leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
      parsed.search = "";
      retainedParams.forEach(([key, value]) => parsed.searchParams.append(key, value));

      if (parsed.hostname.endsWith("cloudinary.com")) {
        parsed.pathname = parsed.pathname.replace(
          /(\/(?:image|video)\/upload\/)(?:[^/]+\/)(?=v\d+\/)/,
          "$1",
        );
      }

      return `${kind}:${parsed.href}`;
    } catch {
      return `${kind}:${url}`;
    }
  }

  function readMetadata(element, kind) {
    if (!element) return {};
    if (kind === "image") {
      const width = element.naturalWidth || element.videoWidth || 0;
      const height = element.naturalHeight || element.videoHeight || 0;
      return width && height ? { width, height } : {};
    }
    if (kind === "video") {
      const width = element.videoWidth || 0;
      const height = element.videoHeight || 0;
      const duration = Number.isFinite(element.duration) ? element.duration : 0;
      return { ...(width && height ? { width, height } : {}), ...(duration ? { duration } : {}) };
    }
    if (kind === "audio") {
      const duration = Number.isFinite(element.duration) ? element.duration : 0;
      return duration ? { duration } : {};
    }
    return {};
  }

  function inferKind(url, hintedKind) {
    const extension = extensionFromUrl(url);
    if (hintedKind) return extension === "gif" ? "gif" : hintedKind;
    if (["jpg", "jpeg", "png", "webp", "avif", "svg", "bmp", "ico"].includes(extension)) return "image";
    if (extension === "gif") return "gif";
    if (["mp4", "webm", "mov", "m4v", "ogv", "avi", "mkv"].includes(extension)) return "video";
    if (["mp3", "wav", "ogg", "oga", "m4a", "aac", "flac", "opus"].includes(extension)) return "audio";
    return null;
  }

  function extensionFromUrl(url, kind = "") {
    if (url.startsWith("data:")) {
      const mime = url.slice(5, url.indexOf(";"));
      return mime.split("/")[1]?.replace("jpeg", "jpg").replace("svg+xml", "svg") || kind;
    }
    try {
      const path = decodeURIComponent(new URL(url).pathname);
      const match = path.match(/\.([a-z0-9]{2,5})$/i);
      return match?.[1].toLowerCase() || kind;
    } catch {
      return kind;
    }
  }

  function filenameFromUrl(url, kind) {
    if (url.startsWith("data:")) return `${kind}-${Date.now()}.${extensionFromUrl(url, kind)}`;
    try {
      const last = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || "");
      return last || `${kind}-download.${extensionFromUrl(url, kind)}`;
    } catch {
      return `${kind}-download`;
    }
  }

  function render() {
    const visible = filteredItems();
    refs.count.textContent = visible.length === state.items.length
      ? `${state.items.length} ${state.items.length === 1 ? "item" : "items"}`
      : `${visible.length} of ${state.items.length} items`;
    refs.downloadAll.disabled = visible.length === 0 || state.downloading.size > 0;

    refs.filters.forEach((button) => {
      const selected = button.dataset.filter === state.filter;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-selected", String(selected));
    });

    if (!visible.length) {
      renderEmpty(state.items.length > 0);
      return;
    }

    const fragment = document.createDocumentFragment();
    visible.forEach((item) => fragment.appendChild(mediaRow(item)));
    refs.list.replaceChildren(fragment);
  }

  function renderLoading() {
    refs.list.innerHTML = `
      <div class="loading-state" role="status">
        <span class="loader"></span>
        <strong>Scanning this page</strong>
        <span>Collecting images, video, GIFs, and audio.</span>
      </div>`;
  }

  function renderEmpty(isFiltered) {
    const emptyTitle = state.sizeFilter !== "any"
      ? "No media at this size"
      : `No ${escapeHtml(filterLabel(state.filter).toLowerCase())} found`;
    refs.list.innerHTML = `
      <div class="empty-state">
        <span class="empty-icon">${icon("media")}</span>
        <strong>${isFiltered ? emptyTitle : "No media found"}</strong>
        <span>${isFiltered ? "Choose another filter to see the rest of this page." : "Try rescanning after the page finishes loading."}</span>
        ${isFiltered ? "" : `<button class="secondary-button empty-rescan" type="button">${icon("refresh")}Rescan page</button>`}
      </div>`;
    refs.list.querySelector(".empty-rescan")?.addEventListener("click", scanAndRender);
  }

  function mediaRow(item) {
    const row = document.createElement("article");
    row.className = `media-row media-${item.kind}`;
    row.dataset.id = item.id;

    const preview = document.createElement("div");
    preview.className = "preview";
    preview.appendChild(previewElement(item));

    const info = document.createElement("div");
    info.className = "media-info";
    info.innerHTML = `
      <div class="title-line">
        <strong title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</strong>
        <span class="extension">${escapeHtml(item.extension.toUpperCase() || item.kind.toUpperCase())}</span>
      </div>
      <div class="metadata">${metadataText(item).map(escapeHtml).join("<span aria-hidden='true'>·</span>")}</div>`;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "download-button";
    button.innerHTML = `${icon("download")}<span>Download</span>`;
    button.title = `Download ${item.filename}`;
    button.setAttribute("aria-label", `Download ${item.filename}`);
    button.addEventListener("click", () => downloadItem(item, button));

    row.append(preview, info, button);
    return row;
  }

  function previewElement(item) {
    if (item.kind === "video") {
      const video = document.createElement("video");
      video.src = item.url;
      video.controls = true;
      video.preload = "metadata";
      video.playsInline = true;
      return video;
    }

    if (item.kind === "audio") {
      const wrap = document.createElement("div");
      wrap.className = "audio-preview";
      wrap.innerHTML = `<span class="audio-art">${icon("audio")}</span>`;
      const audio = document.createElement("audio");
      audio.src = item.url;
      audio.controls = true;
      audio.preload = "metadata";
      wrap.appendChild(audio);
      return wrap;
    }

    const wrap = document.createElement("div");
    wrap.className = "image-preview";
    const image = document.createElement("img");
    image.src = item.url;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    wrap.appendChild(image);
    if (item.kind === "gif") {
      const marker = document.createElement("span");
      marker.className = "gif-marker";
      marker.textContent = "GIF";
      wrap.appendChild(marker);
    }
    return wrap;
  }

  function metadataText(item) {
    const result = [filterLabel(item.kind)];
    if (item.width && item.height) result.push(`${item.width} × ${item.height}`);
    if (item.duration) result.push(formatDuration(item.duration));
    try {
      result.push(new URL(item.url).hostname);
    } catch {
      result.push("Embedded media");
    }
    return result;
  }

  function filteredItems() {
    let items = state.items;
    if (state.filter === "image") {
      items = items.filter((item) => item.kind === "image" || item.kind === "gif");
    } else if (state.filter !== "all") {
      items = items.filter((item) => item.kind === state.filter);
    }

    const size = SIZE_FILTERS[state.sizeFilter];
    if (!size) return items;

    return items.filter((item) => {
      if (!item.width || !item.height) return false;
      const longEdge = Math.max(item.width, item.height);
      const shortEdge = Math.min(item.width, item.height);
      return longEdge >= size.longEdge && (!size.shortEdge || shortEdge >= size.shortEdge);
    });
  }

  async function downloadItem(item, button = null, silent = false) {
    if (state.downloading.has(item.id)) return false;
    state.downloading.add(item.id);
    if (button) {
      button.disabled = true;
      button.classList.add("is-loading");
      button.querySelector("span").textContent = "Starting";
    }

    let response;
    if (item.url.startsWith("blob:")) {
      response = downloadBlobInPage(item);
    } else {
      response = await sendDownload(item);
    }

    state.downloading.delete(item.id);
    if (button) {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.querySelector("span").textContent = response.ok ? "Downloaded" : "Try again";
      setTimeout(() => {
        if (button.isConnected) button.querySelector("span").textContent = "Download";
      }, 1600);
    }

    if (!silent) showToast(response.ok ? `Downloading ${item.filename}` : response.error || "Download failed", !response.ok);
    return response.ok;
  }

  function sendDownload(item) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "MEDIA_SHELF_DOWNLOAD", url: item.url, filename: item.filename },
          (response) => {
            const error = chrome.runtime.lastError;
            resolve(response || { ok: false, error: error?.message || "Download failed" });
          },
        );
      } catch (error) {
        resolve({ ok: false, error: error.message });
      }
    });
  }

  function downloadBlobInPage(item) {
    try {
      const anchor = document.createElement("a");
      anchor.href = item.url;
      anchor.download = item.filename;
      anchor.style.display = "none";
      document.documentElement.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async function downloadAll() {
    const items = filteredItems();
    if (!items.length || state.downloading.size) return;
    refs.downloadAll.disabled = true;
    const label = refs.downloadAll.querySelector("span");
    let successes = 0;

    for (let index = 0; index < items.length; index += 1) {
      label.textContent = `${index + 1} / ${items.length}`;
      if (await downloadItem(items[index], null, true)) successes += 1;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }

    label.textContent = "Download all";
    refs.downloadAll.disabled = false;
    showToast(`${successes} of ${items.length} downloads started`, successes !== items.length);
  }

  function bindEvents() {
    refs.filters.forEach((button) => button.addEventListener("click", () => {
      state.filter = button.dataset.filter;
      render();
    }));
    refs.sizeFilter.addEventListener("change", () => {
      state.sizeFilter = refs.sizeFilter.value;
      render();
    });
    refs.rescan.addEventListener("click", scanAndRender);
    refs.downloadAll.addEventListener("click", downloadAll);
    refs.close.addEventListener("click", close);
    host.addEventListener("media-shelf:rescan", scanAndRender);
    shadow.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    refs.app.focus({ preventScroll: true });
  }

  function close() {
    document.documentElement.style.overflow = state.previousOverflow;
    host.remove();
  }

  let toastTimer;
  function showToast(message, isError = false) {
    clearTimeout(toastTimer);
    refs.toast.textContent = message;
    refs.toast.classList.toggle("is-error", isError);
    refs.toast.classList.add("is-visible");
    toastTimer = setTimeout(() => refs.toast.classList.remove("is-visible"), 2600);
  }

  function filterLabel(value) {
    return ({ all: "All", image: "Images", gif: "GIF", video: "Video", audio: "Audio" })[value] || value;
  }

  function formatDuration(seconds) {
    const total = Math.round(seconds);
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function nextPaint() {
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }

  function icon(name) {
    const icons = {
      logo: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6.5h16v13H4z"/><path d="M7 4.5h10M8 10h8M8 13h5"/></svg>`,
      download: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v11m0 0 4-4m-4 4-4-4M5 15v4h14v-4"/></svg>`,
      refresh: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M4.8 9A8 8 0 0 1 18.7 6.5L20 12M4 12l1.3 5.5A8 8 0 0 0 19.2 15"/></svg>`,
      close: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>`,
      media: `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m5 17 4-4 3 3 2-2 5 4"/></svg>`,
      audio: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V6l10-2v12M9 18a3 3 0 1 1-3-3h3m10 1a3 3 0 1 1-3-3h3"/></svg>`,
    };
    return icons[name] || "";
  }

  function shell() {
    return `
      <main class="app" tabindex="-1" aria-label="Media Shelf">
        <header class="toolbar">
          <div class="brand">
            <span class="brand-mark">${icon("logo")}</span>
            <strong>Media Shelf</strong>
            <span class="divider"></span>
            <span class="item-count">0 items</span>
          </div>
          <div class="filter-controls">
            <nav class="filters" aria-label="Media filters" role="tablist">
              <button class="is-selected" data-filter="all" role="tab" aria-selected="true">All</button>
              <button data-filter="image" role="tab" aria-selected="false">Images</button>
              <button data-filter="video" role="tab" aria-selected="false">Video</button>
              <button data-filter="audio" role="tab" aria-selected="false">Audio</button>
            </nav>
            <label class="size-filter">
              <span class="visually-hidden">Minimum pixel size</span>
              <select data-size-filter aria-label="Minimum pixel size">
                <option value="any">Any size</option>
                <option value="640">640px+</option>
                <option value="1280">1280px+</option>
                <option value="fhd">Full HD+</option>
                <option value="4k">4K+</option>
              </select>
            </label>
          </div>
          <div class="actions">
            <button class="secondary-button" data-action="rescan" type="button">${icon("refresh")}<span>Rescan</span></button>
            <button class="primary-button" data-action="download-all" type="button" disabled>${icon("download")}<span>Download all</span></button>
            <span class="divider"></span>
            <button class="icon-button" data-action="close" type="button" aria-label="Close Media Shelf">${icon("close")}</button>
          </div>
        </header>
        <section class="media-list" aria-live="polite"></section>
        <div class="toast" role="status"></div>
      </main>`;
  }

  function styles() {
    return `<style>
      :host { all: initial; color-scheme: light; }
      * { box-sizing: border-box; }
      button, audio, video { font: inherit; }
      button { -webkit-tap-highlight-color: transparent; }
      svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
      .app {
        --blue: #0866ff;
        --blue-hover: #0057dd;
        --text: #14161a;
        --muted: #667085;
        --border: #e1e5eb;
        --surface: #f7f8fa;
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        overflow: auto;
        background: #fff;
        color: var(--text);
        font-family: Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        font-size: 15px;
        line-height: 1.45;
        letter-spacing: -0.01em;
        outline: none;
      }
      .toolbar {
        position: sticky;
        top: 0;
        z-index: 4;
        min-height: 76px;
        display: grid;
        grid-template-columns: minmax(270px, 1fr) auto minmax(330px, 1fr);
        align-items: center;
        gap: 24px;
        padding: 12px 28px;
        background: rgba(255,255,255,.96);
        border-bottom: 1px solid var(--border);
        backdrop-filter: blur(14px);
      }
      .brand, .actions, .title-line, .metadata { display: flex; align-items: center; }
      .brand { gap: 14px; min-width: 0; }
      .brand > strong { font-size: 21px; font-weight: 700; letter-spacing: -0.035em; white-space: nowrap; }
      .brand-mark { display: grid; place-items: center; width: 30px; height: 30px; color: #fff; background: var(--blue); border-radius: 6px; }
      .brand-mark svg { width: 19px; height: 19px; stroke-width: 1.7; }
      .item-count { color: var(--muted); white-space: nowrap; font-size: 14px; }
      .divider { width: 1px; height: 28px; background: var(--border); flex: 0 0 auto; }
      .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
      .filter-controls { display: flex; align-items: center; justify-content: center; gap: 8px; }
      .filters { display: flex; align-items: center; gap: 3px; padding: 3px; border: 1px solid var(--border); border-radius: 9px; background: #fff; }
      .filters button { border: 0; background: transparent; color: #343944; border-radius: 6px; min-width: 72px; padding: 9px 14px; font-size: 14px; font-weight: 600; cursor: pointer; }
      .filters button:hover { background: var(--surface); }
      .filters button.is-selected { background: var(--blue); color: #fff; }
      .size-filter { position: relative; display: block; }
      .size-filter select { height: 43px; min-width: 112px; padding: 0 32px 0 12px; color: #343944; background: #fff; border: 1px solid var(--border); border-radius: 9px; font: 650 14px/1 Inter, ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -0.01em; cursor: pointer; }
      .size-filter select:hover { background-color: var(--surface); }
      .size-filter select:focus-visible { outline: 3px solid rgba(8,102,255,.25); outline-offset: 2px; }
      .actions { justify-content: flex-end; gap: 9px; }
      .secondary-button, .primary-button, .download-button, .icon-button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; border-radius: 7px; border: 1px solid transparent; font-size: 14px; font-weight: 650; cursor: pointer; transition: background .15s, border-color .15s, color .15s, transform .15s; }
      .secondary-button { padding: 10px 13px; background: #fff; color: #303540; }
      .secondary-button:hover { background: var(--surface); }
      .primary-button { padding: 11px 16px; color: #fff; background: var(--blue); }
      .primary-button:hover:not(:disabled) { background: var(--blue-hover); }
      .icon-button { width: 42px; height: 42px; background: #fff; color: #4b5360; }
      .icon-button:hover { background: var(--surface); color: var(--text); }
      button:focus-visible { outline: 3px solid rgba(8,102,255,.25); outline-offset: 2px; }
      button:disabled { opacity: .48; cursor: default; }
      .media-list { min-height: calc(100vh - 76px); display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); align-content: start; gap: 22px; padding: 24px 28px 40px; }
      .media-row { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-rows: auto minmax(70px, auto); column-gap: 12px; align-items: center; overflow: hidden; background: #fff; border: 1px solid var(--border); border-radius: 9px; content-visibility: auto; contain-intrinsic-size: 330px; transition: border-color .15s, box-shadow .15s, transform .15s; }
      .media-row:hover { border-color: #cbd2dc; box-shadow: 0 8px 24px rgba(20, 30, 50, .07); transform: translateY(-1px); }
      .preview { min-width: 0; }
      .media-row > .preview { grid-column: 1 / -1; align-self: start; border-bottom: 1px solid var(--border); }
      .image-preview, .preview > video { position: relative; display: block; width: 100%; aspect-ratio: 16 / 10; overflow: hidden; border-radius: 0; background: #eef1f5; border: 0; }
      .image-preview img { width: 100%; height: 100%; display: block; object-fit: cover; }
      .preview > video { object-fit: cover; background: #111; }
      .gif-marker { position: absolute; left: 9px; bottom: 9px; padding: 3px 7px; border-radius: 4px; color: #fff; background: rgba(18,20,24,.84); font-size: 11px; font-weight: 750; letter-spacing: .04em; }
      .audio-preview { aspect-ratio: 16 / 10; display: grid; grid-template-rows: 1fr auto; align-items: center; justify-items: center; gap: 12px; padding: 28px 18px 20px; background: var(--surface); }
      .audio-art { width: 78px; height: 78px; display: grid; place-items: center; color: #667085; background: #fff; border: 1px solid var(--border); border-radius: 12px; }
      .audio-art svg { width: 34px; height: 34px; }
      .audio-preview audio { width: 100%; min-width: 0; height: 42px; }
      .media-info { min-width: 0; align-self: center; padding: 13px 0 13px 14px; }
      .title-line { gap: 10px; min-width: 0; }
      .title-line strong { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 690; letter-spacing: -0.02em; }
      .extension { flex: 0 0 auto; padding: 2px 6px; color: #596170; background: #fff; border: 1px solid #d7dce4; border-radius: 5px; font-size: 11px; font-weight: 700; letter-spacing: .03em; }
      .metadata { flex-wrap: nowrap; gap: 6px; margin-top: 7px; overflow: hidden; color: var(--muted); font-size: 12px; white-space: nowrap; }
      .metadata > :last-child { overflow: hidden; text-overflow: ellipsis; }
      .download-button { width: 42px; height: 42px; margin-right: 12px; padding: 0; color: var(--blue); background: #fff; border-color: var(--blue); }
      .download-button span { display: none; }
      .download-button:hover:not(:disabled) { color: #fff; background: var(--blue); }
      .download-button.is-loading svg, .is-spinning svg { animation: spin .8s linear infinite; }
      .loading-state, .empty-state { grid-column: 1 / -1; min-height: calc(100vh - 124px); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 9px; padding: 48px 24px; text-align: center; color: var(--muted); }
      .loading-state strong, .empty-state strong { color: var(--text); font-size: 17px; }
      .empty-icon { width: 54px; height: 54px; display: grid; place-items: center; margin-bottom: 4px; color: #657084; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
      .empty-icon svg { width: 27px; height: 27px; }
      .empty-rescan { margin-top: 12px; border-color: var(--border); }
      .loader { width: 26px; height: 26px; margin-bottom: 5px; border: 2px solid #d9e4f7; border-top-color: var(--blue); border-radius: 50%; animation: spin .7s linear infinite; }
      .toast { position: fixed; left: 50%; bottom: 24px; z-index: 8; max-width: min(520px, calc(100vw - 32px)); padding: 11px 16px; border-radius: 8px; background: #17191d; color: #fff; box-shadow: 0 8px 24px rgba(10,18,32,.18); font-size: 13px; font-weight: 600; opacity: 0; transform: translate(-50%, 12px); pointer-events: none; transition: opacity .18s, transform .18s; }
      .toast.is-visible { opacity: 1; transform: translate(-50%, 0); }
      .toast.is-error { background: #b42318; }
      @keyframes spin { to { transform: rotate(360deg); } }
      @media (max-width: 980px) {
        .toolbar { grid-template-columns: 1fr auto; gap: 10px; padding: 10px 18px; }
        .filter-controls { grid-column: 1 / -1; grid-row: 2; justify-self: stretch; }
        .filters { flex: 1; }
        .filters button { flex: 1; min-width: 0; }
        .toolbar .actions .secondary-button span, .toolbar .actions .primary-button span, .actions .divider { display: none; }
        .toolbar .actions .secondary-button, .toolbar .actions .primary-button { width: 42px; height: 42px; padding: 0; }
        .media-list { min-height: calc(100vh - 125px); grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 16px; padding: 18px; }
      }
      @media (max-width: 700px) {
        .toolbar { position: relative; }
        .brand .divider, .item-count { display: none; }
        .brand > strong { font-size: 18px; }
        .filter-controls { flex-wrap: wrap; }
        .filters { flex-basis: 100%; }
        .size-filter, .size-filter select { width: 100%; }
        .media-list { grid-template-columns: 1fr; padding: 14px; }
        .image-preview, .preview > video { height: auto; }
      }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; animation-duration: .01ms !important; animation-iteration-count: 1 !important; }
      }
    </style>`;
  }
})();
