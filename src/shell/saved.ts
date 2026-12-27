// Buscas salvas (pastas inteligentes) e as pastas virtuais "busca:<nome>" e "etiqueta:<cor>" que as abas abrem.
import { fileInfo } from "../api/preview";
import { type Hit, search, type SearchOpts } from "../api/search";
import { extsOf, formatDate, type Item, kindOf } from "./folder";
import { type Query, parseQuery } from "./searchQuery";
import { load, save } from "./store";
import { colorByName, tags, type TagState, withColor } from "./tags";

export const FILTERS: { label: string; exts: string[] }[] = [
  { label: "Tudo", exts: [] },
  { label: "Imagens", exts: extsOf("image") },
  { label: "Vídeos", exts: extsOf("video") },
  { label: "Documentos", exts: extsOf("pdf", "doc", "sheet", "text") },
  { label: "Código", exts: extsOf("code") },
  { label: "Pastas", exts: ["<dir>"] },
];

/** O que o Ctrl+K tinha na hora de salvar: texto com filtros, chip de tipo e disco. */
export type Saved = { name: string; query: string; filter: number; disk: string };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

/** ext: digitado vale no lugar do chip de tipo */
export const typesOf = (q: Query, filter: number) => (q.exts.length ? q.exts : FILTERS[filter]?.exts ?? []);

export const optsOf = (q: Query, filter: number, disk: string, limit: number): SearchOpts =>
  ({ query: q.text, limit, exts: typesOf(q, filter), drives: disk ? [disk] : [], minSize: q.minSize, maxSize: q.maxSize, modifiedAfter: q.modifiedAfter, content: q.content });

/** Com `etiqueta:` a busca sai das etiquetas (poucos itens) em vez do índice; null quando não há etiqueta. */
export function tagHits(s: TagState, q: Query, types: string[]): Hit[] | null {
  if (!q.tags.length) return null;
  const colors = q.tags.map((t) => colorByName(s, t));
  if (colors.some((c) => !c)) return [];
  const terms = norm(q.text).split(/\s+/).filter(Boolean);
  let list = withColor(s, colors[0]!).filter((e) => colors.every((c) => e.c.includes(c!)));
  list = list.filter((e) => {
    const name = norm(e.path.split("\\").pop() ?? e.path);
    // como no índice: termo com "\" casa no caminho
    return terms.every((t) => (t.includes("\\") ? norm(e.path) : name).includes(t))
      && (!types.length || (e.dir ? types.includes("<dir>") : types.includes(extOfName(e.path))));
  });
  return list.map((e) => ({ path: e.path, name: e.path.split("\\").pop() ?? e.path, isDir: e.dir, size: null, modified: null }));
}

let saved: Saved[] = load<Saved[]>("savedSearches", []);
const subs = new Set<() => void>();
const set = (next: Saved[]) => { saved = next; save("savedSearches", saved); subs.forEach((f) => f()); };
const same = (a: string, b: string) => norm(a.trim()) === norm(b.trim());
if (typeof window !== "undefined") window.addEventListener("storage", (e) => {
  if (e.key !== "jupter.savedSearches") return;
  saved = load<Saved[]>("savedSearches", saved);
  subs.forEach((f) => f());
});

export const searches = {
  get: () => saved,
  subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
  /** mesmo nome substitui a anterior */
  add: (s: Saved) => set([...saved.filter((x) => !same(x.name, s.name)), { ...s, name: s.name.trim() }]),
  remove: (name: string) => set(saved.filter((x) => !same(x.name, name))),
};

export const savedPath = (name: string) => `busca:${name}`;
export const tagPath = (color: string) => `etiqueta:${color}`;
/** "busca:Fotos grandes" → { kind: "busca", name: "Fotos grandes" } */
export function virtualOf(path: string): { kind: "busca" | "etiqueta"; name: string } | null {
  const m = /^(busca|etiqueta):(.+?)\\*$/i.exec(path);
  return m ? { kind: m[1].toLowerCase() as "busca" | "etiqueta", name: m[2] } : null;
}

const toItem = (h: Hit): Item => {
  const ext = h.isDir ? "" : extOfName(h.name);
  return { name: h.name, path: h.path, kind: kindOf(h.isDir, ext), modified: formatDate(h.modified), mtime: h.modified ?? 0, size: h.size ?? 0, isDir: h.isDir, ext };
};

const LIMIT = 1000;

/** Itens de uma pasta virtual. Rejeita com string pt-BR, como o list_dir. */
export async function listVirtual(path: string): Promise<Item[]> {
  const v = virtualOf(path)!;
  let q: Query, hits: Hit[];
  if (v.kind === "etiqueta") {
    const c = colorByName(tags.get(), v.name);
    if (!c) throw `A pasta não existe mais: não há etiqueta “${v.name}”.`;
    q = parseQuery("");
    hits = tagHits(tags.get(), { ...q, tags: [c] }, [])!;
  } else {
    const s = saved.find((x) => same(x.name, v.name));
    if (!s) throw `A pasta não existe mais: a busca salva “${v.name}” foi apagada.`;
    q = parseQuery(s.query);
    hits = tagHits(tags.get(), q, typesOf(q, s.filter)) ?? (q.text || q.content ? (await search(optsOf(q, s.filter, s.disk, LIMIT))).hits : []);
  }
  return (await withMeta(hits, q)).map(toItem);
}

/** Itens das etiquetas não trazem tamanho/data: acha os movidos por fora, lê do disco, some com o que não existe mais e aplica os filtros de tamanho e data. */
export async function withMeta(hits: Hit[], q: Query): Promise<Hit[]> {
  const to = await tags.heal(hits.filter((h) => h.modified == null).map((h) => h.path));
  hits = hits.map((h) => { const p = to.get(h.path.toLowerCase()); return p ? { ...h, path: p, name: p.split("\\").pop() ?? p } : h; });
  const full = await Promise.all(hits.map(async (h) => {
    if (h.modified != null) return h;
    try { const i = await fileInfo(h.path); return { ...h, size: h.isDir ? null : i.size, modified: i.modified }; } catch { return null; }
  }));
  return full.filter((h): h is Hit => !!h
    && (q.minSize == null || (h.size ?? -1) >= q.minSize) && (q.maxSize == null || (!h.isDir && (h.size ?? Infinity) <= q.maxSize))
    && (q.modifiedAfter == null || (h.modified ?? 0) >= q.modifiedAfter));
}
