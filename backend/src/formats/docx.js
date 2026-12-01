// Word (.docx): read into blocks for the viewer and the assistant, and edit in place.
// Edits change word/document.xml directly (text of a paragraph, insert a paragraph
// cloned from one of the same kind, delete), so styles, headings, bullets, numbering,
// headers/footers and everything else in the package are kept as they were.
import JSZip from "jszip";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const XML_NS = "http://www.w3.org/XML/1998/namespace";

const kids = (node, localName) => {
  const out = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && (!localName || c.localName === localName)) out.push(c);
  }
  return out;
};
const child = (node, localName) => kids(node, localName)[0] || null;

async function loadXml(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const file = zip.file("word/document.xml");
  if (!file) throw new Error("Not a Word document (word/document.xml missing)");
  const xml = await file.async("string");
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  return { zip, doc, body };
}

/** Plain text of a paragraph (runs, hyperlinks, insertions; skips deleted text). */
function paraText(p) {
  let s = "";
  const visit = (n) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType !== 1) continue;
      const ln = c.localName;
      if (ln === "del" || ln === "pPr" || ln === "rPr") continue;
      if (ln === "t") s += c.textContent;
      else if (ln === "tab") s += "\t";
      else if (ln === "br" || ln === "cr") s += "\n";
      else visit(c);
    }
  };
  visit(p);
  return s;
}

function paraKind(p) {
  const pPr = child(p, "pPr");
  const style = pPr && child(pPr, "pStyle")?.getAttributeNS(W, "val");
  const hasNum = pPr && child(pPr, "numPr");
  const st = (style || "").toLowerCase();
  if (st === "title") return { kind: "h1", style };
  const m = st.match(/^heading\s*(\d)$/);
  if (m) return { kind: `h${Math.min(+m[1], 4)}`, style };
  if (st.includes("listnumber")) return { kind: "ol", style };
  if (st.includes("list") || hasNum) return { kind: "li", style };
  return { kind: "p", style: style || null };
}

/**
 * Parse into top-level blocks. `index` is the position among the body's paragraphs
 * and tables; it is the stable handle the viewer, citations and edits all use.
 */
export async function parseDocx(buffer) {
  const { body } = await loadXml(buffer);
  const blocks = [];
  let index = 0;
  for (const el of kids(body)) {
    if (el.localName === "p") {
      const { kind, style } = paraKind(el);
      blocks.push({ index: index++, kind, style, text: paraText(el) });
    } else if (el.localName === "tbl") {
      const rows = kids(el, "tr").map((tr) =>
        kids(tr, "tc").map((tc) => kids(tc, "p").map(paraText).join("\n"))
      );
      blocks.push({ index: index++, kind: "table", rows, text: rows.map((r) => r.join(" | ")).join("\n") });
    }
  }
  return { blocks };
}

/** Chunks for the assistant (one per non-empty paragraph / table row). */
export function docxChunks(parsed) {
  const chunks = [];
  for (const b of parsed.blocks) {
    if (b.kind === "table") {
      b.rows.forEach((r, ri) => {
        const t = r.join(" | ").trim();
        if (t) chunks.push({ text: `[block ${b.index}, table row ${ri + 1}] ${t}`, loc: { block: b.index, row: ri } });
      });
    } else if (b.text.trim()) {
      const tag = b.kind === "p" ? "" : ` ${b.kind === "li" || b.kind === "ol" ? "bullet" : "heading"}`;
      chunks.push({ text: `[block ${b.index}${tag}] ${b.text}`, loc: { block: b.index } });
    }
  }
  return chunks;
}

function setParaText(doc, p, text) {
  // Keep the paragraph's properties and the first run's formatting; replace the runs.
  const firstRun = p.getElementsByTagNameNS(W, "r")[0];
  const rPr = firstRun && child(firstRun, "rPr");
  for (const c of kids(p)) if (c.localName !== "pPr") p.removeChild(c);
  const lines = String(text).split("\n");
  lines.forEach((line, i) => {
    const r = doc.createElementNS(W, "w:r");
    if (rPr) r.appendChild(rPr.cloneNode(true));
    if (i > 0) r.appendChild(doc.createElementNS(W, "w:br"));
    const t = doc.createElementNS(W, "w:t");
    t.setAttributeNS(XML_NS, "xml:space", "preserve");
    t.appendChild(doc.createTextNode(line));
    r.appendChild(t);
    p.appendChild(r);
  });
}

function newParagraph(doc, body, target, style) {
  // Prefer cloning an existing paragraph of the requested kind (keeps numbering etc.).
  const paras = kids(body, "p");
  const want = style || "same";
  let model = null;
  if (want === "same") model = target.localName === "p" ? target : null;
  else {
    const match = (p) => {
      const k = paraKind(p).kind;
      if (want === "bullet") return k === "li";
      if (want === "numbered") return k === "ol";
      if (want === "heading1") return k === "h1";
      if (want === "heading2") return k === "h2";
      if (want === "heading3") return k === "h3";
      return k === "p";
    };
    // nearest matching paragraph to the target
    const ti = paras.indexOf(target);
    const order = paras
      .map((p, i) => [p, Math.abs(i - (ti < 0 ? 0 : ti))])
      .sort((a, b) => a[1] - b[1]);
    model = order.find(([p]) => match(p))?.[0] || null;
  }
  const p = doc.createElementNS(W, "w:p");
  if (model) {
    const pPr = child(model, "pPr");
    if (pPr) p.appendChild(pPr.cloneNode(true));
    const r = model.getElementsByTagNameNS(W, "r")[0];
    const rPr = r && child(r, "rPr");
    if (rPr) {
      const r2 = doc.createElementNS(W, "w:r");
      r2.appendChild(rPr.cloneNode(true));
      p.appendChild(r2);
    }
  } else if (want !== "normal" && want !== "same") {
    const styleId = { bullet: "ListBullet", numbered: "ListNumber", heading1: "Heading1", heading2: "Heading2", heading3: "Heading3" }[want];
    if (styleId) {
      const pPr = doc.createElementNS(W, "w:pPr");
      const ps = doc.createElementNS(W, "w:pStyle");
      ps.setAttributeNS(W, "w:val", styleId);
      pPr.appendChild(ps);
      p.appendChild(pPr);
    }
  }
  return p;
}

/**
 * Apply edits. Each change: {op: "replace"|"insert_after"|"insert_before"|"delete", block, text?, style?}
 * `block` refers to indexes from parseDocx on the *original* document; all targets
 * are resolved before anything changes so several edits in one go don't shift each other.
 */
export async function applyDocxEdits(buffer, changes) {
  const { zip, doc, body } = await loadXml(buffer);
  const blocks = kids(body).filter((el) => el.localName === "p" || el.localName === "tbl");
  const resolved = changes.map((c, i) => {
    const el = blocks[c.block];
    if (!el) throw new Error(`Change ${i + 1}: there is no block ${c.block}`);
    if (c.op === "replace" && el.localName !== "p") throw new Error(`Change ${i + 1}: block ${c.block} is a table; replace a paragraph instead`);
    if (!["replace", "insert_after", "insert_before", "delete"].includes(c.op)) throw new Error(`Change ${i + 1}: unknown op ${c.op}`);
    if (c.op !== "delete" && typeof c.text !== "string") throw new Error(`Change ${i + 1}: text is required`);
    return { ...c, el };
  });
  // Inserts after the same block keep their given order.
  const lastInserted = new Map();
  for (const c of resolved) {
    if (c.op === "replace") setParaText(doc, c.el, c.text);
    else if (c.op === "delete") c.el.parentNode && body.removeChild(c.el);
    else {
      const p = newParagraph(doc, body, c.el, c.style);
      setParaText(doc, p, c.text);
      if (c.op === "insert_before") body.insertBefore(p, c.el);
      else {
        const anchor = lastInserted.get(c.el) || c.el;
        body.insertBefore(p, anchor.nextSibling);
        lastInserted.set(c.el, p);
      }
    }
  }
  zip.file("word/document.xml", new XMLSerializer().serializeToString(doc));
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
