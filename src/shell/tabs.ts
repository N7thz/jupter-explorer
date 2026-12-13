// Abas de pasta: cada uma com o próprio histórico de voltar/avançar.
export type History = { list: string[]; at: number };
export type Tab = { id: string; hist: History };
export type TabsState = { tabs: Tab[]; active: string };

let seq = 0;
export const newTab = (path: string): Tab => ({ id: `t${Date.now().toString(36)}${seq++}`, hist: { list: [path], at: 0 } });
export const pathOf = (t: Tab) => t.hist.list[t.hist.at];

export const activeTab = (s: TabsState) => s.tabs.find((t) => t.id === s.active) ?? s.tabs[0];

export function updateActive(s: TabsState, f: (h: History) => History): TabsState {
  return { ...s, tabs: s.tabs.map((t) => (t.id === s.active ? { ...t, hist: f(t.hist) } : t)) };
}

/** Navega para `path` na aba ativa, descartando o "avançar". */
export const go = (s: TabsState, path: string) => updateActive(s, (h) =>
  h.list[h.at] === path ? h : { list: [...h.list.slice(0, h.at + 1), path], at: h.at + 1 });

export const back = (s: TabsState) => updateActive(s, (h) => ({ ...h, at: Math.max(0, h.at - 1) }));
export const forward = (s: TabsState) => updateActive(s, (h) => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) }));

/** Abre aba nova logo depois da ativa e a ativa (ou em segundo plano, como o clique do meio). */
export function open(s: TabsState, path: string, background = false): TabsState {
  const t = newTab(path);
  const i = s.tabs.findIndex((x) => x.id === s.active);
  const tabs = [...s.tabs.slice(0, i + 1), t, ...s.tabs.slice(i + 1)];
  return { tabs, active: background ? s.active : t.id };
}

/** Cópia da aba (com o histórico) logo depois dela, já ativa. */
export function duplicate(s: TabsState, id: string): TabsState {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const t = { ...newTab(""), hist: { ...s.tabs[i].hist, list: [...s.tabs[i].hist.list] } };
  return { tabs: [...s.tabs.slice(0, i + 1), t, ...s.tabs.slice(i + 1)], active: t.id };
}

/** Fecha a aba; a vizinha da direita (ou da esquerda) assume. A última aba nunca fecha: volta para `home`. */
export function close(s: TabsState, id: string, home: string): TabsState {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  if (s.tabs.length === 1) { const t = newTab(home); return { tabs: [t], active: t.id }; }
  const tabs = s.tabs.filter((t) => t.id !== id);
  const active = s.active === id ? tabs[Math.min(i, tabs.length - 1)].id : s.active;
  return { tabs, active };
}

/** Ctrl+Tab / Ctrl+Shift+Tab, dando a volta. */
export function cycle(s: TabsState, step: 1 | -1): TabsState {
  const i = s.tabs.findIndex((t) => t.id === s.active);
  return { ...s, active: s.tabs[(i + step + s.tabs.length) % s.tabs.length].id };
}

/** O que vai para o disco: só o caminho atual de cada aba. */
export const toSaved = (s: TabsState) => ({ paths: s.tabs.map(pathOf), active: s.tabs.findIndex((t) => t.id === s.active) });

export function fromSaved(saved: { paths: string[]; active: number } | null, home: string): TabsState {
  const tabs = (saved?.paths?.length ? saved.paths : [home]).map(newTab);
  return { tabs, active: tabs[Math.max(0, Math.min(tabs.length - 1, saved?.active ?? 0))].id };
}
