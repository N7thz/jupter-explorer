import { expect, test } from "bun:test";
import { blocker, entry, HISTORY_MAX, itemsOf, lastUndoable, push, redoBlocker, type Entry } from "./history";

const fs = (have: string[], bin: string[] = []) => ({
  exists: async (p: string) => have.includes(p),
  inBin: async (ps: string[]) => ps.filter((p) => bin.includes(p)).length,
});

test("guarda só as últimas 50", () => {
  let list: Entry[] = [];
  for (let i = 0; i < HISTORY_MAX + 5; i++) list = push(list, entry(`op ${i}`, []));
  expect(list.length).toBe(HISTORY_MAX);
  expect(list[0].title).toBe("op 5");
});

test("Ctrl+Z pega a mais nova ainda desfazível", () => {
  const a = entry("a", [], { kind: "copy", made: ["C:\\x"] });
  const b = { ...entry("b", [], { kind: "copy", made: ["C:\\y"] }), undone: true };
  const c = entry("c", []);
  expect(lastUndoable([a, b, c])?.title).toBe("a");
});

test("renomear: precisa do item no nome novo e do nome antigo livre", async () => {
  const u = { kind: "rename" as const, pairs: [{ from: "C:\\d\\a.txt", to: "C:\\d\\b.txt" }] };
  const f = fs(["C:\\d\\b.txt"]);
  expect(await blocker(u, f.exists, f.inBin)).toBeNull();
  const g = fs([]);
  expect(await blocker(u, g.exists, g.inBin)).toContain("não está mais");
  const h = fs(["C:\\d\\b.txt", "C:\\d\\a.txt"]);
  expect(await blocker(u, h.exists, h.inBin)).toContain("Já existe");
  // só trocou maiúsculas: o antigo "existe" porque é o mesmo arquivo
  const v = { kind: "rename" as const, pairs: [{ from: "C:\\d\\a.txt", to: "C:\\d\\A.txt" }] };
  const k = fs(["C:\\d\\A.txt", "C:\\d\\a.txt"]);
  expect(await blocker(v, k.exists, k.inBin)).toBeNull();
});

test("Lixeira: precisa estar lá ainda", async () => {
  const u = { kind: "trash" as const, paths: ["C:\\a"] };
  const f = fs([], ["C:\\a"]);
  expect(await blocker(u, f.exists, f.inBin)).toBeNull();
  const g = fs([], []);
  expect(await blocker(u, g.exists, g.inBin)).toContain("Lixeira");
});

test("itens de um grupo", () => {
  expect(itemsOf({ kind: "group", list: [{ kind: "copy", made: ["a"] }, { kind: "trash", paths: ["b"] }] })).toEqual(["a", "b"]);
});

test("refazer: confere o contrário do que o desfazer deixou", async () => {
  const mv = { kind: "move" as const, pairs: [{ from: "C:\\a\\x", to: "C:\\b\\x" }] };
  const ok = fs(["C:\\a\\x"]);
  expect(await redoBlocker(mv, ok.exists, ok.inBin)).toBeNull();
  const busy = fs(["C:\\a\\x", "C:\\b\\x"]);
  expect(await redoBlocker(mv, busy.exists, busy.inBin)).toContain("Já existe");
  // substituir: o antigo voltou para o lugar da cópia, e isso não impede
  const rep = { kind: "replace" as const, ids: ["1"], paths: ["C:\\b\\x"], inner: { kind: "copy" as const, made: ["C:\\b\\x"] } };
  const back = fs(["C:\\b\\x"], ["C:\\b\\x"]);
  expect(await redoBlocker(rep, back.exists, back.inBin)).toBeNull();
  const gone = fs(["C:\\b\\x"]);
  expect(await redoBlocker(rep, gone.exists, gone.inBin)).toContain("Lixeira");
});
