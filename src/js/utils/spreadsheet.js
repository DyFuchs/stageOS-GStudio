/**
 * STAGE//OS — Unified Spreadsheet Engine (XLSX / SpreadsheetML / HTML-XLS / CSV / TSV)
 *
 * Single source of truth replacing duplicated ZIP/XLSX and delimited parsers
 * across Finance, CRM, and Shotgun modules.
 */

export function detectDelimiter(text) {
  const firstLines = String(text || "").split(/\r?\n/).filter((l) => l.trim()).slice(0, 5);
  const sample = firstLines[0] || "";
  const counts = { "\t": 0, ";": 0, ",": 0 };
  let inQuotes = false;
  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && counts[ch] !== undefined) counts[ch]++;
  }
  if (counts["\t"] > 0 && counts["\t"] >= counts[";"] && counts["\t"] >= counts[","]) return "\t";
  if (counts[";"] >= counts[","] && counts[";"] > 0) return ";";
  return ",";
}

export function parseDelimited(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "");
  const delimiter = detectDelimiter(text);
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell !== "")) rows.push(row);

  const label = delimiter === "\t" ? "TSV" : (delimiter === ";" ? "CSV (;)" : "CSV (,)");
  const formatLabel = delimiter === "\t"
    ? "CSV/TSV • TAB (TSV)"
    : (delimiter === ";" ? "CSV/TSV • Ponto-e-vírgula (;)" : "CSV/TSV • Vírgula (,)");
  return { rows, delimiter, label, formatLabel };
}

export function colLettersToIndex(ref) {
  const m = String(ref || "").match(/^([A-Z]+)/i);
  if (!m) return -1;
  const letters = m[1].toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

export function normalizeColumnKey(h) {
  return String(h || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export async function inflateRawBytes(bytes) {
  if (typeof DecompressionStream !== "function") {
    throw new Error("DecompressionStream indisponível neste navegador. Converta a planilha para CSV.");
  }
  const ds = new DecompressionStream("deflate-raw");
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function extractZipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);
  const decoder = new TextDecoder("utf-8");

  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("Arquivo ZIP/.xlsx inválido (cabeçalho central não encontrado).");
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  let cdOffset = view.getUint32(eocdOffset + 16, true);
  const entries = new Map();

  for (let i = 0; i < entryCount; i++) {
    if (cdOffset + 46 > bytes.length || view.getUint32(cdOffset, true) !== 0x02014b50) break;
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;
    entries.set(name, { method, compSize, localOffset });
  }

  const readEntryText = async (name) => {
    const meta = entries.get(name);
    if (!meta) return null;
    const lo = meta.localOffset;
    if (lo + 30 > bytes.length || view.getUint32(lo, true) !== 0x04034b50) return null;
    const localNameLen = view.getUint16(lo + 26, true);
    const localExtraLen = view.getUint16(lo + 28, true);
    const dataStart = lo + 30 + localNameLen + localExtraLen;
    const compBytes = bytes.subarray(dataStart, dataStart + meta.compSize);
    if (meta.method === 0) return decoder.decode(compBytes);
    if (meta.method === 8) return decoder.decode(await inflateRawBytes(compBytes));
    throw new Error(`Método ZIP não suportado (${meta.method}).`);
  };

  return { names: Array.from(entries.keys()), readEntryText };
}

export async function parseXlsxBuffer(arrayBuffer) {
  const zip = await extractZipEntries(arrayBuffer);
  const parser = new DOMParser();

  const sharedStrings = [];
  const ssXml = await zip.readEntryText("xl/sharedStrings.xml");
  if (ssXml) {
    const ssDoc = parser.parseFromString(ssXml, "application/xml");
    const siNodes = Array.from(ssDoc.getElementsByTagName("*")).filter((el) => el.localName === "si");
    for (const si of siNodes) {
      const tNodes = Array.from(si.getElementsByTagName("*")).filter((el) => el.localName === "t");
      sharedStrings.push(tNodes.map((t) => t.textContent || "").join(""));
    }
  }

  const sheetNames = zip.names
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!sheetNames.length) {
    throw new Error("Nenhuma planilha encontrada dentro do arquivo .xlsx.");
  }

  const sheetXml = await zip.readEntryText(sheetNames[0]);
  const sheetDoc = parser.parseFromString(sheetXml, "application/xml");
  const rowNodes = Array.from(sheetDoc.getElementsByTagName("*")).filter((el) => el.localName === "row");

  const rows = [];
  for (const rEl of rowNodes) {
    const cNodes = Array.from(rEl.children).filter((el) => el.localName === "c");
    const out = [];
    let fallbackIdx = 0;
    for (const cEl of cNodes) {
      const ref = cEl.getAttribute("r");
      const colIdx = ref ? colLettersToIndex(ref) : fallbackIdx;
      const targetIdx = colIdx >= 0 ? colIdx : fallbackIdx;
      fallbackIdx = targetIdx + 1;

      const cellType = cEl.getAttribute("t") || "";
      let val = "";
      if (cellType === "inlineStr") {
        const tNodes = Array.from(cEl.getElementsByTagName("*")).filter((el) => el.localName === "t");
        val = tNodes.map((t) => t.textContent || "").join("");
      } else {
        const vEl = Array.from(cEl.children).find((el) => el.localName === "v");
        const rawV = vEl ? (vEl.textContent || "") : "";
        if (cellType === "s") val = sharedStrings[parseInt(rawV, 10)] ?? "";
        else if (cellType === "b") val = rawV === "1" ? "Sim" : "Não";
        else val = rawV;
      }
      out[targetIdx] = String(val || "").trim();
    }
    if (out.some(Boolean)) rows.push(out);
  }

  return { rows, label: "Excel (.xlsx)", formatLabel: "Excel (.xlsx)" };
}

export function parseSpreadsheetXmlOrHtml(rawText) {
  const text = String(rawText || "").replace(/^\uFEFF/, "").trim();
  if (typeof DOMParser === "undefined") return null;
  const parser = new DOMParser();

  if (/<\s*(?:ss:)?Workbook\b|<\s*Worksheet\b/i.test(text)) {
    const doc = parser.parseFromString(text, "application/xml");
    const xmlRows = Array.from(doc.getElementsByTagName("*")).filter((el) => el.localName === "Row");
    const rows = [];
    for (const rEl of xmlRows) {
      const cells = Array.from(rEl.children).filter((el) => el.localName === "Cell");
      const out = [];
      let colIdx = 0;
      for (const cEl of cells) {
        const idxAttr = cEl.getAttribute("ss:Index") || cEl.getAttribute("Index");
        if (idxAttr) colIdx = Math.max(0, parseInt(idxAttr, 10) - 1);
        const dataEl = Array.from(cEl.children).find((el) => el.localName === "Data");
        out[colIdx] = (dataEl ? dataEl.textContent : cEl.textContent || "").trim();
        colIdx++;
      }
      if (out.some((v) => v)) rows.push(out);
    }
    return { rows, label: "Excel XML", formatLabel: "Excel XML (SpreadsheetML)" };
  }

  if (/<table[\s>]/i.test(text)) {
    const doc = parser.parseFromString(text, "text/html");
    const trs = Array.from(doc.querySelectorAll("tr"));
    const rows = [];
    for (const tr of trs) {
      const cells = Array.from(tr.querySelectorAll("th, td")).map((td) => (td.textContent || "").trim());
      if (cells.some(Boolean)) rows.push(cells);
    }
    return { rows, label: "Planilha HTML (.xls)", formatLabel: "Planilha HTML (.xls)" };
  }

  return null;
}
