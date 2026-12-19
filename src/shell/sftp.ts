// Servidores SFTP guardados: só host, porta, usuário, caminho da chave e a impressão digital do servidor.
// A senha nunca passa por aqui depois de digitada: vai direto para o Gerenciador de Credenciais do Windows.

export type Server = { id: string; name: string; host: string; port: number; user: string; key?: string; hostKey?: string };
export type ServerForm = { host: string; port: string; user: string; key: string; secret: string };

export const serverName = (user: string, host: string, port: number) => `${user}@${host}${port === 22 ? "" : `:${port}`}`;
export const serverId = (user: string, host: string, port: number) => encodeURIComponent(serverName(user, host, port));

/** Mensagem pt-BR do que falta, ou null se dá para conectar. */
export function checkForm(f: ServerForm): string | null {
  if (!f.host.trim()) return "Informe o endereço do servidor.";
  if (/[\s/\\]/.test(f.host.trim())) return "O endereço não pode ter espaços nem barras.";
  const port = Number(f.port || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "A porta vai de 1 a 65535.";
  if (!f.user.trim()) return "Informe o usuário.";
  if (!f.key.trim() && !f.secret) return "Informe a senha ou o caminho de uma chave privada.";
  return null;
}
