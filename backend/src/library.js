// Turns every file in a client's folder into "chunks" the assistant can read and cite.
// Each chunk has a `loc` that the viewer uses to open the file at that spot and
// highlight it. Results are cached by file size + mtime.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { resolveInClient, walkClient, readJson, writeJson } from "./storage.js";
import { parseDocx, docxChunks } from "./formats/docx.js";
import { loadWorkbook, recalc, workbookModel, xlsxChunks } from "./formats/xlsx.js";
import { pdfText, pdfFields } from "./formats/pdf.js";
import { transcribeImage } from "./vision.js";
import { assistantAvailable } from "./claude.js";

const TEXT_EXT = new Set([".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".log", ".eml"]);
const IMAGE_EXT = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

export function fileKind(rel) {
  const ext = path.extname(rel).toLowerCase();
  if (ext === ".pdf") return "pdf";
  if (ext === ".docx") return "docx";
  if (ext === ".xlsx" || ext === ".xlsm") return "xlsx";
  if (IMAGE_EXT[ext]) return "image";
  if (TEXT_EXT.has(ext)) return "text";
  return "other";
}
export const imageMime = (rel) => IMAGE_EXT[path.extname(rel).toLowerCase()];

const cache = new Map();

export function invalidate(client, rel) {
  for (const k of cache.keys()) if (k.startsWith(`${client}\u0000${rel ?? ""}`)) cache.delete(k);
}

/**
 * Index one file: {kind, chunks:[{text, loc}], notes:[...], fields?, scan?}
 * `allowVision` lets the indexer call Claude to transcribe a scan or photo (once; cached).
 */
export async function indexFile(client, rel, { allowVision = true } = {}) {
  const full = resolveInClient(client, rel);
  const st = fs.statSync(full);
  const key = `${client}\u0000${rel}\u0000${st.size}\u0000${st.mtimeMs}`;
  const hit = cache.get(key);
  if (hit && !(hit.scan && ["pending", "failed"].includes(hit.scan.status) && allowVision)) return hit;

  const buf = fs.readFileSync(full);
  const kind = fileKind(rel);
  let out = { kind, chunks: [], notes: [] };
  try {
    if (kind === "docx") {
      out.chunks = docxChunks(await parseDocx(buf));
    } else if (kind === "xlsx") {
      out.chunks = xlsxChunks(workbookModel(recalc(await loadWorkbook(buf))));
    } else if (kind === "pdf") {
      const t = await pdfText(buf);
      if (t.hasText) {
        t.pages.forEach((lines, i) => lines.forEach((line) => out.chunks.push({ text: line, loc: { page: i + 1, text: line } })));
      }
      const fields = await pdfFields(buf).catch(() => []);
      if (fields.length) {
        out.fields = fields;
        out.chunks.push({
          text: `[fillable form fields: ${fields.map((f) => `${f.name} (${f.type}${f.type === "checkbox" ? `, currently ${f.value ? "ticked" : "not ticked"}` : f.value ? `, currently "${f.value}"` : ", empty"})`).join("; ")}]`,
          loc: { page: 1, form: true },
        });
      }
      if (!t.hasText) out = { ...out, ...(await scanChunks(client, buf, "application/pdf", allowVision)) , fields: out.fields };
    } else if (kind === "image") {
      out = { ...out, ...(await scanChunks(client, buf, imageMime(rel), allowVision)) };
    } else if (kind === "text") {
      const text = buf.toString("utf8");
      text.split(/\r?\n/).forEach((line, i) => {
        if (line.trim()) out.chunks.push({ text: line, loc: { line: i + 1 } });
      });
    } else {
      out.notes.push("This file type cannot be read by the assistant. It can still be downloaded.");
    }
  } catch (e) {
    out.chunks = [];
    out.notes.push(`The file could not be read (${e.message}).`);
  }
  if (!out.chunks.length && !out.notes.length) out.notes.push("The file contains no readable text.");
  cache.set(key, out);
  return out;
}

/**
 * Scans and photos have no text layer. Claude transcribes them once, told to mark
 * anything it cannot read as [illegible] rather than guess. The transcript is clearly
 * labelled as a machine transcription in the viewer and in the assistant's context.
 */
async function scanChunks(client, buf, mime, allowVision) {
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 32);
  const store = readJson(client, "transcripts.json", {});
  let tr = store[hash];
  if (!tr && allowVision && assistantAvailable()) {
    try {
      tr = await transcribeImage(buf, mime);
      store[hash] = tr;
      writeJson(client, "transcripts.json", store);
    } catch (e) {
      return { scan: { status: "failed", error: e.message }, chunks: [], notes: [`This is a scanned image. Transcribing it failed (${e.message}), so its content is unknown.`] };
    }
  }
  if (!tr) {
    return {
      scan: { status: "pending" },
      chunks: [],
      notes: ["This is a scanned image with no text layer, and it has not been transcribed (no API key available). Its content is unknown."],
    };
  }
  if (!tr.readable || !tr.lines?.length) {
    return {
      scan: { status: "unreadable", ...tr },
      chunks: [],
      notes: [`This is a scanned image that could not be read${tr.notes ? `: ${tr.notes}` : "."} Its content is unknown; do not guess it.`],
    };
  }
  return {
    scan: { status: "transcribed", ...tr },
    chunks: tr.lines.map((line, i) => ({ text: line, loc: { scanLine: i } })),
    notes: [
      "This file is a scanned image. The text is a machine transcription of the image, not text from the file itself; parts marked [illegible] could not be read." +
        (tr.notes ? ` Transcriber's note: ${tr.notes}` : ""),
    ],
  };
}

/** Index the whole folder of one client (and only that client). */
export async function indexClient(client) {
  const files = walkClient(client);
  const out = [];
  for (const rel of files) out.push({ path: rel, ...(await indexFile(client, rel)) });
  return out;
}
