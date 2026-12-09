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
