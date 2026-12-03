// HTTP API + static frontend. Every /api/clients/:client/... route is scoped to that
// one client's folder; paths are resolved and checked by storage.resolveInClient.
import "./env.js";
import express from "express";
import multer from "multer";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import {
  ROOT, STORAGE_DIR, CLIENTS_DIR, ensureSeeded, listClients, walkClient, clientDir, resolveInClient, relInClient,
  isHidden, metaPath,
} from "./storage.js";
import { fileKind, indexFile, invalidate, imageMime } from "./library.js";
import { parseDocx, applyDocxEdits } from "./formats/docx.js";
import { loadWorkbook, recalc, workbookModel, applyCellChanges, saveWorkbook } from "./formats/xlsx.js";
import { pdfFields, fillPdf } from "./formats/pdf.js";
import { chat, listChats, getChatById, deleteChat, listFacts, addFact, deleteFact } from "./assistant.js";
import { listProposals, acceptProposal, rejectProposal } from "./proposals.js";
import { hasKey, MODEL, assistantAvailable, provider, activeModel } from "./claude.js";
import { admitQuestion, LIMITS } from "./limits.js";
import { recordAndWrite, recordEvent, renameHistory, fileHistory, rebuild, xlsxOps, docxOps, pdfOps } from "./history.js";

const require = createRequire(import.meta.url);
const PDFJS_DIR = path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "build");
const FRONTEND_DIR = path.join(ROOT, "frontend");

const seeded = ensureSeeded();
const app = express();
// Behind Railway's proxy: use the visitor's real address for per-visitor limits.
app.set("trust proxy", 1);

// Optional password for a public deployment: set APP_PASSWORD (any user name works).
if (process.env.APP_PASSWORD) {
  const expected = Buffer.from(process.env.APP_PASSWORD);
  app.use((req, res, next) => {
    // The host's health check must get through; /health reveals nothing (just "ok").
    if (req.path === "/health") return next();
    const [scheme, encoded] = String(req.headers.authorization || "").split(" ");
    const pass = scheme === "Basic" && encoded ? Buffer.from(encoded, "base64").toString().split(":").slice(1).join(":") : "";
    const given = Buffer.from(pass);
    if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return next();
    res.setHeader("WWW-Authenticate", 'Basic realm="Client folders"');
    res.status(401).send("Password required");
  });
}

app.use(express.json({ limit: "5mb" }));

const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  text: "text/plain; charset=utf-8",
};
const mimeFor = (rel) => imageMime(rel) || MIME[fileKind(rel)] || "application/octet-stream";

// ---------- helpers ----------
const C = (req) => {
  clientDir(req.params.client); // 404 unless it is a real client
  return req.params.client;
};
const relParam = (req) => String(req.query.path ?? req.body?.path ?? "");
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

function tree(client) {
  const base = clientDir(client);
  const walk = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => !isHidden(d.name))
      .map((d) => {
        const full = path.join(dir, d.name);
        const rel = relInClient(client, full);
        if (d.isDirectory()) return { type: "dir", name: d.name, path: rel, children: walk(full) };
        const st = fs.statSync(full);
        return { type: "file", name: d.name, path: rel, size: st.size, mtime: st.mtime.toISOString(), kind: fileKind(d.name) };
      })
      .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === "dir" ? -1 : 1));
  return walk(base);
}

function uniqueName(full) {
  if (!fs.existsSync(full)) return full;
  const ext = path.extname(full);
  const stem = full.slice(0, -ext.length || undefined);
  for (let i = 2; ; i++) {
    const cand = `${stem} (${i})${ext}`;
    if (!fs.existsSync(cand)) return cand;
  }
}

// ---------- API ----------
app.get("/health", (req, res) => res.type("text").send("ok"));
app.get("/api/status", (req, res) =>
  res.json({ hasKey: assistantAvailable(), model: activeModel(), provider: provider(), passwordProtected: !!process.env.APP_PASSWORD })
);
// Sign out of the password-protected app: answer 401 so the browser forgets the password.
app.get("/api/logout", (req, res) => {
  res.setHeader("WWW-Authenticate", 'Basic realm="Client folders"');
  res.status(401).send("Signed out. Reload the page to sign in again.");
});
// ?detail=1 adds the number of documents per client (shown in the client picker).
app.get("/api/clients", (req, res) => {
  const names = listClients();
  if (!req.query.detail) return res.json(names);
  res.json(names.map((name) => ({ name, docs: walkClient(name).length })));
});
// Create a client: an empty folder (the mock-up's "+" in the client search).
app.post("/api/clients", async (req, res) => {
  const name = String(req.body.name || "").replace(/\s+/g, " ").trim();
  if (!name || name.length > 80 || /[\\/:*?"<>|]/.test(name) || name.startsWith(".")) throw bad("Use a plain name (no slashes or special characters).");
  if (listClients().some((c) => c.toLowerCase() === name.toLowerCase())) throw bad("That client already exists", 409);
  await fsp.mkdir(path.join(CLIENTS_DIR, name), { recursive: true });
  res.json({ ok: true, name, clients: listClients() });
});
app.get("/api/clients/:client/tree", (req, res) => res.json(tree(C(req))));

// Raw file, inline or as a download, always in its own format.
app.get("/api/clients/:client/file", (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  const full = resolveInClient(client, rel);
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) throw bad("File not found", 404);
  res.setHeader("Content-Type", mimeFor(rel));
  res.setHeader("Cache-Control", "no-store");
  const disp = req.query.download ? "attachment" : "inline";
  res.setHeader("Content-Disposition", `${disp}; filename*=UTF-8''${encodeURIComponent(path.basename(rel))}`);
  fs.createReadStream(full).pipe(res);
});

// Structured view for the in-app viewer.
app.get("/api/clients/:client/view", async (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  const full = resolveInClient(client, rel);
  if (!fs.existsSync(full)) throw bad("File not found", 404);
  const kind = fileKind(rel);
  const buf = await fsp.readFile(full);
  const out = { path: rel, kind, size: buf.length };
  if (kind === "docx") out.docx = await parseDocx(buf);
  else if (kind === "xlsx") out.xlsx = workbookModel(recalc(await loadWorkbook(buf)));
  else if (kind === "text") out.text = buf.toString("utf8").slice(0, 2_000_000);
  if (kind === "pdf") out.fields = await pdfFields(buf).catch(() => []);
  const idx = await indexFile(client, rel, { allowVision: true });
  out.notes = idx.notes;
  if (idx.scan) out.scan = idx.scan;
  res.json(out);
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024, files: 50 } });
app.post("/api/clients/:client/upload", upload.array("files"), async (req, res) => {
  const client = C(req);
  const dir = String(req.body.dir || "");
  const relPaths = [].concat(req.body.relpaths || []);
  const saved = [];
  for (const [i, f] of (req.files || []).entries()) {
    // Browsers send names as latin1 bytes; restore UTF-8. Keep sub-folders of dropped folders.
    const name = Buffer.from(f.originalname, "latin1").toString("utf8");
    const sub = relPaths[i] ? path.posix.dirname(relPaths[i].replace(/\\/g, "/")) : ".";
    const rel = path.posix.join(dir, sub === "." ? "" : sub, path.basename(name));
    let full = resolveInClient(client, rel);
    full = uniqueName(full);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, f.buffer);
    saved.push(relInClient(client, full));
    recordEvent(client, relInClient(client, full), "upload", `Uploaded (${f.size} bytes)`);
  }
  res.json({ saved });
});

app.post("/api/clients/:client/folder", async (req, res) => {
  const client = C(req);
  const rel = relParam(req).trim();
  if (!rel) throw bad("Folder name required");
  const full = resolveInClient(client, rel);
  if (fs.existsSync(full)) throw bad("Something with that name already exists", 409);
  await fsp.mkdir(full, { recursive: true });
  res.json({ ok: true, path: relInClient(client, full) });
});

app.post("/api/clients/:client/rename", async (req, res) => {
  const client = C(req);
  const from = resolveInClient(client, String(req.body.from || ""));
  const to = resolveInClient(client, String(req.body.to || ""));
  if (from === clientDir(client)) throw bad("Cannot rename the client folder");
  if (!fs.existsSync(from)) throw bad("Not found", 404);
  if (fs.existsSync(to)) throw bad("Something with that name already exists", 409);
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.rename(from, to);
  const fromRel = relInClient(client, from), toRel = relInClient(client, to);
  renameHistory(client, fromRel, toRel);
  recordEvent(client, toRel, "rename", `Renamed from ${fromRel}`);
  invalidate(client);
  res.json({ ok: true, path: relInClient(client, to) });
});

// Delete = move to the app's trash for this client (recoverable on disk).
app.delete("/api/clients/:client/file", async (req, res) => {
  const client = C(req);
  const full = resolveInClient(client, relParam(req));
  if (full === clientDir(client)) throw bad("Cannot delete the client folder");
  if (!fs.existsSync(full)) throw bad("Not found", 404);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = metaPath(client, "trash", `${stamp}__${path.basename(full)}`);
  await fsp.rename(full, dest);
  recordEvent(client, relInClient(client, full), "delete", "Moved to trash", { trash: path.basename(dest) });
  invalidate(client);
  res.json({ ok: true });
});

// Direct edits made by the user in the viewer (the user is the one acting, so no Accept step).
app.post("/api/clients/:client/xlsx/cells", async (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  if (fileKind(rel) !== "xlsx") throw bad("Not a spreadsheet");
  const full = resolveInClient(client, rel);
  const buf = await fsp.readFile(full);
  const changes = req.body.changes || [];
  const ops = await xlsxOps(buf, changes);
  const wb = applyCellChanges(await loadWorkbook(buf), changes);
  await recordAndWrite(client, rel, await saveWorkbook(wb), { kind: "xlsx", by: "user", summary: `Edited ${ops.map((o) => `${o.sheet}!${o.cell}`).join(", ")}`, ops });
  invalidate(client, rel);
  res.json({ xlsx: workbookModel(wb) });
});

app.post("/api/clients/:client/docx/edit", async (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  if (fileKind(rel) !== "docx") throw bad("Not a Word document");
  const full = resolveInClient(client, rel);
  const buf = await fsp.readFile(full);
  const changes = req.body.changes || [];
  const ops = await docxOps(buf, changes);
  const out = await applyDocxEdits(buf, changes);
  await recordAndWrite(client, rel, out, { kind: "docx", by: "user", summary: `Edited paragraph${ops.length > 1 ? "s" : ""} ${ops.map((o) => o.block).join(", ")}`, ops });
  invalidate(client, rel);
  res.json({ docx: await parseDocx(out) });
});

app.post("/api/clients/:client/pdf/fill", async (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  if (fileKind(rel) !== "pdf") throw bad("Not a PDF");
  const full = resolveInClient(client, rel);
  const buf = await fsp.readFile(full);
  const fields = req.body.fields || [];
  const ops = (await pdfOps(buf, fields)).filter((o) => JSON.stringify(o.before) !== JSON.stringify(o.value));
  const out = await fillPdf(buf, fields);
  await recordAndWrite(client, rel, out, { kind: "pdf", by: "user", summary: `Filled ${ops.map((o) => o.name).join(", ") || "form (no changes)"}`, ops });
  invalidate(client, rel);
  res.json({ fields: await pdfFields(out) });
});

// Version history of one file: the change log, and restoring an earlier version.
app.get("/api/clients/:client/history", (req, res) => {
  const client = C(req);
  res.json(fileHistory(client, relParam(req)));
});
app.post("/api/clients/:client/history/restore", async (req, res) => {
  const client = C(req);
  const rel = relParam(req);
  const seq = Number(req.body.seq);
  if (!Number.isInteger(seq) || seq < 0) throw bad("Which version? (seq)");
  const buf = await rebuild(client, rel, seq);
  const entry = await recordAndWrite(client, rel, buf, {
    kind: "restore",
    by: "user",
    summary: seq === 0 ? "Restored the version before the first change" : `Restored the version after change #${seq}`,
    ops: [{ restoredTo: seq }],
  });
  invalidate(client, rel);
  res.json({ ok: true, entry });
});

// Chats (several per client)
app.get("/api/clients/:client/chats", (req, res) => res.json(listChats(C(req), String(req.query.q || ""))));
app.get("/api/clients/:client/chats/:id", (req, res) => {
  const c = getChatById(C(req), req.params.id);
  if (!c) throw bad("No such chat", 404);
  res.json(c);
});
app.delete("/api/clients/:client/chats/:id", (req, res) => {
  deleteChat(C(req), req.params.id);
  res.json({ ok: true });
});
app.post("/api/clients/:client/chat", async (req, res) => {
  const client = C(req);
  const text = String(req.body.text || "").trim();
  if (!text) throw bad("Empty message");
  const viewing = req.body.viewing ? String(req.body.viewing) : undefined;
  const chatId = req.body.chatId ? String(req.body.chatId) : undefined;
  // Stop button: if the browser cancels the request, stop the model call too (nothing is saved).
  const release = admitQuestion(req.ip); // throws 429 when a limit is reached
  const ac = new AbortController();
  res.on("close", () => {
    release();
    if (!res.writableFinished) ac.abort();
  });
  try {
    const result = await chat(client, text.slice(0, 8000), { viewing, chatId, signal: ac.signal });
    if (!ac.signal.aborted) res.json(result);
  } finally {
    release();
  }
});

// Proposals
app.get("/api/clients/:client/proposals", (req, res) => res.json(listProposals(C(req))));
app.post("/api/clients/:client/proposals/:id/accept", async (req, res) => res.json(await acceptProposal(C(req), req.params.id)));
app.post("/api/clients/:client/proposals/:id/reject", (req, res) => res.json(rejectProposal(C(req), req.params.id)));

// Facts
app.get("/api/clients/:client/facts", (req, res) => res.json(listFacts(C(req))));
app.post("/api/clients/:client/facts", (req, res) => {
  const text = String(req.body.text || "").trim();
  if (!text) throw bad("Empty note");
  res.json(addFact(C(req), text, "manual"));
});
app.delete("/api/clients/:client/facts/:id", (req, res) => {
  deleteFact(C(req), req.params.id);
  res.json({ ok: true });
});

app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));

// ---------- static ----------
app.use("/vendor/pdfjs", express.static(PDFJS_DIR, { maxAge: "7d" }));
app.use(express.static(FRONTEND_DIR, { index: "index.html" }));

app.use((err, req, res, next) => {
  if (err.cancelled || res.headersSent) return;
  if (err.retryAfter) res.setHeader("Retry-After", String(err.retryAfter));
  if (err.code === "LIMIT_FILE_SIZE") err.message = "A file is larger than 25 MB.";
  const status = err.status || (err.code === "LIMIT_FILE_SIZE" ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || "Server error" });
});

const PORT = Number(process.env.PORT) || 3000;
app.listen(PORT, (err) => {
  // Express 5 passes listen errors here (e.g. the port is already taken).
  if (err) {
    console.error(
      err.code === "EADDRINUSE"
        ? `Port ${PORT} is already in use: another copy of the app (or something else) is running.\nStop it, or start on another port: PORT=3001 npm start`
        : `Could not start the server: ${err.message}`
    );
    process.exit(1);
  }
  console.log(`Client folders running on http://localhost:${PORT}`);
  console.log(`Storage: ${STORAGE_DIR}${seeded ? " (seeded from data/clients)" : ""}`);
  if (provider() === "openai")
    console.log(`Assistant: OpenAI (${activeModel()})${process.env.OPENAI_API_KEY ? "" : ", but OPENAI_API_KEY is not set"}. Note: the brief asks for Claude.`);
  else if (provider() === "claude-code-cli") console.log(`Assistant: LOCAL TEST MODE via the Claude Code CLI (${MODEL}). Not for deployment.`);
  else if (!hasKey()) console.log("ANTHROPIC_API_KEY is not set: browsing and editing work, the assistant does not.");
  console.log(`Question limits: ${LIMITS.perVisitor || "∞"} per visitor per ${LIMITS.windowMin} min, ${LIMITS.perDay || "∞"} per day, ${LIMITS.concurrent || "∞"} at once.`);
});
