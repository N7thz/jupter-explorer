/// <reference types="bun" />
import { expect, test } from "bun:test";
import { emptySelection, filterByName, keepOnly, pick, selectAll, single } from "./selection";

const P = ["a", "b", "c", "d", "e"];
const marked = (s: { marked: ReadonlySet<string> }) => [...s.marked].sort();

test("clique simples marca só um", () => {
  expect(marked(pick(single("a"), P, "c"))).toEqual(["c"]);
});

test("Shift marca o intervalo a partir da âncora, nos dois sentidos", () => {
  const s = pick(single("b"), P, "d", { shift: true });
  expect(marked(s)).toEqual(["b", "c", "d"]);
  expect(s.anchor).toBe("b");
  expect(marked(pick(s, P, "a", { shift: true }))).toEqual(["a", "b"]);
});

test("Ctrl alterna um item sem perder os outros", () => {
  const s = pick(pick(single("a"), P, "c", { ctrl: true }), P, "e", { ctrl: true });
  expect(marked(s)).toEqual(["a", "c", "e"]);
  expect(marked(pick(s, P, "c", { ctrl: true }))).toEqual(["a", "e"]);
});

test("Ctrl+Shift soma o intervalo ao que já estava marcado", () => {
  const s = pick(pick(single("a"), P, "d", { ctrl: true }), P, "e", { ctrl: true, shift: true });
  expect(marked(s)).toEqual(["a", "d", "e"]);
});

test("selecionar tudo e limpar o que saiu da lista", () => {
  const all = selectAll(emptySelection, P);
  expect(all.marked.size).toBe(5);
  const k = keepOnly({ ...all, cursor: "e" }, ["a", "b"]);
  expect(marked(k)).toEqual(["a", "b"]);
  expect(k.cursor).toBe("a");
});

test("filtro ignora acentos e maiúsculas", () => {
  const items = [{ name: "Relatório Final.pdf" }, { name: "notas.txt" }];
  expect(filterByName(items, "relatorio").map((i) => i.name)).toEqual(["Relatório Final.pdf"]);
  expect(filterByName(items, "  ")).toHaveLength(2);
});
