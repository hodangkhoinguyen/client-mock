// Document viewer (right pane): PDF, Word, Excel, images/scans, text.
// Every viewer can highlight a "loc" coming from a citation.
import * as pdfjsLib from "/vendor/pdfjs/pdf.min.mjs";
import { api, fileUrl, esc, toast, icon } from "./util.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";

const $ = (s) => document.querySelector(s);
const side = $("#side");
const body = $("#view-doc");
let cur = null; // {client, path, data, sheet, sel}
let renderToken = 0;
// Hooks set by app.js: refresh the file list; switch the right pane to a view.
export const onChange = { files: () => {}, showView: () => {} };

export const currentPath = () => (cur && !side.hidden ? cur.path : null);
export const currentDoc = () => cur && { client: cur.client, path: cur.path };

export function closeViewer() {
  cur = null;
  body.innerHTML = "";
  document.dispatchEvent(new CustomEvent("viewer:closed"));
}

/** Put the open document's name back in the pane header (after another view used it). */
export function restoreDocHead() {
  if (!cur) return false;
  $("#side-title").textContent = cur.path.split("/").pop();
  $("#side-title").title = cur.path;
  $("#side-icon").innerHTML = icon(cur.path);
  $("#side-meta").textContent = cur.data ? `${KIND_LABEL[cur.data.kind] || ""} · ${fmtSize(cur.data.size)}` : "";
  return true;
}

const KIND_LABEL = { pdf: "PDF", docx: "Word", xlsx: "Excel", image: "Image", text: "Text", other: "File" };

/** Open a file. `hl` = array of locs to highlight; reuses the loaded file when possible. */
export async function openFile(client, path, { hl = [], reload = false, n = null } = {}) {
  const token = ++renderToken;
  onChange.showView("doc", true);
  document.dispatchEvent(new CustomEvent("viewer:opened", { detail: { path } }));
  const same = cur && cur.client === client && cur.path === path && !reload;
  if (!same) {
    $("#side-title").textContent = path.split("/").pop();
    $("#side-title").title = path;
    $("#side-meta").textContent = "";
    $("#side-icon").innerHTML = icon(path);
    body.innerHTML = `<div class="viewer-pad"><div class="typing"><span class="dots"><span></span><span></span><span></span></span> Opening…</div></div>`;
    let data;
    try {
      data = await api(`/api/clients/${encodeURIComponent(client)}/view?path=${encodeURIComponent(path)}`);
    } catch (e) {
      if (token !== renderToken) return;
      body.innerHTML = `<div class="viewer-pad"><div class="banner warn">${esc(e.message)}</div></div>`;
      return;
    }
    if (token !== renderToken) return;
    cur = { client, path, data, sheet: null, sel: null };
    onChange.showView("doc", true);
    $("#side-meta").textContent = `${KIND_LABEL[data.kind] || ""} · ${fmtSize(data.size)}`;
    await render(token);
  }
  if (token !== renderToken) return;
  highlight(hl, n);
}

function fmtSize(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

async function render(token) {
  const d = cur.data;
  const notes = (d.notes || []).map((n) => `<div class="banner${d.scan && d.scan.status !== "transcribed" ? " warn" : ""}">${esc(n)}</div>`).join("");
  body.innerHTML = `<div class="sheet-wrap"><div id="hl-banner"></div>${notes}<div id="vroot"></div></div>`;
  const root = $("#vroot");
  if (d.kind === "docx") renderDocx(root);
  else if (d.kind === "xlsx") renderXlsx(root);
  else if (d.kind === "pdf") await renderPdf(root, token);
  else if (d.kind === "image") renderImage(root);
  else if (d.kind === "text") renderText(root);
  else root.innerHTML = `<div class="banner">This file can't be shown in the app. Use Download to open it in its own program.</div>`;
}

function setHlBanner(text) {
  const b = $("#hl-banner");
  if (!b) return;
  b.innerHTML = text ? `<div class="cited-tag"><span class="cited-dot"></span>${esc(text)}</div>` : "";
}

// ---------- highlight ----------
function highlight(locs, n = null) {
  if (!cur) return;
  body.querySelectorAll(".hl").forEach((el) => el.classList.remove("hl"));
  body.querySelectorAll(".pdf-hl, .pdf-mark, .mark-n").forEach((el) => el.remove());
  locs = (locs || []).filter(Boolean);
  if (!locs.length) return setHlBanner("");
  let first = null;
  const mark = (el) => {
    if (!el) return;
    el.classList.add("hl");
    first ||= el;
  };
  const k = cur.data.kind;
  if (k === "docx") {
    for (const l of locs) {
      const el = body.querySelector(`[data-block="${l.block}"]`);
      if (l.row != null && el) mark(el.querySelectorAll("tr")[l.row]);
      else mark(el);
    }
  } else if (k === "xlsx") {
    const sheet = locs[0].sheet;
    if (sheet && sheet !== cur.sheet) {
      cur.sheet = sheet;
      renderXlsx($("#vroot"));
    }
    for (const l of locs) {
      if (l.sheet !== cur.sheet) continue;
      if (l.row != null) mark(body.querySelector(`tr[data-row="${l.row}"]`));
      for (const c of l.cells || []) mark(body.querySelector(`td[data-addr="${c}"]`));
    }
  } else if (k === "pdf" || k === "image") {
    for (const l of locs) {
      if (l.scanLine != null) mark(body.querySelector(`[data-scanline="${l.scanLine}"]`));
      else if (l.form) mark(body.querySelector(".form-panel"));
      else if (l.page) {
        const el = drawPdfHighlight(l.page, l.text, first ? null : n);
        first ||= el;
      }
    }
  } else if (k === "text") {
    for (const l of locs) mark(body.querySelector(`[data-line="${l.line}"]`));
  }
  // Numbered marker beside the cited passage, matching the number in the reply (mock-up note 12).
  if (first && n != null && !first.classList.contains("pdf-hl") && first.tagName !== "TR" && first.tagName !== "TD") {
    const m = document.createElement("span");
    m.className = "mark-n";
    m.textContent = n;
    first.appendChild(m);
  }
  setHlBanner(first ? "Passage used in the last reply" : "The cited passage could not be located in the current version of this file");
  first?.scrollIntoView({ block: "center", behavior: "smooth" });
}

// ---------- Word ----------
function renderDocx(root) {
  const blocks = cur.data.docx.blocks;
  let html = "";
  let list = null;
  for (const b of blocks) {
    const isList = b.kind === "li" || b.kind === "ol";
    const tag = b.kind === "ol" ? "ol" : "ul";
    if (list && (!isList || list !== tag)) {
      html += `</${list}>`;
      list = null;
    }
    if (isList && !list) {
      html += `<${tag}>`;
      list = tag;
    }
    const text = esc(b.text).replace(/\n/g, "<br>");
    if (b.kind === "table") {
      html += `<table data-block="${b.index}">${b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c).replace(/\n/g, "<br>")}</td>`).join("")}</tr>`).join("")}</table>`;
    } else if (isList) html += `<li data-block="${b.index}">${text}</li>`;
    else if (/^h\d$/.test(b.kind)) html += `<${b.kind} data-block="${b.index}">${text}</${b.kind}>`;
    else html += `<p data-block="${b.index}">${text}</p>`;
  }
  if (list) html += `</${list}>`;
  root.innerHTML = `
    <div class="tool-row"><span>${cur.editing ? "Editing: click a paragraph and type. Enter adds a paragraph." : "Word document"}</span><span class="spacer"></span>
      <button class="act${cur.editing ? " go" : ""}" id="doc-edit">${cur.editing ? "Done" : "Edit"}</button></div>
    <div class="sheet page-doc${cur.editing ? " editing" : ""}" id="doc">${html || '<p class="empty">Empty document</p>'}</div>`;
  $("#doc-edit").onclick = () => {
    cur.editing = !cur.editing;
    renderDocx(root);
  };
  if (cur.editing) wireDocEditing();
}

function wireDocEditing() {
  const doc = $("#doc");
  doc.querySelectorAll("[data-block]:not(table)").forEach((el) => {
    el.contentEditable = "true";
    el.spellcheck = true;
    const original = el.innerText;
    const idx = +el.dataset.block;
    el.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const changes = [];
        if (el.innerText !== original) changes.push({ op: "replace", block: idx, text: el.innerText });
        changes.push({ op: "insert_after", block: idx, text: "", style: "same" });
        await saveDoc(changes, idx + 1);
      } else if (e.key === "Backspace" && el.innerText.trim() === "" ) {
        e.preventDefault();
        await saveDoc([{ op: "delete", block: idx }], Math.max(0, idx - 1));
      }
    });
    el.addEventListener("blur", async () => {
      if (el.innerText !== original && el.isConnected) await saveDoc([{ op: "replace", block: idx, text: el.innerText.replace(/\n$/, "") }], null);
    });
  });
}

async function saveDoc(changes, focusBlock) {
  try {
    const r = await api(`/api/clients/${encodeURIComponent(cur.client)}/docx/edit`, { method: "POST", body: { path: cur.path, changes } });
    cur.data.docx = r.docx;
    renderDocx($("#vroot"));
    if (focusBlock != null) {
      const el = body.querySelector(`[data-block="${focusBlock}"]`);
      if (el) {
        el.focus();
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      }
    }
    toast("Saved");
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- Excel ----------
const ADDR = /^([A-Z]+)(\d+)$/;
const colToNum = (s) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
const numToCol = (n) => {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

export function fmtCell(v, fmt) {
  if (v == null) return "";
  if (typeof v === "object") return v.error || v.date || "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v !== "number") return String(v);
  const decimals = (f) => {
    const m = f.match(/0\.(0+)/);
    return m ? m[1].length : 0;
  };
  if (fmt && fmt.includes("%")) return `${(v * 100).toFixed(decimals(fmt))}%`;
  if (fmt && /[#0],[#0]/.test(fmt)) {
    const d = decimals(fmt);
    return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  if (fmt && /^0(\.0+)?$/.test(fmt)) return v.toFixed(decimals(fmt));
  return String(Math.round(v * 1e10) / 1e10);
}

function renderXlsx(root) {
  const model = cur.data.xlsx;
  if (!cur.sheet || !model.sheets.find((s) => s.name === cur.sheet)) cur.sheet = model.sheets[0]?.name;
  const s = model.sheets.find((x) => x.name === cur.sheet);
  if (!s) {
    root.innerHTML = `<div class="banner warn">This workbook has no sheets.</div>`;
    return;
  }
  const nCols = Math.max(s.cols, 1) + 2;
  const nRows = Math.max(s.rows, 1) + 4;
  let html = `<colgroup><col style="width:36px">`;
  for (let c = 1; c <= nCols; c++) html += `<col style="width:${Math.round((s.widths[c - 1] || 10) * 7 + 10)}px">`;
  html += `</colgroup><thead><tr><th class="rh"></th>`;
  for (let c = 1; c <= nCols; c++) html += `<th>${numToCol(c)}</th>`;
  html += `</tr></thead><tbody>`;
  for (let r = 1; r <= nRows; r++) {
    html += `<tr data-row="${r}"><th class="rh">${r}</th>`;
    for (let c = 1; c <= nCols; c++) {
      const addr = numToCol(c) + r;
      const cell = s.cells[addr];
      if (!cell) {
        html += `<td data-addr="${addr}"></td>`;
        continue;
      }
      const cls = [
        typeof cell.v === "number" ? "num" : "",
        cell.v && typeof cell.v === "object" && cell.v.error ? "err" : "",
        cell.f ? "formula" : "",
        cell.b ? "bold" : "",
      ].join(" ");
      const shown = fmtCell(cell.v, cell.fmt);
      html += `<td data-addr="${addr}" class="${cls}" title="${esc(cell.f || shown)}">${esc(shown)}</td>`;
    }
    html += `</tr>`;
  }
  html += `</tbody>`;
  root.innerHTML = `
    <div class="tool-row"><span>Click a cell and type a number, text or a formula (=…). Totals recalculate.</span></div>
    <div class="formula-bar"><span class="addr" id="fx-addr">${esc(cur.sel || "")}</span><span class="fx">fx</span><input id="fx-input" placeholder="Select a cell" autocomplete="off" spellcheck="false"></div>
    <div class="grid-wrap" id="grid-wrap" tabindex="0"><table class="grid" id="grid">${html}</table></div>
    <div class="tabs">${model.sheets.map((x) => `<button data-sheet="${esc(x.name)}" class="${x.name === cur.sheet ? "on" : ""}">${esc(x.name)}</button>`).join("")}</div>`;
  root.querySelectorAll(".tabs button").forEach((b) =>
    b.addEventListener("click", () => {
      cur.sheet = b.dataset.sheet;
      cur.sel = null;
      renderXlsx(root);
    })
  );
  const grid = $("#grid");
  const input = $("#fx-input");
  grid.addEventListener("click", (e) => {
    const td = e.target.closest("td[data-addr]");
    if (td) selectCell(td.dataset.addr);
  });
  grid.addEventListener("dblclick", (e) => {
    if (e.target.closest("td[data-addr]")) input.focus();
  });
  $("#grid-wrap").addEventListener("keydown", (e) => {
    if (!cur.sel || e.target !== $("#grid-wrap")) return;
    const [, col, row] = cur.sel.match(ADDR);
    const move = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], Tab: [1, 0] }[e.key];
    if (move) {
      e.preventDefault();
      selectCell(numToCol(Math.max(1, colToNum(col) + move[0])) + Math.max(1, +row + move[1]));
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      input.focus();
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      commitCell(cur.sel, "");
    } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Typing on a selected cell replaces its content, as in Excel.
      e.preventDefault();
      input.value = e.key;
      input.focus();
    }
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (cur.sel) commitCell(cur.sel, input.value, true);
    } else if (e.key === "Escape") {
      selectCell(cur.sel);
      $("#grid-wrap").focus();
    }
  });
  if (cur.sel) selectCell(cur.sel, false);
}

function selectCell(addr, focusGrid = true) {
  if (!addr) return;
  cur.sel = addr;
  body.querySelectorAll("td.sel").forEach((x) => x.classList.remove("sel"));
  const td = body.querySelector(`td[data-addr="${addr}"]`);
  td?.classList.add("sel");
  const s = cur.data.xlsx.sheets.find((x) => x.name === cur.sheet);
  const cell = s?.cells[addr];
  $("#fx-addr").textContent = addr;
  const raw = cell ? cell.f || (cell.v && typeof cell.v === "object" ? cell.v.error || cell.v.date : cell.v ?? "") : "";
  $("#fx-input").value = raw;
  if (focusGrid) $("#grid-wrap").focus({ preventScroll: true });
  td?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

async function commitCell(addr, raw, moveDown = false) {
  const sheet = cur.sheet;
  const before = JSON.parse(JSON.stringify(cur.data.xlsx.sheets.find((x) => x.name === sheet).cells));
  const change = String(raw).startsWith("=") ? { sheet, cell: addr, formula: raw } : { sheet, cell: addr, value: raw };
  try {
    const r = await api(`/api/clients/${encodeURIComponent(cur.client)}/xlsx/cells`, { method: "POST", body: { path: cur.path, changes: [change] } });
    cur.data.xlsx = r.xlsx;
    if (moveDown) {
      const [, col, row] = addr.match(ADDR);
      cur.sel = col + (+row + 1);
    }
    renderXlsx($("#vroot"));
    // Flash every cell whose value changed (the edited one and everything that recalculated).
    const after = cur.data.xlsx.sheets.find((x) => x.name === sheet).cells;
    let n = 0;
    for (const a of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[a]?.v) !== JSON.stringify(after[a]?.v) || before[a]?.f !== after[a]?.f) {
        body.querySelector(`td[data-addr="${a}"]`)?.classList.add("flash");
        n++;
      }
    }
    toast(n > 1 ? `Saved · ${n - 1} cell${n > 2 ? "s" : ""} recalculated` : "Saved");
    onChange.files();
  } catch (e) {
    toast(e.message, true);
  }
}

// ---------- PDF ----------
let pdfPages = []; // [{page, viewport, el}]

async function renderPdf(root, token) {
  const d = cur.data;
  root.innerHTML = `${d.fields?.length ? formPanel(d.fields) : ""}${d.scan ? transcriptPanel(d.scan) : ""}<div class="pdf-pages" id="pdf-pages"></div>`;
  if (d.fields?.length) wireFormPanel();
  pdfPages = [];
  const bytes = await fetch(fileUrl(cur.client, cur.path) + `&t=${Date.now()}`).then((r) => r.arrayBuffer());
  if (token !== renderToken) return;
  const doc = await pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;
  const holder = $("#pdf-pages");
  const width = Math.max(300, body.clientWidth - 30);
  for (let n = 1; n <= doc.numPages; n++) {
    if (token !== renderToken) return;
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const ratio = window.devicePixelRatio || 1;
    const el = document.createElement("div");
    el.className = "pdf-page";
    el.dataset.page = n;
    el.style.width = `${viewport.width}px`;
    el.style.height = `${viewport.height}px`;
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    el.appendChild(canvas);
    holder.appendChild(el);
    await page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
      transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null,
      annotationMode: pdfjsLib.AnnotationMode.ENABLE,
    }).promise;
    const tc = await page.getTextContent();
    pdfPages[n] = { viewport, el, lines: groupLines(tc.items) };
  }
}

// Same line grouping as the server (backend/src/formats/pdf.js) so citations match exactly.
function groupLines(items) {
  const lines = [];
  let cur_ = null;
  const push = () => {
    if (cur_ && cur_.text.trim()) lines.push({ text: cur_.text.trim().replace(/\s+/g, " "), items: cur_.items });
  };
  for (const it of items) {
    if (!("str" in it)) continue;
    const y = Math.round(it.transform[5]);
    if (!cur_ || Math.abs(cur_.y - y) > 2) {
      push();
      cur_ = { y, text: "", items: [] };
    }
    cur_.text += (cur_.text && !cur_.text.endsWith(" ") && it.str && !it.str.startsWith(" ") ? " " : "") + it.str;
    if (it.str.trim()) cur_.items.push(it);
    if (it.hasEOL) {
      push();
      cur_ = null;
    }
  }
  push();
  return lines;
}

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

function drawPdfHighlight(pageNo, text, n = null) {
  const p = pdfPages[pageNo];
  if (!p) return null;
  const want = norm(text);
  let line = p.lines.find((l) => norm(l.text) === want) || p.lines.find((l) => want && (norm(l.text).includes(want) || want.includes(norm(l.text))));
  if (!line) {
    p.el.scrollIntoView({ block: "start" });
    return null;
  }
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const it of line.items) {
    const tx = pdfjsLib.Util.transform(p.viewport.transform, it.transform);
    const h = Math.hypot(tx[2], tx[3]);
    x1 = Math.min(x1, tx[4]);
    y1 = Math.min(y1, tx[5] - h);
    x2 = Math.max(x2, tx[4] + it.width * p.viewport.scale);
    y2 = Math.max(y2, tx[5] + h * 0.25);
  }
  const box = document.createElement("div");
  box.className = "pdf-hl";
  Object.assign(box.style, { left: `${x1 - 2}px`, top: `${y1 - 1}px`, width: `${x2 - x1 + 4}px`, height: `${y2 - y1 + 2}px` });
  p.el.appendChild(box);
  if (n != null) {
    const m = document.createElement("span");
    m.className = "pdf-mark";
    m.textContent = n;
    Object.assign(m.style, { left: `${Math.min(x2 + 6, p.viewport.width - 21)}px`, top: `${y1 - 3}px` });
    p.el.appendChild(m);
  }
  return box;
}

function formPanel(fields) {
  return `<div class="form-panel"><h4>Form fields <span class="side-meta">${fields.length} fillable</span><span class="spacer"></span><button class="util small" id="form-save">Save</button></h4>
    <div class="form-grid">${fields
      .map((f) =>
        f.type === "checkbox"
          ? `<label for="ff-${esc(f.name)}">${esc(f.name)}</label><div><input type="checkbox" id="ff-${esc(f.name)}" data-field="${esc(f.name)}" ${f.value ? "checked" : ""}></div>`
          : `<label for="ff-${esc(f.name)}">${esc(f.name)}</label><input type="text" id="ff-${esc(f.name)}" data-field="${esc(f.name)}" value="${esc(f.value)}">`
      )
      .join("")}</div></div>`;
}

function wireFormPanel() {
  $("#form-save").onclick = async () => {
    const fields = [...body.querySelectorAll("[data-field]")].map((el) => ({ name: el.dataset.field, value: el.type === "checkbox" ? el.checked : el.value }));
    try {
      await api(`/api/clients/${encodeURIComponent(cur.client)}/pdf/fill`, { method: "POST", body: { path: cur.path, fields } });
      toast("Form saved");
      await openFile(cur.client, cur.path, { reload: true });
      onChange.files();
    } catch (e) {
      toast(e.message, true);
    }
  };
}

function transcriptPanel(scan) {
  if (scan.status !== "transcribed") return "";
  return `<div class="transcript"><h4>Machine transcription of the image</h4>${scan.lines
    .map((l, i) => `<div data-scanline="${i}">${esc(l)}</div>`)
    .join("")}${scan.notes ? `<p class="side-meta" style="white-space:normal;margin:8px 0 0">${esc(scan.notes)}</p>` : ""}</div>`;
}

// ---------- images & text ----------
function renderImage(root) {
  root.innerHTML = `${cur.data.scan ? transcriptPanel(cur.data.scan) : ""}<img class="scan-img" src="${fileUrl(cur.client, cur.path)}&t=${Date.now()}" alt="">`;
}
function renderText(root) {
  root.innerHTML = `<pre class="textview">${cur.data.text
    .split(/\r?\n/)
    .map((l, i) => `<span data-line="${i + 1}">${esc(l) || " "}</span>`)
    .join("")}</pre>`;
}

// ---------- version history ----------
const fmtVal = (x) => {
  if (x == null || x === "") return "(empty)";
  if (typeof x === "boolean") return x ? "ticked" : "not ticked";
  if (typeof x === "object") return x.f || (x.v && typeof x.v === "object" ? x.v.error || x.v.date : x.v ?? "(empty)") || "(empty)";
  return String(x);
};

function opsHtml(e) {
  const kind = e.format || e.kind;
  const li = (label, before, after) =>
    `<li><span class="mono">${esc(label)}</span>: ${before != null ? `<span class="old">${esc(String(before).slice(0, 160))}</span> → ` : ""}<span class="new">${esc(String(after).slice(0, 160))}</span></li>`;
  const ops = e.ops || [];
  if (kind === "xlsx") return ops.map((o) => li(`${o.sheet}!${o.cell}`, fmtVal(o.before), o.formula || fmtVal(o.value))).join("");
  if (kind === "docx")
    return ops
      .map((o) => (o.op === "delete" ? li(`¶${o.block} deleted`, o.before, "") : o.op === "replace" ? li(`¶${o.block}`, o.before, o.text) : li(`new ¶ ${o.op === "insert_before" ? "before" : "after"} ¶${o.block}`, null, o.text || "(empty line)")))
      .join("");
  if (kind === "pdf") return ops.map((o) => li(o.name, o.before == null ? null : fmtVal(o.before), fmtVal(o.value))).join("");
  return "";
}

/** Version history of the open document, rendered into the History view. */
export async function renderHistory(box) {
  if (!cur) {
    box.innerHTML = `<p class="side-lead">Open a document to see its history.</p>`;
    return;
  }
  const { client, path } = cur;
  const body = box;
  body.innerHTML = `<div class="row-list"><div class="typing"><span class="dots"><span></span><span></span><span></span></span> Loading history…</div></div>`;
  let h;
  try {
    h = await api(`/api/clients/${encodeURIComponent(client)}/history?path=${encodeURIComponent(path)}`);
  } catch (e) {
    body.innerHTML = `<div class="row-list"><div class="error-msg">${esc(e.message)}</div></div>`;
    return;
  }
  if (!cur || cur.path !== path) return;
  const content = (e) => ["xlsx", "docx", "pdf", "restore", "write"].includes(e.kind);
  const items = h.entries
    .map((e, i) => {
      const who = e.by === "assistant" ? `<span class="who assistant">Assistant${e.proposal ? " · accepted" : ""}</span>` : `<span class="who">You</span>`;
      const current = i === 0 && content(e);
      return `<li class="hist-item"><div class="hist-top"><b>${esc(e.summary || e.kind)}</b>${who}</div>
        <div class="hist-meta">#${e.seq} · ${new Date(e.at).toLocaleString()}${current ? " · current version" : ""}</div>
        ${opsHtml(e) ? `<ul class="hist-ops">${opsHtml(e)}</ul>` : ""}
        ${content(e) && !current ? `<div style="margin-top:6px"><button class="act" data-restore="${e.seq}">Restore this version</button></div>` : ""}</li>`;
    })
    .join("");
  body.innerHTML = `<p class="side-lead"><b>${esc(path.split("/").pop())}</b> · every change, newest first. Restoring adds a new version; nothing is lost.</p><div class="row-list">
    <ul class="hist-list">${items || '<li class="hist-item">No changes yet. This is the file as it came in.</li>'}
    ${h.hasBase ? `<li class="hist-item"><div class="hist-top"><b>Original</b><span class="who">as received</span></div><div class="hist-meta">before the first change</div><button class="act" data-restore="0">Restore original</button></li>` : ""}</ul></div>`;
  body.querySelectorAll("[data-restore]").forEach((b) =>
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await api(`/api/clients/${encodeURIComponent(client)}/history/restore`, { method: "POST", body: { path, seq: Number(b.dataset.restore) } });
        toast("Version restored");
        onChange.files();
        await openFile(client, path, { reload: true });
      } catch (e) {
        b.disabled = false;
        toast(e.message, true);
      }
    })
  );
}
