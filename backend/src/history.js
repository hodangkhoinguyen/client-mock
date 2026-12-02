// Version history: a change log plus occasional full snapshots (hybrid).
//
// - Every edit appends one line to meta/<client>/changes.jsonl: what changed (cell, paragraph,
//   form field) with its before/after values, who made it, and when. A few hundred bytes each.
// - Full copies ("snapshots") are kept only: before a file's first logged change ("base"),
//   after every SNAPSHOT_EVERY changes, and after any change that can't be replayed
//   (restores, whole-file writes). Only the newest SNAPSHOT_KEEP periodic ones are kept;
//   "base" is kept for ever.
// - Any earlier version = nearest snapshot at or before it + replay of the logged changes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { metaPath, resolveInClient } from "./storage.js";
import { applyDocxEdits } from "./formats/docx.js";
import { loadWorkbook, applyCellChanges, saveWorkbook } from "./formats/xlsx.js";
import { fillPdf } from "./formats/pdf.js";

const SNAPSHOT_EVERY = Number(process.env.HISTORY_SNAPSHOT_EVERY) || 10;
const SNAPSHOT_KEEP = Number(process.env.HISTORY_SNAPSHOT_KEEP) || 5;

const logPath = (client) => metaPath(client, "changes.jsonl");
const snapDir = (client, rel) => {
  const dir = path.dirname(metaPath(client, "snapshots", encodeURIComponent(rel), "x"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export function readLog(client) {
  try {
    return fs
      .readFileSync(logPath(client), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function writeLog(client, entries) {
  const p = logPath(client);
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, entries.map((e) => JSON.stringify(e)).join("\n") + (entries.length ? "\n" : ""));
  fs.renameSync(tmp, p);
}

/** Snapshots of one file: [{seq, name}] where seq = state after that change (base = 0). */
function listSnapshots(client, rel) {
  const dir = snapDir(client, rel);
  return fs
    .readdirSync(dir)
    .map((name) => (name === "base" ? { seq: 0, name } : /^after-(\d+)$/.test(name) ? { seq: +name.slice(6), name } : null))
    .filter(Boolean)
    .sort((a, b) => a.seq - b.seq);
}

const REPLAYABLE = new Set(["xlsx", "docx", "pdf"]);
const WHOLE_FILE = new Set(["restore", "write"]); // content changes that are only in snapshots

/**
 * Record a change and write the new file content.
 * entry: {kind: "xlsx"|"docx"|"pdf"|"restore"|"write", by, summary, ops, proposal?, wholeFile?}
 */
export async function recordAndWrite(client, rel, buffer, entry) {
  const full = resolveInClient(client, rel);
  const existed = fs.existsSync(full);
  const dir = snapDir(client, rel);
  // First logged change to this file: keep its current content as the base snapshot.
  if (existed && !fs.existsSync(path.join(dir, "base"))) fs.copyFileSync(full, path.join(dir, "base"));

  const log = readLog(client);
  const seq = (log.at(-1)?.seq || 0) + 1;
  const record = {
    seq,
    id: "C" + crypto.randomBytes(4).toString("hex"),
    at: new Date().toISOString(),
    file: rel,
    kind: entry.kind,
    by: entry.by || "user",
    proposal: entry.proposal || undefined,
    summary: entry.summary || "",
    ops: entry.ops || [],
  };
  if (entry.wholeFile && REPLAYABLE.has(record.kind)) record.kind = "write", record.format = entry.kind;
  fs.appendFileSync(logPath(client), JSON.stringify(record) + "\n");

  // Atomic write of the working file.
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, full);

  // Snapshot when the change can't be replayed, the file is new, or enough changes piled up.
  const snaps = listSnapshots(client, rel);
  const lastSnapSeq = snaps.at(-1)?.seq ?? 0;
  const sinceSnap = log.filter((e) => e.file === rel && e.seq > lastSnapSeq).length + 1;
  if (entry.wholeFile || !REPLAYABLE.has(entry.kind) || !existed || sinceSnap >= SNAPSHOT_EVERY) {
    fs.writeFileSync(path.join(dir, `after-${seq}`), buffer);
    // Keep "base", every snapshot of a whole-file change (it can't be rebuilt by replay),
    // and the newest SNAPSHOT_KEEP periodic snapshots.
    const pinned = new Set([...log, record].filter((e) => e.file === rel && !REPLAYABLE.has(e.kind)).map((e) => e.seq));
    const periodic = listSnapshots(client, rel).filter((s) => s.name !== "base" && !pinned.has(s.seq));
    for (const s of periodic.slice(0, Math.max(0, periodic.length - SNAPSHOT_KEEP))) fs.rmSync(path.join(dir, s.name), { force: true });
  }
  return record;
}

/** Log a non-content event (upload, rename, delete) so the history is complete. */
export function recordEvent(client, rel, kind, summary, extra = {}) {
  const log = readLog(client);
  const seq = (log.at(-1)?.seq || 0) + 1;
  const record = { seq, id: "C" + crypto.randomBytes(4).toString("hex"), at: new Date().toISOString(), file: rel, kind, by: "user", summary, ops: [], ...extra };
  fs.appendFileSync(logPath(client), JSON.stringify(record) + "\n");
  return record;
}

/** On rename/move: carry the file's history over to its new path. */
export function renameHistory(client, from, to) {
  const log = readLog(client);
  let touched = false;
  for (const e of log) {
    if (e.file === from) {
      e.file = to;
      touched = true;
    } else if (e.file.startsWith(from + "/")) {
      e.file = to + e.file.slice(from.length);
      touched = true;
    }
  }
  if (touched) writeLog(client, log);
  // Move snapshot folders (the file itself, or every file under a renamed folder).
  const root = path.dirname(snapDir(client, "x"));
  for (const name of fs.readdirSync(root)) {
    const rel = decodeURIComponent(name);
    if (rel === from || rel.startsWith(from + "/")) {
      const target = path.join(root, encodeURIComponent(to + rel.slice(from.length)));
      if (!fs.existsSync(target)) fs.renameSync(path.join(root, name), target);
    }
  }
}

export function fileHistory(client, rel) {
  const snaps = listSnapshots(client, rel);
  return {
    entries: readLog(client).filter((e) => e.file === rel).reverse(),
    hasBase: snaps.some((s) => s.name === "base"),
  };
}

/** Rebuild the file as it was right after change `seq` (seq 0 = before the first change). */
export async function rebuild(client, rel, seq) {
  const snaps = listSnapshots(client, rel).filter((s) => s.seq <= seq);
  const from = snaps.at(-1);
  if (!from) throw Object.assign(new Error("That version is no longer available."), { status: 404 });
  let buf = fs.readFileSync(path.join(snapDir(client, rel), from.name));
  const between = readLog(client).filter((e) => e.file === rel && e.seq > from.seq && e.seq <= seq);
  if (between.some((e) => WHOLE_FILE.has(e.kind))) throw Object.assign(new Error("That version is no longer available."), { status: 404 });
  const toReplay = between.filter((e) => REPLAYABLE.has(e.kind));
  for (const e of toReplay) {
    if (e.kind === "xlsx") buf = await saveWorkbook(applyCellChanges(await loadWorkbook(buf), e.ops.map(({ sheet, cell, value, formula }) => ({ sheet, cell, value, formula }))));
    else if (e.kind === "docx") buf = await applyDocxEdits(buf, e.ops.map(({ op, block, text, style }) => ({ op, block, text, style })));
    else if (e.kind === "pdf") buf = await fillPdf(buf, e.ops.map(({ name, value }) => ({ name, value })));
  }
  return buf;
}

// ---------- building log entries with before/after values ----------
import { parseDocx } from "./formats/docx.js";
import { pdfFields } from "./formats/pdf.js";
import { cellState } from "./formats/xlsx.js";

export async function xlsxOps(buffer, changes) {
  const wb = await loadWorkbook(buffer);
  return changes.map((c) => {
    const cell = String(c.cell || "").toUpperCase().replace(/\$/g, "");
    const op = { sheet: c.sheet, cell, before: cellState(wb, c.sheet, cell) };
    if (c.formula != null && String(c.formula).trim() !== "") op.formula = c.formula;
    else op.value = c.value ?? null;
    return op;
  });
}

export async function docxOps(buffer, changes) {
  const { blocks } = await parseDocx(buffer);
  return changes.map((c) => ({
    op: c.op,
    block: c.block,
    text: c.text,
    style: c.style,
    before: c.op === "replace" || c.op === "delete" ? blocks[c.block]?.text ?? null : null,
  }));
}

export async function pdfOps(buffer, fields) {
  const current = new Map((await pdfFields(buffer)).map((f) => [f.name, f.value]));
  return fields.map((f) => ({ name: f.name, value: f.value, before: current.has(f.name) ? current.get(f.name) : null }));
}
