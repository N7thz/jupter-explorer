import { invoke } from "@tauri-apps/api/core";
import { tags } from "../shell/tags";
import { isVfs } from "../shell/vfs";
import { vfsMkdir, vfsRename } from "./vfs";

export type Moved = { from: string; to: string };
export type OpSummary = { done: Moved[]; errors: { path: string; message: string }[]; cancelled: boolean };
export type OpsProgress = { job: number; done: number; total: number; current: string };

/** Renomeia; devolve o caminho novo. Rejeita com string pt-BR. */
// renomear/mover pelo app leva as etiquetas junto
export const renameItem = (path: string, name: string) => (isVfs(path) ? vfsRename(path, name) : invoke<string>("rename_item", { path, name })).then((to) => { tags.moved([{ from: path, to }]); return to; });
/** Manda para a Lixeira do Windows. */
export const trashItems = (paths: string[]) => invoke<OpSummary>("trash_items", { paths });
/** Tira da Lixeira o que estava nesses caminhos. */
export const restoreItems = (paths: string[]) => invoke<void>("restore_items", { paths });
/** Copia ou move para a pasta; progresso no evento "ops-progress". */
export const transfer = (job: number, paths: string[], dest: string, mode: "copy" | "move") =>
  invoke<OpSummary>("transfer", { job, paths, dest, mode }).then((s) => { if (mode === "move") tags.moved(s.done); return s; });
export const cancelTransfer = (job: number) => invoke<void>("cancel_transfer", { job });
/** Cria "Nova pasta" (com número se existir); devolve o caminho. */
export const createFolder = (dir: string) => (isVfs(dir) ? vfsMkdir(dir) : invoke<string>("create_folder", { dir }));
/** Extrai ZIP/7z/tar para uma pasta nova ao lado; devolve a pasta. Com senha, rejeita com "Senha necessária." ou "Senha incorreta.". Progresso em "ops-progress". */
export const extract = (job: number, path: string, password?: string) => invoke<string>("extract", { job, path, password });
/** Compacta num ZIP ao lado; devolve o zip. Progresso em "ops-progress". */
export const compress = (job: number, paths: string[]) => invoke<string>("compress", { job, paths });
export type DirSize = { bytes: number; files: number; dirs: number; denied: number };
/** Tamanho da pasta inteira; cancela com cancelTransfer(job). */
export const dirSize = (job: number, path: string) => invoke<DirSize>("dir_size", { job, path });
