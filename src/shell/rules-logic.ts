// Regras automáticas: arquivo novo numa pasta vai para outra, conforme a extensão e o nome.
export type Rule = { id: string; on: boolean; folder: string; exts: string; text: string; dest: string };

const norm = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const dirKey = (p: string) => p.trim().replace(/[\\/]+$/, "").toLowerCase();
const extsOf = (r: Rule) => r.exts.split(/[\s,;]+/).map((e) => e.replace(/^\*?\./, "").toLowerCase()).filter(Boolean);

export function matches(r: Rule, path: string): boolean {
  const at = path.lastIndexOf("\\"), name = path.slice(at + 1), dot = name.lastIndexOf(".");
  const ex = extsOf(r);
  return dirKey(path.slice(0, at)) === dirKey(r.folder)
    && (ex.includes("*") || ex.includes(dot > 0 ? name.slice(dot + 1).toLowerCase() : ""))
    && norm(name).includes(norm(r.text.trim()));
}
/** A primeira regra ligada que vale para o arquivo. */
export const ruleFor = (list: Rule[], path: string) => list.find((r) => r.on && matches(r, path));
export const foldersOf = (list: Rule[]) => [...new Map(list.filter((r) => r.on).map((r) => [dirKey(r.folder), r.folder])).values()];

/** O que falta para a regra ser salva, ou null. */
export function ruleProblem(r: Rule): string | null {
  const full = /^([a-z]:\\|\\\\[^\\]+\\[^\\]+)/i;
  if (!full.test(r.folder.trim())) return "Escolha a pasta de onde os arquivos saem.";
  if (!extsOf(r).length) return "Diga para quais extensões vale (ou * para todas).";
  if (!full.test(r.dest.trim())) return "Escolha a pasta para onde vão.";
  if (dirKey(r.folder) === dirKey(r.dest)) return "As duas pastas são a mesma.";
  return null;
}
