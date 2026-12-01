// Storage: every client's folder plus the app's own per-client data (chat, facts,
// proposals, scan transcripts, file history). All of it lives under STORAGE_DIR so a
// single mounted volume makes everything survive restarts and redeploys.
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "../..");
export const SEED_DIR = path.join(ROOT, "data", "clients");
export const STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || path.join(ROOT, "storage"));
export const CLIENTS_DIR = path.join(STORAGE_DIR, "clients");
const META_DIR = path.join(STORAGE_DIR, "meta");

const HIDDEN = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);
export const isHidden = (name) => HIDDEN.has(name) || name.startsWith(".") || name.startsWith("~$");

/** First run: copy the seed folders in. Never overwrites anything already there. */
export function ensureSeeded() {
  fs.mkdirSync(CLIENTS_DIR, { recursive: true });
  fs.mkdirSync(META_DIR, { recursive: true });
  if (fs.readdirSync(CLIENTS_DIR).filter((n) => !isHidden(n)).length > 0) return false;
  fs.cpSync(SEED_DIR, CLIENTS_DIR, {
    recursive: true,
    filter: (src) => !isHidden(path.basename(src)),
  });
  return true;
}

export function listClients() {
  return fs
    .readdirSync(CLIENTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !isHidden(d.name))
    .map((d) => d.name)
    .sort();
}

/** Throws unless `client` is exactly one of the existing client folders. */
export function clientDir(client) {
  if (typeof client !== "string" || !listClients().includes(client)) {
    const err = new Error(`Unknown client: ${client}`);
    err.status = 404;
    throw err;
  }
  return path.join(CLIENTS_DIR, client);
}

/**
 * Resolve a path inside one client's folder. Rejects anything that would escape it
 * ("..", absolute paths, symlinks out). This is the hard wall between clients.
 */
export function resolveInClient(client, rel = "") {
  const base = clientDir(client);
  const clean = String(rel || "").replace(/\\/g, "/").replace(/^\/+/, "");
  const full = path.resolve(base, clean);
  if (full !== base && !full.startsWith(base + path.sep)) {
    const err = new Error("Path is outside the client's folder");
    err.status = 400;
    throw err;
  }
  if (clean.split("/").some((seg) => seg === ".." || (seg && isHidden(seg)))) {
    const err = new Error("Invalid path");
    err.status = 400;
    throw err;
  }
  return full;
}

export const relInClient = (client, full) =>
  path.relative(clientDir(client), full).split(path.sep).join("/");

/** All files in a client's folder (recursive), as relative paths, sorted. */
export function walkClient(client) {
  const base = clientDir(client);
  const out = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (isHidden(d.name)) continue;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.isFile()) out.push(path.relative(base, full).split(path.sep).join("/"));
    }
  };
  walk(base);
  return out.sort();
}

// ---------- per-client app data (JSON files) ----------

function metaDir(client) {
  clientDir(client); // validates
  const dir = path.join(META_DIR, encodeURIComponent(client));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function metaPath(client, ...parts) {
  const dir = path.join(metaDir(client), ...parts.slice(0, -1));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, parts[parts.length - 1]);
}

export function readJson(client, name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(metaPath(client, name), "utf8"));
  } catch {
    return fallback;
  }
}

/** Atomic write: temp file + rename, so a crash never leaves half a JSON file. */
export function writeJson(client, name, value) {
  const p = metaPath(client, name);
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2));
  fs.renameSync(tmp, p);
}

/** Write a client file atomically, keeping the previous version in history/. */
export async function writeClientFile(client, rel, buffer) {
  const full = resolveInClient(client, rel);
  if (fs.existsSync(full)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = metaPath(client, "history", `${stamp}__${rel.replace(/\//g, "__")}`);
    await fsp.copyFile(full, backup);
  }
  await fsp.mkdir(path.dirname(full), { recursive: true });
  const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.tmp`);
  await fsp.writeFile(tmp, buffer);
  await fsp.rename(tmp, full);
}
