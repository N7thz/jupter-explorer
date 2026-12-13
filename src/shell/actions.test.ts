import { expect, test } from "bun:test";
import { actionProblem, appliesTo, argvFor, splitArgs } from "./actions";

test("divide o comando como o Windows", () => {
  expect(splitArgs('"C:\\Program Files\\x.exe" -a  "b c" ""')).toEqual(["C:\\Program Files\\x.exe", "-a", "b c", ""]);
  expect(splitArgs('a "x ""y"""')).toEqual(["a", 'x "y"']);
});

test("%f e %d entram como um argumento só, sem virar comando", () => {
  const f = 'C:\\p\\a" & calc & ".txt';
  expect(argvFor("notepad.exe %f", f, "C:\\p")).toEqual(["notepad.exe", f]);
  expect(argvFor('tool --out="%d\\saida" %F', "C:\\p\\a b.txt", "C:\\p")).toEqual(["tool", "--out=C:\\p\\saida", "C:\\p\\a b.txt"]);
});

test("para quais itens aparece", () => {
  const a = { id: "1", name: "x", exts: ".JPG, png", cmd: "x" };
  expect(appliesTo(a, { isDir: false, ext: "jpg" })).toBe(true);
  expect(appliesTo(a, { isDir: false, ext: "gif" })).toBe(false);
  expect(appliesTo(a, { isDir: true, ext: "" })).toBe(false);
  expect(appliesTo({ ...a, exts: "pasta" }, { isDir: true, ext: "" })).toBe(true);
  expect(appliesTo({ ...a, exts: "*" }, { isDir: false, ext: "zip" })).toBe(true);
  expect(actionProblem({ ...a, cmd: "  " })).not.toBeNull();
});
