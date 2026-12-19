import type { Entry } from "../api/fs";
import type { Kind } from "./data";
import { isVfs, vfsCrumbs } from "./vfs";

export type Item = { name: string; path: string; kind: Kind; modified: string; mtime: number; size: number; isDir: boolean; ext: string; hidden?: boolean };

const EXT: Record<string, Kind> = {};
const add = (k: Kind, list: string) => list.split(" ").forEach((e) => (EXT[e] = k));
add("image", "jpg jpeg png gif webp avif heic heif bmp tif tiff ico svg arw cr2 cr3 nef dng raf orf rw2 psd");
add("video", "mp4 mkv mov avi webm wmv flv m4v mpg mpeg ts 3gp");
add("audio", "mp3 wav flac ogg opus m4a aac wma aiff");
add("pdf", "pdf");
add("doc", "doc docx odt rtf ppt pptx odp epub");
add("sheet", "xls xlsx ods csv tsv");
add("code", "js jsx ts tsx mjs cjs py rs go java c h cpp hpp cs php rb swift kt lua sh ps1 bat cmd sql html css scss json yaml yml toml xml vue svelte gpx");
add("text", "txt md log ini cfg conf env");
add("archive", "zip rar 7z tar gz tgz bz2 xz zst iso cab");
add("model", "glb gltf obj stl fbx 3mf ply blend");

export const kindOf = (isDir: boolean, ext: string): Kind => (isDir ? "folder" : EXT[ext] ?? "other");
/** Extensões conhecidas dos tipos pedidos (filtros da busca). */
export const extsOf = (...kinds: Kind[]) => Object.keys(EXT).filter((e) => kinds.includes(EXT[e]));

const p2 = (n: number) => String(n).padStart(2, "0");
export function formatDate(ms: number | null): string {
  if (ms == null) return "—";
  const d = new Date(ms);
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

const byName = new Intl.Collator("pt-BR", { numeric: true, sensitivity: "base" });

/** Entradas do list_dir → itens da lista, sem ocultos/sistema (a não ser com `showHidden`) e sem ordem (use sortItems). */
export function toItems(entries: Entry[], showHidden = false): Item[] {
  return entries
    .filter((e) => showHidden || !e.hidden)
    .map((e) => ({
      name: e.name, path: e.path, kind: kindOf(e.isDir, e.ext), modified: formatDate(e.modified),
      mtime: e.modified ?? 0, size: e.size, isDir: e.isDir, ext: e.ext, hidden: e.hidden,
    }));
}

export type SortCol = "name" | "modified" | "kind" | "size" | "created" | "dims" | "duration";
export type Sort = { col: SortCol; desc: boolean };

const CMP: Record<"name" | "modified" | "kind" | "size", (a: Item, b: Item) => number> = {
  name: (a, b) => byName.compare(a.name, b.name),
  modified: (a, b) => a.mtime - b.mtime,
  kind: (a, b) => byName.compare(a.kind, b.kind) || byName.compare(a.ext, b.ext),
  size: (a, b) => a.size - b.size,
};

/** colunas lidas do arquivo (columns.tsx): a ordem usa o valor que `extra` devolver */
export const isExtraSort = (col: SortCol) => !(col in CMP);

/** Pastas sempre primeiro; dentro de cada grupo, pela coluna, com o nome desempatando.
 *  Colunas extras: `extra` dá o valor; sem valor (ainda lendo ou não se aplica) vai para o fim. */
export function sortItems(items: Item[], { col, desc }: Sort, extra?: (it: Item) => number | undefined): Item[] {
  const dir = desc ? -1 : 1;
  const x = isExtraSort(col);
  const val = (it: Item) => (x && !it.isDir ? extra?.(it) : undefined);
  const cmp = x ? (a: Item, b: Item) => (val(a) ?? 0) - (val(b) ?? 0) : CMP[col as keyof typeof CMP];
  const last = (it: Item) => Number(x && !it.isDir && val(it) === undefined);
  return [...items].sort((a, b) =>
    Number(b.isDir) - Number(a.isDir) || last(a) - last(b) || dir * cmp(a, b) || byName.compare(a.name, b.name));
}

/** "D:\estudos\fotos" → [["D:", "D:\"], ["estudos", "D:\estudos"], ["fotos", "D:\estudos\fotos"]] */
export function crumbsOf(path: string): [string, string][] {
  if (isVfs(path)) return vfsCrumbs(path);
  const parts = path.replace(/\\+$/, "").split("\\").filter(Boolean);
  // rede: "\\pc\fotos" é a raiz, como "D:"
  if (path.startsWith("\\\\") && parts.length >= 2) parts.splice(0, 2, `\\\\${parts[0]}\\${parts[1]}`);
  return parts.map((p, i) => [p, i === 0 ? `${p}\\` : parts.slice(0, i + 1).join("\\")]);
}

/** Pasta acima, ou null na raiz do disco. */
export function parentOf(path: string): string | null {
  const c = crumbsOf(path);
  return c.length > 1 ? c[c.length - 2][1] : null;
}

export const nameOf = (path: string) => crumbsOf(path).slice(-1)[0]?.[0] ?? path;
