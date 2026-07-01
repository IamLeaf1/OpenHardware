"use strict";

// ---- state ----------------------------------------------------------------
const nodes = [];             // { uid, lib_id, ref, value, description, pins:[{number,name,type}], x, y }
const edges = [];             // { id, from:uid, to:uid }
const symbolCache = {};       // lib_id -> detail (pins, etc.)
let uidCounter = 0;
let edgeCounter = 0;
let selectedEdgeId = null;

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
  // Drop any edges incident to this node.
  for (let j = edges.length - 1; j >= 0; j--) {
    if (edges[j].from === uid || edges[j].to === uid) edges.splice(j, 1);
  }
  const el = document.querySelector(`.node[data-uid="${uid}"]`);
  if (el) el.remove();
  refresh();
}

// ---- node rendering --------------------------------------------------------
function renderNode(node) {
  const el = document.createElement("div");
  el.className = "node";
  el.dataset.uid = node.uid;
  el.style.left = `${node.x}px`;
  el.style.top = `${node.y}px`;

  const pinsHtml = node.pins.map((p) =>
    `<span class="pin"><span class="num">${p.number}</span><span class="nm">${p.name === "~" ? "" : p.name}</span></span>`
  ).join("");

  el.innerHTML = `
    <div class="node-head" title="${node.description || node.lib_id}">
      <span class="node-lib">${node.lib_id}</span>
      <button class="node-del" title="remove">×</button>
      <span class="port" title="drag to another block to wire them"></span>
    </div>
    <div class="node-body">
      <div class="field"><label>ref</label><input class="in-ref" placeholder="auto" value="${node.ref}"></div>
      <div class="field"><label>val</label><input class="in-val" value="${node.value}"></div>
      ${node.description ? `<div class="node-desc">${node.description}</div>` : ""}
      <div class="pins">${pinsHtml}</div>
    </div>`;

  el.querySelector(".node-del").addEventListener("click", (e) => {
    e.stopPropagation();
    removeComponent(node.uid);
  });
  el.querySelector(".in-ref").addEventListener("input", (e) => { node.ref = e.target.value; });
  el.querySelector(".in-val").addEventListener("input", (e) => { node.value = e.target.value; });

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

function bezierPath(a, b) {
  const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

// ---- edges -----------------------------------------------------------------
function renderEdges() {
  const svg = $("#wires");
  // Remove existing edge paths (but keep the persistent temp wire).
  svg.querySelectorAll(".wire.edge").forEach((p) => p.remove());

  for (const edge of edges) {
    const from = nodeByUid(edge.from);
    const to = nodeByUid(edge.to);
    if (!from || !to) continue;
    const a = portAnchor(from);
    const b = nodeAnchor(to);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("class", "wire edge" + (edge.id === selectedEdgeId ? " selected" : ""));
    path.setAttribute("d", bezierPath(a, b));
    path.dataset.edgeId = edge.id;
    path.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      selectedEdgeId = edge.id;
      renderEdges();
    });
    svg.appendChild(path);
  }
}

function addEdge(fromUid, toUid) {
  if (fromUid === toUid) return;
  const exists = edges.some(
    (e) => (e.from === fromUid && e.to === toUid) || (e.from === toUid && e.to === fromUid)
  );
  if (exists) return;
  edges.push({ id: ++edgeCounter, from: fromUid, to: toUid });
  refresh();
}

function removeEdge(id) {
  const i = edges.findIndex((e) => e.id === id);
  if (i >= 0) { edges.splice(i, 1); if (selectedEdgeId === id) selectedEdgeId = null; refresh(); }
}

// ---- node dragging (pointer events) ---------------------------------------
function wireNodeDrag(el, node) {
  el.addEventListener("pointerdown", (e) => {
    // Ignore drags that start on interactive bits.
    if (e.target.closest("input, .node-del, .port")) return;
    e.preventDefault();
    el.classList.add("dragging");
    el.setPointerCapture(e.pointerId);

    const startX = e.clientX;
    const startY = e.clientY;
    const origX = node.x;
    const origY = node.y;

    const onMove = (ev) => {
      // Screen deltas are scaled by zoom; convert back to world units.
      node.x = origX + (ev.clientX - startX) / zoom;
      node.y = origY + (ev.clientY - startY) / zoom;
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      renderEdges();
    };
    const onUp = () => {
      el.classList.remove("dragging");
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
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
    port.setPointerCapture(e.pointerId);

    const temp = $("#temp-wire");
    const a = portAnchor(node);
    temp.classList.add("active");

    const onMove = (ev) => {
      const p = canvasPoint(ev);
      temp.setAttribute("d", bezierPath(a, p));
    };
    const onUp = (ev) => {
      temp.classList.remove("active");
      temp.removeAttribute("d");
      port.removeEventListener("pointermove", onMove);
      port.removeEventListener("pointerup", onUp);

      // Find the node under the cursor (the captured port hides elementFromPoint,
      // so temporarily ignore pointer events on the port).
      port.style.pointerEvents = "none";
      const target = document.elementFromPoint(ev.clientX, ev.clientY);
      port.style.pointerEvents = "";
      const targetNode = target && target.closest(".node");
      if (targetNode) {
        const toUid = Number(targetNode.dataset.uid);
        addEdge(node.uid, toUid);
      }
    };
    port.addEventListener("pointermove", onMove);
    port.addEventListener("pointerup", onUp);
  });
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

  // Click empty canvas to clear edge selection, and drag empty space to pan.
  canvas.addEventListener("pointerdown", (e) => {
    const onEmpty =
      e.target === canvas ||
      e.target.id === "world" ||
      e.target.id === "nodes" ||
      e.target.id === "wires";
    if (!onEmpty) return;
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

// ---- keyboard: delete selected edge ---------------------------------------
function wireKeyboard() {
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && selectedEdgeId != null) {
      // Don't hijack deletes while typing in an input.
      if (document.activeElement && document.activeElement.matches("input, textarea")) return;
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
      const body = {
        project_name: $("#project-name").value || "untitled",
        use_engine: $("#use-engine").checked,
        components: nodes.map((c) => ({
          lib_id: c.lib_id,
          ref: c.ref || null,
          value: c.value || "",
        })),
        block_connections: edges.map((e) => [idFor(e.from), idFor(e.to)]),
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
refresh();
