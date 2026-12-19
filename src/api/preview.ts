import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { isVfs } from "../shell/vfs";
import { local } from "./vfs";

export type FileInfo = { size: number; created: number | null; modified: number | null; attrs: string[] };
export type Archive = { entries: { name: string; size: number; isDir: boolean }[]; total: number; more: boolean };
export type Sheet = { sheets: string[]; rows: string[][]; total: number };

/** Máximo que o read_head devolve. */
export const HEAD_MAX = 256 * 1024;

export const fileInfo = async (path: string) => invoke<FileInfo>("file_info", { path: await local(path) });
export const readHead = async (path: string, max: number) => new Uint8Array(await invoke<ArrayBuffer>("read_head", { path: await local(path), max }));
export const listArchive = async (path: string) => invoke<Archive>("list_archive", { path: await local(path) });
export const readSheet = async (path: string) => invoke<Sheet>("read_sheet", { path: await local(path) });
/** Gera (ou acha em cache) o documento do Office inteiro como PDF temporário e devolve o caminho. */
export const officePdf = async (path: string) => invoke<string>("office_pdf", { path: await local(path) });
export const openWith = async (path: string) => invoke<void>("open_with", { path: await local(path) });
/** Miniatura do Windows já em pixels; rejeita quando não há. */
export async function thumbnail(path: string, size: number): Promise<ImageData> {
  if (isVfs(path)) throw "Sem miniatura no aparelho/servidor."; // baixar cada foto só para a miniatura seria lento
  const buf = await invoke<ArrayBuffer>("thumbnail", { path, size });
  const [w, h] = new Uint32Array(buf, 0, 2);
  return new ImageData(new Uint8ClampedArray(buf, 8), w, h);
}
/** URL do arquivo pelo asset protocol, para <img>, <video>, <audio> e <iframe>; libera só este arquivo antes. */
export const assetUrl = async (path: string) => { const p = await local(path); await invoke<void>("allow_asset", { path: p }); return convertFileSrc(p); };

export type Handler = { id: string; name: string; /** data URL PNG, vazio se não houve */ icon: string };
/** Programas associados à extensão do arquivo (os de "Abrir com" do Windows). */
export const openHandlers = (path: string) => invoke<Handler[]>("open_handlers", { path });
export const openWithHandler = (path: string, id: string) => invoke<void>("open_with_handler", { path, id });
/** Menu de contexto nativo do Windows, na posição do cursor; só para itens da mesma pasta. */
export const shellMenu = (paths: string[]) => invoke<void>("shell_menu", { paths });
