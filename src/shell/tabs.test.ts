/// <reference types="bun" />
import { expect, test } from "bun:test";
import { activeTab, back, close, cycle, duplicate, forward, fromSaved, go, open, pathOf, toSaved } from "./tabs";

const H = "C:\\Users\\PC";

test("cada aba tem o próprio histórico", () => {
  let s = fromSaved(null, H);
  s = go(s, "D:\\");
  s = open(s, "E:\\");
  s = go(s, "E:\\fotos");
  expect(pathOf(activeTab(s))).toBe("E:\\fotos");
  s = cycle(s, 1);
  expect(pathOf(activeTab(s))).toBe("D:\\");
  s = back(s);
  expect(pathOf(activeTab(s))).toBe(H);
  s = forward(s);
  expect(pathOf(activeTab(s))).toBe("D:\\");
});

test("ir para outra pasta descarta o avançar", () => {
  let s = go(go(fromSaved(null, H), "A"), "B");
  s = go(back(s), "C");
  expect(activeTab(s).hist.list).toEqual([H, "A", "C"]);
});

test("fechar passa para a vizinha; a última aba volta ao início", () => {
  let s = open(open(fromSaved(null, H), "A"), "B"); // abas: H, A, B (ativa B)
  s = close(s, s.active, H);
  expect(pathOf(activeTab(s))).toBe("A");
  s = close(close(s, s.active, H), s.tabs[0].id, H);
  expect(s.tabs).toHaveLength(1);
  expect(pathOf(activeTab(s))).toBe(H);
});

test("salva e restaura caminhos e a aba ativa", () => {
  const s = open(go(fromSaved(null, H), "D:\\"), "E:\\");
  expect(toSaved(s)).toEqual({ paths: ["D:\\", "E:\\"], active: 1 });
  const r = fromSaved({ paths: ["D:\\", "E:\\"], active: 1 }, H);
  expect(pathOf(activeTab(r))).toBe("E:\\");
});

test("duplicar copia o histórico sem ligar as duas abas", () => {
  let s = go(fromSaved({ paths: [H, "E:\\"], active: 0 }, H), "D:\\");
  const orig = activeTab(s).id;
  s = duplicate(s, orig);
  expect(s.tabs.map(pathOf)).toEqual(["D:\\", "D:\\", "E:\\"]);
  expect(s.active).not.toBe(orig);
  s = back(s);
  expect(pathOf(activeTab(s))).toBe(H);
  expect(pathOf(s.tabs[0])).toBe("D:\\");
});
