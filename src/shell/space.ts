// Lógica pura de "Analisar espaço" e "Duplicados": layout do mapa e escolha do que manter.

export type Rect = { x: number; y: number; w: number; h: number };

/** Mapa "squarified" (Bruls et al.): retângulos com área proporcional ao valor, o mais quadrados possível.
 *  `values` em ordem decrescente; zeros ficam com área 0. */
export function squarify(values: number[], box: Rect): Rect[] {
  const out: Rect[] = values.map(() => ({ x: box.x, y: box.y, w: 0, h: 0 }));
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || box.w <= 0 || box.h <= 0) return out;
  const scale = (box.w * box.h) / total;
  let { x, y, w, h } = box;
  let i = 0;
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0);
    const max = Math.max(...row), min = Math.min(...row);
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  while (i < values.length && values[i] > 0) {
    const side = Math.min(w, h);
    const row = [values[i] * scale];
    let j = i + 1;
    while (j < values.length && values[j] > 0 && worst([...row, values[j] * scale], side) <= worst(row, side)) row.push(values[j++] * scale);
    const s = row.reduce((a, b) => a + b, 0);
    const thick = s / side;
    let off = 0;
    row.forEach((a, k) => {
      const len = a / thick;
      out[i + k] = w >= h ? { x, y: y + off, w: thick, h: len } : { x: x + off, y, w: len, h: thick };
      off += len;
    });
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    i = j;
  }
  return out;
}

export type Copy = { path: string; modified: number };
export type Group = { size: number; files: Copy[] };
export type Keep = "oldest" | "newest" | "path";

/** Qual cópia de cada grupo fica: a mais antiga, a mais nova ou a primeira dentro de `under`
 *  (nenhuma dentro: fica a mais antiga, para nunca marcar o grupo inteiro). Devolve as outras. */
export function autoMark(groups: Group[], keep: Keep, under = ""): Set<string> {
  const pre = under.toLowerCase().replace(/\\?$/, "\\");
  const marked = new Set<string>();
  for (const g of groups) {
    const byAge = [...g.files].sort((a, b) => a.modified - b.modified || a.path.localeCompare(b.path));
    const kept = keep === "newest" ? byAge[byAge.length - 1]
      : keep === "path" ? byAge.find((c) => under && c.path.toLowerCase().startsWith(pre)) ?? byAge[0]
      : byAge[0];
    for (const c of g.files) if (c !== kept) marked.add(c.path);
  }
  return marked;
}

/** Tira dos grupos os caminhos que saíram; grupo com menos de 2 some. */
export const without = (groups: Group[], gone: Set<string>): Group[] =>
  groups.map((g) => ({ ...g, files: g.files.filter((c) => !gone.has(c.path)) })).filter((g) => g.files.length > 1);

/** Caminho de um filho: "D:\" + "x" = "D:\x"; "D:\a" + "x" = "D:\a\x". */
export const join = (dir: string, name: string) => (dir.endsWith("\\") ? dir + name : `${dir}\\${name}`);

type Sized = { name: string; size: number; files: number; kids: Sized[] };
/** Tira da árvore (raiz com o caminho como nome) o item que foi para a Lixeira, descontando o tamanho
 *  de cada pasta acima. Devolve uma árvore nova; caminho fora dela devolve a mesma. */
export function prune<T extends Sized>(root: T, path: string): T {
  const rel = path.slice(root.name.length).replace(/^\\/, "");
  if (!path.toLowerCase().startsWith(root.name.toLowerCase()) || !rel) return root;
  const go = (n: T, parts: string[]): [T, number, number] | null => {
    const i = n.kids.findIndex((k) => k.name.toLowerCase() === parts[0].toLowerCase());
    if (i < 0) return null;
    const k = n.kids[i] as T;
    const r: [T | null, number, number] | null = parts.length === 1 ? [null, k.size, k.files] : go(k, parts.slice(1));
    if (!r) return null;
    const [nk, size, files] = r;
    const kids = nk ? n.kids.map((x, j) => (j === i ? nk : x)) : n.kids.filter((_, j) => j !== i);
    return [{ ...n, kids, size: n.size - size, files: n.files - files }, size, files];
  };
  return go(root, rel.split("\\"))?.[0] ?? root;
}
