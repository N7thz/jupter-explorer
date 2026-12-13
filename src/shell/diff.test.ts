import { expect, test } from "bun:test";
import { collapse, diffLines } from "./diff";

test("diff por linhas", () => {
  expect(diffLines("a\nb\nc", "a\nx\nc")).toEqual([
    { op: " ", text: "a" }, { op: "-", text: "b" }, { op: "+", text: "x" }, { op: " ", text: "c" },
  ]);
  expect(diffLines("a\r\nb", "a\nb")!.every((l) => l.op === " ")).toBe(true);
  expect(diffLines("a", "a\nb")).toEqual([{ op: " ", text: "a" }, { op: "+", text: "b" }]);
  expect(diffLines("1\n2", "3\n4", 1)).toBeNull();
});

test("esconde trechos iguais longos", () => {
  const a = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
  const out = collapse(diffLines(a, a.replace("l10", "X"))!, 2);
  expect(out.map((l) => l.op).join("")).toBe("…  -+  …");
  expect(out[0]).toEqual({ op: "…", text: "8 linhas iguais", n: 8 });
});
