"use strict";

// ---- state ----------------------------------------------------------------
const placed = [];            // { uid, lib_id, ref, value, pins:[{number,name,type}] }
const symbolCache = {};       // lib_id -> detail (pins, etc.)
let uidCounter = 0;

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

async function addComponent(lib_id) {
  try {
    const detail = await getSymbolDetail(lib_id);
    placed.push({
      uid: ++uidCounter,
      lib_id,
      ref: "",
      value: detail.default_value || "",
      pins: detail.pins || [],
    });
    renderCards();
  } catch (e) {
    toast(`could not add ${lib_id}: ${e.message}`, true);
  }
}

function removeComponent(uid) {
  const i = placed.findIndex((c) => c.uid === uid);
  if (i >= 0) { placed.splice(i, 1); renderCards(); }
}

function renderCards() {
  const cards = $("#cards");
  cards.innerHTML = "";
  for (const c of placed) cards.appendChild(renderCard(c));

  $("#empty").style.display = placed.length ? "none" : "flex";
  $("#download").disabled = placed.length === 0;

  const pinTotal = placed.reduce((n, c) => n + c.pins.length, 0);
  $("#tb-counts").textContent =
    `${placed.length} component${placed.length === 1 ? "" : "s"} · ${pinTotal} pins`;
}

function renderCard(c) {
  const el = document.createElement("div");
  el.className = "card";

  const pinsHtml = c.pins.map((p) =>
    `<span class="pin"><span class="num">${p.number}</span><span class="nm">${p.name === "~" ? "" : p.name}</span></span>`
  ).join("");

  el.innerHTML = `
    <div class="card-head">
      <span class="card-lib" title="${c.lib_id}">${c.lib_id}</span>
      <button class="card-del" title="remove">×</button>
    </div>
    <div class="card-body">
      <div class="field"><label>ref</label><input class="in-ref" placeholder="auto" value="${c.ref}"></div>
      <div class="field"><label>val</label><input class="in-val" value="${c.value}"></div>
      <div class="pins">${pinsHtml}</div>
    </div>`;

  el.querySelector(".card-del").addEventListener("click", () => removeComponent(c.uid));
  el.querySelector(".in-ref").addEventListener("input", (e) => { c.ref = e.target.value; });
  el.querySelector(".in-val").addEventListener("input", (e) => { c.value = e.target.value; });
  return el;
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
    if (lib_id) addComponent(lib_id);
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
      // When searching, auto-open libraries that have matches (and have loaded).
      if (q && lib.querySelector(".symbols").dataset.loaded === "1") {
        lib.classList.toggle("open", anyVisible);
      }
    });
  });
}

// ---- generate + download --------------------------------------------------
function wireDownload() {
  $("#download").addEventListener("click", async () => {
    if (!placed.length) return;
    const btn = $("#download");
    btn.disabled = true;
    btn.textContent = "Generating…";
    try {
      const body = {
        project_name: $("#project-name").value || "untitled",
        use_engine: $("#use-engine").checked,
        components: placed.map((c) => ({
          lib_id: c.lib_id,
          ref: c.ref || null,
          value: c.value || "",
        })),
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
      btn.disabled = placed.length === 0;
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
wireSearch();
wireDownload();
wireProjectName();
renderCards();
