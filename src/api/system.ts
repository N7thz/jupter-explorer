import { invoke } from "@tauri-apps/api/core";
import { local } from "./vfs";

export type Drive = {
  /** "C:\\" */
  root: string;
  /** nome do volume ou "" */
  label: string;
  kind: "fixed" | "removable" | "network" | "cdrom" | "other" | "mtp" | "sftp";
  /** bytes; 0 se indisponível */
  total: number;
  /** bytes; 0 se indisponível */
  free: number;
};

export const listDrives = () => invoke<Drive[]>("list_drives");

export type DirChange = {
  /** pasta observada, como foi passada */
  dir: string;
};

/**
 * Passa a observar `path` (troca a anterior: só uma pasta por vez). Emite "dir-changed" (DirChange)
 * quando algo no 1º nível muda e "dir-gone" (DirChange) se a própria pasta sumir.
 */
export const watchDir = (path: string, slot?: string) => invoke<void>("watch_dir", { path, slot });
export const unwatchDir = (slot?: string) => invoke<void>("unwatch_dir", { slot });

/** Abre um arquivo com o programa padrão do Windows. Em erro, rejeita com string em pt-BR. */
export const openPath = async (path: string) => invoke<void>("open_path", { path: await local(path) });

/** Pasta pessoal do usuário e subpastas conhecidas. */
export const knownFolders = () =>
  invoke<{ home: string; downloads: string; desktop: string; documents: string }>("known_folders");

/** Janela de Propriedades do Windows. Rejeita com string pt-BR. */
export const showProperties = (path: string) => invoke<void>("show_properties", { path });

/** Inicia o arrasto do Windows com estes arquivos (chamar com o botão do mouse ainda apertado). */
export const dragOut = (paths: string[]) => invoke<void>("drag_out", { paths });

/** O Jupter está como explorador padrão (pastas, discos e Win+E)? */
export const defaultExplorerState = () => invoke<boolean>("default_explorer_state");
/** Liga/desliga; devolve o estado final. Rejeita fora do app instalado. */
export const setDefaultExplorer = (on: boolean) => invoke<boolean>("set_default_explorer", { on });
/** Pasta passada na linha de comando ao abrir o app, se houver. */
export const startupFolder = () => invoke<string | null>("startup_folder");
/** Ação personalizada: roda o programa com os argumentos separados (sem shell). Rejeita com a mensagem pt-BR se não abrir ou terminar logo com erro. */
export const runCustom = (program: string, args: string[], dir: string) => invoke<void>("run_custom", { program, args, dir });
