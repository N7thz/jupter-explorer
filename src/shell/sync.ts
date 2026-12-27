// Comparar pastas: o que copiar de cada lado. Só copia; nunca apaga (o substituído vai para a Lixeira).
import { join } from "./space";

export type Side = { size: number; modified: number };
export type Diff = { rel: string; dir: boolean; left: Side | null; right: Side | null; clash: boolean };
/** right: atualiza a pasta da direita com a da esquerda; both: cada item vai do mais novo para o mais velho */
export type Way = "right" | "left" | "both";

/** Para onde o item vai nesse modo; null se não há o que copiar. */
export function target(d: Diff, way: Way): "right" | "left" | null {
  if (d.clash) return null;
  if (!d.left) return way === "right" ? null : "left";
  if (!d.right) return way === "left" ? null : "right";
  if (way !== "both") return way;
  return d.left.modified === d.right.modified ? null : d.left.modified > d.right.modified ? "right" : "left";
}

/** Vai trocar um arquivo mais novo por um mais velho? */
export const older = (d: Diff, to: "right" | "left") => !!d.left && !!d.right && (to === "right" ? d.left.modified < d.right.modified : d.right.modified < d.left.modified);

export type Step = { dest: string; paths: string[]; replace: string[] };
/** Cópias agrupadas pela pasta de destino. */
export function steps(list: Diff[], way: Way, left: string, right: string): Step[] {
  const by = new Map<string, Step>();
  for (const d of list) {
    const to = target(d, way);
    if (!to) continue;
    const [from, base] = to === "right" ? [left, right] : [right, left];
    const at = d.rel.lastIndexOf("\\");
    const dest = at < 0 ? base : join(base, d.rel.slice(0, at));
    const s = by.get(dest) ?? { dest, paths: [], replace: [] };
    s.paths.push(join(from, d.rel));
    if (d.left && d.right) s.replace.push(join(base, d.rel));
    by.set(dest, s);
  }
  return [...by.values()];
}
