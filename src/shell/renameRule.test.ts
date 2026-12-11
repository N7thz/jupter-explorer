import { expect, test } from "bun:test";
import { applyRule, batchProblem, nameProblem } from "./renameRule";

const it = (name: string, isDir = false) => ({ name, isDir });

test("nomes inválidos", () => {
  expect(nameProblem("foto.jpg")).toBeNull();
  expect(nameProblem("a/b")).not.toBeNull();
  expect(nameProblem("CON.txt")).not.toBeNull();
  expect(nameProblem("fim.")).not.toBeNull();
  expect(nameProblem("  ")).not.toBeNull();
});

test("substituir não mexe na extensão", () => {
  expect(applyRule([it("IMG_001.jpg"), it("img_002.JPG")], { mode: "replace", find: "img_", with: "Viagem " }))
    .toEqual(["Viagem 001.jpg", "Viagem 002.JPG"]);
  expect(applyRule([it("a.b.jpg")], { mode: "replace", find: "jpg", with: "x" })).toEqual(["a.b.jpg"]);
});

test("numerar com zeros e pastas sem extensão", () => {
  const names = applyRule(Array.from({ length: 12 }, (_, i) => it(`f${i}.png`)), { mode: "number", base: "Casa", start: 1 });
  expect(names[0]).toBe("Casa 01.png");
  expect(names[11]).toBe("Casa 12.png");
  expect(applyRule([it("v1.2", true)], { mode: "number", base: "Pasta", start: 1 })).toEqual(["Pasta 1"]);
});

test("lote com nomes repetidos", () => {
  expect(batchProblem(["a.txt", "A.TXT"])).not.toBeNull();
  expect(batchProblem(["a.txt", "b.txt"])).toBeNull();
});
