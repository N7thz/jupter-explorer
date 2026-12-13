/** Texto do começo de um arquivo: UTF-8, UTF-16 com BOM ou Windows-1252. null = binário. */
export function decodeText(b: Uint8Array): string | null {
  let text: string;
  if (b[0] === 0xff && b[1] === 0xfe) text = new TextDecoder("utf-16le").decode(b);
  else if (b[0] === 0xfe && b[1] === 0xff) text = new TextDecoder("utf-16be").decode(b);
  else {
    // stream: um caractere cortado no fim do trecho não conta como erro
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(b, { stream: true }); }
    catch { text = new TextDecoder("windows-1252").decode(b); }
  }
  return text.includes("\0") ? null : text;
}

/** CSV/TSV com aspas; o separador (; , ou tab) sai da primeira linha. */
export function parseCsv(text: string, maxRows = 100): string[][] {
  const first = text.slice(0, text.indexOf("\n") + 1 || text.length).replace(/"[^"]*"/g, "");
  const count = (c: string) => first.split(c).length;
  const sep = [";", "\t", ","].reduce((a, c) => (count(c) > count(a) ? c : a));
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n") { rows.push([...row, cell]); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if ((cell || row.length) && rows.length < maxRows) rows.push([...row, cell]);
  return rows;
}

/** 8 bytes por linha, para caber no painel: "0000  25 50 …  %P…" */
export function hexDump(b: Uint8Array): string {
  const lines: string[] = [];
  for (let i = 0; i < b.length; i += 8) {
    const part = [...b.subarray(i, i + 8)];
    const hex = part.map((x) => x.toString(16).padStart(2, "0")).join(" ");
    const ascii = part.map((x) => (x >= 32 && x < 127 ? String.fromCharCode(x) : "·")).join("");
    lines.push(`${i.toString(16).padStart(4, "0")}  ${hex.padEnd(23)}  ${ascii}`);
  }
  return lines.join("\n");
}

export function formatDuration(s: number): string {
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, p = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(t % 60)}` : `${m}:${p(t % 60)}`;
}

/** "1:30", "1:02:03" ou "90" → segundos. null = não é um tempo. */
export function parseTime(text: string): number | null {
  const parts = text.trim().replace(",", ".").split(":");
  if (parts.length > 3 || !parts.every((p, i) => (i < parts.length - 1 ? /^\d+$/ : /^\d+(\.\d+)?$/).test(p))) return null;
  if (parts.slice(1).some((p) => Number(p) >= 60)) return null;
  return parts.reduce((s, p) => s * 60 + Number(p), 0);
}

/** Arquivos externos de um .gltf (buffers e imagens) → caminho no disco. Só dentro da pasta do .gltf: "..", caminho absoluto e URL ficam de fora. */
export function gltfFiles(json: { buffers?: { uri?: string }[]; images?: { uri?: string }[] }, gltfPath: string): Map<string, string> {
  const dir = gltfPath.slice(0, gltfPath.lastIndexOf("\\"));
  const out = new Map<string, string>();
  for (const { uri } of [...(json.buffers ?? []), ...(json.images ?? [])]) {
    if (!uri || /^[a-z][\w+.-]*:|^[\\/]/i.test(uri)) continue; // data:, http:, C:\, /raiz
    let rel: string;
    try { rel = decodeURIComponent(uri); } catch { continue; }
    const parts: string[] = [];
    let ok = true;
    for (const p of rel.split(/[\\/]/)) {
      if (p === "..") ok = parts.pop() != null && ok;
      else if (p && p !== ".") parts.push(p);
    }
    if (ok && parts.length) out.set(uri, `${dir}\\${parts.join("\\")}`);
  }
  return out;
}
