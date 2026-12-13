import { type ComponentProps, type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { useLayout } from "./columns";
import { type Item, sortItems } from "./folder";
import { Main } from "./Main";
import { type Selection, single } from "./selection";
import { load, save } from "./store";
import * as T from "./tabs";
import { useFolder } from "./useFolder";
import { isMainWindow } from "./windows";
import "./panes.css";

type Saved = { other: { paths: string[]; active: number }; right: boolean };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const BY_NAME = { col: "name", desc: false } as const;

type Args = {
  tabs: T.TabsState;
  setTabs: (t: T.TabsState) => void;
  showHidden: boolean;
  /** cursor do painel ativo: volta a ele quando o painel for ativado de novo */
  cursor: string | null;
  /** item a selecionar quando a pasta do painel ativado carregar (o `want` do App) */
  want: MutableRefObject<string | null>;
  setSel: (s: Selection) => void;
  /** o que F5/F6 levam: a seleção ou o item do cursor */
  chosen: string[];
  send: (paths: string[], dest: string, mode: "copy" | "move") => void;
};

/**
 * Dois painéis (F3): o App sempre mostra o painel ativo; o outro fica aqui, só para ver.
 * Ativar o outro (Tab ou clique) troca as abas dos dois de lugar.
 */
export function useDual({ tabs, setTabs, showHidden, cursor, want, setSel, chosen, send }: Args) {
  const [other, setOther] = useState<T.TabsState | null>(() => {
    const s = load<Saved | null>("dual", null);
    return s?.other?.paths?.length ? T.fromSaved(s.other, s.other.paths[0]) : null;
  });
  /** o painel ativo é o da direita */
  const [right, setRight] = useState(() => load<Saved | null>("dual", null)?.right ?? false);
  const otherCursor = useRef<string | null>(null);
  useEffect(() => { if (isMainWindow) save("dual", other ? { other: T.toSaved(other), right } : null); }, [other, right]);
  const otherPath = other ? T.pathOf(T.activeTab(other)) : null;

  const toggle = () => {
    otherCursor.current = cursor;
    setOther((o) => (o ? null : T.fromSaved(null, T.pathOf(T.activeTab(tabs)))));
    setRight(false);
  };
  /** ativa o outro painel; `pick` é o item clicado nele */
  const swap = (pick?: string) => {
    if (!other || !otherPath) return;
    const p = pick ?? otherCursor.current;
    otherCursor.current = cursor;
    if (p && same(otherPath, T.pathOf(T.activeTab(tabs)))) setSel(single(p)); // mesma pasta: não recarrega, seleciona já
    else want.current = p;
    setTabs(other);
    setOther(tabs);
    setRight((r) => !r);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".app > .main .list")?.focus());
  };

  // captura na janela: F5 deixa de atualizar e Tab deixa de andar o foco enquanto há dois painéis
  const live = useRef({ toggle, swap, other, otherPath, chosen, send });
  live.current = { toggle, swap, other, otherPath, chosen, send };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { toggle, swap, other, otherPath, chosen, send } = live.current;
      const t = e.target as Element | null;
      if (t?.closest?.("[role=dialog], .pane2")) return;
      const plain = !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (e.key === "F3" && plain) toggle();
      else if (!other || !otherPath || !plain) return;
      else if (e.key === "Tab" && !(t instanceof HTMLInputElement)) swap();
      else if (e.key === "F5" || e.key === "F6") send(chosen, otherPath, e.key === "F5" ? "copy" : "move");
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  return {
    on: !!other,
    toggle,
    cls: other ? ` dual${right ? " right" : ""}` : "",
    ui: other && <OtherPane tabs={other} showHidden={showHidden} cursor={otherCursor.current} onActivate={swap} />,
  };
}

type MainProps = ComponentProps<typeof Main>;
const noop = () => {};
// o painel inativo nunca age: o primeiro clique nele só o ativa
const inert = new Proxy({}, { get: () => noop }) as MainProps["actions"];
const nav: MainProps["nav"] = { canBack: false, canForward: false, canUp: false, back: noop, forward: noop, up: noop, go: noop, goTyped: noop, openInNewTab: noop, openFile: noop, reveal: noop };
const noErrors = new Map<string, string>();

function OtherPane({ tabs, showHidden, cursor, onActivate }: { tabs: T.TabsState; showHidden: boolean; cursor: string | null; onActivate: (pick?: string) => void }) {
  const folder = useFolder(T.pathOf(T.activeTab(tabs)), showHidden, "2");
  const layout = useLayout();
  // shortcut: o inativo mostra por nome; a ordem e a vista lembradas por pasta valem quando ele é ativado
  const items = useMemo(() => sortItems(folder.items, BY_NAME), [folder.items]);
  const sel = useMemo(() => single(items.some((it: Item) => it.path === cursor) ? cursor : items[0]?.path ?? null), [items, cursor]);
  const n = tabs.tabs.length;
  return (
    <div className="pane2" title={n > 1 ? `${n} abas neste painel (Tab ativa)` : "Tab ou clique ativa este painel"}
      onMouseDownCapture={(e) => { e.preventDefault(); onActivate((e.target as HTMLElement).closest<HTMLElement>("[data-path]")?.dataset.path); }}
      onContextMenuCapture={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      <Main passive folder={folder} nav={nav} unplugged={false} items={items} total={items.length} sort={BY_NAME} onSort={noop}
        sel={sel} onPick={noop} onSelectAll={noop} query="" onQuery={noop} errors={noErrors}
        previewOn={false} onTogglePreview={noop} view="list" setView={noop} layout={layout} actions={inert} />
    </div>
  );
}
