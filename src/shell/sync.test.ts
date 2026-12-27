import { expect, test } from "bun:test";
import { type Diff, older, steps, target } from "./sync";

const s = (modified: number) => ({ size: 1, modified });
const d = (rel: string, left: number | null, right: number | null, clash = false): Diff => ({ rel, dir: false, left: left == null ? null : s(left), right: right == null ? null : s(right), clash });

test("sentido de cada item", () => {
  expect([d("a", 1, null), d("a", null, 1), d("a", 1, 2), d("a", 1, 2, true)].map((x) => target(x, "right"))).toEqual(["right", null, "right", null]);
  expect([d("a", 1, null), d("a", null, 1), d("a", 1, 2), d("a", 3, 2), d("a", 2, 2)].map((x) => target(x, "both"))).toEqual(["right", "left", "left", "right", null]);
});
test("avisa quando o mais velho cobre o mais novo", () => {
  expect(older(d("a", 1, 2), "right")).toBe(true);
  expect(older(d("a", 1, 2), "left")).toBe(false);
  expect(older(d("a", 1, null), "right")).toBe(false);
});
test("agrupa por pasta de destino e marca o que é substituído", () => {
  expect(steps([d("x\\a", 2, 1), d("x\\b", 1, null), d("c", null, 1)], "both", "C:\\e", "D:\\")).toEqual([
    { dest: "D:\\x", paths: ["C:\\e\\x\\a", "C:\\e\\x\\b"], replace: ["D:\\x\\a"] },
    { dest: "C:\\e", paths: ["D:\\c"], replace: [] },
  ]);
});
