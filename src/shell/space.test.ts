import { expect, test } from "bun:test";
import { autoMark, join, prune, squarify, without } from "./space";

test("mapa: áreas proporcionais e dentro da caixa", () => {
  const box = { x: 0, y: 0, w: 600, h: 400 };
  const v = [6, 6, 4, 3, 2, 2, 1, 0];
  const r = squarify(v, box);
  const total = v.reduce((a, b) => a + b, 0);
  r.forEach((q, i) => {
    expect(q.w * q.h).toBeCloseTo((v[i] / total) * 600 * 400, 3);
    expect(q.x).toBeGreaterThanOrEqual(-1e-9);
    expect(q.y + q.h).toBeLessThanOrEqual(400 + 1e-9);
    expect(q.x + q.w).toBeLessThanOrEqual(600 + 1e-9);
  });
  expect(squarify([], box)).toEqual([]);
  expect(squarify([0], box)[0].w).toBe(0);
});

const g = [
  { size: 5, files: [{ path: "D:\\a\\x.txt", modified: 2 }, { path: "D:\\b\\x.txt", modified: 1 }, { path: "D:\\c\\x.txt", modified: 3 }] },
];

test("duplicados: marca todas menos a que fica", () => {
  expect([...autoMark(g, "oldest")].sort()).toEqual(["D:\\a\\x.txt", "D:\\c\\x.txt"]);
  expect([...autoMark(g, "newest")].sort()).toEqual(["D:\\a\\x.txt", "D:\\b\\x.txt"]);
  expect([...autoMark(g, "path", "d:\\C")].sort()).toEqual(["D:\\a\\x.txt", "D:\\b\\x.txt"]);
  // nenhuma no caminho: fica a mais antiga, nunca o grupo inteiro
  expect(autoMark(g, "path", "E:\\").size).toBe(2);
});

test("duplicados: grupo com uma cópia só some", () => {
  expect(without(g, new Set(["D:\\a\\x.txt"]))[0].files.length).toBe(2);
  expect(without(g, new Set(["D:\\a\\x.txt", "D:\\b\\x.txt"]))).toEqual([]);
});

test("mapa: item que saiu é descontado das pastas acima", () => {
  const f = (name: string, size: number) => ({ name, size, files: 1, kids: [] });
  const t = { name: "D:\\", size: 30, files: 3, kids: [{ name: "a", size: 20, files: 2, kids: [f("x", 15), f("y", 5)] }, f("z", 10)] };
  const p = prune(t, "D:\\a\\x");
  expect([p.size, p.files, p.kids[0].size, p.kids[0].kids.length]).toEqual([15, 2, 5, 1]);
  expect(prune(t, "D:\\nada")).toBe(t);
  expect(join("D:\\", "a")).toBe("D:\\a");
  expect(join("D:\\a", "b")).toBe("D:\\a\\b");
});
