import { expect, test } from "bun:test";
import { sameFolder } from "./shellmenu";

test("itens da mesma pasta", () => {
  expect(sameFolder(["C:\\a\\x.txt", "c:\\A\\y.txt"])).toBe(true);
  expect(sameFolder(["C:\\a\\x.txt", "C:\\b\\y.txt"])).toBe(false);
  expect(sameFolder([])).toBe(false);
});
