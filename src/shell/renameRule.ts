/** Regras do renomear em lote e a checagem de nome do Windows (a mesma do Rust, para avisar antes). */

export type Case = "upper" | "lower" | "title";
export type Rule =
  | { mode: "replace"; find: string; with: string; regex?: boolean }
  | { mode: "number"; base: string; start: number; digits?: number }
  | { mode: "date"; format: string; keep: boolean }
  | { mode: "case"; to: Case };

/** Formatos da data: AAAA ano, MM mês, DD dia, HH hora, mm minuto, ss segundo. */
export const DATE_FORMATS = ["AAAA-MM-DD", "AAAA-MM-DD HH.mm.ss", "AAAAMMDD_HHmmss", "DD-MM-AAAA"];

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

/** Expressão regular da regra, ou o erro dela. */
function patternOf(r: Extract<Rule, { mode: "replace" }>): RegExp | string {
  try { return new RegExp(r.regex ? r.find : r.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"); } catch (e) { return String((e as Error).message); }
}

/** Erro na própria regra (expressão regular inválida), ou null. */
export function ruleProblem(r: Rule): string | null {
  if (r.mode !== "replace" || !r.find) return null;
  const p = patternOf(r);
  return typeof p === "string" ? `Expressão regular inválida: ${p}` : null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** Data (ms) no formato escolhido, no fuso local. */
export function formatDate(ms: number, f: string): string {
  const d = new Date(ms);
  const parts: Record<string, string> = { AAAA: String(d.getFullYear()), MM: pad(d.getMonth() + 1), DD: pad(d.getDate()), HH: pad(d.getHours()), mm: pad(d.getMinutes()), ss: pad(d.getSeconds()) };
  return f.replace(/AAAA|MM|DD|HH|mm|ss/g, (t) => parts[t]);
}

const toCase = (s: string, c: Case) =>
  c === "upper" ? s.toLocaleUpperCase("pt-BR") : c === "lower" ? s.toLocaleLowerCase("pt-BR")
    : s.toLocaleLowerCase("pt-BR").replace(/(^|[\s_\-.(\[])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase("pt-BR"));

/** Nomes novos, na ordem dos itens. Só mexe no nome antes da extensão (maiúsculas/minúsculas mexem nela também).
 *  Substituir não diferencia maiúsculas; com regex, "$1" traz o grupo. `dates` (ms) é a data de cada item, para o modo data. */
export function applyRule(items: { name: string; isDir: boolean }[], r: Rule, dates: (number | undefined)[] = []): string[] {
  const width = r.mode === "number" ? Math.max(r.digits ?? 0, String(items.length + r.start - 1).length) : 0;
  const re = r.mode === "replace" && r.find ? patternOf(r) : null;
  return items.map((it, i) => {
    const [stem, ext] = splitExt(it.name, it.isDir);
    if (r.mode === "number") return `${r.base}${r.base ? " " : ""}${String(r.start + i).padStart(width, "0")}${ext}`;
    if (r.mode === "case") return r.to === "title" ? toCase(stem, "title") + ext.toLocaleLowerCase("pt-BR") : toCase(it.name, r.to);
    if (r.mode === "date") {
      const ms = dates[i];
      if (ms == null) return it.name;
      return `${formatDate(ms, r.format)}${r.keep ? ` ${stem}` : ""}${ext}`;
    }
    if (!re || typeof re === "string") return it.name;
    return stem.replace(re, r.with) + ext;
  });
}

/** Índices dos itens cujo nome novo repete o de outro (sem diferenciar maiúsculas). */
export function repeated(names: string[]): Set<number> {
  const first = new Map<string, number>();
  const out = new Set<number>();
  names.forEach((n, i) => {
    const k = n.toLowerCase();
    if (first.has(k)) { out.add(first.get(k)!); out.add(i); } else first.set(k, i);
  });
  return out;
}

/** Problema do lote: nome inválido ou dois itens com o mesmo nome novo. */
export function batchProblem(names: string[]): string | null {
  for (const n of names) { const p = nameProblem(n); if (p) return `${n || "(vazio)"}: ${p}`; }
  const rep = [...repeated(names)];
  if (rep.length) return `${rep.length} itens ficariam com nomes repetidos, como “${names[rep[0]]}”.`;
  return null;
}
