import { expect, test } from "bun:test";
import { drop, has, put, type Space } from "./workspaces";

const sp = (name: string, p = "C:\\"): Space => ({ name, tabs: { paths: [p], active: 0 }, dual: null });

test("salvar com o mesmo nome substitui, sem ligar para maiúsculas", () => {
  const l = put(put([], sp("Obra")), sp("  obra ", "D:\\"));
  expect(l).toEqual([sp("obra", "D:\\")]);
  expect(has(l, "OBRA ")).toBe(true);
  expect(drop(l, "Obra")).toEqual([]);
});
test("ficam em ordem de nome", () => expect(put(put([], sp("b")), sp("Á")).map((s) => s.name)).toEqual(["Á", "b"]));
