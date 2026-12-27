// Espaços de trabalho: um conjunto de abas (e o segundo painel, se ligado) com nome, aberto pelo Ctrl+K.
import type { Saved as Dual } from "./Dual";

export type Space = { name: string; tabs: { paths: string[]; active: number }; dual: Dual | null };

const same = (a: string, b: string) => a.localeCompare(b, "pt-BR", { sensitivity: "accent" }) === 0;
export const has = (list: Space[], name: string) => list.some((s) => same(s.name, name.trim()));
/** Guarda em ordem de nome; o mesmo nome é substituído. */
export const put = (list: Space[], s: Space): Space[] =>
  [...list.filter((x) => !same(x.name, s.name.trim())), { ...s, name: s.name.trim() }].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
export const drop = (list: Space[], name: string) => list.filter((s) => !same(s.name, name));
