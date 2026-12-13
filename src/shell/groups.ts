import type { Item } from "./folder";
import { KIND_LABEL } from "./icons";

export type GroupBy = "none" | "kind" | "date" | "size";
export const GROUP_LABEL: Record<GroupBy, string> = { none: "Sem grupos", kind: "Tipo", date: "Data de modificação", size: "Tamanho" };

/** Uma linha da lista agrupada: cabeçalho (com a quantidade) ou o índice do item em `items`. */
export type Row = { head: string; count: number } | number;

const DAY = 86_400_000;
const KB = 1024, MB = KB * KB, GB = MB * KB;
// faixas como as do Explorer do Windows
const SIZES: [number, string][] = [[0, "Vazio"], [16 * KB, "Minúsculo (até 16 KB)"], [MB, "Pequeno (16 KB a 1 MB)"], [128 * MB, "Médio (1 a 128 MB)"],
  [GB, "Grande (128 MB a 1 GB)"], [4 * GB, "Enorme (1 a 4 GB)"], [Infinity, "Gigante (mais de 4 GB)"]];
const KINDS = Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[];

/** [ordem do grupo, rótulo]. `now` entra para os testes. */
export function groupOf(it: Item, by: GroupBy, now = Date.now()): [number, string] {
  if (by === "kind") return [KINDS.indexOf(it.kind), it.isDir ? "Pastas" : KIND_LABEL[it.kind]];
  if (by === "size") {
    if (it.isDir) return [-1, "Pastas"];
    const i = SIZES.findIndex(([max]) => it.size <= max);
    return [i, SIZES[i][1]];
  }
  if (by === "date") {
    if (!it.mtime) return [9, "Sem data"];
    const d = new Date(now);
    const today = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const week = today - ((d.getDay() + 6) % 7) * DAY; // semana começa na segunda
    const month = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const lastMonth = new Date(d.getFullYear(), d.getMonth() - 1, 1).getTime();
    const year = new Date(d.getFullYear(), 0, 1).getTime();
    const t = it.mtime;
    if (t >= today + DAY) return [0, "No futuro"];
    if (t >= today) return [1, "Hoje"];
    if (t >= today - DAY) return [2, "Ontem"];
    if (t >= week) return [3, "Esta semana"];
    if (t >= week - 7 * DAY) return [4, "Semana passada"];
    if (t >= month) return [5, "Este mês"];
    if (t >= lastMonth) return [6, "Mês passado"];
    if (t >= year) return [7, "Este ano"];
    return [8, "Mais antigos"];
  }
  return [0, ""];
}

/** Itens já ordenados → mesma ordem dentro de cada grupo, grupos na ordem deles (estável). */
export function groupItems(items: Item[], by: GroupBy, now = Date.now()): Item[] {
  if (by === "none") return items;
  return items.map((it, i) => [groupOf(it, by, now)[0], i, it] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

/** Itens já agrupados (groupItems) → linhas com um cabeçalho antes de cada grupo. */
export function groupRows(items: Item[], by: GroupBy, now = Date.now()): Row[] {
  if (by === "none") return items.map((_, i) => i);
  const rows: Row[] = [];
  let head: { head: string; count: number } | null = null;
  items.forEach((it, i) => {
    const label = groupOf(it, by, now)[1];
    if (head?.head !== label) rows.push((head = { head: label, count: 0 }));
    head.count++;
    rows.push(i);
  });
  return rows;
}

/** Uma fileira da grade: cabeçalho de grupo ou os itens [início, fim) que cabem lado a lado. */
export type GridRow = { head: string; count: number } | [number, number];

/** Linhas da lista (groupRows) → fileiras da grade; cada grupo começa numa fileira nova. */
export function gridRows(lines: Row[], perRow: number): GridRow[] {
  const out: GridRow[] = [];
  let cur: [number, number] | null = null;
  for (const l of lines) {
    if (typeof l !== "number") { out.push(l); cur = null; continue; }
    if (!cur || cur[1] - cur[0] >= perRow) out.push((cur = [l, l]));
    cur[1] = l + 1;
  }
  return out;
}

/** ↑ (-1) ou ↓ (+1) na grade: mesma coluna na fileira de itens anterior/seguinte, pulando cabeçalhos. */
export function gridMove(rows: GridRow[], rowOf: number[], cursor: number, dir: -1 | 1): number {
  const at = rows[rowOf[cursor]];
  if (!Array.isArray(at)) return cursor;
  for (let r = rowOf[cursor] + dir; r >= 0 && r < rows.length; r += dir) {
    const row = rows[r];
    if (Array.isArray(row)) return Math.min(row[0] + cursor - at[0], row[1] - 1);
  }
  return cursor;
}
