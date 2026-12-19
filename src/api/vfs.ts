import { invoke } from "@tauri-apps/api/core";
import { isVfs } from "../shell/vfs";
import type { OpSummary } from "./fileops";
import type { Drive } from "./system";

export type Device = { id: string; name: string; kind: "mtp" | "sftp" };

/** Aparelhos MTP conectados agora; o caminho do aparelho é `mtp://<id>/`. */
export const vfsDevices = () => invoke<Device[]>("vfs_devices");
/** Copia entre o PC e aparelho/servidor (nos dois sentidos); nunca move. Progresso em "ops-progress". */
export const vfsTransfer = (job: number, paths: string[], dest: string) => invoke<OpSummary>("vfs_transfer", { job, paths, dest });
export const vfsMkdir = (dir: string) => invoke<string>("vfs_mkdir", { dir });
export const vfsRename = (path: string, name: string) => invoke<string>("vfs_rename", { path, name });
/** De vez, sem Lixeira: só chamar depois de confirmText. */
export const vfsDelete = (paths: string[]) => invoke<OpSummary>("vfs_delete", { paths });

/** Aparelho/servidor na lista de discos da lateral. */
export const deviceDrive = (d: Device): Drive => ({ root: `${d.kind}://${d.id}/`, label: d.name, kind: d.kind, total: 0, free: 0 });

const cache = new Map<string, Promise<string>>();
/** Caminho no PC para usar em prévia/abrir: baixa o arquivo do aparelho/servidor para a pasta temporária (uma vez por sessão). */
export function local(path: string): Promise<string> {
  if (!isVfs(path)) return Promise.resolve(path);
  let p = cache.get(path);
  if (!p) { p = invoke<string>("vfs_download", { path }); p.catch(() => cache.delete(path)); cache.set(path, p); }
  return p;
}

/** Testa o login e guarda a senha (ou frase da chave) no Gerenciador de Credenciais do Windows. Devolve a impressão digital do servidor. */
export const sftpConnect = (a: { id: string; host: string; port: number; user: string; key?: string; secret?: string; hostKey?: string }) =>
  invoke<{ hostKey: string }>("sftp_connect", a);
/** Servidor já guardado: registra no backend (a conexão sai no primeiro uso). */
export const sftpRegister = (a: { id: string; host: string; port: number; user: string; key?: string; hostKey?: string }) => invoke<void>("sftp_register", a);
/** Esquece o servidor e apaga a senha do Windows. */
export const sftpForget = (id: string) => invoke<void>("sftp_forget", { id });
