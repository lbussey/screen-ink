"use strict";

const byId = id => document.getElementById(id);
const canvas = byId("canvas");
const surface = byId("surface");
const stage = byId("stage");
const context = canvas.getContext("2d");
const tools = [...document.querySelectorAll("[data-tool]")];
const swatches = [...document.querySelectorAll("[data-color]")];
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

async function request(events) {
  const abort = new AbortController();
  const deadline = setTimeout(() => abort.abort(), 4000);
  const headers = { Authorization: "Bearer " + token };
  try {
    const options = { headers, signal: abort.signal, cache: "no-store" };
    if (events) {
      options.method = "POST";
      options.body = JSON.stringify(events);
      headers["Content-Type"] = "application/json";
    }
    const response = await fetch(events ? "/api/events" : "/api/state", options);
    if (response.status === 401) return { rejected: true };
    if (!response.ok) throw new Error("HTTP " + response.status);
    return await response.json();
  } finally {
    clearTimeout(deadline);
  }
}

function updateStatus(message, ready) {
  byId("status").lastElementChild.textContent = message;
  byId("status").classList.toggle("live", ready);
}

function refreshUi() {
  byId("pair-view").hidden = paired;
  byId("studio").hidden = !paired;
  byId("toggle").hidden = !paired;
  byId("toggle").disabled = !online;
  byId("toggle").textContent = state.enabled ? "Hide overlay" : "Show overlay";
  byId("undo").disabled = !online || !state.undo;
  byId("redo").disabled = !online || !state.redo;
  byId("clear").disabled = !online || !state.hasInk;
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
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const pixelsWide = Math.round(width * scale);
  const pixelsHigh = Math.round(height * scale);
  if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
    canvas.width = pixelsWide;
    canvas.height = pixelsHigh;
    previewed = 0;
    preview();
  }
}

function updateState(result) {
  const needsFit = !paired || result.width !== state.width || result.height !== state.height;
  state = result;
  paired = true;
  online = true;
  if (!state.enabled && active) finish(null, true);
  refreshUi();
  if (needsFit) fitCanvas();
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
      remember("");
      refreshUi();
      byId("pair-error").textContent = "Enter the current code from ScreenInk.";
    } else {
      updateState(result);
    }
  } catch {
    active = null;
    pending.length = 0;
    online = false;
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
  active = { pointer: event.pointerId, id, kind, color, fill, width, pressure, points: [point] };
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
    queue({ op: "end", id: mark.id, points: [sample(event, canvas.getBoundingClientRect(), mark.pressure, last[2])] });
  }
  preview();
}

function preview() {
  if (!active || active.kind !== "pen" || !previewed) context.clearRect(0, 0, canvas.width, canvas.height);
  if (!active) { previewed = 0; return; }
  const { color, fill, kind, points, pressure } = active;
  const scale = canvas.height / 900;
  const width = Math.max(1, active.width * scale);
  const position = point => [point[0] * canvas.width, point[1] * canvas.height];
  const [x, y] = position(points[0]);
  const [endX, endY] = position(points[points.length - 1]);
  context.strokeStyle = color;
  context.fillStyle = fill || color;
  context.lineWidth = width;
  context.lineCap = "round";
  context.lineJoin = "round";
  if (kind === "eraser") {
    context.strokeStyle = "#e4eefb";
    context.lineWidth = Math.max(1, scale);
    context.beginPath();
    context.arc(endX, endY, width / 2, 0, Math.PI * 2);
    context.stroke();
  } else if (kind === "pen") {
    const weight = p => Math.max(1, pressure ? width * (.3 + p * 1.4) : width);
    if (!previewed) {
      context.beginPath();
      context.arc(x, y, weight(points[0][2]) / 2, 0, Math.PI * 2);
      context.fill();
    }
    for (let i = Math.max(1, previewed); i < points.length; i++) {
      const from = points[i - 1], to = points[i];
      context.beginPath();
      context.lineWidth = weight((from[2] + to[2]) / 2);
      context.moveTo(...position(from));
      context.lineTo(...position(to));
      context.stroke();
    }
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
for (const op of ["undo", "redo", "clear", "toggle"]) byId(op).addEventListener("click", () => queue({ op }));
canvas.addEventListener("pointerdown", pointerDown);
canvas.addEventListener("pointermove", pointerMove);
canvas.addEventListener("pointerup", event => finish(event, false));
canvas.addEventListener("pointercancel", event => finish(event, true));
canvas.addEventListener("lostpointercapture", event => finish(event, true));
canvas.addEventListener("contextmenu", event => event.preventDefault());
document.addEventListener("visibilitychange", () => { if (document.hidden && active) finish(null, true); });
document.addEventListener("keydown", event => {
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
