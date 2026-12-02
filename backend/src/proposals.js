// Edits the assistant proposes. Nothing touches a file until the user presses Accept.
// Every proposal is previewed (dry run) when it is made, so the user sees exactly what
// will change, including spreadsheet totals that recalculate.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { resolveInClient, readJson, writeJson } from "./storage.js";
import { recordAndWrite, xlsxOps, docxOps } from "./history.js";
import { fileKind, invalidate } from "./library.js";
import { parseDocx, applyDocxEdits } from "./formats/docx.js";
import { loadWorkbook, applyCellChanges, previewCellChanges, saveWorkbook } from "./formats/xlsx.js";
import { pdfFields, fillPdf } from "./formats/pdf.js";

const FILE = "proposals.json";
const all = (client) => readJson(client, FILE, []);
const save = (client, list) => writeJson(client, FILE, list);
const stamp = (full) => {
  const st = fs.statSync(full);
  return `${st.size}:${st.mtimeMs}`;
};

export const listProposals = (client) => all(client);
export const getProposal = (client, id) => all(client).find((p) => p.id === id);

function requireKind(client, file, kind) {
  const full = resolveInClient(client, file);
  if (!fs.existsSync(full)) throw new Error(`There is no file "${file}" in this client's folder`);
  if (fileKind(file) !== kind) throw new Error(`"${file}" is not a ${kind} file`);
  return full;
}

async function preview(client, type, file, input) {
  if (type === "xlsx") {
    const full = requireKind(client, file, "xlsx");
    if (!Array.isArray(input.changes) || !input.changes.length) throw new Error("changes must be a non-empty list");
    const { diff, errors } = await previewCellChanges(fs.readFileSync(full), input.changes);
    if (errors.length) {
      throw new Error(`These cells would show an error: ${errors.map((e) => `${e.sheet}!${e.cell} ${e.after.f || ""} -> ${e.after.v.error}`).join("; ")}. Fix the formulas.`);
    }
    return { full, preview: { cells: diff } };
  }
  if (type === "docx") {
    const full = requireKind(client, file, "docx");
    if (!Array.isArray(input.changes) || !input.changes.length) throw new Error("changes must be a non-empty list");
    const buf = fs.readFileSync(full);
    const before = await parseDocx(buf);
    const afterBuf = await applyDocxEdits(buf, input.changes); // throws on bad block numbers
    const after = await parseDocx(afterBuf);
    const items = input.changes.map((c) => ({
      op: c.op,
      block: c.block,
      kind: before.blocks[c.block]?.kind,
      before: c.op === "replace" || c.op === "delete" ? before.blocks[c.block]?.text ?? "" : null,
      after: c.op === "delete" ? null : c.text,
      style: c.style || null,
    }));
    return { full, preview: { items, blocksAfter: after.blocks.length } };
  }
  if (type === "pdf") {
    const full = requireKind(client, file, "pdf");
    const fields = await pdfFields(fs.readFileSync(full));
    if (!fields.length) throw new Error(`"${file}" has no fillable form fields`);
    const byName = new Map(fields.map((f) => [f.name, f]));
    const items = (input.fields || []).map((f, i) => {
      const def = byName.get(f.name);
      if (!def) throw new Error(`Field ${i + 1}: the form has no field "${f.name}". Fields are: ${fields.map((x) => x.name).join(", ")}`);
      const value = def.type === "checkbox" ? f.value === true || f.value === "true" : String(f.value ?? "");
      return { name: f.name, type: def.type, before: def.value, value, source: f.source || "" };
    });
    const filled = new Set(items.map((i) => i.name));
    const missing = (input.missing || []).filter((m) => byName.has(m.name));
    // Any field the model neither filled nor explained is reported as left empty.
    for (const f of fields) {
      if (!filled.has(f.name) && !missing.some((m) => m.name === f.name)) {
        missing.push({ name: f.name, reason: "Left as it is; not addressed by the assistant." });
      }
    }
    const base = path.basename(file, path.extname(file));
    const outName = (input.output_name && String(input.output_name).replace(/[\\/:*?"<>|]/g, "").trim()) || `${base} (filled)`;
    const output = path.posix.join(path.posix.dirname(file), `${outName.replace(/\.pdf$/i, "")}.pdf`);
    return { full, preview: { items, missing, output } };
  }
  throw new Error(`Unknown proposal type ${type}`);
}

export async function createProposal(client, type, input) {
  const file = String(input.file || "").replace(/^\/+/, "");
  const { full, preview: pv } = await preview(client, type, file, input);
  const p = {
    id: "P" + crypto.randomBytes(4).toString("hex"),
    type,
    file,
    summary: String(input.summary || "").slice(0, 500),
    input,
    preview: pv,
    status: "pending",
    baseStamp: stamp(full),
    createdAt: new Date().toISOString(),
  };
  const list = all(client);
  list.push(p);
  save(client, list);
  return p;
}

export async function acceptProposal(client, id) {
  const list = all(client);
  const p = list.find((x) => x.id === id);
  if (!p) throw Object.assign(new Error("No such proposal"), { status: 404 });
  if (p.status !== "pending") throw Object.assign(new Error(`This proposal was already ${p.status}`), { status: 409 });
  const full = resolveInClient(client, p.file);
  if (!fs.existsSync(full)) throw Object.assign(new Error("The file no longer exists"), { status: 409 });
  // Word edits address paragraphs by position, so they are only safe on the exact
  // version that was previewed. Cell edits and form fills are safe to re-apply.
  if (p.type === "docx" && stamp(full) !== p.baseStamp) {
    p.status = "stale";
    save(client, list);
    throw Object.assign(new Error("The document changed after this was proposed. Ask the assistant again."), { status: 409 });
  }
  const buf = fs.readFileSync(full);
  let written = p.file;
  const meta = { by: "assistant", proposal: p.id, summary: p.summary };
  if (p.type === "xlsx") {
    const ops = await xlsxOps(buf, p.input.changes);
    const wb = applyCellChanges(await loadWorkbook(buf), p.input.changes);
    await recordAndWrite(client, p.file, await saveWorkbook(wb), { ...meta, kind: "xlsx", ops });
  } else if (p.type === "docx") {
    const ops = await docxOps(buf, p.input.changes);
    await recordAndWrite(client, p.file, await applyDocxEdits(buf, p.input.changes), { ...meta, kind: "docx", ops });
  } else if (p.type === "pdf") {
    const fields = p.preview.items.map((i) => ({ name: i.name, value: i.value }));
    const out = await fillPdf(buf, fields);
    written = p.preview.output;
    // The filled copy is made from the blank form, so it is stored as a whole-file version.
    await recordAndWrite(client, written, out, { ...meta, kind: "pdf", wholeFile: true, ops: fields.map((f) => ({ ...f, before: null })) });
  }
  invalidate(client, written);
  p.status = "accepted";
  p.decidedAt = new Date().toISOString();
  p.written = written;
  save(client, list);
  return p;
}

export function rejectProposal(client, id) {
  const list = all(client);
  const p = list.find((x) => x.id === id);
  if (!p) throw Object.assign(new Error("No such proposal"), { status: 404 });
  if (p.status !== "pending") throw Object.assign(new Error(`This proposal was already ${p.status}`), { status: 409 });
  p.status = "rejected";
  p.decidedAt = new Date().toISOString();
  save(client, list);
  return p;
}
