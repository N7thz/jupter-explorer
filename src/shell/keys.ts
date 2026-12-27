/** Mapa único dos atalhos do app: padrão de cada um, o que a pessoa trocou (salvo em "keys") e a checagem do teclado. */
import { prefs } from "./store";

/** "app" vale na janela e na lista; "dual" só com dois painéis e passa na frente dos outros. */
type Scope = "app" | "dual";
export type KeyDef = { id: string; label: string; def: string[]; scope?: Scope };

export const KEYS = [
  { id: "search", label: "Buscar e comandos", def: ["Ctrl+K"] },
  { id: "history", label: "Histórico de operações", def: ["Ctrl+Shift+Z"] },
  { id: "settings", label: "Configurações", def: ["Ctrl+,"] },
  { id: "newTab", label: "Nova aba", def: ["Ctrl+T"] },
  { id: "closeTab", label: "Fechar aba", def: ["Ctrl+W"] },
  { id: "nextTab", label: "Próxima aba", def: ["Ctrl+Tab"] },
  { id: "prevTab", label: "Aba anterior", def: ["Ctrl+Shift+Tab"] },
  { id: "back", label: "Voltar", def: ["Alt+ArrowLeft"] },
  { id: "forward", label: "Avançar", def: ["Alt+ArrowRight"] },
  { id: "up", label: "Pasta acima", def: ["Alt+ArrowUp"] },
  { id: "reload", label: "Atualizar a pasta", def: ["F5", "Ctrl+R"] },
  { id: "hidden", label: "Mostrar ou esconder ocultos", def: ["Ctrl+H"] },
  { id: "preview", label: "Mostrar ou esconder a prévia", def: ["Ctrl+P"] },
  { id: "newFolder", label: "Nova pasta", def: ["Ctrl+Shift+N"] },
  { id: "undo", label: "Desfazer a última operação", def: ["Ctrl+Z"] },
  { id: "redo", label: "Refazer o que foi desfeito", def: ["Ctrl+Y"] },
  { id: "filter", label: "Filtrar a pasta", def: ["Ctrl+F"] },
  { id: "address", label: "Digitar um caminho", def: ["Ctrl+L", "Alt+D", "F4"] },
  { id: "selectAll", label: "Selecionar tudo", def: ["Ctrl+A"] },
  { id: "copy", label: "Copiar", def: ["Ctrl+C"] },
  { id: "cut", label: "Recortar", def: ["Ctrl+X"] },
  { id: "paste", label: "Colar", def: ["Ctrl+V"] },
  { id: "rename", label: "Renomear", def: ["F2"] },
  { id: "trash", label: "Mandar para a Lixeira", def: ["Delete"] },
  { id: "dual", label: "Dois painéis", def: ["F3"] },
  { id: "dualCopy", label: "Copiar para o outro painel", def: ["F5"], scope: "dual" },
  { id: "dualMove", label: "Mover para o outro painel", def: ["F6"], scope: "dual" },
  { id: "dualSwap", label: "Trocar de painel", def: ["Tab"], scope: "dual" },
] as const satisfies readonly KeyDef[];
export type KeyId = (typeof KEYS)[number]["id"];

/** Só o que a pessoa mudou: id → combinações. */
export type Custom = Partial<Record<string, string[]>>;
const PREF = "keys";
export const customKeys = () => prefs.get<Custom>(PREF, {});
export const setCustomKeys = (v: Custom) => prefs.set<Custom>(PREF, {}, v);

const byId = new Map<string, KeyDef>(KEYS.map((k) => [k.id, k]));
export const bindingOf = (id: KeyId, c: Custom = customKeys()): string[] => c[id] ?? byId.get(id)!.def;

const MODS = ["Control", "Shift", "Alt", "Meta", "AltGraph"];
/** Combinação da tecla apertada ("Ctrl+Shift+N"), ou null se for só um modificador. */
export function comboOf(e: Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "shiftKey">): string | null {
  if (MODS.includes(e.key)) return null;
  const key = e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", key].filter(Boolean).join("+");
}

/** A tecla apertada é o atalho `id`? */
export const is = (e: KeyboardEvent | React.KeyboardEvent, id: KeyId) => {
  const c = comboOf(e);
  return !!c && bindingOf(id).includes(c);
};

const SHOW: Record<string, string> = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Delete: "Del", Space: "Espaço" };
/** Para mostrar: "Alt+←". */
export const showCombo = (c: string) => c.split("+").map((p) => SHOW[p] ?? p).join("+");
/** Primeira combinação do atalho, para dicas ("Ctrl+T"); undefined se a pessoa tirou todas. */
export const hint = (id: KeyId) => { const b = bindingOf(id); return b.length ? showCombo(b[0]) : undefined; };

/** Quem já usa a combinação no mesmo escopo (fora `id`). */
export function conflictOf(id: KeyId, combo: string, c: Custom = customKeys()): KeyDef | undefined {
  const scope = byId.get(id)!.scope ?? "app";
  return KEYS.find((k) => k.id !== id && ((k as KeyDef).scope ?? "app") === scope && bindingOf(k.id, c).includes(combo));
}

/** Põe `combo` no lugar das combinações de `id` e tira dela de quem a usava no mesmo escopo. */
export function assign(id: KeyId, combo: string, c: Custom = customKeys()): Custom {
  const next: Custom = { ...c, [id]: [combo] };
  const other = conflictOf(id, combo, c);
  if (other) next[other.id] = bindingOf(other.id as KeyId, c).filter((x) => x !== combo);
  return next;
}
