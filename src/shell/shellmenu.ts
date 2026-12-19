const parent = (p: string) => p.slice(0, Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/")));

/** O menu do Windows só serve a itens da mesma pasta. */
export const sameFolder = (paths: string[]) =>
  paths.length > 0 && paths.every((p) => parent(p).toLowerCase() === parent(paths[0]).toLowerCase());
