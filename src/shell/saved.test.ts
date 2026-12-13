import { expect, test } from "bun:test";
import { tagHits, virtualOf } from "./saved";
import { parseQuery } from "./searchQuery";
import { type TagState, toggle } from "./tags";

let s: TagState = { names: { verde: "Trabalho" }, items: {} };
s = toggle(s, [{ path: "D:\\proj\\relatorio.pdf", isDir: false }, { path: "D:\\proj", isDir: true }, { path: "D:\\fotos\\relatorio.jpg", isDir: false }], "verde");
s = toggle(s, [{ path: "D:\\proj\\relatorio.pdf", isDir: false }], "azul");

test("tagHits filtra por cor, texto, caminho e tipo", () => {
  const names = (q: string, types: string[] = []) => tagHits(s, parseQuery(q), types)!.map((h) => h.name);
  expect(names("etiqueta:trabalho")).toEqual(["relatorio.pdf", "proj", "relatorio.jpg"]);
  expect(names("relat etiqueta:verde etiqueta:azul")).toEqual(["relatorio.pdf"]);
  expect(names("fotos\\ etiqueta:verde")).toEqual(["relatorio.jpg"]);
  expect(names("etiqueta:verde", ["<dir>"])).toEqual(["proj"]);
  expect(names("etiqueta:rosa")).toEqual([]);
  expect(tagHits(s, parseQuery("relat"), [])).toBeNull();
});

test("virtualOf reconhece as pastas virtuais", () => {
  expect(virtualOf("busca:Fotos grandes\\")).toEqual({ kind: "busca", name: "Fotos grandes" });
  expect(virtualOf("etiqueta:azul")).toEqual({ kind: "etiqueta", name: "azul" });
  expect(virtualOf("C:\\busca:x")).toBeNull();
});
