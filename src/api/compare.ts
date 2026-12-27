import { invoke } from "@tauri-apps/api/core";
import type { Diff } from "../shell/sync";

export type CompareProgress = { job: number; done: number; current: string };
export type Compared = { diffs: Diff[]; same: number; denied: string[] };
/** Diferenças entre duas pastas; progresso em "compare-progress"; cancela com cancelTransfer(job). */
export const compareDirs = (job: number, left: string, right: string) => invoke<Compared>("compare_dirs", { job, left, right });
/** Emite "new-file" ({path, modified}) quando um arquivo novo fica pronto numa dessas pastas. Devolve as que não deu para observar. */
export const watchInbox = (folders: string[]) => invoke<string[]>("watch_inbox", { folders });
