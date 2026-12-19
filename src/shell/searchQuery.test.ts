import { expect, test } from "bun:test";
import { commandText, parseQuery, removeToken } from "./searchQuery";

const now = new Date(2026, 11, 10, 15, 30);

test("texto e tamanho", () => {
  const q = parseQuery("relatorio >100mb <=2GB anual", now);
  expect(q.text).toBe("relatorio anual");
  expect(q.minSize).toBe(100 * 1024 ** 2 + 1);
  expect(q.maxSize).toBe(2 * 1024 ** 3);
  expect(q.chips.map((c) => c.label)).toEqual(["> 100 MB", "<= 2 GB"]);
  expect(parseQuery("<1,5kb").maxSize).toBe(1535);
  expect(parseQuery(">=2gb").minSize).toBe(2 * 1024 ** 3);
});

test("ext e modificado", () => {
  const q = parseQuery("foto EXT:.JPG,png modificado:mês", now);
  expect(q.exts).toEqual(["jpg", "png"]);
  expect(q.modifiedAfter).toBe(new Date(2026, 10, 10).getTime());
  expect(parseQuery("modificado:mes", now).modifiedAfter).toBe(q.modifiedAfter!);
  expect(parseQuery("modificado:hoje", now).modifiedAfter).toBe(new Date(2026, 11, 10).getTime());
  expect(parseQuery("modificado:semana", now).modifiedAfter).toBe(new Date(2026, 11, 3).getTime());
});

test("inválidos ficam fora do texto e marcados", () => {
  const q = parseQuery("a >abc ext: modificado:ontem d:\\estudos", now);
  expect(q.text).toBe("a d:\\estudos");
  expect(q.chips.map((c) => c.bad)).toEqual([true, true, true]);
});

test("comando ou filtro", () => {
  expect(commandText(">")).toBe("");
  expect(commandText("> Nova Aba")).toBe("nova aba");
  expect(commandText(">10mb")).toBeNull();
  expect(commandText(">=1gb foto")).toBeNull();
  expect(commandText("foto >1gb")).toBeNull();
  expect(removeToken(" foto  >1gb ext:pdf ", 1)).toBe("foto ext:pdf");
});

test("etiqueta: vira filtro e não entra no texto", () => {
  const q = parseQuery("foto etiqueta:Família");
  expect(q.tags).toEqual(["familia"]);
  expect(q.text).toBe("foto");
  expect(q.chips[0].label).toBe("etiqueta Família");
  expect(parseQuery("etiqueta:").chips[0].bad).toBe(true);
});

test("conteúdo: pega o resto do texto", () => {
  const q = parseQuery("d:\\proj\\ ext:ts conteúdo:use State");
  expect(q.text).toBe("d:\\proj\\");
  expect(q.content).toBe("use State");
  expect(q.chips[q.chips.length - 1]).toEqual({ index: 2, label: "contém “use State”", bad: false, span: 2 });
  expect(removeToken("d:\\proj\\ ext:ts conteudo:use State", 2, 2)).toBe("d:\\proj\\ ext:ts");
  expect(parseQuery("foto conteudo:").chips[0].bad).toBe(true);
});
