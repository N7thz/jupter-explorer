import { invoke } from "@tauri-apps/api/core";
import type { Group } from "../shell/space";

export type SpaceNode = {
  name: string;
  size: number;
  dir: boolean;
  /** arquivos dentro (1 para arquivo) */
  files: number;
  /** maiores primeiro; só os 80 maiores de cada pasta */
  kids: SpaceNode[];
  /** bytes e arquivos dos filhos menores que ficaram de fora */
  rest: number;
  restN: number;
};
export type Space = { root: SpaceNode; biggest: { path: string; size: number }[] };
export type SpaceProgress = { job: number; files: number; bytes: number; current: string };
export type DupProgress = { job: number; phase: "scan" | "partial" | "full"; done: number; total: number };

/** Varre a pasta inteira; progresso em "space-progress"; cancela com cancelTransfer(job). */
export const spaceScan = (job: number, path: string) => invoke<Space>("space_scan", { job, path });
/** Arquivos idênticos (recursivo), maior economia primeiro; progresso em "dup-progress". */
export const findDuplicates = (job: number, path: string) => invoke<Group[]>("find_duplicates", { job, path });

export type EmptyProgress = { job: number; dirs: number; current: string };
/** Pastas sem nenhum arquivo dentro, só a de cima de cada ramo; ocultas, de sistema e ".algo" ficam fora. Progresso em "empty-progress". */
export const findEmpty = (job: number, path: string) => invoke<string[]>("find_empty", { job, path });
