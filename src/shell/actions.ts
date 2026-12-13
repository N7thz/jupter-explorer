/** Ações personalizadas do clique direito: nome, extensões e comando com %f (arquivo) e %d (pasta). */
import { usePref } from "./store";

export type Action = { id: string; name: string; exts: string; cmd: string };
export const useActions = () => usePref<Action[]>("actions", []);

/** Divide o comando em programa e argumentos como o Windows: aspas juntam espaços e "" dentro delas vira uma aspa. */
export function splitArgs(cmd: string): string[] {
  const out: string[] = [];
  let cur = "", quoted = false, any = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '"') {
      if (quoted && cmd[i + 1] === '"') { cur += '"'; i++; } else quoted = !quoted;
      any = true;
    } else if (/\s/.test(c) && !quoted) {
      if (any) out.push(cur);
      cur = ""; any = false;
    } else { cur += c; any = true; }
  }
  if (any) out.push(cur);
  return out;
}

/** Programa e argumentos já com o arquivo e a pasta. A troca é feita depois de dividir: um nome com espaço ou aspas continua um argumento só. */
export function argvFor(cmd: string, file: string, dir: string): string[] {
  return splitArgs(cmd).map((a) => a.replace(/%[fd]/gi, (t) => (t.toLowerCase() === "%f" ? file : dir)));
}

/** Extensões da ação ("jpg, png", "*" para tudo, "pasta" para pastas), minúsculas e sem ponto. */
export const extsOf = (a: Action) => a.exts.split(/[\s,;]+/).map((e) => e.trim().replace(/^\*?\./, "").toLowerCase()).filter(Boolean);

/** A ação vale para o item? */
export function appliesTo(a: Action, it: { isDir: boolean; ext: string }): boolean {
  const ex = extsOf(a);
  return ex.includes("*") || (it.isDir ? ex.includes("pasta") : ex.includes(it.ext.toLowerCase()));
}

/** O que falta para a ação ser salva, ou null. */
export function actionProblem(a: Action): string | null {
  if (!a.name.trim()) return "Dê um nome à ação.";
  if (!extsOf(a).length) return "Diga para quais extensões ela aparece (ou * para todas).";
  if (!splitArgs(a.cmd).length) return "Falta o comando.";
  return null;
}
