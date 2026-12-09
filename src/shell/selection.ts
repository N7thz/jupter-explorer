// Seleção da lista no modelo do Explorer: cursor (onde o teclado está), âncora (início do Shift) e marcados.
// Guarda caminhos, não índices, para sobreviver a reordenar e filtrar.

export type Selection = { cursor: string | null; anchor: string | null; marked: ReadonlySet<string> };
export type Mods = { shift?: boolean; ctrl?: boolean };

export const emptySelection: Selection = { cursor: null, anchor: null, marked: new Set() };

/** Seleciona só um item. */
export const single = (path: string | null): Selection =>
  ({ cursor: path, anchor: path, marked: new Set(path ? [path] : []) });

function range(paths: string[], from: string | null, to: string): Set<string> {
  const a = from ? paths.indexOf(from) : -1;
  const b = paths.indexOf(to);
  if (a < 0) return new Set([to]);
  const [lo, hi] = a < b ? [a, b] : [b, a];
  return new Set(paths.slice(lo, hi + 1));
}

/** Clique ou movimento até `path`, com Shift e/ou Ctrl. */
export function pick(sel: Selection, paths: string[], path: string, { shift, ctrl }: Mods = {}): Selection {
  if (shift) {
    const r = range(paths, sel.anchor, path);
    if (ctrl) sel.marked.forEach((p) => r.add(p));
    return { cursor: path, anchor: sel.anchor ?? path, marked: r };
  }
  if (ctrl) {
    const m = new Set(sel.marked);
    if (m.has(path)) m.delete(path); else m.add(path);
    return { cursor: path, anchor: path, marked: m };
  }
  return single(path);
}

/** Ctrl+seta: move só o cursor, sem mudar o que está marcado. */
export const moveCursor = (sel: Selection, path: string): Selection => ({ ...sel, cursor: path });

export const selectAll = (sel: Selection, paths: string[]): Selection =>
  ({ cursor: sel.cursor ?? paths[0] ?? null, anchor: sel.anchor ?? paths[0] ?? null, marked: new Set(paths) });

/** Remove da seleção o que não está mais na lista (filtro, arquivo apagado). */
export function keepOnly(sel: Selection, paths: string[]): Selection {
  const have = new Set(paths);
  const marked = new Set([...sel.marked].filter((p) => have.has(p)));
  const cursor = sel.cursor && have.has(sel.cursor) ? sel.cursor : paths[0] ?? null;
  if (marked.size === sel.marked.size && cursor === sel.cursor) return sel;
  return { cursor, anchor: sel.anchor && have.has(sel.anchor) ? sel.anchor : cursor, marked };
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Filtro da pasta: ignora maiúsculas e acentos ("relatorio" acha "Relatório"). */
export function filterByName<T extends { name: string }>(items: T[], query: string): T[] {
  const q = fold(query.trim());
  return q ? items.filter((it) => fold(it.name).includes(q)) : items;
}
