"use strict";

const byId = id => document.getElementById(id);
const canvas = byId("canvas");
const inkCanvas = byId("ink-canvas");
const screenCanvas = byId("screen-canvas");
const surface = byId("surface");
const stage = byId("stage");
const context = canvas.getContext("2d");
const inkContext = inkCanvas.getContext("2d");
const screenContext = screenCanvas.getContext("2d");
const mirror = byId("mirror");
const showScreen = byId("show-screen");
const resetZoom = byId("reset-zoom");
const touches = new Map();
let zoom = 1, panX = 0, panY = 0;
let pinch = null, touchNavigation = false;
const palette = byId("palette");
const dragHandle = byId("move-toolbar");
const fullscreen = byId("fullscreen");
const compactToggle = byId("compact-toggle");
const compactItems = byId("compact-items");
const toolbarMore = byId("toolbar-more");
const toolbarOverflow = byId("toolbar-overflow");
const resizeHandle = byId("toolbar-resize");
const tools = [...document.querySelectorAll("[data-tool]")];
const swatches = [...document.querySelectorAll("[data-color]")];
const compactControls = [".tools", ".history", ".options", "#header-actions"]
  .flatMap(group => [...document.querySelector(group).children])
  .map(control => ({ control, home: control.parentElement }));
const widths = { ink: 6, eraser: 26, text: 34 };
const pending = [];
let tool = "pen";
let token = "";
let online = false;
let paired = false;
let state = { width: 16, height: 9, enabled: false };
let active = null;
let sent = false;
let frame = 0;
let gestureCount = 0;
let previewed = 0;
let recentGesture = null;
let mirroredInk = null;
let inkVersion = -1;
let mirrorEpoch = 0;
let loadingInk = false;
let screenshot = null;
let screenRequest = null;
let previewEraser = null;
let erasedPoints = 0;
let expanded = false;
let toolbarPosition = null;
let drag = null;
let resizeDrag = null;
let compactWidth = 740;
const toolbarMargin = 8;
const minimumCompactWidth = 180;
const random = crypto.getRandomValues(new Uint32Array(2));
const clientId = random[0].toString(36) + "-" + random[1].toString(36);

function cleanCode(value) {
  return value.toUpperCase().replace(/[\s-]/g, "").replace(/[OI]/g, letter => letter === "O" ? "0" : "1");
}

function storedCode() {
  try { return sessionStorage.getItem("screenink-code") || ""; }
  catch { return ""; }
}

function remember(value) {
  try { sessionStorage.setItem("screenink-code", value); }
  catch { /* The current tab can still connect. */ }
}

async function request(events, raster = null, abort = new AbortController()) {
  const deadline = setTimeout(() => abort.abort(), raster === "screen" ? 12000 : 4000);
  const headers = { Authorization: "Bearer " + token };
  try {
    const options = { headers, signal: abort.signal, cache: "no-store" };
    if (events) {
      options.method = "POST";
      options.body = JSON.stringify(events);
      headers["Content-Type"] = "application/json";
    }
    const path = raster ? "/api/" + raster : events ? "/api/events" : "/api/state";
    const response = await fetch(path, options);
    if (response.status === 401) return { rejected: true };
    if (!response.ok) throw new Error("HTTP " + response.status);
    if (raster) {
      const version = Number(response.headers.get("X-ScreenInk-Version"));
      return { version, image: await createImageBitmap(await response.blob()) };
    }
    return await response.json();
  } finally {
    clearTimeout(deadline);
  }
}

function updateStatus(message, ready) {
  const label = byId("status").lastElementChild;
  if (label.textContent !== message) label.textContent = message;
  byId("status").classList.toggle("live", ready);
}

function refreshUi() {
  byId("pair-view").hidden = paired;
  byId("studio").hidden = !paired;
  fullscreen.hidden = !paired;
  byId("toggle").hidden = !paired;
  byId("toggle").disabled = !online;
  const overlayLabel = state.enabled ? "Hide overlay" : "Show overlay";
  if (byId("toggle").textContent !== overlayLabel) byId("toggle").textContent = overlayLabel;
  byId("undo").disabled = !online || !state.undo;
  byId("redo").disabled = !online || !state.redo;
  byId("clear").disabled = !online || !state.hasInk;
  showScreen.disabled = !online;
  surface.classList.toggle("overlay-disabled", !online || !state.enabled);
  byId("resolution").textContent = state.width + " × " + state.height;
  if (!paired) updateStatus("Connect to workstation", false);
  else if (!online) updateStatus("Reconnecting", false);
  else updateStatus(state.enabled ? "Overlay on" : "Overlay off", state.enabled);
  refreshPrompt();
}

function refreshPrompt() {
  const message = byId("pad-message");
  const prompt = !online ? "Waiting for workstation" : !state.enabled ? "Overlay is off" :
    tool === "text" && !byId("annotation").value.trim() ? "Type text to place it" : "";
  message.hidden = !prompt;
  message.textContent = prompt;
}

function fitCanvas() {
  if (!paired) return;
  const stageBox = stage.getBoundingClientRect();
  const ratio = state.width / state.height;
  const width = Math.max(1, Math.floor(Math.min(stageBox.width, stageBox.height * ratio)));
  const height = Math.max(1, Math.floor(width / ratio));
  surface.style.width = width + "px";
  surface.style.height = height + "px";
  applyZoom(zoom, panX, panY);
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const pixelsWide = Math.round(width * scale);
  const pixelsHigh = Math.round(height * scale);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    inkCanvas.width = pixelsWide;
    inkCanvas.height = pixelsHigh;
    renderScreen();
    previewed = 0;
    renderMirroredInk(true);
    preview();
  }
}

function updateState(result) {
  const needsFit = !paired || result.width !== state.width || result.height !== state.height;
  if (paired && result.displayVersion !== state.displayVersion && showScreen.checked)
    clearScreen("Display changed. Turn Show screen on again.");
  if (paired && result.displayVersion !== state.displayVersion) applyZoom(1, 0, 0);
  state = result;
  paired = true;
  online = true;
  if (!state.enabled && active) finish(null, true);
  refreshUi();
  if (needsFit) fitCanvas();
  refreshMirroredInk();
}

function renderScreen() {
  screenCanvas.hidden = !screenshot;
  surface.classList.toggle("has-screen", Boolean(screenshot));
  const width = screenshot?.width ?? 1;
  const height = screenshot?.height ?? 1;
  if (screenCanvas.width !== width) screenCanvas.width = width;
  if (screenCanvas.height !== height) screenCanvas.height = height;
  screenContext.clearRect(0, 0, screenCanvas.width, screenCanvas.height);
  if (screenshot) screenContext.drawImage(screenshot, 0, 0, screenCanvas.width, screenCanvas.height);
}

function clearScreen(message = "") {
  screenRequest?.abort();
  screenRequest = null;
  screenshot?.close();
  screenshot = null;
  showScreen.checked = false;
  byId("screen-status").textContent = message;
  renderScreen();
}

async function toggleScreen() {
  if (!showScreen.checked || !online) {
    clearScreen();
    return;
  }
  const abort = new AbortController();
  screenRequest = abort;
  byId("screen-status").textContent = "Capturing screen…";
  try {
    const frame = await request(null, "screen", abort);
    if (screenRequest !== abort) {
      frame.image?.close();
      return;
    }
    if (!frame.image) {
      clearScreen("Reconnect to capture the screen.");
      return;
    }
    if (frame.version !== state.displayVersion) {
      frame.image.close();
      clearScreen("Display changed. Turn Show screen on again.");
      return;
    }
    screenshot = frame.image;
    screenRequest = null;
    byId("screen-status").textContent = "";
    renderScreen();
  } catch {
    if (screenRequest === abort) clearScreen("Screen capture failed. Turn Show screen on to try again.");
  }
}

function renderMirroredInk(reset = false) {
  const mark = active || recentGesture?.mark;
  const eraser = mirroredInk && mark?.kind === "eraser" ? mark : null;
  if (reset || eraser !== previewEraser) {
    inkContext.clearRect(0, 0, inkCanvas.width, inkCanvas.height);
    if (mirroredInk) inkContext.drawImage(mirroredInk, 0, 0, inkCanvas.width, inkCanvas.height);
    previewEraser = eraser;
    erasedPoints = 0;
  }
  if (eraser && eraser.points.length > erasedPoints) {
    inkContext.globalCompositeOperation = "destination-out";
    drawFreehand(inkContext, eraser, erasedPoints);
    inkContext.globalCompositeOperation = "source-over";
    erasedPoints = eraser.points.length;
  }
}

function replaceInk(image, version) {
  mirroredInk?.close();
  mirroredInk = image;
  inkVersion = version;
  if (recentGesture?.version != null && recentGesture.version <= inkVersion) recentGesture = null;
  renderMirroredInk(true);
  preview();
}

function resetMirror() {
  mirrorEpoch++;
  recentGesture = null;
  replaceInk(null, -1);
}

async function refreshMirroredInk() {
  if (!mirror.checked || !online || !state.enabled || state.inkVersion <= inkVersion) return;
  if (!state.hasInk) {
    replaceInk(null, state.inkVersion);
    return;
  }
  if (loadingInk) return;
  loadingInk = true;
  const epoch = mirrorEpoch;
  let updated = false;
  try {
    const frame = await request(null, "ink");
    if (frame.image) {
      if (epoch === mirrorEpoch && frame.version > inkVersion) {
        replaceInk(frame.image, frame.version);
        updated = true;
      } else {
        frame.image.close();
      }
    }
  } catch {
    // The next state poll retries the ink download.
  } finally {
    loadingInk = false;
    if (updated || epoch !== mirrorEpoch) refreshMirroredInk();
  }
}

function updateMirrorPreference() {
  try { localStorage.setItem("screenink-mirror", String(mirror.checked)); }
  catch { /* The current tab can still use the preference. */ }
  byId("guide").textContent = mirror.checked
    ? "The pad mirrors annotations from the workstation."
    : "Ink appears on the workstation. This pad previews the current gesture.";
  if (mirror.checked) refreshMirroredInk();
  else resetMirror();
}

async function connect(value) {
  token = cleanCode(value);
  const error = byId("pair-error");
  error.textContent = "";
  if (!/^[0-9A-HJKMNP-TV-Z]{10}$/.test(token)) {
    error.textContent = "Enter the ten characters shown on the workstation.";
    return;
  }
  const button = byId("pair-form").querySelector("button");
  button.disabled = true;
  try {
    const result = await request();
    if (result.rejected) {
      remember("");
      error.textContent = "That code has expired or is incorrect. Check ScreenInk for the current code.";
      return;
    }
    remember(token);
    if (location.hash) history.replaceState(null, "", location.pathname);
    updateState(result);
  } catch {
    error.textContent = "Could not reach ScreenInk. Check that it’s open on the workstation.";
  } finally {
    button.disabled = false;
  }
}

function queue(event) {
  const last = pending[pending.length - 1];
  if (last && last.op === "move" && event.op === "move" && last.id === event.id &&
      last.points.length + event.points.length <= 64) {
    last.points.push(...event.points);
  } else {
    pending.push(event);
  }
  schedule();
}

function schedule() {
  if (!sent && !frame) frame = requestAnimationFrame(() => {
    frame = 0;
    if (pending.length) exchange(pending.splice(0, 14));
  });
}

async function exchange(events) {
  if (sent || !paired) return;
  sent = true;
  try {
    const result = await request(events);
    if (result.rejected) {
      paired = online = false;
      active = null;
      pending.length = 0;
      resetMirror();
      clearScreen();
      if (expanded) leaveFullscreen();
      remember("");
      refreshUi();
      byId("pair-error").textContent = "Enter the current code from ScreenInk.";
    } else {
      if (recentGesture && events?.some(event => event.op === "end" && event.id === recentGesture.mark.id)) {
        recentGesture.version = result.inkVersion;
        if (result.inkVersion <= inkVersion) {
          recentGesture = null;
          preview();
        }
      }
      updateState(result);
    }
  } catch {
    active = null;
    pending.length = 0;
    online = false;
    recentGesture = null;
    preview();
    refreshUi();
  } finally {
    sent = false;
    if (pending.length) schedule();
  }
}

function widthKey() { return tool === "text" || tool === "eraser" ? tool : "ink"; }

function selectTool(value) {
  tool = value;
  for (const button of tools) button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
  const width = byId("width");
  width.min = tool === "text" ? "12" : "1";
  width.max = tool === "text" ? "108" : tool === "eraser" ? "120" : "40";
  width.value = widths[widthKey()];
  byId("size-label").textContent = tool === "text" ? "Text size" : "Width";
  byId("width-value").value = width.value;
  byId("color-options").hidden = tool === "eraser";
  byId("pen-options").hidden = tool !== "pen";
  byId("shape-options").hidden = tool !== "rectangle" && tool !== "ellipse";
  byId("text-options").hidden = tool !== "text";
  refreshPrompt();
}

function selectColor(color) {
  byId("stroke").value = color;
  for (const button of swatches) button.setAttribute("aria-pressed", String(button.dataset.color === color));
}

const clamp = value => Math.min(1, Math.max(0, value));

function sample(event, bounds, pressure, previous) {
  return [
    Number(clamp((event.clientX - bounds.left) / bounds.width).toFixed(5)),
    Number(clamp((event.clientY - bounds.top) / bounds.height).toFixed(5)),
    pressure ? Number((event.pressure || previous || .5).toFixed(3)) : .5
  ];
}

function pointerDown(event) {
  if (!online || !state.enabled || active || (event.pointerType === "touch" && !byId("finger").checked)) return;
  const penEraser = event.pointerType === "pen" && (event.button === 5 || (event.buttons & 32) !== 0);
  if (event.button !== 0 && !penEraser) return;
  const kind = penEraser ? "eraser" : tool;
  const text = byId("annotation").value.trim();
  if (kind === "text" && !text) { byId("annotation").focus(); return; }
  event.preventDefault();
  const bounds = canvas.getBoundingClientRect();
  const pressure = kind === "pen" && event.pointerType === "pen" && byId("pressure").checked;
  const point = sample(event, bounds, pressure);
  const id = clientId + "-" + (++gestureCount);
  const color = byId("stroke").value;
  const fill = (kind === "rectangle" || kind === "ellipse") && byId("filled").checked ? byId("fill").value : null;
  const width = kind === "eraser" ? widths.eraser : widths[widthKey()];
  queue({ op: "begin", id, tool: kind, color, fill, text, width, pressure, points: [point] });
  if (kind === "text") {
    queue({ op: "end", id });
    return;
  }
  recentGesture = null;
  previewed = 0;
  active = { pointer: event.pointerId, pointerType: event.pointerType, id, kind, color, fill, width, pressure, points: [point] };
  canvas.setPointerCapture(event.pointerId);
  preview();
}

function pointerMove(event) {
  if (!active || active.pointer !== event.pointerId) return;
  const bounds = canvas.getBoundingClientRect();
  const coalesced = event.getCoalescedEvents?.() || [];
  const freehand = active.kind === "pen" || active.kind === "eraser";
  const samples = freehand && coalesced.length ? coalesced : [event];
  for (let offset = 0; offset < samples.length; offset += 64) {
    const points = samples.slice(offset, offset + 64).map(item => sample(item, bounds, active.pressure));
    if (freehand) active.points.push(...points);
    else active.points[1] = points[points.length - 1];
    queue({ op: "move", id: active.id, points });
  }
  preview();
}

function finish(event, cancel) {
  if (!active || (event && event.pointerId !== active.pointer)) return;
  const mark = active;
  active = null;
  if (canvas.hasPointerCapture(mark.pointer)) canvas.releasePointerCapture(mark.pointer);
  if (cancel) queue({ op: "cancel", id: mark.id });
  else {
    const last = mark.points[mark.points.length - 1];
    const point = sample(event, canvas.getBoundingClientRect(), mark.pressure, last[2]);
    if (mirror.checked) {
      if (mark.kind === "pen" || mark.kind === "eraser") mark.points.push(point);
      else mark.points[1] = point;
      recentGesture = { mark, version: null };
    }
    queue({ op: "end", id: mark.id, points: [point] });
  }
  preview();
}

function preview() {
  renderMirroredInk();
  const mark = active || recentGesture?.mark;
  if (!mark || mark.kind !== "pen" || !previewed) context.clearRect(0, 0, canvas.width, canvas.height);
  if (!mark) { previewed = 0; return; }
  const { color, fill, kind, points } = mark;
  const scale = canvas.height / 900;
  const width = Math.max(1, mark.width * scale);
  const position = point => [point[0] * canvas.width, point[1] * canvas.height];
  const [x, y] = position(points[0]);
  const [endX, endY] = position(points[points.length - 1]);
  context.strokeStyle = color;
  context.fillStyle = fill || color;
  context.lineWidth = width;
  context.lineCap = "round";
  context.lineJoin = "round";
  if (kind === "eraser") {
    if (!active) return;
    context.strokeStyle = "#e4eefb";
    context.lineWidth = Math.max(1, scale);
    context.beginPath();
    context.arc(endX, endY, width / 2, 0, Math.PI * 2);
    context.stroke();
  } else if (kind === "pen") {
    drawFreehand(context, mark, previewed);
    previewed = points.length;
  } else if (kind === "line" || kind === "arrow") {
    const dx = endX - x, dy = endY - y;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(endX, endY);
    if (kind === "arrow" && (dx || dy)) {
      const angle = Math.atan2(dy, dx);
      const length = Math.min(Math.hypot(dx, dy) * .7, Math.max(canvas.height * .016, width * 3));
      for (const offset of [-.55, .55]) {
        context.moveTo(endX, endY);
        context.lineTo(endX - length * Math.cos(angle + offset), endY - length * Math.sin(angle + offset));
      }
    }
    context.stroke();
  } else {
    const left = Math.min(x, endX), top = Math.min(y, endY);
    const w = Math.abs(endX - x), h = Math.abs(endY - y);
    if (!w || !h) return;
    context.beginPath();
    if (kind === "rectangle") context.rect(left, top, w, h);
    else context.ellipse(left + w / 2, top + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    if (fill) context.fill();
    context.stroke();
  }
}

function drawFreehand(target, mark, drawn) {
  const points = mark.points;
  const { width, height } = target.canvas;
  const size = mark.width * height / 900;
  const weight = p => Math.max(1, mark.pressure ? size * (.3 + p * 1.4) : size);
  target.strokeStyle = target.fillStyle = mark.kind === "eraser" ? "#000" : mark.color;
  target.lineCap = "round";
  if (!drawn) {
    target.beginPath();
    target.arc(points[0][0] * width, points[0][1] * height, weight(points[0][2]) / 2, 0, Math.PI * 2);
    target.fill();
  }
  for (let i = Math.max(1, drawn); i < points.length; i++) {
    const from = points[i - 1], to = points[i];
    target.beginPath();
    target.lineWidth = weight((from[2] + to[2]) / 2);
    target.moveTo(from[0] * width, from[1] * height);
    target.lineTo(to[0] * width, to[1] * height);
    target.stroke();
  }
}

function positionToolbar(x, y) {
  if (!expanded) return;
  const margin = toolbarMargin;
  const root = document.documentElement;
  const maxX = root.clientWidth - palette.offsetWidth - margin;
  const maxY = root.clientHeight - palette.offsetHeight - margin;
  const left = Math.max(margin, Math.min(maxX, x ?? (root.clientWidth - palette.offsetWidth) / 2));
  const top = Math.max(margin, Math.min(maxY, y ?? margin));
  toolbarPosition = { x: left, y: top };
  palette.style.left = left + "px";
  palette.style.top = top + "px";
  if (toolbarOverflow.matches(":popover-open")) positionOverflow();
}

function setExpanded(value) {
  if (value === expanded) return;
  if (active) finish(null, true);
  expanded = value;
  if (!value) setCompact(false);
  document.body.classList.toggle("expanded", value);
  const destination = byId(value ? "floating-header" : "page-header");
  byId("floating-header").hidden = !value;
  destination.append(byId("header-actions"));
  fullscreen.textContent = value
    ? document.fullscreenElement ? "Exit full screen" : "Exit expanded view"
    : "Full screen";
  if (value) positionToolbar(toolbarPosition?.x, toolbarPosition?.y);
  fitCanvas();
  if (paired) fullscreen.focus({ preventScroll: true });
}

function setCompact(value) {
  if (value === palette.classList.contains("compact")) return;
  palette.classList.toggle("compact", value);
  compactItems.hidden = resizeHandle.hidden = !value;
  if (value) {
    palette.style.setProperty("--compact-width", compactWidth + "px");
    layoutCompact();
  } else {
    toolbarOverflow.hidePopover();
    toolbarMore.hidden = true;
    for (const { control, home } of compactControls) home.append(control);
  }
  compactToggle.textContent = value ? "+" : "−";
  const label = value ? "Expand toolbar" : "Minimize toolbar";
  compactToggle.setAttribute("aria-label", label);
  compactToggle.title = label;
  positionToolbar(toolbarPosition?.x, toolbarPosition?.y);
}

compactToggle.addEventListener("click", () => setCompact(!palette.classList.contains("compact")));

function layoutCompact() {
  if (!expanded || compactItems.hidden || !palette.offsetWidth) return;
  const focus = document.activeElement;
  const moreHadFocus = focus === toolbarMore;
  // Measure in the row's actual styles, then move the controls that don't fit.
  // Moving the existing nodes keeps their values, IDs, and event listeners intact.
  toolbarMore.hidden = false;
  compactItems.append(...compactControls.map(({ control }) => control));
  const rowEnd = compactItems.getBoundingClientRect().right;
  const fullEnd = rowEnd + toolbarMore.getBoundingClientRect().width + parseFloat(getComputedStyle(compactItems.parentElement).columnGap);
  const items = [...compactItems.children].filter(control => control.getClientRects().length);
  if (items.at(-1)?.getBoundingClientRect().right > fullEnd) {
    toolbarOverflow.append(...items.filter(control => control.getBoundingClientRect().right > rowEnd));
  } else {
    toolbarOverflow.hidePopover();
    toolbarMore.hidden = true;
  }
  if (moreHadFocus && toolbarMore.hidden) resizeHandle.focus({ preventScroll: true });
  else if (focus && document.activeElement !== focus &&
      (compactItems.contains(focus) || toolbarOverflow.contains(focus))) {
    const target = toolbarOverflow.contains(focus) && !toolbarOverflow.matches(":popover-open") ? toolbarMore : focus;
    target.focus({ preventScroll: true });
  }
  const available = document.documentElement.clientWidth - toolbarMargin * 2;
  resizeHandle.setAttribute("aria-valuemin", Math.min(minimumCompactWidth, available));
  resizeHandle.setAttribute("aria-valuemax", available);
  resizeHandle.setAttribute("aria-valuenow", palette.offsetWidth);
}

function positionOverflow() {
  const { clientWidth, clientHeight } = document.documentElement;
  const anchor = toolbarMore.getBoundingClientRect();
  const width = Math.min(420, clientWidth - toolbarMargin * 2);
  const below = clientHeight - anchor.bottom - toolbarMargin * 2;
  const above = anchor.top - toolbarMargin * 2;
  Object.assign(toolbarOverflow.style, {
    width: width + "px",
    left: Math.max(toolbarMargin, Math.min(anchor.right - width, clientWidth - width - toolbarMargin)) + "px",
    top: below >= above ? anchor.bottom + toolbarMargin + "px" : "auto",
    bottom: below < above ? clientHeight - anchor.top + toolbarMargin + "px" : "auto",
    maxHeight: Math.max(0, below, above) + "px"
  });
}

toolbarOverflow.addEventListener("beforetoggle", event => {
  if (event.newState === "open") positionOverflow();
});
const toolbarObserver = new MutationObserver(records => {
  if (records.some(record => record.type === "childList" || (record.oldValue !== null) !== record.target.hidden))
    layoutCompact();
});
for (const { control } of compactControls)
  toolbarObserver.observe(control, { attributeFilter: ["hidden"], attributeOldValue: true });
for (const label of [byId("status").lastElementChild, byId("toggle"), byId("size-label"), byId("screen-status")])
  toolbarObserver.observe(label, { childList: true, attributeFilter: ["hidden"], attributeOldValue: true });

function resizeToolbar(width, limit = document.documentElement.clientWidth - toolbarMargin * 2) {
  compactWidth = Math.min(limit, Math.max(minimumCompactWidth, Math.round(width)));
  palette.style.setProperty("--compact-width", compactWidth + "px");
  layoutCompact();
  positionToolbar(toolbarPosition?.x, toolbarPosition?.y);
}

resizeHandle.addEventListener("pointerdown", event => {
  if (resizeDrag || event.button !== 0) return;
  resizeDrag = { id: event.pointerId, x: event.clientX, width: palette.offsetWidth };
  resizeHandle.setPointerCapture(event.pointerId);
  event.preventDefault();
});
resizeHandle.addEventListener("pointermove", event => {
  if (event.pointerId === resizeDrag?.id) {
    const limit = document.documentElement.clientWidth - palette.offsetLeft - toolbarMargin;
    resizeToolbar(resizeDrag.width + event.clientX - resizeDrag.x, limit);
  }
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  resizeHandle.addEventListener(type, event => { if (event.pointerId === resizeDrag?.id) resizeDrag = null; });
}
resizeHandle.addEventListener("keydown", event => {
  const step = event.shiftKey ? 48 : 12;
  const width = {
    ArrowLeft: palette.offsetWidth - step, ArrowRight: palette.offsetWidth + step,
    Home: minimumCompactWidth, End: document.documentElement.clientWidth - toolbarMargin * 2
  }[event.key];
  if (width === undefined) return;
  event.preventDefault();
  resizeToolbar(width);
});

async function leaveFullscreen() {
  if (document.fullscreenElement) await document.exitFullscreen();
  else setExpanded(false);
}

async function toggleFullscreen() {
  if (expanded) {
    await leaveFullscreen();
    return;
  }
  try {
    if (document.fullscreenEnabled) await document.documentElement.requestFullscreen();
  } catch { /* Use the available browser viewport if fullscreen is blocked. */ }
  setExpanded(true);
}

fullscreen.addEventListener("click", toggleFullscreen);
document.addEventListener("fullscreenchange", () => setExpanded(Boolean(document.fullscreenElement)));
new ResizeObserver(() => {
  layoutCompact();
  positionToolbar(toolbarPosition?.x, toolbarPosition?.y);
}).observe(palette);
window.addEventListener("resize", () => {
  const available = document.documentElement.clientWidth - toolbarMargin * 2;
  resizeHandle.setAttribute("aria-valuemax", available);
  positionToolbar(toolbarPosition?.x, toolbarPosition?.y);
});
dragHandle.addEventListener("pointerdown", event => {
  if (!expanded || drag || event.button !== 0) return;
  const box = palette.getBoundingClientRect();
  drag = { id: event.pointerId, offsetX: event.clientX - box.left, offsetY: event.clientY - box.top };
  dragHandle.setPointerCapture(event.pointerId);
  event.preventDefault();
});
dragHandle.addEventListener("pointermove", event => {
  if (event.pointerId === drag?.id)
    positionToolbar(event.clientX - drag.offsetX, event.clientY - drag.offsetY);
});
for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  dragHandle.addEventListener(type, event => { if (event.pointerId === drag?.id) drag = null; });
}
dragHandle.addEventListener("keydown", event => {
  const direction = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
  if (!direction || !toolbarPosition) return;
  event.preventDefault();
  const step = event.shiftKey ? 48 : 12;
  positionToolbar(toolbarPosition.x + direction[0] * step, toolbarPosition.y + direction[1] * step);
});

byId("pair-form").addEventListener("submit", event => {
  event.preventDefault();
  connect(byId("pair-code").value);
});
for (const button of tools) button.addEventListener("click", () => selectTool(button.dataset.tool));
for (const button of swatches) button.addEventListener("click", () => selectColor(button.dataset.color));
byId("stroke").addEventListener("input", event => selectColor(event.target.value));
byId("width").addEventListener("input", event => {
  widths[widthKey()] = Number(event.target.value);
  byId("width-value").value = event.target.value;
});
byId("filled").addEventListener("change", event => { byId("fill").disabled = !event.target.checked; });
byId("annotation").addEventListener("input", refreshPrompt);
mirror.addEventListener("change", updateMirrorPreference);
showScreen.addEventListener("change", toggleScreen);
try { mirror.checked = localStorage.getItem("screenink-mirror") === "true"; }
catch { /* Mirroring defaults to off. */ }
updateMirrorPreference();
for (const op of ["undo", "redo", "clear", "toggle"]) byId(op).addEventListener("click", () => queue({ op }));
function applyZoom(scale, x, y) {
  zoom = scale;
  panX = Math.max(surface.clientWidth * (1 - zoom), Math.min(0, x));
  panY = Math.max(surface.clientHeight * (1 - zoom), Math.min(0, y));
  surface.style.setProperty("--pad-transform", `translate(${panX}px, ${panY}px) scale(${zoom})`);
  resetZoom.disabled = zoom === 1;
}

function touchPair() {
  const [a, b] = touches.values();
  const bounds = surface.getBoundingClientRect();
  return {
    x: (a.clientX + b.clientX) / 2 - bounds.left,
    y: (a.clientY + b.clientY) / 2 - bounds.top,
    distance: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
  };
}

function startPinch() {
  const pair = touchPair();
  pinch = {
    distance: pair.distance, scale: zoom,
    x: (pair.x - panX) / zoom, y: (pair.y - panY) / zoom
  };
}

resetZoom.addEventListener("click", () => applyZoom(1, 0, 0));
canvas.addEventListener("pointerdown", event => {
  if (event.pointerType !== "touch") {
    if (!touchNavigation) pointerDown(event);
    return;
  }
  if (active && active.pointerType !== "touch") return;
  touches.set(event.pointerId, event);
  if (touches.size >= 2) {
    touchNavigation = true;
    if (active) {
      const pointer = active.pointer;
      finish(null, true);
      canvas.setPointerCapture(pointer);
    }
    startPinch();
  } else if (!touchNavigation && tool !== "text") {
    pointerDown(event);
  }
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", event => {
  if (touches.has(event.pointerId)) {
    touches.set(event.pointerId, event);
    if (pinch) {
      const pair = touchPair();
      const scale = Math.max(1, Math.min(5, pinch.scale * pair.distance / pinch.distance));
      applyZoom(scale, pair.x - pinch.x * scale, pair.y - pinch.y * scale);
    }
  }
  pointerMove(event);
});
for (const type of ["pointerup", "pointercancel"]) {
  canvas.addEventListener(type, event => {
    const canceled = type === "pointercancel";
    const wasTouch = touches.delete(event.pointerId);
    if (wasTouch && touchNavigation) {
      if (touches.size >= 2) startPinch();
      else pinch = null;
      if (!touches.size) touchNavigation = false;
      return;
    }
    if (wasTouch && !canceled && !active && tool === "text") pointerDown(event);
    finish(event, canceled);
  });
}
canvas.addEventListener("lostpointercapture", event => finish(event, true));
canvas.addEventListener("contextmenu", event => event.preventDefault());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) return;
  if (active) finish(null, true);
  touches.clear();
  pinch = null;
  touchNavigation = false;
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && toolbarOverflow.matches(":popover-open")) return;
  if (event.key === "Escape" && expanded && !document.fullscreenElement) {
    setExpanded(false);
    return;
  }
  if (!online || event.target instanceof HTMLInputElement || !(event.ctrlKey || event.metaKey)) return;
  const key = event.key.toLowerCase();
  if (key !== "z" && key !== "y") return;
  event.preventDefault();
  queue({ op: key === "y" || event.shiftKey ? "redo" : "undo" });
});
new ResizeObserver(fitCanvas).observe(stage);
setInterval(() => { if (paired && !sent && !pending.length) exchange(); }, 1500);
const initialCode = location.hash.slice(1) || storedCode();
if (initialCode) {
  byId("pair-code").value = cleanCode(initialCode);
  connect(initialCode);
}
