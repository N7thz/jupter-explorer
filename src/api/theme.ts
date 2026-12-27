import { invoke } from "@tauri-apps/api/core";

/** Janela do Windows para escolher uma imagem; null se cancelou. */
export const pickImage = () => invoke<string | null>("pick_image");
/** Pergunta onde salvar e grava o tema; devolve o caminho, null se cancelou. */
export const saveThemeFile = (name: string, json: string) => invoke<string | null>("save_theme", { name, json });
