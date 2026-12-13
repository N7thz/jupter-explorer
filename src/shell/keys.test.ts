import { expect, test } from "bun:test";
import { assign, bindingOf, comboOf, conflictOf, showCombo } from "./keys";

const ev = (key: string, m: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}) => ({ key, ctrlKey: !!m.ctrl, altKey: !!m.alt, shiftKey: !!m.shift });

test("combinação da tecla", () => {
  expect(comboOf(ev("n", { ctrl: true, shift: true }))).toBe("Ctrl+Shift+N");
  expect(comboOf(ev("F5"))).toBe("F5");
  expect(comboOf(ev("Control", { ctrl: true }))).toBeNull();
  expect(showCombo("Alt+ArrowLeft")).toBe("Alt+←");
});

test("conflito no mesmo escopo e troca", () => {
  expect(conflictOf("newTab", "Ctrl+X", {})?.id).toBe("cut");
  // F5 com dois painéis copia: escopo diferente de Atualizar, sem conflito
  expect(conflictOf("dualCopy", "F5", {})).toBeUndefined();
  const c = assign("newTab", "Ctrl+X", {});
  expect(bindingOf("newTab", c)).toEqual(["Ctrl+X"]);
  expect(bindingOf("cut", c)).toEqual([]);
  expect(bindingOf("copy", c)).toEqual(["Ctrl+C"]);
});
