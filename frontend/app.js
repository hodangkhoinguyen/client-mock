// App shell, laid out as in chat-ui-mockup.html: chat list rail (hidden by default),
// chat with client chip and composer, and a right pane that switches between
// Document, Client folder, History and Client notes (the mock-up's "More" menu).
import { api, esc, toast, icon } from "./util.js";
import { openFile, closeViewer, currentPath, currentDoc, restoreDocHead, renderHistory, onChange, fmtCell } from "./viewer.js";
import * as files from "./files.js";

const $ = (s) => document.querySelector(s);
const enc = encodeURIComponent;
const state = {
  clients: [],
  client: null,
  chatId: null, // null = a new chat (no history entry until the first message)
  chats: [],
  proposals: new Map(),
  facts: [],
  busy: false,
  view: "files",
  status: {},
  clientDocs: {}, // name -> number of documents (client picker)
  attachments: [], // paths attached to the next message (note 06)
  abort: null, // AbortController of the reply in progress (note 10)
};
const base = () => `/api/clients/${enc(state.client)}`;
const store = {
  get: (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  },
};

// ================= small dialog =================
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
files.folder.ask = ask;

// ================= right pane views =================
const VIEWS = ["doc", "files", "history", "notes"];
const VIEW_HEAD = {
  files: () => ({ icon: icon("", true), title: "Client folder", meta: state.client || "" }),
  history: () => {
    const d = currentDoc();
    return { icon: clockIcon, title: d ? `History · ${d.path.split("/").pop()}` : "History", meta: "" };
  },
  notes: () => ({ icon: notesIcon, title: "Client notes", meta: `${state.facts.length} saved` }),
};
const clockIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg>`;
const notesIcon = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6M9 17h3"/></svg>`;

function showView(view, force = false) {
  // `force`: the viewer is opening a document right now (it isn't "current" yet).
  if (view === "doc" && !currentDoc() && !force) view = "files";
  state.view = view;
  $("#side").hidden = false;
  $("#side-reopen").hidden = true;
  for (const v of VIEWS) $(`#view-${v}`).hidden = v !== view;
  $("#side-back").hidden = view === "files";
  const hasDoc = !!currentDoc() || force;
  $("#side-history").hidden = !(view === "doc" && hasDoc);
  $("#side-open").hidden = !(view === "doc" && hasDoc);
  $("#side-download").hidden = !(view === "doc" && hasDoc);
  if (view === "doc") restoreDocHead();
  else {
    const h = VIEW_HEAD[view]();
    $("#side-icon").innerHTML = h.icon;
    $("#side-title").textContent = h.title;
    $("#side-title").title = h.title;
    $("#side-meta").textContent = h.meta;
  }
  if (view === "files") files.render();
  if (view === "history") renderHistory($("#view-history"));
  if (view === "notes") renderNotes();
}
onChange.showView = showView;
onChange.files = () => files.loadTree();

$("#side-close").addEventListener("click", () => {
  // The cross returns the chat to full width (mock-up note 11).
  $("#side").hidden = true;
  $("#side-reopen").hidden = false;
});
// Bring the pane back with whatever it showed before.
$("#side-reopen").addEventListener("click", () => showView(state.view));
$("#side-history").addEventListener("click", () => showView("history"));
// Back to the folder tree, with the open document revealed and selected.
$("#side-back").addEventListener("click", () => {
  const d = currentDoc();
  if (d) files.reveal(d.path);
  showView("files");
});
// The arrow opens the original, live file in a new tab (mock-up note 11). Editing stays in the app.
$("#side-open").addEventListener("click", () => {
  const d = currentDoc();
  if (d) window.open(`/api/clients/${enc(d.client)}/file?path=${enc(d.path)}`, "_blank", "noopener");
});
$("#side-download").addEventListener("click", () => {
  const d = currentDoc();
  if (!d) return;
  const a = document.createElement("a");
  a.href = `/api/clients/${enc(d.client)}/file?path=${enc(d.path)}&download=1`;
  a.download = d.path.split("/").pop();
  document.body.appendChild(a);
  a.click();
  a.remove();
});
document.addEventListener("viewer:opened", (e) => files.reveal(e.detail.path));

// More menu (switches the right pane, as in the mock-up)
const moreMenu = $("#more-menu");
$("#more-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  moreMenu.querySelector('[data-view="doc"]').disabled = !currentDoc();
  moreMenu.querySelector('[data-view="history"]').disabled = !currentDoc();
  moreMenu.querySelectorAll(".more-opt").forEach((b) => b.classList.toggle("on", !$("#side").hidden && b.dataset.view === state.view));
  moreMenu.hidden = !moreMenu.hidden;
  $("#more-btn").setAttribute("aria-expanded", String(!moreMenu.hidden));
});
moreMenu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view]");
  if (!b || b.disabled) return;
  moreMenu.hidden = true;
  showView(b.dataset.view);
});
// ---- Open a document: the client folder picker (mock-up note 07). Choosing a document opens
// it in the right pane; it is not attached to the message, and the pane reads the live file.
const picker = $("#doc-picker");
const pinput = $("#picker-input");
let pickerActive = 0;
const allFiles = () => {
  const out = [];
  const walk = (nodes) => nodes.forEach((n) => (n.type === "dir" ? walk(n.children) : out.push(n)));
  walk(files.folder.tree);
  return out;
};
function renderPicker() {
  const q = pinput.value.trim().toLowerCase();
  const hits = allFiles().filter((f) => !q || q.split(/\s+/).every((w) => f.path.toLowerCase().includes(w)));
  pickerActive = Math.min(pickerActive, Math.max(0, hits.length - 1));
  $("#picker-list").innerHTML = hits.length
    ? hits
        .map((f, i) => `<button type="button" class="pop-opt${i === pickerActive ? " active" : ""}" data-path="${esc(f.path)}">${icon(f.name)}<span>${esc(f.name)}</span><em>${esc(f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "")}</em></button>`)
        .join("")
    : `<p class="pop-empty">${allFiles().length ? "No document matches." : "This client's folder is empty. Attach or drag files in."}</p>`;
}
function togglePicker(open = picker.hidden) {
  picker.hidden = !open;
  $("#btn-open").setAttribute("aria-expanded", String(open));
  if (open) {
    pinput.value = "";
    pickerActive = 0;
    renderPicker();
    pinput.focus();
  }
}
$("#btn-open").addEventListener("click", (e) => {
  e.stopPropagation();
  togglePicker();
});
pinput.addEventListener("input", () => {
  pickerActive = 0;
  renderPicker();
});
pinput.addEventListener("keydown", (e) => {
  const opts = [...picker.querySelectorAll("[data-path]")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    pickerActive = (pickerActive + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % Math.max(1, opts.length);
    renderPicker();
    picker.querySelector(".pop-opt.active")?.scrollIntoView({ block: "nearest" });
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (opts[pickerActive]) {
      togglePicker(false);
      openFile(state.client, opts[pickerActive].dataset.path);
    }
  } else if (e.key === "Escape") togglePicker(false);
});
picker.addEventListener("click", (e) => {
  e.stopPropagation();
  const b = e.target.closest("[data-path]");
  if (b) {
    togglePicker(false);
    openFile(state.client, b.dataset.path);
  }
});
$("#picker-folder").addEventListener("click", () => {
  togglePicker(false);
  showView("files");
});

// ---- Attach: files from your machine (mock-up note 06). They are saved in the client's
// folder (so they persist and can be opened) and attached to the next message.
const MAX_ATTACH = 10;
const MAX_BYTES = 25 * 1024 * 1024;
const attachInput = Object.assign(document.createElement("input"), { type: "file", multiple: true, hidden: true });
document.body.appendChild(attachInput);
$("#btn-attach").addEventListener("click", () => attachInput.click());
attachInput.addEventListener("change", async () => {
  const picked = [...attachInput.files];
  attachInput.value = "";
  if (state.attachments.length + picked.length > MAX_ATTACH) return toast(`Up to ${MAX_ATTACH} files per message.`, true);
  const big = picked.find((f) => f.size > MAX_BYTES);
  if (big) return toast(`${big.name} is larger than 25 MB.`, true);
  // Attachments always land in the client's Inbox folder (created if needed), so they are
  // easy to find later, whatever folder happens to be open.
  const saved = await files.upload(picked.map((f) => ({ file: f, rel: f.name })), "Inbox");
  state.attachments.push(...saved);
  renderAttachments();
  input.focus();
});
function renderAttachments() {
  const box = $("#att-chips");
  box.hidden = !state.attachments.length;
  box.innerHTML = state.attachments
    .map((p, i) => `<span class="chip" title="Saved in the client folder: ${esc(p)}">${icon(p)}<span>${esc(p.split("/").pop())}</span><button type="button" data-unattach="${i}" aria-label="Remove from message" title="Remove from this message (the file stays in the folder)">×</button></span>`)
    .join("");
  autosize();
}
$("#att-chips").addEventListener("click", (e) => {
  const i = e.target.closest("[data-unattach]")?.dataset.unattach;
  if (i == null) return;
  state.attachments.splice(+i, 1);
  renderAttachments();
});
// The client folder's own Upload button
$("#file-input").addEventListener("change", async (e) => {
  const items = [...e.target.files].map((f) => ({ file: f, rel: f.name }));
  e.target.value = "";
  const big = items.find((it) => it.file.size > MAX_BYTES);
  if (big) return toast(`${big.file.name} is larger than 25 MB.`, true);
  const saved = await files.upload(items, files.folder.dir);
  if (saved.length === 1) openFile(state.client, saved[0]);
  else if (saved.length) showView("files");
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".more")) moreMenu.hidden = true;
  if (!e.target.closest("#picker-box")) togglePicker(false);
  if (!e.target.closest(".rail-foot")) $("#account-menu").hidden = true;
  if (!e.target.closest("#client-box")) closeClientSearch();
});

// ================= client chip → search field (mock-up note 5) =================
const chip = $("#client-chip");
const search = $("#client-search");
const cinput = $("#client-input");
const cmenu = $("#client-menu");
let activeOpt = 0;

function openClientSearch() {
  api("/api/clients?detail=1")
    .then((list) => {
      state.clientDocs = Object.fromEntries(list.map((c) => [c.name, c.docs]));
      if (!search.hidden) renderClientMenu();
    })
    .catch(() => {});
  chip.hidden = true;
  search.hidden = false;
  cinput.value = "";
  renderClientMenu();
  cmenu.hidden = false;
  cinput.focus();
}
function closeClientSearch() {
  if (search.hidden) return;
  search.hidden = true;
  cmenu.hidden = true;
  chip.hidden = false;
}
function renderClientMenu(err = "") {
  const q = cinput.value.trim().toLowerCase();
  const list = state.clients.filter((c) => c.toLowerCase().includes(q));
  activeOpt = Math.min(activeOpt, Math.max(0, list.length - 1));
  const docs = (c) => (state.clientDocs[c] != null ? `${state.clientDocs[c]} doc${state.clientDocs[c] === 1 ? "" : "s"}` : "");
  cmenu.innerHTML =
    (err ? `<p class="client-err">${esc(err)}</p>` : "") +
    (list.map((c, i) => `<button class="client-opt${i === activeOpt ? " active" : ""}" role="option" data-client="${esc(c)}">${icon("", true)}<span>${esc(c)}</span><em>${c === state.client ? "current · " : ""}${docs(c)}</em></button>`).join("") ||
      `<div class="client-empty">No match. Press + to create “${esc(cinput.value.trim())}”.</div>`);
}
chip.addEventListener("click", (e) => {
  e.stopPropagation();
  openClientSearch();
});
cinput.addEventListener("input", () => {
  activeOpt = 0;
  renderClientMenu();
});
cinput.addEventListener("keydown", (e) => {
  const opts = [...cmenu.querySelectorAll("[data-client]")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    activeOpt = (activeOpt + (e.key === "ArrowDown" ? 1 : -1) + opts.length) % Math.max(1, opts.length);
    renderClientMenu();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (opts[activeOpt]) pickClient(opts[activeOpt].dataset.client);
    else createClient();
  } else if (e.key === "Escape") closeClientSearch();
});
cmenu.addEventListener("click", (e) => {
  const b = e.target.closest("[data-client]");
  if (b) pickClient(b.dataset.client);
});
$("#client-new").addEventListener("click", (e) => {
  e.stopPropagation();
  createClient();
});
function pickClient(name) {
  closeClientSearch();
  if (name !== state.client) selectClient(name);
}
async function createClient() {
  const name = cinput.value.trim();
  if (!name) {
    cinput.focus();
    return renderClientMenu("Type a name first.");
  }
  if (state.clients.some((c) => c.toLowerCase() === name.toLowerCase())) return renderClientMenu("That client already exists.");
  try {
    const r = await api("/api/clients", { method: "POST", body: { name } });
    state.clients = r.clients;
    closeClientSearch();
    await selectClient(r.name);
    toast(`Created ${r.name}. Its folder is empty: drag files in to start.`);
  } catch (e) {
    renderClientMenu(e.message);
  }
}

async function loadClients() {
  const [clients, status] = await Promise.all([api("/api/clients"), api("/api/status")]);
  state.clients = clients;
  state.status = status;
  renderAccount();
  const pill = $("#key-pill");
  if (status.provider === "claude-code-cli" || status.provider === "openai") {
    pill.hidden = false;
    pill.className = status.hasKey ? "pill" : "pill warn";
    pill.textContent = status.provider === "openai" ? (status.hasKey ? `OpenAI · ${status.model}` : "OpenAI selected, but no OPENAI_API_KEY") : `Local test mode · ${status.model}`;
  } else pill.hidden = status.hasKey;
  const saved = store.get("client", null);
  await selectClient(clients.includes(saved) ? saved : clients.includes("Northwind Trading") ? "Northwind Trading" : clients[0]);
}

async function selectClient(name) {
  if (state.busy) return toast("Wait for the current answer to finish first", true);
  state.client = name;
  store.set("client", name);
  $("#client-label").textContent = name;
  closeViewer();
  files.setClient(name);
  state.chatId = null;
  await Promise.all([files.loadTree(), loadFacts(), loadProposals(), loadChats()]);
  renderThread([]);
  showView("files");
}

// ================= chat list rail (mock-up notes 1–3) =================
const app = $("#app");
// Overflow stays hidden while the rail slides, then opens up so its menus aren't clipped.
let railTimer;
if (store.get("railOn", false)) app.classList.add("rail-on", "rail-settled");
$("#rail-toggle").addEventListener("click", () => {
  app.classList.toggle("rail-on");
  app.classList.remove("rail-settled");
  $("#account-menu").hidden = true;
  const on = app.classList.contains("rail-on");
  clearTimeout(railTimer);
  if (on) railTimer = setTimeout(() => app.classList.add("rail-settled"), 240);
  store.set("railOn", on);
  $("#rail-toggle").setAttribute("aria-expanded", String(on));
  $("#rail-toggle").setAttribute("aria-label", on ? "Hide chats" : "Show chats");
});

async function loadChats(q = "") {
  state.chats = await api(`${base()}/chats${q ? `?q=${enc(q)}` : ""}`);
  renderRail(q);
}
function renderRail(q) {
  const today = new Date().toDateString();
  const groups = { Today: [], Earlier: [] };
  for (const c of state.chats) groups[new Date(c.updatedAt).toDateString() === today ? "Today" : "Earlier"].push(c);
  let html = "";
  for (const [label, list] of Object.entries(groups)) {
    if (!list.length) continue;
    html += `<div class="rail-label">${label}</div>` + list.map((c) => `<button class="rail-chat${c.id === state.chatId ? " on" : ""}" data-chat="${c.id}" title="${esc(c.title)}">${esc(c.title)}</button>`).join("");
  }
  $("#rail-chats").innerHTML = html || `<div class="rail-empty">${q ? "No chats match." : "No chats yet for this client."}</div>`;
}
let searchTimer;
$("#chat-search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadChats(e.target.value.trim()), 200);
});
$("#rail-chats").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-chat]");
  if (!b || state.busy) return;
  const c = await api(`${base()}/chats/${b.dataset.chat}`);
  state.chatId = c.id;
  renderRail($("#chat-search").value.trim());
  renderThread(c.messages);
});
// New chat clears the thread but keeps the client; no history entry until the first message.
$("#btn-newchat").addEventListener("click", () => {
  if (state.busy) return;
  state.chatId = null;
  renderRail($("#chat-search").value.trim());
  renderThread([]);
  input.focus();
});

// ================= thread =================
const SUGGEST = {
  "Northwind Trading": [
    "What are the payment terms with Halden Partners?",
    "What is the gross margin?",
    "Fill in Seabreeze's supplier form for Northwind",
    "Add a column with VAT at 15% next to each amount in the debtors sheet",
  ],
  "Ostara Health": ["Summarise the September board minutes", "What is the monthly rent for Unit 4?", "What is the total net pay for October?"],
  "Corviq Systems": ["What does the auditor want to know?", "What is the annual depreciation on the delivery van?"],
};

function renderThread(messages) {
  const thread = $("#thread");
  thread.innerHTML = "";
  if (!messages.length) {
    const s = SUGGEST[state.client] || ["Summarise this client's folder", "What is the VAT rate?"];
    thread.innerHTML = `<div class="welcome"><h2>${esc(state.client)}</h2>
      <p>Answers come from this client's folder and show the passage they used.</p>
      <p>Changes to files are proposed first; nothing changes until you accept.</p>
      <div class="suggest">${s.map((q) => `<button data-q="${esc(q)}">${esc(q)}</button>`).join("")}</div></div>`;
  }
  for (const m of messages) thread.appendChild(renderMessage(m));
  thread.scrollTop = thread.scrollHeight;
}
$("#thread").addEventListener("click", (e) => {
  const q = e.target.closest("[data-q]")?.dataset.q;
  if (q) {
    input.value = q;
    autosize();
    send();
  }
});

const input = $("#input");
const SEND_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V6M6 12l6-6 6 6"/></svg>`;
const STOP_ICON = `<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>`;
function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
  // Inert while the box is empty; a stop button while a reply is in progress (note 10).
  const send = $("#send");
  send.disabled = !state.busy && !input.value.trim();
  send.classList.toggle("stop", state.busy);
  send.innerHTML = state.busy ? STOP_ICON : SEND_ICON;
  send.setAttribute("aria-label", state.busy ? "Stop" : "Send");
  send.title = state.busy ? "Stop this reply" : "";
}
input.addEventListener("input", autosize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!state.busy) send();
  }
});
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  send();
});

const ATT_RE = /\n\n\[Attached: ([^\]]+)\]$/;
async function send() {
  if (state.busy) return stopReply();
  const typed = input.value.trim();
  if (!typed) return;
  const atts = state.attachments.splice(0);
  renderAttachments();
  const text = typed + (atts.length ? `\n\n[Attached: ${atts.join("; ")}]` : "");
  const client = state.client;
  state.busy = true;
  state.abort = new AbortController();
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
    const r = await api(`/api/clients/${enc(client)}/chat`, { method: "POST", body: { text, chatId: state.chatId, viewing: currentPath() }, signal: state.abort.signal });
    if (client !== state.client) return;
    state.chatId = r.chatId;
    await Promise.all([loadProposals(), loadFacts(), loadChats($("#chat-search").value.trim())]);
    typing.remove();
    const el = renderMessage(r.assistant);
    thread.appendChild(el);
    thread.scrollTop = thread.scrollHeight - el.offsetHeight - 40;
    // Whatever the reply drew on is shown in the document at once (mock-up note 12).
    el.querySelector(".cite")?.click();
  } catch (e) {
    typing.remove();
    const err = document.createElement("div");
    if (e.name === "AbortError") {
      err.className = "stopped";
      err.textContent = "Stopped. Nothing from this reply was saved.";
    } else {
      err.className = "error-msg";
      err.textContent = e.message;
    }
    thread.appendChild(err);
    input.value = typed;
    state.attachments = atts;
    renderAttachments();
  } finally {
    state.busy = false;
    state.abort = null;
    autosize();
  }
}
function stopReply() {
  state.abort?.abort();
}

// ================= notes (facts) =================
async function loadFacts() {
  state.facts = await api(`${base()}/facts`);
  if (state.view === "notes" && !$("#side").hidden) renderNotes();
}
function renderNotes(hlId) {
  const box = $("#view-notes");
  box.innerHTML = `<p class="side-lead">Facts your team told the assistant about <b>${esc(state.client)}</b>. Kept across restarts and used in every answer.</p>
    <form class="fact-add" id="fact-form"><input id="fact-input" placeholder="Add a note, e.g. New contact is…" autocomplete="off"><button class="act go" type="submit">Add</button></form>
    <div class="row-list">${
      state.facts
        .map(
          (f) => `<div class="row-card${f.id === hlId ? " hl" : ""}" data-fact="${f.id}"><div class="row-top"><span class="row-body" style="margin:0;flex:1">${esc(f.text)}</span>
          <button class="icon-btn" data-del="${f.id}" aria-label="Delete note" title="Delete note"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>
          <p class="row-sub">${new Date(f.at).toLocaleString()} · ${f.source === "chat" ? "told in chat" : "added by hand"}</p></div>`
        )
        .join("") || `<p class="row-sub">No notes yet. Tell the assistant something about the client, or add one here.</p>`
    }</div>`;
  $("#side-meta").textContent = `${state.facts.length} saved`;
  box.querySelector(`[data-fact="${hlId}"]`)?.scrollIntoView({ block: "center" });
}
$("#view-notes").addEventListener("click", async (e) => {
  const id = e.target.closest("[data-del]")?.dataset.del;
  if (!id) return;
  await api(`${base()}/facts/${id}`, { method: "DELETE" });
  await loadFacts();
  renderNotes();
});
$("#view-notes").addEventListener("submit", async (e) => {
  e.preventDefault();
  const inp = $("#fact-input");
  const text = inp.value.trim();
  if (!text) return;
  await api(`${base()}/facts`, { method: "POST", body: { text } });
  await loadFacts();
  renderNotes();
});

// ================= client folder wiring & drag-and-drop =================
files.folder.onOpen = (path) => openFile(state.client, path);
files.wire($("#view-files"), {
  onRenamed: (from) => {
    if (currentDoc()?.path === from) closeViewer();
  },
  onDeleted: (path) => {
    const d = currentDoc();
    if (d && (d.path === path || d.path.startsWith(path + "/"))) closeViewer();
  },
});

let dragDepth = 0;
let dropRow = null;
const isExternal = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
const isInternal = (e) => [...(e.dataTransfer?.types || [])].includes("application/x-cf-path");
const setDropRow = (row) => {
  if (dropRow === row) return;
  dropRow?.classList.remove("drop");
  dropRow = row;
  dropRow?.classList.add("drop");
};
app.addEventListener("dragenter", (e) => {
  if (!isExternal(e) && !isInternal(e)) return;
  e.preventDefault();
  dragDepth++;
  if (isExternal(e)) $("#drop-overlay").hidden = false;
});
app.addEventListener("dragover", (e) => {
  if (!isExternal(e) && !isInternal(e)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = isInternal(e) ? "move" : "copy";
  const row = e.target.closest?.("#view-files .f-row[data-type='dir'], #view-files .f-root");
  setDropRow(row);
  $("#drop-target").textContent = files.targetDir(e) || state.client;
});
app.addEventListener("dragleave", () => {
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $("#drop-overlay").hidden = true;
    setDropRow(null);
  }
});
app.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("#drop-overlay").hidden = true;
  const dir = files.targetDir(e);
  setDropRow(null);
  if (isInternal(e)) {
    const from = e.dataTransfer.getData("application/x-cf-path");
    const to = await files.move(from, dir);
    if (to && currentDoc()?.path === from) closeViewer();
    return;
  }
  const saved = await files.upload(await collectDropped(e.dataTransfer), dir);
  if (saved.length === 1) openFile(state.client, saved[0]);
  else if (saved.length) showView("files");
});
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

// ================= rendering an answer =================
async function loadProposals() {
  const list = await api(`${base()}/proposals`);
  state.proposals = new Map(list.map((p) => [p.id, p]));
}

const KIND = { pdf: "PDF", docx: "Word", xlsx: "Excel", image: "Image", text: "Text", facts: "Notes" };

function renderMessage(m) {
  if (m.role === "user") {
    const d = document.createElement("div");
    d.className = "bubble";
    const att = m.text.match(ATT_RE);
    d.textContent = att ? m.text.replace(ATT_RE, "") : m.text;
    if (att) {
      const chips = document.createElement("div");
      chips.className = "chips";
      chips.innerHTML = att[1]
        .split("; ")
        .map((p) => `<button class="chip" data-att="${esc(p)}" title="${esc(p)}">${icon(p)}<span>${esc(p.split("/").pop())}</span></button>`)
        .join("");
      chips.addEventListener("click", (e) => {
        const p = e.target.closest("[data-att]")?.dataset.att;
        if (p) openFile(state.client, p);
      });
      d.appendChild(chips);
    }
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
    // Put the citation numbers right after the cited words, before any trailing line break.
    const [, lead, body, trail] = seg.text.match(/^(\s*)([\s\S]*?)(\s*)$/);
    const simple = nums.length && body && !body.includes("\n") && !/<\/?general>/.test(body);
    s += lead + (simple ? `\u0003${body}\u0004` : body) + nums.map((n) => `\u0001${n}\u0002`).join("") + trail;
  }
  wrap.innerHTML = md(s);
  wrap.querySelectorAll(".cite").forEach((b) => {
    const c = cites[+b.dataset.n - 1];
    b.title = `${c.title}${c.cited ? `\n“${c.cited.slice(0, 200)}”` : ""}`;
  });
  // Sources, as the mock-up's file chips
  const srcFiles = [];
  cites.forEach((c, i) => {
    let f = srcFiles.find((x) => x.title === c.title);
    if (!f) srcFiles.push((f = { title: c.title, kind: c.kind, nums: [] }));
    f.nums.push(i + 1);
  });
  if (srcFiles.length) {
    const src = document.createElement("div");
    src.className = "chips";
    src.innerHTML = srcFiles
      .map(
        (f) => `<button class="chip" data-n="${f.nums[0]}" title="${esc(f.title)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5"/></svg><span>${esc(f.title.split("/").pop())}</span><b>${f.nums.join(",")}</b></button>`
      )
      .join("");
    wrap.appendChild(src);
  }
  // Which scope the reply used (mock-up note 09).
  const fromFiles = cites.some((c) => c.file);
  const fromNotes = cites.some((c) => !c.file);
  const general = /<general>/.test(m.text || "");
  if (fromFiles || fromNotes || general) {
    const where = fromFiles ? `${state.client}'s files` : "the firm's notes";
    const label = (fromFiles || fromNotes) && general ? `From ${where} and general knowledge` : fromFiles || fromNotes ? `From ${where}` : "General knowledge, not from the files";
    const sc = document.createElement("div");
    sc.className = "scope";
    sc.innerHTML = `${fromFiles || fromNotes ? '<i class="f"></i>' : ""}${general ? '<i class="g"></i>' : ""}${esc(label)}`;
    wrap.appendChild(sc);
  }
  wrap.addEventListener("click", (e) => {
    const b = e.target.closest(".cite, .chip[data-n]");
    if (!b) return;
    const c = cites[+b.dataset.n - 1];
    document.querySelectorAll(".cite.on").forEach((x) => x.classList.remove("on"));
    wrap.querySelectorAll(`.cite[data-n="${b.dataset.n}"]`).forEach((x) => x.classList.add("on"));
    if (c.kind === "facts" || !c.file) {
      showView("notes");
      renderNotes(c.locs[0]?.fact);
      return;
    }
    openFile(state.client, c.file, { hl: c.locs, n: +b.dataset.n });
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
      return '<span class="general"><span class="gen-label">General knowledge</span>';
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
    // A cited-text marker in front of a bullet would hide the bullet; move it after.
    const line = raw.trimEnd().replace(/^(\s*)\u0003([-*•]|\d+[.)])(\s+)/, "$1$2$3\u0003");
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

// ================= proposals (styled like the mock-up's Review rows) =================
const PTITLE = { xlsx: "Spreadsheet change", docx: "Document change", pdf: "Form fill" };
const PBADGE = { pending: ["b-wait", "Awaiting you"], accepted: ["b-ok", "Accepted"], rejected: ["b-draft", "Rejected"], stale: ["b-fix", "Out of date"] };

function renderProposal(p) {
  const el = document.createElement("div");
  el.className = "row-card proposal";
  el.dataset.proposal = p.id;
  const [bcls, btxt] = PBADGE[p.status] || PBADGE.pending;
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
      <p class="row-sub">Saved as a new file: ${esc(p.preview.output)}</p>`;
  }
  el.innerHTML = `<div class="row-top"><span class="row-name">${PTITLE[p.type]}: ${esc(p.summary || p.file)}</span><span class="badge ${bcls}">${btxt}</span></div>
    <p class="row-sub" data-open="${esc(p.written || p.file)}">${esc(p.written || p.file)}</p>
    <div class="p-body">${bodyHtml}</div>
    ${p.status === "pending" ? `<div class="row-acts"><button class="act go" data-accept>Accept</button><button class="act" data-reject>Reject</button><span class="act-err"></span></div>` : ""}`;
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
      await files.loadTree();
      let hl = [];
      if (np.type === "xlsx") {
        const sheet = np.preview.cells[0]?.sheet;
        hl = [{ sheet, cells: np.preview.cells.filter((c) => c.sheet === sheet).map((c) => c.cell) }];
      }
      await openFile(state.client, np.written, { reload: true, hl });
    }
  } catch (e) {
    el.querySelectorAll("button").forEach((b) => (b.disabled = false));
    const err = el.querySelector(".act-err");
    if (err) err.textContent = e.message;
    await loadProposals();
  }
}

// ================= account (mock-up note 04): settings, appearance, sign out =================
function applyTheme(t) {
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) document.documentElement.dataset.theme = "dark";
  else delete document.documentElement.dataset.theme;
  document.querySelectorAll("#theme-seg button").forEach((b) => b.classList.toggle("on", b.dataset.theme === t));
}
function renderAccount() {
  const st = state.status;
  $("#acc-settings").innerHTML = `Assistant: <b>${esc(st.model || "")}</b><br>${
    st.provider === "claude-code-cli" ? "Local test mode (Claude Code CLI)" : st.provider === "openai" ? "OpenAI API" : st.hasKey ? "Anthropic API" : "No API key set: assistant offline"
  }`;
  $("#acc-access").textContent = st.passwordProtected ? "Signed in with the firm password" : "Shared firm workspace (no sign-in configured)";
  $("#acc-signout-sec").hidden = !st.passwordProtected;
  applyTheme(store.get("theme", "light"));
}
$("#account-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const m = $("#account-menu");
  m.hidden = !m.hidden;
  $("#account-btn").setAttribute("aria-expanded", String(!m.hidden));
});
$("#account-menu").addEventListener("click", (e) => e.stopPropagation());
$("#theme-seg").addEventListener("click", (e) => {
  const t = e.target.closest("[data-theme]")?.dataset.theme;
  if (!t) return;
  store.set("theme", t);
  applyTheme(t);
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(store.get("theme", "light")));
$("#acc-signout").addEventListener("click", async () => {
  // Basic auth has no real sign-out: send wrong credentials so the browser forgets the right ones.
  await fetch("/api/logout", { headers: { Authorization: "Basic " + btoa("signed-out:x") } }).catch(() => {});
  location.reload();
});

files.folder.box = $("#view-files");
loadClients().catch((e) => toast(e.message, true));
