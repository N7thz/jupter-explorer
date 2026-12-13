import { useCallback, useSyncExternalStore } from "react";

// Preferências que sobrevivem entre aberturas (abas, fixados, recentes), no localStorage do WebView.
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`jupter.${key}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown) {
  try { localStorage.setItem(`jupter.${key}`, JSON.stringify(value)); } catch { /* cheio ou bloqueado: perde só a preferência */ }
}

// Preferência compartilhada: quem lê a mesma chave (lista, segundo painel, Configurações) vê a mudança na hora.
const vals = new Map<string, unknown>();
const subs = new Map<string, Set<() => void>>();
export const prefs = {
  get<T>(key: string, fallback: T): T {
    if (!vals.has(key)) vals.set(key, load(key, fallback));
    return vals.get(key) as T;
  },
  set<T>(key: string, fallback: T, v: T | ((old: T) => T)) {
    const old = prefs.get(key, fallback);
    const next = typeof v === "function" ? (v as (old: T) => T)(old) : v;
    if (Object.is(next, old)) return;
    vals.set(key, next);
    save(key, next);
    subs.get(key)?.forEach((f) => f());
  },
  subscribe(key: string, f: () => void) {
    if (!subs.has(key)) subs.set(key, new Set());
    subs.get(key)!.add(f);
    return () => { subs.get(key)!.delete(f); };
  },
  /** Outra janela mudou a chave: esquece o valor guardado e relê do localStorage. */
  reload(key: string) {
    if (!vals.delete(key)) return;
    subs.get(key)?.forEach((f) => f());
  },
};
// O evento storage chega nas outras janelas do app (mesma origem) quando uma delas salva.
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key?.startsWith("jupter.")) prefs.reload(e.key.slice(7)); });

/** Como useState, mas salvo e igual em todo componente que usa a mesma chave. */
export function usePref<T>(key: string, fallback: T) {
  const v = useSyncExternalStore(useCallback((f: () => void) => prefs.subscribe(key, f), [key]), () => prefs.get(key, fallback));
  const set = useCallback((x: T | ((old: T) => T)) => prefs.set(key, fallback, x), [key]);
  return [v, set] as const;
}
