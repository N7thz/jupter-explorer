import { invoke } from "@tauri-apps/api/core";

/* Ações rápidas. As que gravam arquivo nunca mexem no original: o resultado sai ao lado.
   Progresso em "ops-progress" (hash: "hash-progress"); cancelar com cancelTransfer(job). Rejeitam com string pt-BR. */

/** Grava "nome (girada).ext" para cada imagem; tudo ou nada. Devolve os arquivos novos. */
export const rotateImages = (job: number, paths: string[], left: boolean) => invoke<string[]>("rotate_images", { job, paths, left });
/** Junta os PDFs na ordem dada em "<primeiro> (junto).pdf". */
export const mergePdfs = (job: number, paths: string[]) => invoke<string>("merge_pdfs", { job, paths });
/** Um PDF com uma página por imagem, em "<primeira> (junto).pdf". */
export const imagesToPdf = (job: number, paths: string[]) => invoke<string>("images_to_pdf", { job, paths });
/** Papel de parede em todos os monitores (JPG, PNG, BMP, GIF, TIFF). */
export const setWallpaper = (path: string) => invoke<void>("set_wallpaper", { path });
export type Hashes = { sha256: string; md5: string };
export type HashProgress = { job: number; fraction: number };
export const fileHash = (job: number, path: string) => invoke<Hashes>("file_hash", { job, path });
/** `texts` vem quando os dois diferem e são texto pequeno (até 2 MB). */
export type Compared = { same: boolean; texts: [string, string] | null };
export const compareFiles = (job: number, a: string, b: string) => invoke<Compared>("compare_files", { job, a, b });
