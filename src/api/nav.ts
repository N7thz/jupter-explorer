import { invoke } from "@tauri-apps/api/core";

/** `%APPDATA%\x`, `~\x` → caminho real (variável desconhecida fica como está). */
export const expandPath = (path: string) => invoke<string>("expand_path", { path });
/** Windows Terminal na pasta; sem ele, PowerShell. */
export const openTerminal = (dir: string) => invoke<void>("open_terminal", { dir });
