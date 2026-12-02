// Loads KEY=value lines from a .env file in the project root, if there is one.
// Real environment variables always win. The file is git-ignored.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env");
if (fs.existsSync(file)) {
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/i);
    if (!m || line.trim().startsWith("#")) continue;
    let raw = m[2];
    const quoted = raw.match(/^(['"])(.*?)\1/);
    // Quoted values are taken as written; unquoted ones lose a trailing " # comment".
    const value = quoted ? quoted[2] : raw.replace(/\s+#.*$/, "").trim();
    if (process.env[m[1]] === undefined && value !== "") process.env[m[1]] = value;
  }
}
