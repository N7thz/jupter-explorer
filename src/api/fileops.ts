import { invoke } from "@tauri-apps/api/core";

export type Moved = { from: string; to: string };
export type OpSummary = { done: Moved[]; errors: { path: string; message: string }[]; cancelled: boolean };
export type OpsProgress = { job: number; done: number; total: number; current: string };

/** Renomeia; devolve o caminho novo. Rejeita com string pt-BR. */
export const renameItem = (path: string, name: string) => invoke<string>("rename_item", { path, name });
/** Manda para a Lixeira do Windows. */
export const trashItems = (paths: string[]) => invoke<OpSummary>("trash_items", { paths });
/** Tira da Lixeira o que estava nesses caminhos. */
export const restoreItems = (paths: string[]) => invoke<void>("restore_items", { paths });
/** Copia ou move para a pasta; progresso no evento "ops-progress". */
export const transfer = (job: number, paths: string[], dest: string, mode: "copy" | "move") => invoke<OpSummary>("transfer", { job, paths, dest, mode });
export const cancelTransfer = (job: number) => invoke<void>("cancel_transfer", { job });
