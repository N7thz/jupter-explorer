import { expect, test } from "bun:test";
import { colorByName, moved, tagsOf, type TagState, toggle, withIds } from "./tags";

const empty: TagState = { names: {}, items: {} };

test("toggle liga em todos e desliga quando todos já têm", () => {
  let s = toggle(empty, [{ path: "C:\\a.txt", isDir: false }], "azul");
  s = toggle(s, [{ path: "C:\\a.txt", isDir: false }, { path: "C:\\b.txt", isDir: false }], "azul");
  expect(tagsOf(s, "c:\\B.TXT")).toEqual(["azul"]);
  s = toggle(s, [{ path: "C:\\a.txt", isDir: false }, { path: "C:\\b.txt", isDir: false }], "azul");
  expect(Object.keys(s.items)).toEqual([]);
});

test("cores ficam na ordem fixa", () => {
  let s = toggle(empty, [{ path: "C:\\a", isDir: true }], "roxo");
  s = toggle(s, [{ path: "C:\\a", isDir: true }], "vermelho");
  expect(tagsOf(s, "C:\\a")).toEqual(["vermelho", "roxo"]);
});

test("moved leva a etiqueta e as de dentro da pasta", () => {
  let s = toggle(empty, [{ path: "D:\\fotos", isDir: true }, { path: "D:\\fotos\\x.jpg", isDir: false }, { path: "D:\\fotos2\\y.jpg", isDir: false }], "verde");
  s = moved(s, [{ from: "D:\\Fotos", to: "E:\\arquivo\\fotos" }]);
  expect(tagsOf(s, "E:\\arquivo\\fotos")).toEqual(["verde"]);
  expect(s.items["e:\\arquivo\\fotos\\x.jpg"].path).toBe("E:\\arquivo\\fotos\\x.jpg");
  expect(tagsOf(s, "D:\\fotos2\\y.jpg")).toEqual(["verde"]); // prefixo parecido não conta
  expect(tagsOf(s, "D:\\fotos")).toEqual([]);
});

test("colorByName aceita a cor ou o nome dado, sem acento", () => {
  const s: TagState = { names: { azul: "Família" }, items: {} };
  expect(colorByName(s, "AZUL")).toBe("azul");
  expect(colorByName(s, "familia")).toBe("azul");
  expect(colorByName(s, "rosa")).toBeUndefined();
});

test("id do arquivo fica na etiqueta ao trocar cor e ao mover", () => {
  let s = toggle(empty, [{ path: "C:\\a.txt", isDir: false }], "azul");
  s = withIds(s, ["C:\\a.txt", "C:\\sumiu.txt"], ["C:\\|1|42", null]);
  s = toggle(s, [{ path: "C:\\a.txt", isDir: false }], "verde");
  s = moved(s, [{ from: "C:\\a.txt", to: "D:\\b.txt" }]);
  expect(s.items["d:\\b.txt"]).toEqual({ path: "D:\\b.txt", c: ["verde", "azul"], dir: false, id: "C:\\|1|42" });
  expect(Object.keys(s.items)).toEqual(["d:\\b.txt"]);
});
