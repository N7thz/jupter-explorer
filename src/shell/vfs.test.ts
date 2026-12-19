import { expect, test } from "bun:test";
import { confirmText, isVfs, usesVfs, vfsCrumbs, vfsLabel } from "./vfs";

test("caminho virtual: migalhas e nome legível", () => {
  expect(isVfs("mtp://a/b")).toBe(true);
  expect(isVfs("C:\\x")).toBe(false);
  expect(vfsCrumbs("mtp://Galaxy%20S21/DCIM/Camera")).toEqual([
    ["Galaxy S21", "mtp://Galaxy%20S21/"],
    ["DCIM", "mtp://Galaxy%20S21/DCIM"],
    ["Camera", "mtp://Galaxy%20S21/DCIM/Camera"],
  ]);
  expect(vfsCrumbs("sftp://u%40h/")).toEqual([["u@h", "sftp://u%40h/"]]);
  expect(vfsLabel("%E0%A4%A")).toBe("%E0%A4%A");
});

test("confirmação deixa claro que não há Lixeira", () => {
  expect(confirmText(["a.jpg"], "mtp")).toContain("não tem Lixeira");
  expect(confirmText(["a", "b"], "sftp")).toContain("2 itens no servidor");
});

test("mover que toca aparelho ou servidor vira cópia", () => {
  expect(usesVfs(["C:\\a"], "mtp://d/")).toBe(true);
  expect(usesVfs(["mtp://d/a"], "C:\\x")).toBe(true);
  expect(usesVfs(["C:\\a"], "D:\\")).toBe(false);
});
