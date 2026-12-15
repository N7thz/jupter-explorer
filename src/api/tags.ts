import { invoke } from "@tauri-apps/api/core";

/** Id NTFS de cada caminho (null: rede ou não abre). */
export const fileIds = (paths: string[]) => invoke<(string | null)[]>("file_ids", { paths });
/** Para cada [caminho salvo, id]: o caminho novo se o salvo sumiu e o id ainda acha o item. */
export const findMoved = (items: [string, string][]) => invoke<(string | null)[]>("find_moved", { items });
