import { expect, test } from "bun:test";
import { foldersOf, type Rule, ruleFor, ruleProblem } from "./rules-logic";

const r = (o: Partial<Rule> = {}): Rule => ({ id: "1", on: true, folder: "C:\\Baixados\\", exts: "pdf, .docx", text: "", dest: "D:\\Doc", ...o });

test("casa pasta, extensão e nome", () => {
  const nota = r({ id: "2", text: "Orçamento" });
  expect(ruleFor([nota, r()], "c:\\baixados\\ORCAMENTO 3.PDF")?.id).toBe("2");
  expect(ruleFor([nota, r()], "C:\\Baixados\\x.docx")?.id).toBe("1");
  expect(ruleFor([r()], "C:\\Baixados\\sub\\x.pdf")).toBeUndefined();
  expect(ruleFor([r()], "C:\\Baixados\\x.zip")).toBeUndefined();
  expect(ruleFor([r({ on: false })], "C:\\Baixados\\x.pdf")).toBeUndefined();
  expect(ruleFor([r({ exts: "*" })], "C:\\Baixados\\semext")?.id).toBe("1");
});
test("valida", () => {
  expect(ruleProblem(r())).toBeNull();
  expect(ruleProblem(r({ dest: "c:\\baixados" }))).toContain("mesma");
  expect(ruleProblem(r({ dest: "Doc" }))).not.toBeNull();
  expect(ruleProblem(r({ exts: " " }))).not.toBeNull();
});
test("pastas a observar, sem repetir", () => expect(foldersOf([r(), r({ folder: "c:\\baixados" }), r({ folder: "E:\\", on: false })])).toEqual(["c:\\baixados"]));
