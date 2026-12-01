import { api, esc, toast, icon, fileUrl } from "./util.js";
import { openFile, closeViewer, currentPath, onChange, fmtCell } from "./viewer.js";

const $ = (s) => document.querySelector(s);
const state = {
  clients: [],
  client: null,
  tree: [],
  expanded: new Set(),
  selected: null, // {path, type}
  proposals: new Map(),
  facts: [],
  busy: false,
};
const enc = encodeURIComponent;
const base = () => `/api/clients/${enc(state.client)}`;
const store = {
  get: (k, d) => {
    try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; }
  },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ================= small dialogs =================
function ask(label, initial = "", { input = true, ok = "OK" } = {}) {
  const dlg = $("#prompt-dialog");
  $("#prompt-label").textContent = label;
  const inp = $("#prompt-input");
  inp.hidden = !input;
  inp.value = initial;
  $("#prompt-ok").textContent = ok;
  dlg.returnValue = "";
  dlg.showModal();
  if (input) {
    inp.focus();
    const dot = initial.lastIndexOf(".");
    inp.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "ok" ? (input ? inp.value.trim() : true) : null), { once: true });
  });
}

// ================= client picker =================
async function loadClients() {
  const [clients, status] = await Promise.all([api("/api/clients"), api("/api/status")]);
  state.clients = clients;
  $("#key-pill").hidden = status.hasKey;
  const saved = store.get("client", null);
  await selectClient(clients.includes(saved) ? saved : clients.includes("Northwind Trading") ? "Northwind Trading" : clients[0]);
}

function renderClientMenu() {
  $("#client-menu").innerHTML = state.clients
    .map((c) => `<button class="menu-opt" role="option" data-client="${esc(c)}" aria-selected="${c === state.client}">${icon("", true)}${esc(c)}${c === state.client ? "<em>current</em>" : ""}</button>`)
    .join("");
}
$("#client-chip").addEventListener("click", (e) => {
  e.stopPropagation();
  const m = $("#client-menu");
  renderClientMenu();
  m.hidden = !m.hidden;
  $("#client-chip").setAttribute("aria-expanded", String(!m.hidden));
});
$("#client-menu").addEventListener("click", (e) => {
  const b = e.target.closest("[data-client]");
  if (!b) return;
  $("#client-menu").hidden = true;
  if (b.dataset.client !== state.client) selectClient(b.dataset.client);
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".client-pick")) $("#client-menu").hidden = true;
});

async function selectClient(name) {
  if (state.busy) return toast("Wait for the current answer to finish first", true);
  state.client = name;
  store.set("client", name);
  $("#client-label").textContent = name;
  $("#crumbs").textContent = name;
  $("#chat-title").textContent = `Assistant · ${name}`;
  $("#notes-client").textContent = name;
  state.expanded = new Set(store.get(`expanded:${name}`, []));
  state.selected = null;
  closeViewer();
  $("#thread").innerHTML = "";
  await Promise.all([loadTree(), loadFacts(), loadProposals()]);
  await loadChat();
}

// ================= Finder-like file browser =================
async function loadTree() {
  state.tree = await api(`${base()}/tree`);
  renderTree();
}
onChange.files = () => loadTree();

function renderTree() {
  const out = [];
  const walk = (nodes, depth) => {
    for (const n of nodes) {
      const open = n.type === "dir" && state.expanded.has(n.path);
      const sel = state.selected?.path === n.path;
      out.push(`<div class="row${sel ? " selected" : ""}${open ? " open" : ""}" role="treeitem" draggable="true" data-path="${esc(n.path)}" data-type="${n.type}" style="padding-left:${6 + depth * 16}px" title="${esc(n.path)}">
        <span class="twisty">${n.type === "dir" ? '<svg width="8" height="8" viewBox="0 0 10 10"><path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>' : ""}</span>
        <span class="ficon">${icon(n.name, n.type === "dir")}</span>
        <span class="fname">${esc(n.name)}</span>
        <span class="fmeta">${n.type === "dir" ? (n.children.length || "") : fmtSize(n.size)}</span>
        <span class="ractions">
          ${n.type === "file" ? `<button class="icon-btn" data-act="download" title="Download" aria-label="Download"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg></button>` : ""}
          <button class="icon-btn" data-act="rename" title="Rename" aria-label="Rename"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
          <button class="icon-btn" data-act="delete" title="Move to trash" aria-label="Move to trash"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button>
        </span>
      </div>`);
      if (open) {
        if (!n.children.length) out.push(`<div class="row" style="padding-left:${22 + (depth + 1) * 16}px;color:var(--ink-3);font-size:12px">Empty folder</div>`);
        walk(n.children, depth + 1);
      }
    }
  };
  walk(state.tree, 0);
  $("#tree").innerHTML = out.join("") || `<div class="empty">This folder is empty. Drag files here.</div>`;
}

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

const parentDir = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
function targetDir() {
  if (!state.selected) return "";
  return state.selected.type === "dir" ? state.selected.path : parentDir(state.selected.path);
}

$("#tree").addEventListener("click", async (e) => {
  const row = e.target.closest(".row[data-path]");
  if (!row) return;
  const { path, type } = row.dataset;
  const act = e.target.closest("[data-act]")?.dataset.act;
  if (act === "download") {
    const a = document.createElement("a");
    a.href = fileUrl(state.client, path, true);
    a.download = path.split("/").pop();
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  if (act === "rename") return renameItem(path);
  if (act === "delete") return deleteItem(path, type);
  state.selected = { path, type };
  if (type === "dir") {
    state.expanded.has(path) ? state.expanded.delete(path) : state.expanded.add(path);
    store.set(`expanded:${state.client}`, [...state.expanded]);
    renderTree();
  } else {
    renderTree();
    openFile(state.client, path);
  }
});

document.addEventListener("viewer:opened", (e) => {
  const p = e.detail.path;
  // reveal the open file in the tree
  let changed = false;
  const parts = p.split("/");
  for (let i = 1; i < parts.length; i++) {
    const dir = parts.slice(0, i).join("/");
    if (!state.expanded.has(dir)) {
      state.expanded.add(dir);
      changed = true;
    }
  }
  state.selected = { path: p, type: "file" };
  if (changed) store.set(`expanded:${state.client}`, [...state.expanded]);
  renderTree();
});

async function renameItem(path) {
  const old = path.split("/").pop();
  const name = await ask("Rename to", old, { ok: "Rename" });
  if (!name || name === old) return;
  if (/[\\/]/.test(name)) return toast("Names can't contain slashes", true);
  const to = (parentDir(path) ? parentDir(path) + "/" : "") + name;
  try {
    await api(`${base()}/rename`, { method: "POST", body: { from: path, to } });
    if (currentPath() === path) closeViewer();
    await loadTree();
    toast("Renamed");
  } catch (e) {
    toast(e.message, true);
  }
}

async function deleteItem(path, type) {
  const ok = await ask(`Move "${path.split("/").pop()}"${type === "dir" ? " and everything in it" : ""} to the trash?`, "", { input: false, ok: "Move to trash" });
  if (!ok) return;
  try {
    await api(`${base()}/file?path=${enc(path)}`, { method: "DELETE" });
    if (currentPath() && (currentPath() === path || currentPath().startsWith(path + "/"))) closeViewer();
    if (state.selected?.path === path) state.selected = null;
    await loadTree();
    toast("Moved to trash");
  } catch (e) {
    toast(e.message, true);
  }
}

$("#btn-newfolder").addEventListener("click", async () => {
  const name = await ask(`New folder in ${targetDir() || state.client}`, "New folder", { ok: "Create" });
  if (!name) return;
  if (/[\\/]/.test(name)) return toast("Names can't contain slashes", true);
  const dir = targetDir();
  try {
    const r = await api(`${base()}/folder`, { method: "POST", body: { path: (dir ? dir + "/" : "") + name } });
    if (dir) state.expanded.add(dir);
    state.selected = { path: r.path, type: "dir" };
    await loadTree();
  } catch (e) {
    toast(e.message, true);
  }
});

$("#btn-upload").addEventListener("click", () => $("#file-input").click());
$("#file-input").addEventListener("change", async (e) => {
  const files = [...e.target.files].map((f) => ({ file: f, rel: f.name }));
  e.target.value = "";
  await uploadFiles(files, targetDir());
});

async function uploadFiles(items, dir) {
  if (!items.length) return;
  const form = new FormData();
  form.append("dir", dir);
  for (const it of items) {
    form.append("relpaths", it.rel);
    form.append("files", it.file, it.file.name);
  }
  toast(`Uploading ${items.length} file${items.length > 1 ? "s" : ""}…`);
  try {
    const r = await api(`${base()}/upload`, { method: "POST", form });
    if (dir) state.expanded.add(dir);
    for (const p of r.saved) {
      const parts = p.split("/");
      for (let i = 1; i < parts.length; i++) state.expanded.add(parts.slice(0, i).join("/"));
    }
    store.set(`expanded:${state.client}`, [...state.expanded]);
    await loadTree();
    toast(`Uploaded ${r.saved.length} file${r.saved.length > 1 ? "s" : ""} to ${dir || state.client}`);
    if (r.saved.length === 1) openFile(state.client, r.saved[0]);
  } catch (e) {
    toast(e.message, true);
  }
}

// --- drag & drop: files from the desktop, and moving items between folders ---
const filesPane = $("#files");
let dragDepth = 0;
let dropRow = null;
const isExternal = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
const isInternal = (e) => [...(e.dataTransfer?.types || [])].includes("application/x-cf-path");

function dropDirFor(e) {
  const row = e.target.closest?.(".row[data-path]");
  if (!row) return { dir: "", row: null };
  return row.dataset.type === "dir" ? { dir: row.dataset.path, row } : { dir: parentDir(row.dataset.path), row: null };
}
function setDropRow(row) {
  if (dropRow === row) return;
  dropRow?.classList.remove("drop");
  dropRow = row;
  dropRow?.classList.add("drop");
}

$("#tree").addEventListener("dragstart", (e) => {
  const row = e.target.closest(".row[data-path]");
  if (!row) return;
  e.dataTransfer.setData("application/x-cf-path", row.dataset.path);
  e.dataTransfer.effectAllowed = "move";
});

filesPane.addEventListener("dragenter", (e) => {
  if (!isExternal(e) && !isInternal(e)) return;
  e.preventDefault();
  dragDepth++;
  if (isExternal(e)) $("#drop-overlay").hidden = false;
});
filesPane.addEventListener("dragover", (e) => {
  if (!isExternal(e) && !isInternal(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = isInternal(e) ? "move" : "copy";
  const { dir, row } = dropDirFor(e);
  setDropRow(row);
  $("#drop-target").textContent = dir || state.client;
});
filesPane.addEventListener("dragleave", (e) => {
  if (!isExternal(e) && !isInternal(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $("#drop-overlay").hidden = true;
    setDropRow(null);
  }
});
filesPane.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("#drop-overlay").hidden = true;
  const { dir } = dropDirFor(e);
  setDropRow(null);
  if (isInternal(e)) {
    const from = e.dataTransfer.getData("application/x-cf-path");
    const name = from.split("/").pop();
    const to = (dir ? dir + "/" : "") + name;
    if (!from || to === from || (dir + "/").startsWith(from + "/")) return;
    try {
      await api(`${base()}/rename`, { method: "POST", body: { from, to } });
      if (currentPath() === from) closeViewer();
      if (dir) state.expanded.add(dir);
      await loadTree();
      toast(`Moved to ${dir || state.client}`);
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }
  const items = await collectDropped(e.dataTransfer);
  await uploadFiles(items, dir);
});
// Stop the browser from opening files dropped anywhere else.
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

async function collectDropped(dt) {
  const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.length) return [...dt.files].map((f) => ({ file: f, rel: f.name }));
  const out = [];
  const readAll = (reader) =>
    new Promise((res) => {
      const acc = [];
      const next = () => reader.readEntries((batch) => (batch.length ? (acc.push(...batch), next()) : res(acc)), () => res(acc));
      next();
    });
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      if (!file.name.startsWith(".")) out.push({ file, rel: prefix + file.name });
    } else if (entry.isDirectory) {
      for (const child of await readAll(entry.createReader())) await walk(child, `${prefix}${entry.name}/`);
    }
  };
  for (const en of entries) await walk(en, "");
  return out;
}

// ================= notes (facts) =================
async function loadFacts() {
  state.facts = await api(`${base()}/facts`);
  $("#notes-count").textContent = state.facts.length ? `(${state.facts.length})` : "";
  renderFacts();
}
function renderFacts(hlId) {
  $("#facts-list").innerHTML =
    state.facts
      .map(
        (f) => `<li data-fact="${f.id}" class="${f.id === hlId ? "hl" : ""}"><span class="ftext">${esc(f.text)}<small>saved ${new Date(f.at).toLocaleString()} · ${f.source === "chat" ? "from chat" : "added by hand"}</small></span>
        <button class="icon-btn" data-del="${f.id}" aria-label="Delete note">✕</button></li>`
      )
      .join("") || `<li style="color:var(--ink-3)">No notes yet. Tell the assistant something about the client, or add one here.</li>`;
}
$("#btn-notes").addEventListener("click", () => {
  renderFacts();
  $("#notes-dialog").showModal();
});
$("#facts-list").addEventListener("click", async (e) => {
  const id = e.target.closest("[data-del]")?.dataset.del;
  if (!id) return;
  await api(`${base()}/facts/${id}`, { method: "DELETE" });
  await loadFacts();
});
$("#fact-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = $("#fact-input").value.trim();
  if (!text) return;
  await api(`${base()}/facts`, { method: "POST", body: { text } });
  $("#fact-input").value = "";
  await loadFacts();
});

// ================= chat =================
async function loadProposals() {
  const list = await api(`${base()}/proposals`);
  state.proposals = new Map(list.map((p) => [p.id, p]));
}

const SUGGEST = {
  "Northwind Trading": [
    "What are the payment terms with Halden Partners?",
    "What is the gross margin?",
    "Fill in Seabreeze's supplier form for Northwind",
    "Add a column with VAT at 15% next to each amount in the debtors sheet",
    "What does the delivery note in the inbox say?",
    "What is the VAT rate in South Africa?",
  ],
  "Ostara Health": ["Summarise the September board minutes", "What is the monthly rent for Unit 4?", "What is the total net pay for October?", "Fill in the supplier registration form"],
  "Corviq Systems": ["What does the auditor want to know?", "What is the annual depreciation on the delivery van?", "What fee is in the engagement letter?"],
};

async function loadChat() {
  const chat = await api(`${base()}/chat`);
  const thread = $("#thread");
  thread.innerHTML = "";
  if (!chat.messages.length) {
    const s = SUGGEST[state.client] || ["Summarise this client's folder", "What is the VAT rate in South Africa?"];
    thread.innerHTML = `<div class="welcome"><h2>${esc(state.client)}</h2>
      Ask anything about this client's folder. Answers show their sources: click a number to open the document with the passage highlighted.
      The assistant can also propose changes to spreadsheets, Word documents and PDF forms. Nothing changes until you press Accept.
      <div class="suggest">${s.map((q) => `<button data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div></div>`;
  }
  for (const m of chat.messages) thread.appendChild(renderMessage(m));
  thread.scrollTop = thread.scrollHeight;
}

$("#thread").addEventListener("click", (e) => {
  const q = e.target.closest("[data-q]")?.dataset.q;
  if (q) {
    $("#input").value = q;
    autosize();
    send();
  }
});

$("#btn-newchat").addEventListener("click", async () => {
  if (state.busy) return;
  await api(`${base()}/chat`, { method: "DELETE" });
  await loadChat();
});

const input = $("#input");
function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
  $("#send").disabled = !input.value.trim() || state.busy;
}
input.addEventListener("input", autosize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});

async function send() {
  const text = input.value.trim();
  if (!text || state.busy) return;
  const client = state.client;
  state.busy = true;
  input.value = "";
  autosize();
  const thread = $("#thread");
  thread.querySelector(".welcome")?.remove();
  thread.appendChild(renderMessage({ role: "user", text }));
  const typing = document.createElement("div");
  typing.className = "typing";
  typing.innerHTML = `<span class="dots"><span></span><span></span><span></span></span> Reading ${esc(client)}'s folder…`;
  thread.appendChild(typing);
  thread.scrollTop = thread.scrollHeight;
  try {
    const r = await api(`/api/clients/${enc(client)}/chat`, { method: "POST", body: { text, viewing: currentPath() } });
    if (client !== state.client) return;
    await Promise.all([loadProposals(), loadFacts()]);
    typing.remove();
    const el = renderMessage(r.assistant);
    thread.appendChild(el);
    thread.scrollTop = thread.scrollHeight - el.offsetHeight - 40;
    // Show the source of the answer straight away, as in the mock-up.
    el.querySelector(".cite")?.click();
  } catch (e) {
    typing.remove();
    const err = document.createElement("div");
    err.className = "error-msg";
    err.textContent = e.message;
    thread.appendChild(err);
    input.value = text;
    autosize();
  } finally {
    state.busy = false;
    autosize();
  }
}

// ---------- rendering an answer ----------
const KIND = { pdf: "PDF", docx: "Word", xlsx: "Excel", image: "Image", text: "Text", facts: "Notes" };

function renderMessage(m) {
  if (m.role === "user") {
    const d = document.createElement("div");
    d.className = "bubble";
    d.textContent = m.text;
    return d;
  }
  const wrap = document.createElement("div");
  wrap.className = "reply";
  const cites = [];
  const keyOf = (c) => `${c.file}|${JSON.stringify(c.locs)}`;
  let s = "";
  for (const seg of m.segments || [{ text: m.text, citations: [] }]) {
    const nums = [];
    for (const c of seg.citations || []) {
      let i = cites.findIndex((x) => keyOf(x) === keyOf(c));
      if (i < 0) i = cites.push(c) - 1;
      if (!nums.includes(i + 1)) nums.push(i + 1);
    }
    const simple = nums.length && !seg.text.includes("\n") && !/<\/?general>/.test(seg.text);
    s += (simple ? `\u0003${seg.text}\u0004` : seg.text) + nums.map((n) => `\u0001${n}\u0002`).join("");
  }
  wrap.innerHTML = md(s);
  wrap.querySelectorAll(".cite").forEach((b) => {
    const c = cites[+b.dataset.n - 1];
    b.title = `${c.title}${c.cited ? `\n“${c.cited.slice(0, 200)}”` : ""}`;
  });
  // Source list under the answer
  const files = [];
  cites.forEach((c, i) => {
    let f = files.find((x) => x.title === c.title);
    if (!f) files.push((f = { title: c.title, kind: c.kind, nums: [] }));
    f.nums.push(i + 1);
  });
  if (files.length) {
    const src = document.createElement("div");
    src.className = "sources";
    src.innerHTML = files
      .map((f) => `<button class="source-chip" data-n="${f.nums[0]}" title="${esc(f.title)}"><b>${f.nums.join(",")}</b><span>${esc(f.title.split("/").pop())}</span><span style="color:var(--ink-3)">${KIND[f.kind] || ""}</span></button>`)
      .join("");
    wrap.appendChild(src);
  }
  wrap.addEventListener("click", (e) => {
    const b = e.target.closest(".cite, .source-chip");
    if (!b) return;
    const c = cites[+b.dataset.n - 1];
    document.querySelectorAll(".cite.on").forEach((x) => x.classList.remove("on"));
    wrap.querySelectorAll(`.cite[data-n="${b.dataset.n}"]`).forEach((x) => x.classList.add("on"));
    if (c.kind === "facts" || !c.file) {
      const id = c.locs[0]?.fact;
      renderFacts(id);
      $("#notes-dialog").showModal();
      return;
    }
    openFile(state.client, c.file, { hl: c.locs });
  });
  for (const id of m.facts || []) {
    const f = state.facts.find((x) => x.id === id);
    const d = document.createElement("div");
    d.className = "saved-fact";
    d.textContent = f ? `Saved to client notes: ${f.text}` : "Saved to client notes (since deleted)";
    wrap.appendChild(d);
  }
  for (const id of m.proposals || []) {
    const p = state.proposals.get(id);
    if (p) wrap.appendChild(renderProposal(p));
  }
  return wrap;
}

/** Tiny, safe markdown: escape first, then bold/italic/code, lists, paragraphs, general-knowledge spans, citation markers. */
function md(src) {
  const lines = esc(src).split("\n");
  let html = "";
  let list = null;
  let para = [];
  let inGen = false;
  const inline = (t) => {
    let out = "";
    if (inGen) out += '<span class="general">';
    out += t.replace(/&lt;(\/?)general&gt;/g, (_, close) => {
      if (close) {
        if (!inGen) return "";
        inGen = false;
        return "</span>";
      }
      if (inGen) return "";
      inGen = true;
      return '<span class="general"><span class="gen-label">General knowledge, not from the files</span>';
    });
    if (inGen) out += "</span>";
    return out
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, "$1<i>$2</i>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\u0003/g, '<span class="cited-text">')
      .replace(/\u0004/g, "</span>")
      .replace(/\u0001(\d+)\u0002/g, '<button class="cite" data-n="$1">$1</button>');
  };
  const flushPara = () => {
    if (para.length) html += `<p>${para.map(inline).join("<br>")}</p>`;
    para = [];
  };
  const closeList = () => {
    if (list) html += `</${list}>`;
    list = null;
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const ul = line.match(/^\s*[-*•]\s+(.*)$/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const want = ul ? "ul" : "ol";
      if (list !== want) {
        closeList();
        html += `<${want}>`;
        list = want;
      }
      html += `<li>${inline((ul || ol)[1])}</li>`;
    } else if (!line.trim()) {
      flushPara();
      closeList();
    } else {
      closeList();
      para.push(line.replace(/^#+\s*/, ""));
    }
  }
  flushPara();
  closeList();
  return html;
}

// ---------- proposals ----------
const PTITLE = { xlsx: "Proposed spreadsheet change", docx: "Proposed document change", pdf: "Proposed form fill" };

function renderProposal(p) {
  const el = document.createElement("div");
  el.className = "proposal";
  el.dataset.proposal = p.id;
  const statusText = { pending: "Waiting for you", accepted: "Accepted", rejected: "Rejected", stale: "Out of date" }[p.status];
  let bodyHtml = "";
  if (p.type === "xlsx") {
    const cells = p.preview.cells;
    const direct = cells.filter((c) => c.direct);
    const recalc = cells.filter((c) => !c.direct);
    const row = (c) => `<tr><td class="mono">${esc(c.sheet)}!${esc(c.cell)}</td>
      <td>${c.before.v != null || c.before.f ? `<span class="old">${esc(fmtCell(c.before.v, c.before.fmt))}</span>` : '<span class="recalc">empty</span>'}</td>
      <td><span class="new">${esc(fmtCell(c.after.v, c.after.fmt || c.before.fmt))}</span>${c.after.f ? ` <span class="recalc">${esc(c.after.f)}</span>` : ""}</td></tr>`;
    bodyHtml = `<table><tr><th>Cell</th><th>Now</th><th>After</th></tr>${direct.map(row).join("")}
      ${recalc.length ? `<tr><th colspan="3">Recalculated as a result</th></tr>${recalc.map(row).join("")}` : ""}</table>`;
  } else if (p.type === "docx") {
    bodyHtml = `<table><tr><th>Where</th><th>Change</th></tr>${p.preview.items
      .map(
        (i) => `<tr><td class="mono">${i.op === "replace" ? "Edit" : i.op === "delete" ? "Delete" : "Insert"} ¶${i.block}${i.style && i.op !== "replace" ? `<br><span class="recalc">${esc(i.style)}</span>` : ""}</td>
        <td>${i.before != null ? `<div class="old">${esc(i.before)}</div>` : ""}${i.after != null ? `<div class="new">${esc(i.after)}</div>` : ""}</td></tr>`
      )
      .join("")}</table>`;
  } else if (p.type === "pdf") {
    bodyHtml = `<table><tr><th>Field</th><th>Value</th><th>Source</th></tr>${p.preview.items
      .map(
        (i) => `<tr><td class="mono">${esc(i.name)}</td><td class="new">${i.type === "checkbox" ? `<span class="tick">${i.value ? "☑ ticked" : "☐ not ticked"}</span>` : esc(i.value) || '<span class="recalc">empty</span>'}</td><td class="src">${esc(i.source)}</td></tr>`
      )
      .join("")}</table>
      ${p.preview.missing.length ? `<div class="missing"><b>Left empty (not in the folder)</b><ul>${p.preview.missing.map((m) => `<li><span class="tick">${esc(m.name)}</span>: ${esc(m.reason)}</li>`).join("")}</ul></div>` : ""}
      <div class="src" style="margin-top:6px">Saved as a new file: ${esc(p.preview.output)}</div>`;
  }
  el.innerHTML = `<div class="proposal-head"><div class="ptitle">${PTITLE[p.type]}<span class="pfile" data-open="${esc(p.written || p.file)}">${esc(p.summary || p.file)} · ${esc(p.file)}</span></div><span class="status ${p.status}">${statusText}</span></div>
    <div class="proposal-body">${bodyHtml}</div>
    ${p.status === "pending" ? `<div class="proposal-actions"><button class="util primary" data-accept>Accept</button><button class="util" data-reject>Reject</button><span class="perr"></span></div>` : ""}`;
  el.querySelector("[data-open]").addEventListener("click", () => openFile(state.client, p.written || p.file, { reload: true }));
  el.querySelector("[data-accept]")?.addEventListener("click", () => decide(p, "accept", el));
  el.querySelector("[data-reject]")?.addEventListener("click", () => decide(p, "reject", el));
  return el;
}

async function decide(p, what, el) {
  el.querySelectorAll("button").forEach((b) => (b.disabled = true));
  try {
    const np = await api(`${base()}/proposals/${p.id}/${what}`, { method: "POST" });
    state.proposals.set(np.id, np);
    el.replaceWith(renderProposal(np));
    if (what === "accept") {
      toast(np.type === "pdf" ? `Filled form saved as ${np.written}` : "Change applied");
      await loadTree();
      let hl = [];
      if (np.type === "xlsx") {
        const sheet = np.preview.cells[0]?.sheet;
        hl = [{ sheet, cells: np.preview.cells.filter((c) => c.sheet === sheet).map((c) => c.cell) }];
      }
      await openFile(state.client, np.written, { reload: true, hl });
    }
  } catch (e) {
    el.querySelectorAll("button").forEach((b) => (b.disabled = false));
    const err = el.querySelector(".perr");
    if (err) err.textContent = e.message;
    await loadProposals();
  }
}

loadClients().catch((e) => toast(e.message, true));
