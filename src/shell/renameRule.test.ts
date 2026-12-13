import { expect, test } from "bun:test";
import { applyRule, batchProblem, nameProblem, repeated, ruleProblem } from "./renameRule";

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

test("regex com grupos", () => {
  expect(applyRule([it("IMG_2024_05.jpg")], { mode: "replace", find: "IMG_(\\d+)_(\\d+)", with: "$2-$1", regex: true })).toEqual(["05-2024.jpg"]);
  expect(ruleProblem({ mode: "replace", find: "(", with: "", regex: true })).not.toBeNull();
  expect(applyRule([it("a(.txt")], { mode: "replace", find: "(", with: "x", regex: true })).toEqual(["a(.txt"]);
  expect(applyRule([it("a(.txt")], { mode: "replace", find: "(", with: "x" })).toEqual(["ax.txt"]);
});

test("data da foto em formato escolhido", () => {
  const ms = new Date(2024, 0, 2, 3, 4, 5).getTime();
  expect(applyRule([it("x.jpg")], { mode: "date", format: "AAAA-MM-DD HH.mm.ss", keep: false }, [ms])).toEqual(["2024-01-02 03.04.05.jpg"]);
  expect(applyRule([it("x.jpg")], { mode: "date", format: "DD-MM-AAAA", keep: true }, [ms])).toEqual(["02-01-2024 x.jpg"]);
  expect(applyRule([it("x.jpg")], { mode: "date", format: "AAAA", keep: false }, [])).toEqual(["x.jpg"]);
});

test("maiúsculas e minúsculas", () => {
  expect(applyRule([it("Férias NA praia.JPG")], { mode: "case", to: "lower" })).toEqual(["férias na praia.jpg"]);
  expect(applyRule([it("férias.jpg")], { mode: "case", to: "upper" })).toEqual(["FÉRIAS.JPG"]);
  expect(applyRule([it("FÉRIAS na_praia.JPG")], { mode: "case", to: "title" })).toEqual(["Férias Na_Praia.jpg"]);
});

test("contador com dígitos fixos", () => {
  expect(applyRule([it("a.png"), it("b.png")], { mode: "number", base: "", start: 7, digits: 4 })).toEqual(["0007.png", "0008.png"]);
});

test("nomes repetidos apontados", () => {
  expect([...repeated(["a", "b", "A", "c"])].sort()).toEqual([0, 2]);
});
