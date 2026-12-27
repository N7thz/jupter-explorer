import { invoke } from "@tauri-apps/api/core";

export type ContentFolder = {
  path: string;
  /** missing: a pasta (ou o disco) não está acessível agora; o que já foi lido continua valendo */
  state: "reading" | "ready" | "missing" | "error";
  done: number;
  total: number;
};
/** Pastas do índice de conteúdo; mudanças chegam no evento "content-index" (payload igual). */
export const contentFolders = () => invoke<ContentFolder[]>("content_folders");
/** Inclui ou tira uma pasta; tirar apaga o texto guardado dela. Rejeita com string pt-BR. */
export const setContentFolder = (path: string, on: boolean) => invoke<void>("set_content_folder", { path, on });
/** Janela do Windows para escolher uma pasta; null se cancelou. */
export const pickFolder = () => invoke<string | null>("pick_folder");
/** Texto de uma imagem, pelo OCR do Windows. */
export const imageText = (path: string) => invoke<string>("image_text", { path });
