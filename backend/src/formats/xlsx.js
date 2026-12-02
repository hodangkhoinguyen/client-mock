// Excel (.xlsx): ExcelJS keeps the real workbook (formulas, number formats, styles,
// widths); HyperFormula recalculates every formula after an edit so the totals change
// in the app and the saved file carries both the formula and its new cached result.
import ExcelJS from "exceljs";
import { HyperFormula } from "hyperformula";

const ADDR = /^([A-Z]{1,3})([1-9]\d{0,6})$/;

export const colToNum = (s) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
export const numToCol = (n) => {
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
};

export async function loadWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  return wb;
}

const excelSerial = (d) => (d.getTime() - Date.UTC(1899, 11, 30)) / 86400000;

function cellFormula(cell) {
  const v = cell.value;
  if (v && typeof v === "object" && (v.formula || v.sharedFormula)) return cell.formula || v.formula || null;
  return null;
}

function rawInput(cell) {
  const f = cellFormula(cell);
  if (f) return "=" + f;
  const v = cell.value;
  if (v == null) return null;
  if (v instanceof Date) return excelSerial(v);
  if (typeof v === "object") {
    if (v.richText) return v.richText.map((r) => r.text).join("");
    if (v.text != null) return String(v.text);
    if (v.error) return v.error;
    if ("result" in v) return v.result ?? null;
    return null;
  }
  return v;
}

/** Recalculate all formulas with HyperFormula and write results back into the cells. */
export function recalc(wb) {
  const sheets = {};
  const dims = {};
  wb.eachSheet((ws) => {
    const rows = ws.rowCount;
    const cols = ws.columnCount;
    dims[ws.name] = { rows, cols };
    const data = [];
    for (let r = 1; r <= rows; r++) {
      const row = [];
      for (let c = 1; c <= cols; c++) row.push(rawInput(ws.getCell(r, c)));
      data.push(row);
    }
    sheets[ws.name] = data.length ? data : [[]];
  });
  const hf = HyperFormula.buildFromSheets(sheets, { licenseKey: "gpl-v3" });
  wb.eachSheet((ws) => {
    const sheetId = hf.getSheetId(ws.name);
    const { rows, cols } = dims[ws.name];
    for (let r = 1; r <= rows; r++) {
      for (let c = 1; c <= cols; c++) {
        const cell = ws.getCell(r, c);
        const f = cellFormula(cell);
        if (!f) continue;
        const val = hf.getCellValue({ sheet: sheetId, row: r - 1, col: c - 1 });
        const result =
          val && typeof val === "object" && "value" in val ? { error: String(val.value) } : val ?? null;
        cell.value = { formula: f, result };
      }
    }
  });
  hf.destroy();
  wb.calcProperties = { ...(wb.calcProperties || {}), fullCalcOnLoad: true };
  return wb;
}

function displayValue(cell) {
  const v = cell.value;
  if (v == null) return null;
  if (v instanceof Date) return { date: v.toISOString().slice(0, 10) };
  if (typeof v === "object") {
    if (v.richText) return v.richText.map((r) => r.text).join("");
    if (v.error) return { error: v.error };
    if ("result" in v) {
      const r = v.result;
      if (r && typeof r === "object" && r.error) return { error: r.error };
      if (r instanceof Date) return { date: r.toISOString().slice(0, 10) };
      return r ?? null;
    }
    if (v.text != null) return String(v.text);
    return null;
  }
  return v;
}

/** JSON model for the grid viewer. */
export function workbookModel(wb) {
  const sheets = [];
  wb.eachSheet((ws) => {
    const cells = {};
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        const v = displayValue(cell);
        const f = cellFormula(cell);
        if (v == null && !f) return;
        cells[numToCol(c) + r] = {
          v,
          f: f ? "=" + f : undefined,
          fmt: cell.numFmt || undefined,
          b: cell.font?.bold || undefined,
        };
      });
    });
    const widths = [];
    for (let c = 1; c <= Math.max(ws.columnCount, 1); c++) widths.push(ws.getColumn(c).width || 10);
    sheets.push({ name: ws.name, rows: ws.rowCount, cols: ws.columnCount, widths, cells });
  });
  return { sheets };
}

function fmtForModel(v, fmt) {
  if (v == null) return "";
  if (typeof v === "object") return v.error || v.date || "";
  if (typeof v === "number") {
    if (fmt && fmt.includes("%")) return `${(v * 100).toFixed(2)}%`;
    return String(Math.round(v * 1e6) / 1e6);
  }
  return String(v);
}

/** One chunk per non-empty row, with cell addresses, values and formulas. */
export function xlsxChunks(model) {
  const chunks = [];
  for (const s of model.sheets) {
    const byRow = {};
    for (const [addr, cell] of Object.entries(s.cells)) {
      const [, col, row] = addr.match(ADDR);
      (byRow[row] ||= []).push([colToNum(col), addr, cell]);
    }
    for (const row of Object.keys(byRow).map(Number).sort((a, b) => a - b)) {
      const parts = byRow[row]
        .sort((a, b) => a[0] - b[0])
        .map(([, addr, c]) => `${addr}=${JSON.stringify(fmtForModel(c.v, c.fmt))}${c.f ? ` (formula ${c.f})` : ""}`);
      chunks.push({ text: `[sheet "${s.name}" row ${row}] ${parts.join("; ")}`, loc: { sheet: s.name, row } });
    }
  }
  return chunks;
}

function parseInput(change) {
  if (change.formula != null && String(change.formula).trim() !== "") {
    return { formula: String(change.formula).trim().replace(/^=/, "") };
  }
  const v = change.value;
  if (v === null || v === undefined || v === "") return { value: null };
  if (typeof v === "number" || typeof v === "boolean") return { value: v };
  const s = String(v);
  if (s.startsWith("=")) return { formula: s.slice(1) };
  const n = Number(s.replace(/[\s,]/g, ""));
  if (s.trim() !== "" && Number.isFinite(n) && /^[\s\d.,+-]+$/.test(s)) return { value: n };
  return { value: s };
}

/** Apply cell changes ({sheet, cell, value?|formula?}) and recalculate. Mutates wb. */
export function applyCellChanges(wb, changes) {
  changes.forEach((ch, i) => {
    const ws = wb.getWorksheet(ch.sheet);
    if (!ws) throw new Error(`Change ${i + 1}: no sheet named "${ch.sheet}"`);
    const addr = String(ch.cell || "").toUpperCase().replace(/\$/g, "");
    const m = addr.match(ADDR);
    if (!m) throw new Error(`Change ${i + 1}: "${ch.cell}" is not a cell address like B7`);
    const cell = ws.getCell(addr);
    const wasEmpty = cell.value == null;
    const input = parseInput(ch);
    cell.value = input.formula ? { formula: input.formula } : input.value;
    // New cell next to existing data: borrow the neighbour's format so it looks native.
    if (wasEmpty) {
      const c = colToNum(m[1]);
      if (c > 1) {
        const left = ws.getCell(+m[2], c - 1);
        if (left.value != null) {
          if (left.numFmt) cell.numFmt = left.numFmt;
          if (left.font) cell.font = { ...left.font };
          if (left.alignment) cell.alignment = { ...left.alignment };
          if (left.border) cell.border = { ...left.border };
        }
        const col = ws.getColumn(c);
        if (!col.width) col.width = ws.getColumn(c - 1).width || 14;
      }
      // A calculated/numeric cell without a number format borrows the nearest one in its
      // row (e.g. a VAT column next to a text column gets the Amount column's #,##0.00).
      const numeric = input.formula || typeof input.value === "number";
      if (numeric && (!cell.numFmt || cell.numFmt === "General") && input.formula) {
        // First choice: the format of the first same-sheet cell the formula refers to.
        const ref = String(input.formula).replace(/'[^']*'!\$?[A-Z]{1,3}\$?\d+|\b\w+!\$?[A-Z]{1,3}\$?\d+/g, "").match(/\$?([A-Z]{1,3})\$?(\d+)/);
        const f = ref && ws.getCell(`${ref[1]}${ref[2]}`).numFmt;
        if (f && f !== "General" && /0/.test(f) && !f.includes("%")) cell.numFmt = f;
      }
      if (numeric && (!cell.numFmt || cell.numFmt === "General")) {
        for (let k = c - 1; k >= 1; k--) {
          const f = ws.getCell(+m[2], k).numFmt;
          if (f && f !== "General" && /0/.test(f) && !f.includes("%")) {
            cell.numFmt = f;
            break;
          }
        }
      }
    }
  });
  // Validate formulas by recalculating; HyperFormula marks parse failures as errors.
  recalc(wb);
  return wb;
}

function snapshot(wb) {
  const snap = {};
  wb.eachSheet((ws) => {
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      row.eachCell({ includeEmpty: false }, (cell, c) => {
        snap[`${ws.name}!${numToCol(c)}${r}`] = { v: displayValue(cell), f: cellFormula(cell) ? "=" + cellFormula(cell) : undefined, fmt: cell.numFmt || undefined };
      });
    });
  });
  return snap;
}

/** Dry run: what would change (including every recalculated total). */
export async function previewCellChanges(buffer, changes) {
  const before = recalc(await loadWorkbook(buffer));
  const after = applyCellChanges(await loadWorkbook(buffer), changes);
  const a = snapshot(before);
  const b = snapshot(after);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const diff = [];
  const direct = new Set(changes.map((c) => `${c.sheet}!${String(c.cell).toUpperCase().replace(/\$/g, "")}`));
  for (const k of keys) {
    const x = a[k] || {};
    const y = b[k] || {};
    if (JSON.stringify(x.v) !== JSON.stringify(y.v) || x.f !== y.f) {
      const [sheet, cell] = [k.slice(0, k.lastIndexOf("!")), k.slice(k.lastIndexOf("!") + 1)];
      diff.push({ sheet, cell, before: x, after: y, direct: direct.has(k) });
    }
  }
  const errors = diff.filter((d) => d.direct && d.after.v && typeof d.after.v === "object" && d.after.v.error);
  return { diff, errors };
}

export async function saveWorkbook(wb) {
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** Current {v, f} of a cell, for recording "before" values in the change log. */
export function cellState(wb, sheet, addr) {
  const ws = wb.getWorksheet(sheet);
  if (!ws) return null;
  const cell = ws.getCell(String(addr).toUpperCase().replace(/\$/g, ""));
  const f = cellFormula(cell);
  return { v: displayValue(cell), f: f ? "=" + f : undefined };
}
