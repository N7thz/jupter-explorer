import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export type FileInfo = { size: number; created: number | null; modified: number | null; attrs: string[] };
export type Archive = { entries: { name: string; size: number; isDir: boolean }[]; total: number; more: boolean };
export type Sheet = { sheets: string[]; rows: string[][]; total: number };

/** Máximo que o read_head devolve. */
export const HEAD_MAX = 256 * 1024;

export const fileInfo = (path: string) => invoke<FileInfo>("file_info", { path });
export const readHead = async (path: string, max: number) => new Uint8Array(await invoke<ArrayBuffer>("read_head", { path, max }));
export const listArchive = (path: string) => invoke<Archive>("list_archive", { path });
export const readSheet = (path: string) => invoke<Sheet>("read_sheet", { path });
/** Gera (ou acha em cache) o documento do Office inteiro como PDF temporário e devolve o caminho. */
export const officePdf = (path: string) => invoke<string>("office_pdf", { path });
export const openWith = (path: string) => invoke<void>("open_with", { path });
/** Miniatura do Windows já em pixels; rejeita quando não há. */
export async function thumbnail(path: string, size: number): Promise<ImageData> {
  const buf = await invoke<ArrayBuffer>("thumbnail", { path, size });
  const [w, h] = new Uint32Array(buf, 0, 2);
  return new ImageData(new Uint8ClampedArray(buf, 8), w, h);
}
/** URL do arquivo pelo asset protocol, para <img>, <video>, <audio> e <iframe>; libera só este arquivo antes. */
export const assetUrl = (path: string) => invoke<void>("allow_asset", { path }).then(() => convertFileSrc(path));
