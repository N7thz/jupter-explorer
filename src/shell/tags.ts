// Etiquetas coloridas (estilo Finder): por caminho, no armazenamento local do app (não mexem no arquivo).
// shortcut: guarda no localStorage do WebView (~5 MB, dezenas de milhares de itens); se crescer além disso, mover para um arquivo no Rust.
import { listen } from "@tauri-apps/api/event";
import { fileIds, findMoved } from "../api/tags";
import { load, save } from "./store";

export const COLORS = ["vermelho", "laranja", "amarelo", "verde", "azul", "roxo", "cinza"] as const;
export type Color = (typeof COLORS)[number];
export const HEX: Record<Color, string> = {
  vermelho: "#EF5B5B", laranja: "#F0913A", amarelo: "#E8C547", verde: "#4CC38A", azul: "#4C8DF0", roxo: "#A97BF5", cinza: "#9A96A8",
};

/** id: id NTFS do arquivo (src-tauri/src/tagid.rs), para achar o item movido por fora do app */
type Entry = { path: string; c: Color[]; dir: boolean; id?: string };
export type TagState = { names: Partial<Record<Color, string>>; items: Record<string, Entry> };

const key = (p: string) => p.replace(/\\+$/, "").toLowerCase();
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export const nameOf = (s: TagState, c: Color) => s.names[c] || cap(c);
/** "vermelho" ou o nome que a pessoa deu à cor (sem acento nem maiúscula). */
export const colorByName = (s: TagState, name: string): Color | undefined => {
  const n = norm(name);
  return COLORS.find((c) => c === n || norm(nameOf(s, c)) === n);
};
export const tagsOf = (s: TagState, path: string): Color[] => s.items[key(path)]?.c ?? [];
export const withColor = (s: TagState, c: Color) => Object.values(s.items).filter((e) => e.c.includes(c));

/** Liga a cor em todos; se todos já tinham, tira de todos. */
export function toggle(s: TagState, list: { path: string; isDir: boolean }[], c: Color): TagState {
  const all = list.every((it) => tagsOf(s, it.path).includes(c));
  const items = { ...s.items };
  for (const it of list) {
    const cur = tagsOf(s, it.path).filter((x) => x !== c);
    const next = all ? cur : COLORS.filter((x) => x === c || cur.includes(x));
    if (next.length) items[key(it.path)] = { ...items[key(it.path)], path: it.path, c: next, dir: it.isDir };
    else delete items[key(it.path)];
  }
  return { ...s, items };
}

/** Renomear/mover pelo app: a etiqueta vai junto (e a dos itens de dentro, quando é pasta). */
export function moved(s: TagState, pairs: { from: string; to: string }[]): TagState {
  let items = s.items;
  for (const { from, to } of pairs) {
    if (!from || !to) continue;
    const f = key(from);
    const hit = Object.keys(items).filter((k) => k === f || k.startsWith(`${f}\\`));
    if (!hit.length) continue;
    items = { ...items };
    for (const k of hit) {
      const e = items[k];
      delete items[k];
      const path = to.replace(/\\+$/, "") + e.path.slice(f.length);
      items[key(path)] = { ...e, path };
    }
  }
  return items === s.items ? s : { ...s, items };
}

/** Guarda o id de cada caminho que ainda está etiquetado. */
export function withIds(s: TagState, paths: string[], ids: (string | null)[]): TagState {
  const items = { ...s.items };
  paths.forEach((p, i) => { const e = items[key(p)]; if (e && ids[i]) items[key(p)] = { ...e, id: ids[i]! }; });
  return { ...s, items };
}

// estado único do app; outras janelas avisam pelo evento "storage"
let state: TagState = load<TagState>("tags", { names: {}, items: {} });
const subs = new Set<() => void>();
const set = (next: TagState) => {
  if (next === state) return;
  state = next;
  save("tags", state);
  subs.forEach((f) => f());
};
if (typeof window !== "undefined") window.addEventListener("storage", (e) => {
  if (e.key !== "jupter.tags") return;
  state = load<TagState>("tags", state);
  subs.forEach((f) => f());
});

// renomeado por fora do app na pasta aberta (watch.rs): a etiqueta vai junto. Renomear pelo app também chega aqui e não acha mais nada.
// shortcut: só vale com o app aberto e dentro da pasta observada; mover para outra pasta (ou renomear com o app fechado) ainda perde a etiqueta.
if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window)
  listen<{ from: string; to: string }>("item-renamed", (e) => set(moved(state, [e.payload]))).catch(() => {});

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** Busca o id dos itens etiquetados que ainda não têm. */
const fillIds = async () => {
  const paths = Object.values(state.items).filter((e) => !e.id).map((e) => e.path);
  if (!isTauri || !paths.length) return;
  const ids = await fileIds(paths).catch(() => []);
  if (ids.some(Boolean)) set(withIds(state, paths, ids));
};
fillIds(); // etiquetas de antes do id

export const tags = {
  get: () => state,
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  toggle: (list: { path: string; isDir: boolean }[], c: Color) => { set(toggle(state, list, c)); fillIds(); },
  /** Itens etiquetados que sumiram do caminho salvo: acha o novo pelo id (movido ou renomeado por fora, mesmo com o app fechado). Devolve antigo → novo. */
  heal: async (paths: string[]): Promise<Map<string, string>> => {
    const list = paths.map((p) => state.items[key(p)]).filter((e): e is Entry => !!e?.id);
    const found = isTauri && list.length ? await findMoved(list.map((e) => [e.path, e.id!])).catch(() => []) : [];
    const pairs = list.map((e, i) => ({ from: e.path, to: found[i] ?? "" })).filter((p) => p.to);
    if (pairs.length) set(moved(state, pairs));
    return new Map(pairs.map((p) => [key(p.from), p.to]));
  },
  moved: (pairs: { from: string; to: string }[]) => set(moved(state, pairs)),
  rename: (c: Color, name: string) => set({ ...state, names: { ...state.names, [c]: name.trim() || undefined } }),
};
