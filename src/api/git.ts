import { invoke } from "@tauri-apps/api/core";

/** Status do git da pasta: `marks` por nome do filho em minúsculas ("M", "N", "I" ou "C" = pasta com mudanças dentro). Fora de repositório: vazio. */
export type GitStatus = { branch: string | null; marks: Record<string, "M" | "N" | "I" | "C"> };
export const gitStatus = (dir: string) => invoke<GitStatus>("git_status", { dir });
