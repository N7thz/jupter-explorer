import { unzipSync, unzlibSync } from "fflate";

/** Família e estilo da tabela `name` de uma fonte TTF/OTF ou WOFF (WOFF2 é brotli: devolve null). */
export function fontName(b: Uint8Array): { family: string; style: string } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 12) return null;
  const tag = String.fromCharCode(...b.subarray(0, 4));
  const woff = tag === "wOFF";
  if (tag === "wOF2") return null;
  const count = v.getUint16(woff ? 12 : 4);
  let name: Uint8Array | null = null;
  for (let i = 0; i < count; i++) {
    const at = woff ? 44 + i * 20 : 12 + i * 16;
    if (at + 16 > b.length) return null;
    if (String.fromCharCode(...b.subarray(at, at + 4)) !== "name") continue;
    const off = v.getUint32(at + (woff ? 4 : 8));
    const len = v.getUint32(at + (woff ? 8 : 12));
    name = b.subarray(off, off + len);
    if (woff && len !== v.getUint32(at + 12)) name = unzlibSync(name); // compLength ≠ origLength: tabela comprimida
    break;
  }
  if (!name || name.length < 6) return null;
  const n = new DataView(name.buffer, name.byteOffset, name.byteLength);
  const strings = n.getUint16(4);
  const found: Record<number, string> = {}, best: Record<number, number> = {};
  for (let i = 0; i < n.getUint16(2); i++) {
    const r = 6 + i * 12;
    if (r + 12 > name.length) break;
    const [platform, , lang, id, len, off] = [0, 2, 4, 6, 8, 10].map((k) => n.getUint16(r + k));
    // prefere Windows em inglês dos EUA, depois Windows/Unicode, por último Mac
    const rank = platform === 3 ? (lang === 0x409 ? 3 : 2) : platform === 0 ? 2 : platform === 1 ? 1 : 0;
    if (![1, 2, 16, 17].includes(id) || !rank || (best[id] ?? 0) >= rank) continue;
    const raw = name.subarray(strings + off, strings + off + len);
    // Windows/Unicode em UTF-16BE; Mac em Roman, que no ASCII bate com latin1
    found[id] = new TextDecoder(platform === 1 ? "latin1" : "utf-16be").decode(raw);
    best[id] = rank;
  }
  const family = found[16] ?? found[1];
  if (!family) return null;
  return { family, style: found[17] ?? found[2] ?? "" };
}

export type Toc = { label: string; depth: number }[];
export type Book = { title?: string; author?: string; publisher?: string; cover?: { data: Uint8Array; type: string }; toc: Toc };

const decode = (b?: Uint8Array) => (b ? new TextDecoder().decode(b) : "");
const unescape = (s: string) =>
  s.replace(/<[^>]+>/g, "").replace(/&(#x?[\da-f]+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
    e[0] === "#" ? String.fromCodePoint(parseInt(e.slice(e[1] === "x" ? 2 : 1), e[1] === "x" ? 16 : 10))
      : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e.toLowerCase()]).replace(/\s+/g, " ").trim();
const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i"))?.slice(2).find((x) => x != null);
const dc = (opf: string, name: string) => { const m = opf.match(new RegExp(`<dc:${name}\\b[^>]*>([\\s\\S]*?)</dc:${name}>`, "i")); return m ? unescape(m[1]) || undefined : undefined; };

/** Junta `href` (relativo, talvez com %20 e #âncora) à pasta de `base` dentro do zip. */
export function zipPath(base: string, href: string): string {
  const parts = base.split("/").slice(0, -1);
  for (const p of decodeURIComponent(href.split("#")[0]).split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/** Título, autor, editora, capa e índice de um EPUB inteiro na memória. */
export function readEpub(bytes: Uint8Array): Book {
  const zip = unzipSync(bytes, { filter: (f) => /(^META-INF\/container\.xml|\.opf|\.ncx|\.x?html?)$/i.test(f.name) || /\.(jpe?g|png|gif|webp|svg)$/i.test(f.name) && f.originalSize < 8 << 20 });
  const container = decode(zip["META-INF/container.xml"]);
  const opfPath = attr(container.match(/<rootfile\b[^>]*>/i)?.[0] ?? "", "full-path");
  const opf = opfPath ? decode(zip[opfPath]) : "";
  if (!opfPath || !opf) throw "Este EPUB está quebrado (sem o arquivo .opf).";
  const items = [...opf.matchAll(/<item\b[^>]*>/gi)].map(([t]) => ({ id: attr(t, "id"), href: attr(t, "href") ?? "", type: attr(t, "media-type") ?? "", props: attr(t, "properties") ?? "" }));
  const coverId = attr(opf.match(/<meta\b[^>]*name\s*=\s*["']cover["'][^>]*>/i)?.[0] ?? "", "content");
  const coverItem = items.find((i) => i.props.split(" ").includes("cover-image")) ?? items.find((i) => i.id === coverId && i.type.startsWith("image/"));
  const coverData = coverItem && zip[zipPath(opfPath, coverItem.href)];
  const book: Book = {
    title: dc(opf, "title"), author: dc(opf, "creator"), publisher: dc(opf, "publisher"),
    cover: coverData && { data: coverData, type: coverItem.type }, toc: [],
  };
  const nav = items.find((i) => i.props.split(" ").includes("nav"));
  const ncx = items.find((i) => i.type === "application/x-dtbncx+xml");
  if (nav) {
    // EPUB 3: <nav epub:type="toc"> com <ol> aninhados; a profundidade sai da contagem de <ol> abertos
    const html = decode(zip[zipPath(opfPath, nav.href)]);
    const toc = html.match(/<nav\b[^>]*epub:type\s*=\s*["'][^"']*toc[^>]*>([\s\S]*?)<\/nav>/i)?.[1] ?? "";
    let depth = -1;
    for (const m of toc.matchAll(/<(\/?)ol\b[^>]*>|<a\b[^>]*>([\s\S]*?)<\/a>|<span\b[^>]*>([\s\S]*?)<\/span>/gi)) {
      if (m[0].toLowerCase().startsWith("<ol")) depth++;
      else if (m[1]) depth--;
      else { const label = unescape(m[2] ?? m[3] ?? ""); if (label) book.toc.push({ label, depth: Math.max(depth, 0) }); }
    }
  }
  if (!book.toc.length && ncx) {
    let depth = -1;
    const text = decode(zip[zipPath(opfPath, ncx.href)]);
    for (const m of text.matchAll(/<(\/?)navPoint\b[^>]*>|<text>([\s\S]*?)<\/text>/gi)) {
      if (m[2] != null) { if (depth >= 0) book.toc.push({ label: unescape(m[2]), depth }); }
      else depth += m[1] ? -1 : 1;
    }
  }
  return book;
}
