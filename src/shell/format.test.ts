/// <reference types="bun" />
import { expect, test } from "bun:test";
import { extOf, formatSize, splitName } from "./format";

test("tamanhos em pt-BR, base 1024", () => {
  expect(formatSize(812)).toBe("812 B");
  expect(formatSize(1536)).toBe("1,5 KB");
  expect(formatSize(1468006)).toBe("1,4 MB");
  expect(formatSize(null)).toBe("—");
});

test("nome longo preserva o fim e a extensão", () => {
  expect(splitName("notas.txt")).toEqual(["notas.txt", ""]);
  const n = "IMG_20261204_181102_Chapada_Diamantina_final_v2.HEIC";
  const [a, b] = splitName(n);
  expect(a + b).toBe(n);
  expect(b.endsWith("final_v2.HEIC")).toBe(true);
});

test("extensão", () => {
  expect(extOf("a.tar.gz")).toBe("GZ");
  expect(extOf("Makefile")).toBe("");
});
