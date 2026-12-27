/** Histórico das operações de arquivo: o que dá para desfazer de cada uma e se ainda dá (os arquivos seguem onde ela os deixou). */
import type { Moved } from "../api/fileops";

/** O que dá para desfazer de uma operação concluída. */
export type Undo =
  | { kind: "rename"; pairs: Moved[] }
  | { kind: "trash"; paths: string[] }
  | { kind: "copy"; made: string[] }
  | { kind: "move"; pairs: Moved[] }
  /** colou substituindo: desfaz a cópia/movimento e tira os antigos da Lixeira */
  | { kind: "replace"; inner?: Undo; ids: string[]; paths: string[] }
  /** várias etapas (mesclar pastas): desfaz da última para a primeira */
  | { kind: "group"; list: Undo[] };

export type Entry = { id: number; at: number; title: string; items: string[]; undo?: Undo; undone?: boolean };
export const HISTORY_MAX = 50;

let seq = 0;
export const entry = (title: string, items: string[], undo?: Undo, at = Date.now()): Entry => ({ id: ++seq, at, title, items, undo });
export const push = (list: Entry[], e: Entry) => [...list.slice(-(HISTORY_MAX - 1)), e];
/** O que o Ctrl+Z desfaz: a operação mais nova que ainda tem o que desfazer. */
export const lastUndoable = (list: Entry[]) => [...list].reverse().find((e) => e.undo && !e.undone);

/** Caminhos em que a operação deixou as coisas (para mostrar). */
export function itemsOf(u: Undo | undefined): string[] {
  if (!u) return [];
  if (u.kind === "rename" || u.kind === "move") return u.pairs.map((p) => p.to);
  if (u.kind === "trash") return u.paths;
  if (u.kind === "copy") return u.made;
  if (u.kind === "replace") return itemsOf(u.inner);
  return u.list.flatMap(itemsOf);
}

const nameOf = (p: string) => p.split("\\").pop() || p;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;

/** Refazer o que foi desfeito é, para conferir os arquivos, desfazer a operação contrária. */
export function inverse(u: Undo): Undo {
  if (u.kind === "rename" || u.kind === "move") return { kind: u.kind, pairs: u.pairs.map((p) => ({ from: p.to, to: p.from })) };
  if (u.kind === "trash") return { kind: "copy", made: u.paths };
  if (u.kind === "copy") return { kind: "trash", paths: u.made };
  if (u.kind === "replace") return { ...u, inner: u.inner && inverse(u.inner) };
  return { kind: "group", list: u.list.map(inverse) };
}

/** Motivo de não dar para refazer, ou null. Quem foi substituído está de volta no lugar, e isso não atrapalha: ele sai de novo. */
export function redoBlocker(u: Undo, exists: (p: string) => Promise<boolean>, inBin: (paths: string[]) => Promise<number>): Promise<string | null> {
  const back = new Set((u.kind === "group" ? u.list : [u]).flatMap((x) => (x.kind === "replace" ? x.paths : [])));
  return blocker(inverse(u), async (p) => !back.has(p) && (await exists(p)), inBin);
}

/** Motivo de não dar mais para desfazer, ou null. `exists` diz se o caminho existe; `inBin` quantos desses caminhos estão na Lixeira. */
export async function blocker(u: Undo, exists: (p: string) => Promise<boolean>, inBin: (paths: string[]) => Promise<number>): Promise<string | null> {
  if (u.kind === "group") {
    for (const x of u.list) { const b = await blocker(x, exists, inBin); if (b) return b; }
    return null;
  }
  if (u.kind === "replace") return u.inner ? blocker(u.inner, exists, inBin) : null;
  if (u.kind === "copy") {
    for (const p of u.made) if (!(await exists(p))) return `“${nameOf(p)}” não está mais em ${dirOf(p)}: foi apagado, movido ou renomeado depois.`;
    return null;
  }
  if (u.kind === "trash") {
    for (const p of u.paths) if (await exists(p)) return `Já existe outro “${nameOf(p)}” em ${dirOf(p)}; renomeie ou mova antes de desfazer.`;
    const n = await inBin(u.paths);
    return n < u.paths.length ? `${u.paths.length - n === 1 ? "Um item não está" : `${u.paths.length - n} itens não estão`} mais na Lixeira (esvaziada ou restaurado antes).` : null;
  }
  // renomear e mover: o item tem de estar onde ficou, e o lugar de origem tem de estar livre
  for (const p of u.pairs) {
    if (!(await exists(p.to))) return `“${nameOf(p.to)}” não está mais em ${dirOf(p.to)}: foi apagado, movido ou renomeado depois.`;
    if (p.from.toLowerCase() !== p.to.toLowerCase() && (await exists(p.from))) return `Já existe outro “${nameOf(p.from)}” em ${dirOf(p.from)}; renomeie ou mova antes de desfazer.`;
  }
  return null;
}
