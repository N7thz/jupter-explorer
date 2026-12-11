/** Regras do renomear em lote e a checagem de nome do Windows (a mesma do Rust, para avisar antes). */

export type Rule = { mode: "replace"; find: string; with: string } | { mode: "number"; base: string; start: number };

const BAD = /[\\/:*?"<>|\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** Motivo de o nome não servir, ou null. */
export function nameProblem(name: string): string | null {
  if (!name.trim()) return "O nome não pode ficar vazio.";
  if (/[ .]$/.test(name)) return "O nome não pode terminar com espaço ou ponto.";
  const c = name.match(BAD);
  if (c) return `O nome não pode ter o caractere ${c[0]}`;
  if (RESERVED.test(name.split(".")[0])) return `O Windows reserva o nome ${name.split(".")[0].toUpperCase()}.`;
  return null;
}

const splitExt = (n: string, isDir: boolean): [string, string] => {
  const i = n.lastIndexOf(".");
  return isDir || i <= 0 ? [n, ""] : [n.slice(0, i), n.slice(i)];
};

/** Nomes novos, na ordem dos itens. Substituir não diferencia maiúsculas e não mexe na extensão. */
export function applyRule(items: { name: string; isDir: boolean }[], r: Rule): string[] {
  const width = String(items.length + (r.mode === "number" ? r.start - 1 : 0)).length;
  return items.map((it, i) => {
    const [stem, ext] = splitExt(it.name, it.isDir);
    if (r.mode === "number") return `${r.base}${r.base ? " " : ""}${String(r.start + i).padStart(width, "0")}${ext}`;
    if (!r.find) return it.name;
    const esc = r.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return stem.replace(new RegExp(esc, "gi"), r.with) + ext;
  });
}

/** Problema do lote: nome inválido ou dois itens com o mesmo nome novo. */
export function batchProblem(names: string[]): string | null {
  for (const n of names) { const p = nameProblem(n); if (p) return `${n || "(vazio)"}: ${p}`; }
  const seen = new Set<string>();
  for (const n of names) { const k = n.toLowerCase(); if (seen.has(k)) return `Dois itens ficariam com o nome “${n}”.`; seen.add(k); }
  return null;
}
