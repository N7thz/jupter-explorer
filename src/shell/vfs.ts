// Caminhos virtuais de aparelho (mtp://) e servidor (sftp://): "mtp://Galaxy%20S21/Armazenamento/DCIM".
// Sem Lixeira do outro lado: apagar é de vez, por isso a confirmação (confirmText).

export const isVfs = (path: string) => /^(mtp|sftp):\/\//.test(path);
export const vfsScheme = (path: string) => (path.startsWith("mtp://") ? "mtp" : path.startsWith("sftp://") ? "sftp" : null);

/** Nome legível do aparelho/servidor a partir do id do caminho. */
export const vfsLabel = (id: string) => { try { return decodeURIComponent(id); } catch { return id; } };

/** "mtp://id/a/b" → [["id legível", "mtp://id/"], ["a", "mtp://id/a"], ["b", "mtp://id/a/b"]] */
export function vfsCrumbs(path: string): [string, string][] {
  const scheme = vfsScheme(path);
  if (!scheme) return [];
  const [id, ...rest] = path.slice(scheme.length + 3).split(/[\\/]/).filter(Boolean);
  if (!id) return [];
  const root = `${scheme}://${id}`;
  return [[vfsLabel(id), `${root}/`], ...rest.map((p, i): [string, string] => [p, `${root}/${rest.slice(0, i + 1).join("/")}`])];
}

/** O que o usuário lê antes de apagar: aparelho e servidor não têm Lixeira. */
export const confirmText = (names: string[], scheme: "mtp" | "sftp") => {
  const onde = scheme === "mtp" ? "no aparelho" : "no servidor";
  const o = names.length === 1 ? `“${names[0]}”` : `${names.length} itens`;
  return `Apagar ${o} ${onde}? ${scheme === "mtp" ? "O aparelho" : "O servidor"} não tem Lixeira: não dá para desfazer nem restaurar.`;
};

/** Qualquer cópia/movida que toca aparelho ou servidor vai por vfs_transfer e vira cópia: apagar do outro lado é de vez. */
export const usesVfs = (from: string[], dest: string) => isVfs(dest) || from.some(isVfs);
