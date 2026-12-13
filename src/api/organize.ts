import { invoke } from "@tauri-apps/api/core";

/** Propriedades das colunas extras; null quando não se aplica. */
export type Props = { width: number | null; height: number | null; duration: number | null; created: number | null; taken: number | null };
/** Uma resposta por caminho, na mesma ordem. */
export const itemProps = (paths: string[]) => invoke<Props[]>("item_props", { paths });

export type RecycleItem = { id: string; name: string; original: string; deleted: number; size: number | null; isDir: boolean };
export const recycleList = () => invoke<RecycleItem[]>("recycle_list");
/** Ids dos itens que saíram por último desses caminhos. */
export const recycleFind = (paths: string[]) => invoke<string[]>("recycle_find", { paths });
export const recycleRestore = (ids: string[]) => invoke<void>("recycle_restore", { ids });
/** Apaga de vez: não tem volta. */
export const recyclePurge = (ids: string[]) => invoke<void>("recycle_purge", { ids });
