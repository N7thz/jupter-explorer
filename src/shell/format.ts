// Formatos pt-BR do DESIGN.md: 1,4 MB (base 1024), 08/12/2026 18:42.
const nf = (v: number, d: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: d });

export function formatSize(bytes: number | null | undefined): string {
  if (bytes == null) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let b = bytes, i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${nf(b, i ? 1 : 0)} ${u[i]}`;
}

export const formatCount = (n: number) => nf(n, 0);

/** Corta nomes longos no meio: devolve [início, fim]; o fim (versão, extensão) nunca é cortado. */
export function splitName(name: string): [string, string] {
  if (name.length <= 26) return [name, ""];
  const tail = Math.min(14, Math.floor(name.length / 3));
  return [name.slice(0, -tail), name.slice(-tail)];
}

export const extOf = (name: string) => (name.includes(".") ? name.split(".").pop()! : "").toUpperCase();
