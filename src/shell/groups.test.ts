/// <reference types="bun" />
import { expect, test } from "bun:test";
import type { Item } from "./folder";
import { gridMove, gridRows, groupItems, groupOf, groupRows } from "./groups";

const it = (name: string, o: Partial<Item> = {}): Item =>
  ({ name, path: `C:\\x\\${name}`, kind: "other", modified: "", mtime: 0, size: 0, isDir: false, ext: "", ...o });
// quarta, 16/12/2026 15:00
const now = new Date(2026, 11, 16, 15).getTime();
const at = (d: number, h = 10) => new Date(2026, 11, d, h).getTime();

test("datas: hoje, ontem, esta semana, semana passada, este mês, antigos", () => {
  const g = (t: number) => groupOf(it("a", { mtime: t }), "date", now)[1];
  expect(g(at(16, 1))).toBe("Hoje");
  expect(g(at(15))).toBe("Ontem");
  expect(g(at(14))).toBe("Esta semana"); // segunda
  expect(g(at(13))).toBe("Semana passada");
  expect(g(at(2))).toBe("Este mês");
  expect(g(new Date(2026, 10, 3).getTime())).toBe("Mês passado");
  expect(g(new Date(2026, 1, 3).getTime())).toBe("Este ano");
  expect(g(new Date(2020, 1, 3).getTime())).toBe("Mais antigos");
  expect(g(0)).toBe("Sem data");
});

test("tamanho e tipo", () => {
  expect(groupOf(it("a", { size: 0 }), "size")[1]).toBe("Vazio");
  expect(groupOf(it("a", { size: 2 * 1024 * 1024 }), "size")[1]).toBe("Médio (1 a 128 MB)");
  expect(groupOf(it("p", { isDir: true, kind: "folder" }), "size")[1]).toBe("Pastas");
  expect(groupOf(it("p", { isDir: true, kind: "folder" }), "kind")[1]).toBe("Pastas");
});

test("agrupa estável e põe cabeçalhos com contagem", () => {
  const items = [it("b", { kind: "image" }), it("p", { kind: "folder", isDir: true }), it("a", { kind: "image" }), it("c", { kind: "audio" })];
  const g = groupItems(items, "kind");
  expect(g.map((x) => x.name)).toEqual(["p", "b", "a", "c"]);
  const rows = groupRows(g, "kind");
  expect(rows).toEqual([{ head: "Pastas", count: 1 }, 0, { head: expect.any(String), count: 2 }, 1, 2, { head: expect.any(String), count: 1 }, 3]);
  expect(groupRows(g, "none")).toEqual([0, 1, 2, 3]);
});

test("grade agrupada: cada grupo abre fileira nova e ↑↓ mantêm a coluna", () => {
  const h = (head: string, count: number) => ({ head, count });
  // grupo A com 5 itens (0..4), grupo B com 2 (5..6), 3 por fileira
  const rows = gridRows([h("A", 5), 0, 1, 2, 3, 4, h("B", 2), 5, 6], 3);
  expect(rows).toEqual([h("A", 5), [0, 3], [3, 5], h("B", 2), [5, 7]]);
  const rowOf: number[] = [];
  rows.forEach((r, i) => { if (Array.isArray(r)) for (let k = r[0]; k < r[1]; k++) rowOf[k] = i; });
  expect(gridMove(rows, rowOf, 2, 1)).toBe(4); // coluna 3 não existe na fileira curta: vai ao último
  expect(gridMove(rows, rowOf, 4, 1)).toBe(6);
  expect(gridMove(rows, rowOf, 5, -1)).toBe(3);
  expect(gridMove(rows, rowOf, 1, -1)).toBe(1); // primeira fileira: fica
  expect(gridRows([0, 1, 2, 3], 3)).toEqual([[0, 3], [3, 4]]);
});
