// Client folder: a Finder-style list view with expandable folders, shown in the right pane.
// The whole structure stays visible: click ▸ (or a folder) to open or close it, click a file to
// open it beside the chat. Drag rows onto a folder to move them; drag files from the desktop
// onto a folder, or anywhere in the app, to upload. "Current folder" (for Upload / New folder)
// is the selected folder, or the folder of the selected file.
import { api, esc, toast, icon, fileUrl, kindOf } from "./util.js";

const enc = encodeURIComponent;
const KIND = { pdf: "PDF", docx: "Word", xlsx: "Excel", image: "Image", text: "Text", other: "File" };

export const folder = {
  client: null,
  tree: [],
  dir: "", // current folder: the selected folder, or the selected file's folder
  selected: null, // selected path (file or folder)
  expanded: new Set(),
  box: null,
  onOpen: () => {},
  ask: async () => null,
};

const base = () => `/api/clients/${enc(folder.client)}`;
const parentDir = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const storeKey = () => `expanded:${folder.client}`;
const saveExpanded = () => {
  try {
    localStorage.setItem(storeKey(), JSON.stringify([...folder.expanded]));
  } catch {}
};

function findNode(path, nodes = folder.tree) {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (n.type === "dir" && path.startsWith(n.path + "/")) return findNode(path, n.children);
  }
  return null;
}

function select(path, type) {
  folder.selected = path;
  folder.dir = !path ? "" : type === "dir" ? path : parentDir(path);
}

export async function loadTree() {
  if (!folder.client) return;
  folder.tree = await api(`${base()}/tree`);
  if (folder.selected && !findNode(folder.selected)) select(null);
  render();
}

export function setClient(client) {
  folder.client = client;
  folder.tree = [];
  select(null);
  try {
    folder.expanded = new Set(JSON.parse(localStorage.getItem(`expanded:${client}`)) || []);
  } catch {
    folder.expanded = new Set();
  }
}

/** Expand the folders above `path` and select it (used when a document opens). */
export function reveal(path) {
  const parts = path.split("/");
  for (let i = 1; i < parts.length; i++) folder.expanded.add(parts.slice(0, i).join("/"));
  saveExpanded();
  select(path, "file");
  render();
  requestAnimationFrame(() => folder.box?.querySelector(".f-row.selected")?.scrollIntoView({ block: "nearest" }));
}

const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const count = (n) => n.children.reduce((c, k) => c + (k.type === "dir" ? count(k) : 1), 0);
const twisty = `<svg width="9" height="9" viewBox="0 0 10 10"><path d="M3 1.5l4 3.5-4 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function rowsHtml(nodes, depth) {
  let html = "";
  for (const n of nodes) {
    const isDir = n.type === "dir";
    const open = isDir && folder.expanded.has(n.path);
    const meta = isDir ? `${count(n)} item${count(n) === 1 ? "" : "s"}` : fmtSize(n.size);
    html += `<div class="f-row${folder.selected === n.path ? " selected" : ""}${open ? " open" : ""}" role="treeitem" aria-expanded="${isDir ? open : ""}" draggable="true" data-path="${esc(n.path)}" data-type="${n.type}" title="${esc(n.path)}">
      <div class="f-name" style="padding-left:${depth * 18}px"><span class="f-twisty">${isDir ? twisty : ""}</span>${icon(n.name, isDir)}<span class="f-label">${esc(n.name)}</span></div>
      <div class="f-meta">${isDir ? "Folder" : KIND[kindOf(n.name)]}</div>
      <div class="f-meta">${meta}</div>
      <div class="f-acts">
        ${!isDir ? `<button class="icon-btn" data-act="download" title="Download" aria-label="Download"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v12M7 11l5 5 5-5M5 20h14"/></svg></button>` : ""}
        <button class="icon-btn" data-act="rename" title="Rename" aria-label="Rename"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg></button>
        <button class="icon-btn" data-act="delete" title="Move to trash" aria-label="Move to trash"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button>
      </div>
    </div>`;
    if (open) html += n.children.length ? rowsHtml(n.children, depth + 1) : `<div class="f-row f-empty-row"><div class="f-name" style="padding-left:${(depth + 1) * 18 + 16}px">Empty folder</div></div>`;
  }
  return html;
}

export function render() {
  const box = folder.box;
  if (!box || !folder.client) return;
  const where = folder.dir || folder.client;
  box.innerHTML = `
    <div class="finder-bar">
      <div class="crumbs"><span class="f-where" title="New folders and uploads go here">In: <b>${esc(where)}</b></span></div>
      <button class="act" data-tool="collapse" title="Collapse all folders">Collapse all</button>
      <button class="act" data-tool="newfolder">New folder</button>
      <button class="act go" data-tool="upload">Upload</button>
    </div>
    <div class="finder" role="tree" aria-label="${esc(folder.client)}">
      <div class="f-head"><div>Name</div><div>Kind</div><div>Size</div><div></div></div>
      <div class="f-row f-root${folder.selected === null ? " selected" : ""}" data-root="1" title="${esc(folder.client)}">
        <div class="f-name"><span class="f-twisty"></span>${icon("", true)}<span class="f-label"><b>${esc(folder.client)}</b></span></div>
        <div class="f-meta">Client</div><div class="f-meta">${folder.tree.length ? `${folder.tree.reduce((c, n) => c + (n.type === "dir" ? count(n) : 1), 0)} items` : ""}</div><div></div>
      </div>
      ${rowsHtml(folder.tree, 1) || `<div class="f-empty">This folder is empty. Drag files here from your desktop.</div>`}
    </div>
    <p class="f-foot">Click ▸ or a folder to open it. Click a file to open it beside the chat. Drag files or folders from your desktop onto a folder, or anywhere in the app, to add them.</p>`;
}

/** Folder a drop should go into: the folder row under the pointer, else the current folder. */
export function targetDir(e) {
  const row = e?.target?.closest?.("#view-files .f-row[data-path], #view-files .f-root");
  if (row?.dataset.root) return "";
  if (row) return row.dataset.type === "dir" ? row.dataset.path : parentDir(row.dataset.path);
  return folder.dir;
}

export async function upload(items, dir = folder.dir) {
  if (!items.length) return [];
  const form = new FormData();
  form.append("dir", dir);
  for (const it of items) {
    form.append("relpaths", it.rel);
    form.append("files", it.file, it.file.name);
  }
  toast(`Uploading ${items.length} file${items.length > 1 ? "s" : ""}…`);
  try {
    const r = await api(`${base()}/upload`, { method: "POST", form });
    if (dir) {
      const parts = dir.split("/");
      for (let i = 1; i <= parts.length; i++) folder.expanded.add(parts.slice(0, i).join("/"));
      saveExpanded();
    }
    await loadTree();
    toast(`Added ${r.saved.length} file${r.saved.length > 1 ? "s" : ""} to ${dir || folder.client}`);
    return r.saved;
  } catch (e) {
    toast(e.message, true);
    return [];
  }
}

export async function move(from, dir) {
  const to = (dir ? dir + "/" : "") + from.split("/").pop();
  if (!from || to === from || (dir + "/").startsWith(from + "/")) return null;
  try {
    await api(`${base()}/rename`, { method: "POST", body: { from, to } });
    if (dir) folder.expanded.add(dir);
    saveExpanded();
    await loadTree();
    toast(`Moved to ${dir || folder.client}`);
    return to;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

export function wire(box, { onRenamed = () => {}, onDeleted = () => {} } = {}) {
  folder.box = box;
  box.addEventListener("click", async (e) => {
    const tool = e.target.closest("[data-tool]")?.dataset.tool;
    if (tool === "upload") return document.getElementById("file-input").click();
    if (tool === "collapse") {
      folder.expanded.clear();
      saveExpanded();
      return render();
    }
    if (tool === "newfolder") {
      const name = await folder.ask(`New folder in ${folder.dir || folder.client}`, "New folder", { ok: "Create" });
      if (!name) return;
      if (/[\\/]/.test(name)) return toast("Names can't contain slashes", true);
      try {
        const r = await api(`${base()}/folder`, { method: "POST", body: { path: (folder.dir ? folder.dir + "/" : "") + name } });
        if (folder.dir) folder.expanded.add(folder.dir);
        saveExpanded();
        select(r.path, "dir");
        await loadTree();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    if (e.target.closest(".f-root")) {
      select(null);
      return render();
    }
    const row = e.target.closest(".f-row[data-path]");
    if (!row) return;
    const { path, type } = row.dataset;
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "download") {
      const a = document.createElement("a");
      a.href = fileUrl(folder.client, path, true);
      a.download = path.split("/").pop();
      document.body.appendChild(a);
      a.click();
      a.remove();
      return;
    }
    if (act === "rename") {
      const old = path.split("/").pop();
      const name = await folder.ask("Rename to", old, { ok: "Rename" });
      if (!name || name === old) return;
      if (/[\\/]/.test(name)) return toast("Names can't contain slashes", true);
      const to = (parentDir(path) ? parentDir(path) + "/" : "") + name;
      try {
        await api(`${base()}/rename`, { method: "POST", body: { from: path, to } });
        if (folder.expanded.delete(path)) folder.expanded.add(to);
        saveExpanded();
        onRenamed(path, to);
        await loadTree();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    if (act === "delete") {
      const ok = await folder.ask(`Move "${path.split("/").pop()}"${type === "dir" ? " and everything in it" : ""} to the trash?`, "", { input: false, ok: "Move to trash" });
      if (!ok) return;
      try {
        await api(`${base()}/file?path=${enc(path)}`, { method: "DELETE" });
        onDeleted(path);
        await loadTree();
        toast("Moved to trash");
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    select(path, type);
    if (type === "dir") {
      // Clicking a folder opens or closes it in place; the rest of the tree stays visible.
      folder.expanded.has(path) ? folder.expanded.delete(path) : folder.expanded.add(path);
      saveExpanded();
      render();
    } else {
      render();
      folder.onOpen(path);
    }
  });
  // Keyboard: ←/→ close/open the selected folder, ↑/↓ move, Enter opens.
  box.addEventListener("keydown", (e) => {
    const rows = [...box.querySelectorAll(".f-row[data-path], .f-root")];
    const i = rows.findIndex((r) => r.classList.contains("selected"));
    const cur = rows[i];
    if (!cur) return;
    const go = (r) => {
      if (!r) return;
      e.preventDefault();
      if (r.dataset.root) select(null);
      else select(r.dataset.path, r.dataset.type);
      render();
      box.querySelector(".f-row.selected")?.scrollIntoView({ block: "nearest" });
    };
    if (e.key === "ArrowDown") go(rows[i + 1]);
    else if (e.key === "ArrowUp") go(rows[i - 1]);
    else if ((e.key === "ArrowRight" || e.key === "ArrowLeft") && cur.dataset.type === "dir") {
      e.preventDefault();
      e.key === "ArrowRight" ? folder.expanded.add(cur.dataset.path) : folder.expanded.delete(cur.dataset.path);
      saveExpanded();
      render();
    } else if (e.key === "Enter" && cur.dataset.type === "file") {
      e.preventDefault();
      folder.onOpen(cur.dataset.path);
    }
  });
  box.tabIndex = 0;
  box.addEventListener("dragstart", (e) => {
    const row = e.target.closest(".f-row[data-path]");
    if (!row) return;
    e.dataTransfer.setData("application/x-cf-path", row.dataset.path);
    e.dataTransfer.effectAllowed = "move";
  });
}
