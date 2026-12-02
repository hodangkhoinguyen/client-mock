export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function api(url, { method = "GET", body, form, signal } = {}) {
  const opts = { method, headers: {}, signal };
  if (form) opts.body = form;
  else if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(url, opts);
  const isJson = (res.headers.get("content-type") || "").includes("json");
  const data = isJson ? await res.json() : await res.text();
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

export const fileUrl = (client, path, download = false) =>
  `/api/clients/${encodeURIComponent(client)}/file?path=${encodeURIComponent(path)}${download ? "&download=1" : ""}`;

let toastTimer;
export function toast(msg, isErr = false) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.className = `toast${isErr ? " err" : ""}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isErr ? 5000 : 2200);
}

const COLORS = { pdf: "#D6402F", docx: "#2B5FC2", xlsx: "#1F7A4D", image: "#8A55C7", text: "#5A5F6A", other: "#8B909B" };
export function kindOf(name) {
  const ext = (name.split(".").pop() || "").toLowerCase();
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "xlsx" || ext === "xlsm") return "xlsx";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  if (["txt", "md", "csv", "tsv", "json", "xml", "html", "htm", "log", "eml"].includes(ext)) return "text";
  return "other";
}
export function icon(name, folder = false) {
  if (folder)
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="#7FA6E8" stroke="#5B86D6" stroke-width="1.2" stroke-linejoin="round"><path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>`;
  const k = kindOf(name);
  const label = { pdf: "PDF", docx: "W", xlsx: "X", image: "IMG", text: "TXT", other: "" }[k];
  return `<svg width="16" height="16" viewBox="0 0 24 24"><path d="M6 2.5h8l4.5 4.5v14a.5.5 0 01-.5.5H6a.5.5 0 01-.5-.5v-18a.5.5 0 01.5-.5z" fill="#fff" stroke="#B9BDC6"/><path d="M14 2.5V7h4.5" fill="none" stroke="#B9BDC6"/>${
    label ? `<rect x="3" y="12" width="${label.length > 1 ? 15 : 9}" height="7.5" rx="1.2" fill="${COLORS[k]}"/><text x="${label.length > 1 ? 10.5 : 7.5}" y="17.8" text-anchor="middle" font-family="Inter,Arial" font-weight="700" font-size="${label.length > 2 ? 4.6 : 5.4}" fill="#fff">${label}</text>` : ""
  }</svg>`;
}
