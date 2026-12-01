// PDF: text by page and line (pdf.js), form fields and filling (pdf-lib).
import { createRequire } from "node:module";
import path from "node:path";
import { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } from "pdf-lib";

const require = createRequire(import.meta.url);
let pdfjsPromise;
const pdfjs = () => (pdfjsPromise ||= import("pdfjs-dist/legacy/build/pdf.mjs"));
const STANDARD_FONTS = path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts") + path.sep;

/** Lines of text per page. A PDF with no text at all is an image (scan/photo). */
export async function pdfText(buffer) {
  const lib = await pdfjs();
  const doc = await lib.getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: STANDARD_FONTS,
    disableFontFace: true,
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    const lines = [];
    let cur = null;
    for (const it of tc.items) {
      if (!("str" in it)) continue;
      const y = Math.round(it.transform[5]);
      if (!cur || Math.abs(cur.y - y) > 2) {
        if (cur && cur.text.trim()) lines.push(cur.text.trim());
        cur = { y, text: "" };
      }
      cur.text += (cur.text && !cur.text.endsWith(" ") && it.str && !it.str.startsWith(" ") ? " " : "") + it.str;
      if (it.hasEOL) {
        if (cur.text.trim()) lines.push(cur.text.trim());
        cur = null;
      }
    }
    if (cur && cur.text.trim()) lines.push(cur.text.trim());
    pages.push(lines.map((l) => l.replace(/\s+/g, " ")));
  }
  await doc.destroy();
  return { numPages: pages.length, pages, hasText: pages.some((p) => p.length > 0) };
}

export async function pdfFields(buffer) {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  let form;
  try {
    form = doc.getForm();
  } catch {
    return [];
  }
  return form.getFields().map((f) => {
    const name = f.getName();
    if (f instanceof PDFTextField) return { name, type: "text", value: f.getText() || "" };
    if (f instanceof PDFCheckBox) return { name, type: "checkbox", value: f.isChecked() };
    if (f instanceof PDFDropdown) return { name, type: "dropdown", value: f.getSelected()[0] || "", options: f.getOptions() };
    if (f instanceof PDFRadioGroup) return { name, type: "radio", value: f.getSelected() || "", options: f.getOptions() };
    return { name, type: "other", value: "" };
  });
}

/** Fill fields: [{name, value}] (string for text/dropdown/radio, boolean for checkbox). */
export async function fillPdf(buffer, fields) {
  const doc = await PDFDocument.load(buffer, { ignoreEncryption: true });
  const form = doc.getForm();
  const known = new Map(form.getFields().map((f) => [f.getName(), f]));
  fields.forEach((fv, i) => {
    const f = known.get(fv.name);
    if (!f) throw new Error(`Field ${i + 1}: the form has no field named "${fv.name}"`);
    if (f instanceof PDFCheckBox) {
      const on = fv.value === true || fv.value === "true";
      on ? f.check() : f.uncheck();
    } else if (f instanceof PDFTextField) {
      f.setText(fv.value == null ? "" : String(fv.value));
    } else if (f instanceof PDFDropdown || f instanceof PDFRadioGroup) {
      if (fv.value) f.select(String(fv.value));
    }
  });
  form.updateFieldAppearances();
  return Buffer.from(await doc.save());
}
