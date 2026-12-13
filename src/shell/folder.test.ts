/// <reference types="bun" />
import { expect, test } from "bun:test";
import { crumbsOf, kindOf, parentOf, sortItems, toItems } from "./folder";

test("migalhas e pasta acima", () => {
  expect(crumbsOf("D:\\estudos\\fotos")).toEqual([["D:", "D:\\"], ["estudos", "D:\\estudos"], ["fotos", "D:\\estudos\\fotos"]]);
  expect(crumbsOf("D:\\")).toEqual([["D:", "D:\\"]]);
  expect(parentOf("D:\\estudos\\fotos")).toBe("D:\\estudos");
  expect(parentOf("D:\\estudos")).toBe("D:\\");
  expect(parentOf("D:\\")).toBeNull();
  expect(crumbsOf("\\\\pc\\fotos\\2024")).toEqual([["\\\\pc\\fotos", "\\\\pc\\fotos\\"], ["2024", "\\\\pc\\fotos\\2024"]]);
  expect(parentOf("\\\\pc\\fotos\\2024")).toBe("\\\\pc\\fotos\\");
  expect(parentOf("\\\\pc\\fotos")).toBeNull();
});

test("tipo pela extensão", () => {
  expect(kindOf(false, "heic")).toBe("image");
  expect(kindOf(false, "xyz")).toBe("other");
  expect(kindOf(true, "")).toBe("folder");
});

test("pastas primeiro, ordem natural, sem ocultos", () => {
  const e = (name: string, isDir = false, hidden = false) => ({ name, path: `C:\\${name}`, isDir, size: 1, modified: 0, ext: name.split(".")[1] ?? "", hidden });
  const items = sortItems(toItems([e("img10.jpg"), e("img2.jpg"), e("Zeta", true), e("desktop.ini", false, true), e("alfa", true)]), { col: "name", desc: false });
  expect(items.map((i) => i.name)).toEqual(["alfa", "Zeta", "img2.jpg", "img10.jpg"]);
  expect(toItems([e("desktop.ini", false, true)], true).map((i) => i.hidden)).toEqual([true]);
});

test("ordenar por tamanho decrescente mantém pastas no topo", () => {
  const it = (name: string, size: number, isDir = false) => ({ name, path: name, kind: "other" as const, modified: "", mtime: 0, size, isDir, ext: "" });
  const out = sortItems([it("a", 1), it("b", 9), it("P", 0, true), it("c", 5)], { col: "size", desc: true });
  expect(out.map((i) => i.name)).toEqual(["P", "b", "c", "a"]);
});

test("ordenar por coluna extra: valor lido decide, sem valor vai para o fim", () => {
  const it = (name: string, isDir = false) => ({ name, path: name, kind: "other" as const, modified: "", mtime: 0, size: 0, isDir, ext: "" });
  const dur: Record<string, number> = { a: 30, b: 5, c: 90 };
  const out = sortItems([it("a"), it("x"), it("b"), it("P", true), it("c")], { col: "duration", desc: true }, (i) => dur[i.name]);
  expect(out.map((i) => i.name)).toEqual(["P", "c", "a", "b", "x"]);
});
