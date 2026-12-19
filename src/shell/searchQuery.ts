/** Filtros digitados junto do texto da busca: `>100mb`, `<=2gb`, `ext:jpg,png`, `modificado:hoje`, `etiqueta:vermelho`, `conteúdo:texto`. */
/** span: quantos termos o filtro ocupa (conteúdo: vai até o fim) */
export type Chip = { index: number; label: string; bad?: boolean; span?: number };

export type Query = {
  /** o que sobra para a busca por nome/caminho */
  text: string;
  chips: Chip[];
  exts: string[];
  /** bytes, inclusivos */
  minSize?: number;
  maxSize?: number;
  /** ms desde epoch */
  modifiedAfter?: number;
  /** nomes de etiqueta como digitados (sem acento, minúsculos); quem busca resolve a cor */
  tags: string[];
  /** `conteúdo:` pega o resto do texto: o que o arquivo precisa conter */
  content?: string;
};

const UNITS: Record<string, number> = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };
// dias antes de hoje em que o período começa
const PERIODS: Record<string, [number, string]> = {
  hoje: [0, "modificado hoje"],
  semana: [7, "modificado nos últimos 7 dias"],
  mes: [30, "modificado nos últimos 30 dias"],
};
const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** `>` seguido de texto é comando; `>10mb` (número colado) é filtro de tamanho. */
export const commandText = (q: string): string | null => {
  const t = q.trimStart();
  return t.startsWith(">") && !/^>=?\d/.test(t) ? norm(t.slice(1).trim()) : null;
};

export const removeToken = (q: string, index: number, span = 1) => q.trim().split(/\s+/).filter((_, i) => i < index || i >= index + span).join(" ");

export function parseQuery(q: string, now = new Date()): Query {
  const out: Query = { text: "", chips: [], exts: [], tags: [] };
  const text: string[] = [];
  const tokens = q.trim().split(/\s+/);
  let contentChip: Chip | undefined;
  const at = tokens.findIndex((t) => /^conte(u|ú)do:/i.test(t));
  if (at >= 0) {
    const content = [tokens[at].replace(/^[^:]*:/, ""), ...tokens.slice(at + 1)].join(" ").trim();
    out.content = content || undefined;
    contentChip = { index: at, label: content ? `contém “${content}”` : tokens[at], bad: !content, span: tokens.length - at };
    tokens.length = at;
  }
  tokens.forEach((token, index) => {
    const t = norm(token);
    const chip = (label: string, bad?: boolean) => {
      out.chips.push({ index, label, bad });
    };
    // < > não existem em nomes do Windows, então todo termo que começa assim é filtro
    if (t.startsWith(">") || t.startsWith("<")) {
      const m = /^([<>])(=?)(\d+(?:[.,]\d+)?)(b|kb|mb|gb|tb)$/.exec(t);
      if (!m) return chip(token, true);
      const [, op, eq, num, unit] = m;
      const bytes = Math.round(Number(num.replace(",", ".")) * UNITS[unit]);
      if (op === ">") out.minSize = Math.max(out.minSize ?? 0, eq ? bytes : bytes + 1);
      else out.maxSize = Math.min(out.maxSize ?? Infinity, eq ? bytes : bytes - 1);
      chip(`${op}${eq} ${num.replace(".", ",")} ${unit.toUpperCase()}`);
    } else if (t.startsWith("ext:")) {
      const exts = t.slice(4).split(",").map((e) => e.replace(/^\./, "")).filter(Boolean);
      if (!exts.length) return chip(token, true);
      out.exts.push(...exts);
      chip(exts.map((e) => `.${e}`).join(", "));
    } else if (t.startsWith("modificado:")) {
      const p = PERIODS[t.slice("modificado:".length)];
      if (!p) return chip(token, true);
      const after = new Date(now.getFullYear(), now.getMonth(), now.getDate() - p[0]).getTime();
      out.modifiedAfter = Math.max(out.modifiedAfter ?? 0, after);
      chip(p[1]);
    } else if (t.startsWith("etiqueta:")) {
      const name = t.slice("etiqueta:".length);
      if (!name) return chip(token, true);
      out.tags.push(name);
      chip(`etiqueta ${token.slice("etiqueta:".length)}`);
    } else if (token) text.push(token);
  });
  if (contentChip) out.chips.push(contentChip); // por último, como foi digitado
  out.text = text.join(" ");
  return out;
}
