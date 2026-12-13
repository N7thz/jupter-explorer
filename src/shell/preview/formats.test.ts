import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";
import { fontName, readEpub, zipPath } from "./formats";

/** TTF mínimo só com a tabela `name` (registros Windows em UTF-16BE). */
function ttf(names: Record<number, string>): Uint8Array {
  const recs = Object.entries(names).map(([id, s]) => ({ id: +id, data: new Uint8Array([...s].flatMap((c) => [0, c.charCodeAt(0)])) }));
  const strOff = 6 + recs.length * 12;
  const name = new Uint8Array(strOff + recs.reduce((a, r) => a + r.data.length, 0));
  const v = new DataView(name.buffer);
  v.setUint16(2, recs.length); v.setUint16(4, strOff);
  let at = 0;
  recs.forEach((r, i) => {
    const o = 6 + i * 12;
    [3, 1, 0x409, r.id, r.data.length, at].forEach((x, k) => v.setUint16(o + k * 2, x));
    name.set(r.data, strOff + at); at += r.data.length;
  });
  const out = new Uint8Array(28 + name.length);
  const d = new DataView(out.buffer);
  d.setUint32(0, 0x10000); d.setUint16(4, 1);
  out.set(strToU8("name"), 12); d.setUint32(20, 28); d.setUint32(24, name.length);
  out.set(name, 28);
  return out;
}

test("nome da fonte TTF, com família tipográfica na frente da antiga", () => {
  expect(fontName(ttf({ 1: "Minha Fonte", 2: "Bold" }))).toEqual({ family: "Minha Fonte", style: "Bold" });
  expect(fontName(ttf({ 1: "X Light", 2: "Regular", 16: "X", 17: "Light" }))).toEqual({ family: "X", style: "Light" });
  expect(fontName(new Uint8Array(4))).toBeNull();
  expect(fontName(strToU8("wOF2 qualquer coisa aqui"))).toBeNull();
});

test("nome da fonte WOFF (tabela comprimida)", () => {
  const woff = new Uint8Array(readFileSync("node_modules/@fontsource/geist/files/geist-latin-400-normal.woff"));
  expect(fontName(woff)?.family).toBe("Geist");
});

test("caminho relativo dentro do zip", () => {
  expect(zipPath("OEBPS/content.opf", "img/capa%201.jpg")).toBe("OEBPS/img/capa 1.jpg");
  expect(zipPath("OEBPS/text/nav.xhtml", "../img/a.png#x")).toBe("OEBPS/img/a.png");
  expect(zipPath("content.opf", "nav.xhtml")).toBe("nav.xhtml");
});

const opf = (manifest: string, meta = "") => `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title>Dom Casmurro</dc:title><dc:creator opf:role="aut">Machado de Assis</dc:creator><dc:publisher>Garnier &amp; Cia</dc:publisher>${meta}</metadata><manifest>${manifest}</manifest></package>`;
const container = `<container><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;

test("EPUB 3: metadados, capa e índice aninhado do nav", () => {
  const zip = zipSync({
    "META-INF/container.xml": strToU8(container),
    "OEBPS/book.opf": strToU8(opf(`<item id="c" href="img/capa.jpg" media-type="image/jpeg" properties="cover-image"/><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`)),
    "OEBPS/img/capa.jpg": new Uint8Array([0xff, 0xd8, 1, 2]),
    "OEBPS/nav.xhtml": strToU8(`<html><body><nav epub:type="toc"><ol><li><a href="1.xhtml">Do título</a><ol><li><a href="1.xhtml#a">Parte <i>um</i></a></li></ol></li><li><a href="2.xhtml">Do livro</a></li></ol></nav><nav epub:type="landmarks"><ol><li><a>Capa</a></li></ol></nav></body></html>`),
  });
  const b = readEpub(zip);
  expect([b.title, b.author, b.publisher]).toEqual(["Dom Casmurro", "Machado de Assis", "Garnier & Cia"]);
  expect(b.cover?.type).toBe("image/jpeg");
  expect(b.cover?.data.length).toBe(4);
  expect(b.toc).toEqual([{ label: "Do título", depth: 0 }, { label: "Parte um", depth: 1 }, { label: "Do livro", depth: 0 }]);
});

test("EPUB 2: capa pelo meta e índice do NCX", () => {
  const zip = zipSync({
    "META-INF/container.xml": strToU8(container),
    "OEBPS/book.opf": strToU8(opf(`<item id="capa" href="capa.png" media-type="image/png"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`, `<meta name="cover" content="capa"/>`)),
    "OEBPS/capa.png": new Uint8Array([0x89, 0x50]),
    "OEBPS/toc.ncx": strToU8(`<ncx><docTitle><text>Ignorar</text></docTitle><navMap><navPoint id="a"><navLabel><text>Capítulo I</text></navLabel><navPoint id="b"><navLabel><text>Seção</text></navLabel></navPoint></navPoint></navMap></ncx>`),
  });
  const b = readEpub(zip);
  expect(b.cover?.type).toBe("image/png");
  expect(b.toc).toEqual([{ label: "Capítulo I", depth: 0 }, { label: "Seção", depth: 1 }]);
});

test("EPUB sem .opf dá erro legível", () => {
  expect(() => readEpub(zipSync({ "a.txt": strToU8("x") }))).toThrow();
});
