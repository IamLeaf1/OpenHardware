"use strict";

// ---- state ----------------------------------------------------------------
const nodes = [];             // { uid, lib_id, ref, value, description, pins:[{number,name,type}], x, y }
// Each edge is a rich "link" object (see makeLink). Beyond identity + routing
// it carries the connections (5V/3V3/I2C/GPIO/... between the two blocks) and
// any inline passives (caps/resistors/inductors) the engine adds. The AI engine
// populates `connections`/`parts` later; created here empty but well-shaped.
//   { id, from:uid, to:uid, points:[{x,y}],
//     connections:[{ id, kind, label, net, fromPin:{number,name}|null,
//                    toPin:{number,name}|null, properties:{} }],
//     parts:[{ id, role, lib_id, value, ref, properties:{} }],
//     meta:{ autoPopulated:false, notes:"" } }
const edges = [];
const symbolCache = {};       // lib_id -> detail (pins, etc.)
let uidCounter = 0;
let edgeCounter = 0;
let selectedEdgeId = null;

// right-side inspector tabs (components and links share the strip)
const openTabs = [];          // tab keys (nodeTabKey/linkTabKey), in tab order
let activeTab = null;         // key of the active tab, or null

// click-to-draw wiring
let drawing = null;           // { fromUid, points:[{x,y}] } while a wire is being drawn
let lastPointer = { x: 0, y: 0 }; // world-coord cursor position (for the live wire)
const wireUndo = [];          // stack of created edge ids (Ctrl+Z)
const DRAG_THRESHOLD = 4;     // px of movement before a node press counts as a drag

// ---- view transform (pan + zoom) ------------------------------------------
let zoom = 1;
let panX = 0;
let panY = 0;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;
const GRID = 12.7;

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function applyTransform() {
  const world = $("#world");
  world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  const canvas = $("#canvas");
  canvas.style.backgroundSize = `${GRID * zoom}px ${GRID * zoom}px`;
  canvas.style.backgroundPosition = `${panX + 8 * zoom}px ${panY + 8 * zoom}px`;
  const rb = $("#zoom-reset");
  if (rb) rb.textContent = `${Math.round(zoom * 100)}%`;
}

// Zoom toward a screen point (clientX/clientY), keeping that point fixed.
function zoomAt(targetZoom, clientX, clientY) {
  const rect = $("#canvas").getBoundingClientRect();
  const mx = clientX - rect.left;
  const my = clientY - rect.top;
  const nz = clamp(targetZoom, MIN_ZOOM, MAX_ZOOM);
  if (nz === zoom) return;
  panX = mx - (mx - panX) * (nz / zoom);
  panY = my - (my - panY) * (nz / zoom);
  zoom = nz;
  applyTransform();
}

// ---- helpers --------------------------------------------------------------
const $ = (sel) => document.querySelector(sel);

async function api(path, opts) {
  const res = await fetch(path, opts);
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try { const j = await res.json(); if (j.detail) msg = j.detail; } catch (e) {}
    throw new Error(msg);
  }
  return res;
}

function toast(msg, isErr) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("err", !!isErr);
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), 3200);
}

const nodeByUid = (uid) => nodes.find((n) => n.uid === uid);
const edgeById = (id) => edges.find((e) => e.id === id);

// Short display name for a block: the symbol name after the library nickname.
const componentName = (lib_id) => (lib_id.includes(":") ? lib_id.split(":").pop() : lib_id);

// Short label for a placed block (its ref if set, else the symbol name).
const blockShortName = (uid) => {
  const n = nodeByUid(uid);
  return n ? (n.ref || componentName(n.lib_id)) : "?";
};

// Inspector tabs address either a component or a link. Composite string keys
// keep the two id spaces (node uids vs edge ids) from colliding.
const nodeTabKey = (uid) => `n${uid}`;
const linkTabKey = (id) => `l${id}`;
function tabTarget(key) {
  if (key == null) return null;
  const id = Number(key.slice(1));
  if (key[0] === "n") { const n = nodeByUid(id); return n ? { kind: "node", node: n } : null; }
  if (key[0] === "l") { const e = edgeById(id); return e ? { kind: "link", edge: e } : null; }
  return null;
}

// ---- sidebar: libraries + symbols -----------------------------------------
async function loadLibraries() {
  const box = $("#libraries");
  try {
    const libs = await (await api("/api/libraries")).json();
    box.innerHTML = "";
    if (!libs.length) {
      box.innerHTML = '<div style="padding:14px;color:#8c97a3;font-family:var(--mono);font-size:12px">no libraries found. add one via KICAD_SYMBOL_DIR.</div>';
      return;
    }
    for (const lib of libs) box.appendChild(renderLib(lib));
  } catch (e) {
    box.innerHTML = `<div style="padding:14px;color:#7a2020">failed to load libraries: ${e.message}</div>`;
  }
}

function renderLib(lib) {
  const wrap = document.createElement("div");
  wrap.className = "lib";
  wrap.dataset.nickname = lib.nickname;

  const head = document.createElement("div");
  head.className = "lib-head";
  head.innerHTML =
    `<span class="lib-name"><span class="chev">›</span>${lib.nickname}</span>` +
    `<span class="lib-count">${lib.symbol_count}</span>`;
  const symbols = document.createElement("div");
  symbols.className = "symbols";
  symbols.dataset.loaded = "0";

  head.addEventListener("click", async () => {
    wrap.classList.toggle("open");
    if (wrap.classList.contains("open") && symbols.dataset.loaded === "0") {
      await loadSymbols(lib.nickname, symbols);
    }
  });

  wrap.appendChild(head);
  wrap.appendChild(symbols);
  return wrap;
}

async function loadSymbols(nickname, container) {
  try {
    const syms = await (await api(`/api/libraries/${encodeURIComponent(nickname)}/symbols`)).json();
    container.innerHTML = "";
    for (const s of syms) container.appendChild(renderSymbol(s));
    container.dataset.loaded = "1";
  } catch (e) {
    container.innerHTML = `<div style="padding:6px;color:#7a2020">${e.message}</div>`;
  }
}

function renderSymbol(sym) {
  const el = document.createElement("div");
  el.className = "sym";
  el.draggable = true;
  el.dataset.libId = sym.lib_id;
  el.title = sym.description || sym.lib_id;
  el.innerHTML =
    `<span class="sym-id">${sym.name}</span>` +
    `<span class="sym-pins">${sym.pin_count}p</span>`;

  el.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("text/lib-id", sym.lib_id);
    e.dataTransfer.effectAllowed = "copy";
  });
  el.addEventListener("click", () => addComponent(sym.lib_id));
  return el;
}

// ---- canvas: placed components --------------------------------------------
async function getSymbolDetail(lib_id) {
  if (symbolCache[lib_id]) return symbolCache[lib_id];
  const [nick, name] = lib_id.split(":");
  const detail = await (await api(`/api/symbols/${encodeURIComponent(nick)}/${encodeURIComponent(name)}`)).json();
  symbolCache[lib_id] = detail;
  return detail;
}

async function addComponent(lib_id, x, y) {
  try {
    const detail = await getSymbolDetail(lib_id);
    // Cascade new blocks if no explicit drop point was given.
    if (x == null || y == null) {
      const offset = 28 + nodes.length * 26;
      x = offset;
      y = offset;
    }
    const node = {
      uid: ++uidCounter,
      lib_id,
      ref: "",
      value: detail.default_value || "",
      description: detail.description || "",
      pins: detail.pins || [],
      x: Math.max(0, x),
      y: Math.max(0, y),
    };
    nodes.push(node);
    const el = renderNode(node);
    $("#nodes").appendChild(el);
    refresh();
  } catch (e) {
    toast(`could not add ${lib_id}: ${e.message}`, true);
  }
}

function removeComponent(uid) {
  const i = nodes.findIndex((n) => n.uid === uid);
  if (i < 0) return;
  nodes.splice(i, 1);
  // Drop any edges incident to this node (and close their tabs).
  for (let j = edges.length - 1; j >= 0; j--) {
    if (edges[j].from === uid || edges[j].to === uid) {
      const [dead] = edges.splice(j, 1);
      closeTab(linkTabKey(dead.id));
    }
  }
  const el = document.querySelector(`.node[data-uid="${uid}"]`);
  if (el) el.remove();
  closeTab(nodeTabKey(uid));
  refresh();
}

// ---- right-side inspector tabs --------------------------------------------
// Tabs are keyed by string (nodeTabKey / linkTabKey) so components and links
// can share the inspector. Stale keys (target removed) are pruned on render.
function openTab(key) {
  if (!openTabs.includes(key)) openTabs.push(key);
  activeTab = key;
  renderTabs();
  renderTabBody();
}

function closeTab(key) {
  const i = openTabs.indexOf(key);
  if (i < 0) return;
  openTabs.splice(i, 1);
  if (activeTab === key) {
    activeTab = openTabs.length ? openTabs[Math.min(i, openTabs.length - 1)] : null;
  }
  renderTabs();
  renderTabBody();
}

// Tab strip label: component name, or "A↔B" for a link between two blocks.
function tabLabel(target) {
  if (target.kind === "node") return componentName(target.node.lib_id);
  return `${blockShortName(target.edge.from)}↔${blockShortName(target.edge.to)}`;
}

function renderTabs() {
  const bar = $("#tabs");
  bar.innerHTML = "";
  // Drop any tabs whose target no longer exists.
  for (let i = openTabs.length - 1; i >= 0; i--) {
    if (!tabTarget(openTabs[i])) {
      if (activeTab === openTabs[i]) activeTab = null;
      openTabs.splice(i, 1);
    }
  }
  if (activeTab == null && openTabs.length) activeTab = openTabs[openTabs.length - 1];

  for (const key of openTabs) {
    const target = tabTarget(key);
    const tab = document.createElement("div");
    tab.className = "tab" + (key === activeTab ? " active" : "") + (target.kind === "link" ? " link" : "");
    tab.innerHTML =
      `<span class="tab-label">${tabLabel(target)}</span>` +
      `<button class="tab-close" title="close">×</button>`;
    tab.querySelector(".tab-label").addEventListener("click", () => {
      activeTab = key;
      renderTabs();
      renderTabBody();
    });
    tab.querySelector(".tab-close").addEventListener("click", (e) => {
      e.stopPropagation();
      closeTab(key);
    });
    bar.appendChild(tab);
  }

  $("#inspector").classList.toggle("open", openTabs.length > 0);

  // Highlight the target of the active tab: block gets .active, link gets the
  // selected-wire treatment (so the current link tab is visibly highlighted).
  const active = tabTarget(activeTab);
  document.querySelectorAll(".node.active").forEach((n) => n.classList.remove("active"));
  if (active && active.kind === "node") {
    const el = document.querySelector(`.node[data-uid="${active.node.uid}"]`);
    if (el) el.classList.add("active");
  }
  selectedEdgeId = active && active.kind === "link" ? active.edge.id : null;
  renderEdges();
}

function renderTabBody() {
  const body = $("#tab-body");
  body.innerHTML = "";
  const target = tabTarget(activeTab);
  if (!target) return;
  if (target.kind === "node") renderNodeBody(body, target.node);
  else renderLinkBody(body, target.edge);
}

function renderNodeBody(body, node) {
  const pinsHtml = node.pins.map((p) =>
    `<span class="pin"><span class="num">${p.number}</span><span class="nm">${p.name === "~" ? "" : p.name}</span></span>`
  ).join("");

  body.innerHTML = `
    <div class="insp-title">${componentName(node.lib_id)}</div>
    <div class="insp-lib">${node.lib_id}</div>
    ${node.description ? `<div class="insp-desc">${node.description}</div>` : ""}
    <div class="field"><label>ref</label><input class="in-ref" placeholder="auto" value="${node.ref}"></div>
    <div class="field"><label>val</label><input class="in-val" value="${node.value}"></div>
    <div class="insp-pins-h">pins (${node.pins.length})</div>
    <div class="pins">${pinsHtml}</div>`;

  body.querySelector(".in-ref").addEventListener("input", (e) => { node.ref = e.target.value; });
  body.querySelector(".in-val").addEventListener("input", (e) => { node.value = e.target.value; });
}

// Escape a string for safe interpolation into an HTML attribute/text.
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Link inspector: endpoints + the (engine-populated) connections and inline
// passives. Mostly a read-only view of the link structure; only the free-form
// notes field is editable for now.
function renderLinkBody(body, edge) {
  const pinLabel = (p) => !p ? "—" : `${p.number != null ? p.number : ""}${p.name ? " " + p.name : ""}`.trim() || "—";

  const connsHtml = (edge.connections || []).map((c) => `
    <div class="link-item">
      <div class="link-item-h">
        <span class="link-name">${esc(c.label) || "(unnamed)"}</span>
        ${c.kind ? `<span class="link-badge">${esc(c.kind)}</span>` : ""}
        ${c.net ? `<span class="link-net">${esc(c.net)}</span>` : ""}
      </div>
      <div class="link-item-sub">${esc(pinLabel(c.fromPin))} → ${esc(pinLabel(c.toPin))}</div>
    </div>`).join("");

  const partsHtml = (edge.parts || []).map((p) => `
    <div class="link-item">
      <div class="link-item-h">
        <span class="link-name">${esc(p.ref) || esc(componentName(p.lib_id)) || "(part)"}</span>
        ${p.role ? `<span class="link-badge">${esc(p.role)}</span>` : ""}
        ${p.value ? `<span class="link-net">${esc(p.value)}</span>` : ""}
      </div>
      ${p.lib_id ? `<div class="link-item-sub">${esc(p.lib_id)}</div>` : ""}
    </div>`).join("");

  const auto = edge.meta && edge.meta.autoPopulated;
  body.innerHTML = `
    <div class="insp-title">Link</div>
    <div class="insp-lib">${esc(blockShortName(edge.from))} ↔ ${esc(blockShortName(edge.to))}
      <span class="link-badge ${auto ? "auto" : "manual"}">${auto ? "auto" : "manual"}</span></div>

    <div class="insp-pins-h">connections (${(edge.connections || []).length})</div>
    ${connsHtml || `<div class="link-empty">no connections yet — the engine will populate these.</div>`}

    <div class="insp-pins-h">inline parts (${(edge.parts || []).length})</div>
    ${partsHtml || `<div class="link-empty">no inline parts yet.</div>`}

    <div class="insp-pins-h">notes</div>
    <div class="field"><input class="in-notes" placeholder="notes for this link" value="${esc(edge.meta ? edge.meta.notes : "")}"></div>`;

  const notes = body.querySelector(".in-notes");
  if (notes) notes.addEventListener("input", (e) => {
    if (!edge.meta) edge.meta = { autoPopulated: false, notes: "" };
    edge.meta.notes = e.target.value;
  });
}

// ---- node rendering --------------------------------------------------------
// Blocks are minimized to just their name; full properties live in the
// right-side inspector tab that opens when a block is clicked.
function renderNode(node) {
  const el = document.createElement("div");
  el.className = "node";
  el.dataset.uid = node.uid;
  el.style.left = `${node.x}px`;
  el.style.top = `${node.y}px`;

  el.innerHTML = `
    <div class="node-head" title="${node.description || node.lib_id}">
      <span class="node-name">${componentName(node.lib_id)}</span>
      <button class="node-del" title="remove">×</button>
      <span class="port" title="click to start a wire"></span>
    </div>`;

  el.querySelector(".node-del").addEventListener("click", (e) => {
    e.stopPropagation();
    removeComponent(node.uid);
  });

  wireNodeDrag(el, node);
  wireNodePort(el, node);
  return el;
}

function refresh() {
  $("#empty").style.display = nodes.length ? "none" : "flex";
  $("#download").disabled = nodes.length === 0;

  const pinTotal = nodes.reduce((n, c) => n + c.pins.length, 0);
  $("#tb-counts").textContent =
    `${nodes.length} component${nodes.length === 1 ? "" : "s"} · ${pinTotal} pins · ${edges.length} link${edges.length === 1 ? "" : "s"}`;

  renderEdges();
}

// ---- geometry --------------------------------------------------------------
// Anchor point used to draw a wire to/from a node (its visual centre).
function nodeAnchor(node) {
  const el = document.querySelector(`.node[data-uid="${node.uid}"]`);
  const w = el ? el.offsetWidth : 188;
  const h = el ? el.offsetHeight : 80;
  return { x: node.x + w / 2, y: node.y + h / 2 };
}

function portAnchor(node) {
  const el = document.querySelector(`.node[data-uid="${node.uid}"]`);
  const port = el ? el.querySelector(".port") : null;
  if (!el || !port) return nodeAnchor(node);
  return { x: node.x + port.offsetLeft + port.offsetWidth / 2, y: node.y + port.offsetTop + port.offsetHeight / 2 };
}

// Smooth curve through a list of points. Two points -> a gentle S-curve with
// horizontal tangents (nice for connectors); three or more -> a Catmull-Rom
// spline that passes through every waypoint so the wire can be reshaped.
function curvePath(pts) {
  if (pts.length < 2) return "";
  if (pts.length === 2) {
    const a = pts[0], b = pts[1];
    const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
    return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
  }
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

// Full point list of an edge: source port anchor + waypoints + target anchor.
function edgePoints(edge) {
  const from = nodeByUid(edge.from);
  const to = nodeByUid(edge.to);
  if (!from || !to) return [];
  return [portAnchor(from), ...(edge.points || []), nodeAnchor(to)];
}

// Distance from point p to segment a-b (world coords).
function pointSegDist(p, a, b) {
  const vx = b.x - a.x, vy = b.y - a.y;
  const len2 = vx * vx + vy * vy || 1;
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * vx, cy = a.y + t * vy;
  return Math.hypot(p.x - cx, p.y - cy);
}

// Index of an existing waypoint near `pt` (within threshold), else -1.
function nearestWaypointIndex(edge, pt, thresh = 10) {
  const pts = edge.points || [];
  let best = -1, bestD = thresh;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.hypot(pt.x - pts[i].x, pt.y - pts[i].y);
    if (d < bestD) { bestD = d; best = i; }
  }
  return best;
}

// Insert a new waypoint at `pt` on the nearest segment; return its index.
function insertWaypoint(edge, pt) {
  const pts = edgePoints(edge);
  let bestSeg = 0, bestD = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const d = pointSegDist(pt, pts[i], pts[i + 1]);
    if (d < bestD) { bestD = d; bestSeg = i; }
  }
  edge.points = edge.points || [];
  edge.points.splice(bestSeg, 0, { x: pt.x, y: pt.y });
  return bestSeg;
}

// ---- edges -----------------------------------------------------------------
function renderEdges() {
  const svg = $("#wires");
  // Remove existing edge paths + handles (but keep the persistent temp wire).
  svg.querySelectorAll(".wire.edge, .wire-handle").forEach((p) => p.remove());

  for (const edge of edges) {
    const pts = edgePoints(edge);
    if (pts.length < 2) continue;
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", "wire edge" + (edge.id === selectedEdgeId ? " selected" : ""));
    path.setAttribute("d", curvePath(pts));
    path.dataset.edgeId = edge.id;
    path.addEventListener("pointerdown", (e) => {
      if (drawing) return; // don't grab wires while drawing one
      e.stopPropagation();
      startEdgeAdjust(edge, e);
    });
    svg.appendChild(path);
  }

  // Draggable handles on the selected edge's waypoints.
  const sel = edges.find((e) => e.id === selectedEdgeId);
  if (sel && sel.points) {
    sel.points.forEach((wp, idx) => {
      const h = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      h.setAttribute("class", "wire-handle");
      h.setAttribute("cx", wp.x);
      h.setAttribute("cy", wp.y);
      h.setAttribute("r", 5);
      h.addEventListener("pointerdown", (e) => {
        if (drawing) return;
        e.stopPropagation();
        startEdgeAdjust(sel, e, idx);
      });
      svg.appendChild(h);
    });
  }
}

// Click a wire to select it; drag it (or a handle) to reshape the curve by
// moving an existing waypoint or inserting a new one where it was grabbed.
function startEdgeAdjust(edge, e, handleIdx) {
  selectedEdgeId = edge.id;
  renderEdges();
  // Selecting a link opens its properties tab on the right (like blocks do).
  openTab(linkTabKey(edge.id));

  const startClient = { x: e.clientX, y: e.clientY };
  const startPt = canvasPoint(e);
  let idx = (handleIdx != null) ? handleIdx : nearestWaypointIndex(edge, startPt);
  let moved = false;

  const onMove = (ev) => {
    if (!moved) {
      if (Math.hypot(ev.clientX - startClient.x, ev.clientY - startClient.y) < DRAG_THRESHOLD) return;
      moved = true;
      if (idx < 0) idx = insertWaypoint(edge, startPt);
    }
    edge.points[idx] = canvasPoint(ev);
    renderEdges();
  };
  const onUp = () => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
}

// A "link" between two blocks. Identity + routing are set now; the rich payload
// (connections / inline passives) starts empty for the AI engine to populate.
// `linkConnCounter`/`linkPartCounter` hand out stable local ids for those child
// entries so the engine (or a future editor UI) can address them individually.
let linkConnCounter = 0;
let linkPartCounter = 0;

function makeLink(fromUid, toUid, points = []) {
  return {
    id: ++edgeCounter,
    from: fromUid,
    to: toUid,
    points,
    connections: [],   // { id, kind, label, net, fromPin, toPin, properties }
    parts: [],         // { id, role, lib_id, value, ref, properties }
    meta: { autoPopulated: false, notes: "" },
  };
}

// Factory for one connection entry on a link (a single signal/property carried
// between the two blocks). Left here so the engine has a canonical shape to emit.
function makeLinkConnection({ kind = "", label = "", net = null, fromPin = null, toPin = null, properties = {} } = {}) {
  return { id: ++linkConnCounter, kind, label, net, fromPin, toPin, properties };
}

// Factory for one inline passive on a link (series R, pull-up, bypass cap, ...).
function makeLinkPart({ role = "", lib_id = "", value = "", ref = "", properties = {} } = {}) {
  return { id: ++linkPartCounter, role, lib_id, value, ref, properties };
}

function addEdge(fromUid, toUid, points = []) {
  if (fromUid === toUid) return;
  const exists = edges.some(
    (e) => (e.from === fromUid && e.to === toUid) || (e.from === toUid && e.to === fromUid)
  );
  if (exists) return;
  const edge = makeLink(fromUid, toUid, points);
  edges.push(edge);
  wireUndo.push(edge.id);
  refresh();
}

function removeEdge(id) {
  const i = edges.findIndex((e) => e.id === id);
  if (i >= 0) {
    edges.splice(i, 1);
    if (selectedEdgeId === id) selectedEdgeId = null;
    closeTab(linkTabKey(id));
    refresh();
  }
}

// ---- node dragging + click (pointer events) -------------------------------
function wireNodeDrag(el, node) {
  el.addEventListener("pointerdown", (e) => {
    // Ignore presses on interactive bits (handled elsewhere).
    if (e.target.closest(".node-del, .port")) return;

    // While drawing a wire, clicking a block finishes the wire onto it.
    if (drawing) {
      e.preventDefault();
      e.stopPropagation();
      finishWire(node.uid);
      return;
    }

    e.preventDefault();
    el.setPointerCapture(e.pointerId);

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = node.x;
    const origY = node.y;
    let moved = false;

    const onMove = (ev) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      moved = true;
      el.classList.add("dragging");
      // Screen deltas are scaled by zoom; convert back to world units.
      node.x = origX + dx / zoom;
      node.y = origY + dy / zoom;
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      renderEdges();
    };
    const onUp = () => {
      el.classList.remove("dragging");
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      // A press without movement is a click -> open the properties tab.
      if (!moved) openTab(nodeTabKey(node.uid));
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
  });
}

// ---- wire drawing (block-to-block) ----------------------------------------
// Screen event -> world coordinates (inverse of the pan + zoom transform).
function canvasPoint(ev) {
  const rect = $("#canvas").getBoundingClientRect();
  return {
    x: (ev.clientX - rect.left - panX) / zoom,
    y: (ev.clientY - rect.top - panY) / zoom,
  };
}

function wireNodePort(el, node) {
  const port = el.querySelector(".port");
  port.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // Clicking a port either starts a new wire or finishes the current one
    // onto this block (allowing quick port-to-port links).
    if (drawing) finishWire(node.uid);
    else startWire(node.uid);
  });
}

// ---- click-to-draw wiring state machine -----------------------------------
// Base points of the wire being drawn: the source port anchor + committed corners.
function drawingBasePoints() {
  const from = nodeByUid(drawing.fromUid);
  return [portAnchor(from), ...drawing.points];
}

function updateTempWire() {
  const temp = $("#temp-wire");
  if (!drawing) {
    temp.classList.remove("active");
    temp.removeAttribute("d");
    return;
  }
  const base = drawingBasePoints();
  temp.classList.add("active");
  temp.setAttribute("d", curvePath([...base, lastPointer]));
}

function startWire(fromUid) {
  drawing = { fromUid, points: [] };
  document.body.classList.add("wiring");
  lastPointer = portAnchor(nodeByUid(fromUid));
  updateTempWire();
}

function addWireCorner(worldPt) {
  if (!drawing) return;
  drawing.points.push({ x: worldPt.x, y: worldPt.y });
  updateTempWire();
}

function finishWire(toUid) {
  if (!drawing) return;
  const fromUid = drawing.fromUid;
  const points = drawing.points.slice();
  cancelWire();
  addEdge(fromUid, toUid, points);
}

function cancelWire() {
  drawing = null;
  document.body.classList.remove("wiring");
  updateTempWire();
}

// ---- drag & drop onto canvas ----------------------------------------------
function wireCanvasDnD() {
  const canvas = $("#canvas");
  canvas.addEventListener("dragover", (e) => {
    if (e.dataTransfer.types.includes("text/lib-id")) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
      canvas.classList.add("drop");
    }
  });
  canvas.addEventListener("dragleave", (e) => {
    if (e.target === canvas) canvas.classList.remove("drop");
  });
  canvas.addEventListener("drop", (e) => {
    e.preventDefault();
    canvas.classList.remove("drop");
    const lib_id = e.dataTransfer.getData("text/lib-id");
    if (!lib_id) return;
    const p = canvasPoint(e);
    // Offset so the cursor lands near the node header, not its corner.
    addComponent(lib_id, p.x - 90, p.y - 16);
  });

  // Live wire follows the cursor while drawing.
  canvas.addEventListener("pointermove", (e) => {
    if (!drawing) return;
    lastPointer = canvasPoint(e);
    updateTempWire();
  });

  // Click empty canvas to clear edge selection, and drag empty space to pan.
  canvas.addEventListener("pointerdown", (e) => {
    const onEmpty =
      e.target === canvas ||
      e.target.id === "world" ||
      e.target.id === "nodes" ||
      e.target.id === "wires";
    if (!onEmpty) return;

    // While drawing, an empty-space click drops a 90-degree corner.
    if (drawing) {
      addWireCorner(canvasPoint(e));
      return;
    }

    selectedEdgeId = null;
    renderEdges();

    canvas.classList.add("panning");
    const startX = e.clientX;
    const startY = e.clientY;
    const origPanX = panX;
    const origPanY = panY;
    const onMove = (ev) => {
      panX = origPanX + (ev.clientX - startX);
      panY = origPanY + (ev.clientY - startY);
      applyTransform();
    };
    const onUp = () => {
      canvas.classList.remove("panning");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  });
}

// ---- zoom + pan controls --------------------------------------------------
function wireZoomPan() {
  const canvas = $("#canvas");

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      zoomAt(zoom * factor, e.clientX, e.clientY);
    },
    { passive: false }
  );

  const center = () => {
    const r = canvas.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  $("#zoom-in").addEventListener("click", () => { const c = center(); zoomAt(zoom * 1.2, c.x, c.y); });
  $("#zoom-out").addEventListener("click", () => { const c = center(); zoomAt(zoom / 1.2, c.x, c.y); });
  $("#zoom-reset").addEventListener("click", () => { zoom = 1; panX = 0; panY = 0; applyTransform(); });

  applyTransform();
}

// ---- keyboard: wiring + delete/undo ---------------------------------------
function wireKeyboard() {
  document.addEventListener("keydown", (e) => {
    const typing = document.activeElement && document.activeElement.matches("input, textarea");

    // Escape cancels an in-progress wire.
    if (e.key === "Escape" && drawing) {
      e.preventDefault();
      cancelWire();
      return;
    }

    // Ctrl/Cmd+Z: while drawing, drop the last corner (or cancel); otherwise
    // undo the most recently created wire.
    if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z")) {
      if (typing) return;
      e.preventDefault();
      if (drawing) {
        if (drawing.points.length) { drawing.points.pop(); updateTempWire(); }
        else cancelWire();
        return;
      }
      while (wireUndo.length) {
        const id = wireUndo.pop();
        if (edges.some((ed) => ed.id === id)) { removeEdge(id); break; }
      }
      return;
    }

    if ((e.key === "Delete" || e.key === "Backspace") && selectedEdgeId != null) {
      if (typing) return;
      e.preventDefault();
      removeEdge(selectedEdgeId);
    }
  });
}

// ---- search filter --------------------------------------------------------
function wireSearch() {
  $("#search").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    document.querySelectorAll(".lib").forEach((lib) => {
      let anyVisible = false;
      lib.querySelectorAll(".sym").forEach((sym) => {
        const hit = !q || sym.dataset.libId.toLowerCase().includes(q);
        sym.style.display = hit ? "" : "none";
        if (hit) anyVisible = true;
      });
      if (q && lib.querySelector(".symbols").dataset.loaded === "1") {
        lib.classList.toggle("open", anyVisible);
      }
    });
  });
}

// ---- generate + download --------------------------------------------------
function wireDownload() {
  $("#download").addEventListener("click", async () => {
    if (!nodes.length) return;
    const btn = $("#download");
    btn.disabled = true;
    btn.textContent = "Generating…";
    try {
      // Resolve block links to refs where available, else fall back to the uid.
      const idFor = (uid) => {
        const n = nodeByUid(uid);
        return (n && n.ref) ? n.ref : `uid${uid}`;
      };
      // Full link payload for the engine: endpoints resolved to refs, plus the
      // (currently empty) connections / inline passives it will populate.
      const serializeLink = (e) => ({
        id: e.id,
        from: idFor(e.from),
        to: idFor(e.to),
        connections: e.connections,
        parts: e.parts,
        meta: e.meta,
      });
      const body = {
        project_name: $("#project-name").value || "untitled",
        use_engine: $("#use-engine").checked,
        components: nodes.map((c) => ({
          lib_id: c.lib_id,
          ref: c.ref || null,
          value: c.value || "",
        })),
        // Bare endpoint pairs kept for backward compatibility; derived from links.
        block_connections: edges.map((e) => [idFor(e.from), idFor(e.to)]),
        links: edges.map(serializeLink),
      };
      const res = await api("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const warn = res.headers.get("X-skidl-warnings");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${(body.project_name || "untitled").replace(/[^\w.-]+/g, "_")}.kicad_sch`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast(warn ? `downloaded — warnings: ${warn}` : "schematic downloaded", !!warn);
    } catch (e) {
      toast(`generate failed: ${e.message}`, true);
    } finally {
      btn.disabled = nodes.length === 0;
      btn.textContent = "Download .kicad_sch";
    }
  });
}

// ---- project name mirror --------------------------------------------------
function wireProjectName() {
  $("#project-name").addEventListener("input", (e) => {
    $("#tb-project").textContent = e.target.value || "untitled";
  });
}

// ---- init -----------------------------------------------------------------
loadLibraries();
wireCanvasDnD();
wireZoomPan();
wireKeyboard();
wireSearch();
wireDownload();
wireProjectName();
renderTabs();
refresh();
