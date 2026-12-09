import { invoke } from "@tauri-apps/api/core";

export type Entry = {
  name: string;
  path: string;
  isDir: boolean;
  /** bytes; 0 para pasta */
  size: number;
  /** ms desde epoch */
  modified: number | null;
  /** minúsculo, sem ponto; "" se não houver ou se for pasta */
  ext: string;
  /** atributo oculto ou de sistema do Windows */
  hidden: boolean;
};

/** Sem ordenação. Em erro, rejeita com uma mensagem em pt-BR (string). */
export const listDir = (path: string) => invoke<Entry[]>("list_dir", { path });
