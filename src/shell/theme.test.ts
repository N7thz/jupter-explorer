import { expect, test } from "bun:test";
import { choose, contrast, copyOf, fromFile, fromOld, legible, problemOf, READY, removeTheme, saveTheme, sideOf, themeFor, type Themes, toFile, varsOf } from "./theme";

const S: Themes = { mode: "system", dark: "jupter", light: "jupter-claro", own: [] };
const by = (id: string) => READY.find((t) => t.id === id)!;

test("temas prontos são legíveis nos três tons de texto e no botão", () => {
  for (const t of READY) {
    const v = varsOf(t);
    expect(problemOf(t)).toBeNull();
    expect(contrast(v["--text-2"], v["--panel"])).toBeGreaterThan(4.5);
    expect(contrast(v["--text-3"], v["--panel"])).toBeGreaterThan(4);
    expect(contrast(v["--accent-text"], v["--accent"])).toBeGreaterThan(3);
  }
});

test("ajustar conserta texto e destaque em fundo escuro, médio e claro", () => {
  for (const bg of ["#101010", "#3A3550", "#808080", "#FFFFFF"]) {
    const t = { ...READY[0], bg, text: bg, accent: bg };
    expect(problemOf(t)).not.toBeNull();
    expect(problemOf(legible(t))).toBeNull();
  }
});

test("salvar usa o tema no lado dele, com nome livre; apagar volta ao Jupter", () => {
  const mine = { ...copyOf(S, by("papel")), accent: "#2F6F4F" };
  expect(mine.name).toBe("Papel (2)");
  let s = saveTheme(S, mine);
  expect([s.light, s.dark, s.mode]).toEqual([mine.id, "jupter", "system"]);
  // clareou para escuro: sai do lado claro
  s = saveTheme(s, { ...mine, bg: "#101010", text: "#EEEEEE" });
  expect(s.own.length).toBe(1);
  expect(themeFor(s, "dark").id).toBe(mine.id);
  expect(themeFor(s, "light").id).toBe("jupter-claro");
  expect(themeFor(removeTheme(s, mine.id), "dark").id).toBe("jupter");
  expect(choose({ ...S, mode: "dark" }, by("nevoa")).mode).toBe("light");
});

test("exportar e importar: ida e volta sem a imagem; lixo é recusado ou corrigido", () => {
  const t = { ...by("grafite"), back: "image" as const, img: "C:\\fotos\\a.jpg" };
  const file = toFile(t);
  expect(file).not.toContain("fotos");
  const back = fromFile(S, file)!;
  expect({ ...back, id: t.id, name: t.name }).toEqual({ ...t, img: "" });
  for (const bad of ["", "null", "[]", '{"bg":"red"}', "{"]) expect(fromFile(S, bad)).toBeNull();
  const odd = fromFile(S, JSON.stringify({ ...t, font: 'x"; } body {', clear: 999, size: "gigante", img: "C:\\x" }))!;
  expect([odd.font, odd.clear, odd.size, odd.img]).toEqual(["Geist", 80, "normal", ""]);
});

test("preferência antiga: padrão vira Jupter; gradiente próprio é mantido", () => {
  expect(fromOld("dark", "soft", ["#7c3aed", "#06B6D4"])).toEqual({ ...S, mode: "dark" });
  const s = fromOld("system", "strong", ["#EC4899", "#F97316"]);
  expect([themeFor(s, "dark").c1, themeFor(s, "light").glow]).toEqual(["#EC4899", "strong"]);
  expect(themeFor(fromOld("system", "off", ["#7C3AED", "#06B6D4"]), "dark").back).toBe("none");
  expect(sideOf(themeFor(s, "light"))).toBe("light");
});
