import { type ComponentProps, type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { is } from "./keys";
import { extraValue, useLayout, useProps } from "./columns";
import { crumbsOf, isExtraSort, type Item, type Sort, sortItems } from "./folder";
import { groupItems } from "./groups";
import { Main } from "./Main";
import { type Selection, single } from "./selection";
import { load, save, usePref } from "./store";
import * as T from "./tabs";
import { useFolder } from "./useFolder";
import { isMainWindow } from "./windows";
import { Scroll } from "./Scroll";
import "./panes.css";

export type Saved = { other: { paths: string[]; active: number }; right: boolean };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const BY_NAME: Sort = { col: "name", desc: false };
type View = "list" | "grid" | "columns";
/** o que o App lembra por pasta (chave "folderPrefs") */
type FolderPrefs = { sort?: Sort; view?: View };
/** clique no painel inativo: o item ou a aba sob o mouse e o botão */
type Hit = { pick?: string; item?: Item; tab?: string; button: number; x: number; y: number };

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
  /** abre o item (pasta entra, arquivo abre no programa padrão) */
  open: (it: Item) => void;
};

/**
 * Dois painéis (F3): o App sempre mostra o painel ativo; o outro fica aqui, só para ver.
 * Ativar o outro (Tab ou clique) troca as abas dos dois de lugar.
 */
export function useDual({ tabs, setTabs, showHidden, cursor, want, setSel, chosen, send, open }: Args) {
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
  /** ativa o outro painel; `pick` é o item clicado nele e `tab`, a aba clicada na barra dele */
  const swap = (pick?: string, tab?: string) => {
    if (!other || !otherPath) return;
    const next = tab ? { ...other, active: tab } : other;
    const p = pick ?? (tab ? null : otherCursor.current);
    otherCursor.current = cursor;
    if (p && same(T.pathOf(T.activeTab(next)), T.pathOf(T.activeTab(tabs)))) setSel(single(p)); // mesma pasta: não recarrega, seleciona já
    else want.current = p;
    setTabs(next);
    setOther(tabs);
    setRight((r) => !r);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(".app > .main .list")?.focus());
  };

  // o clique que ativou o painel continua valendo: o 2º clique de um duplo abre o item e o botão direito abre o menu
  const armed = useRef<{ item?: Item; t: number } | null>(null);
  const swallow = useRef(false);
  const menuAt = useRef<Hit | null>(null);
  const activate = (h: Hit) => {
    swap(h.pick, h.tab);
    if (h.button === 0 && !h.tab) armed.current = { item: h.item, t: performance.now() };
    if (h.button === 2) menuAt.current = h;
  };
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const a = armed.current;
      armed.current = null;
      if (!a || e.button !== 0 || e.detail < 2 || performance.now() - a.t > 600) return;
      e.preventDefault(); e.stopPropagation();
      swallow.current = true; // o click e o dblclick deste 2º clique não chegam à lista recém-ativada
      if (a.item) live.current.open(a.item);
    };
    const onClick = (e: MouseEvent) => {
      if (!swallow.current) return;
      e.stopPropagation();
      if (e.type === "dblclick") swallow.current = false;
    };
    // o menu do clique direito abre quando a lista do painel ativado já mostra o item
    const onMenu = (e: MouseEvent) => {
      const h = menuAt.current;
      if (!h) return;
      menuAt.current = null;
      e.preventDefault(); e.stopPropagation();
      let tries = 0;
      const fire = () => {
        const el = document.querySelector<HTMLElement>(h.pick ? `.app > .main [data-path="${CSS.escape(h.pick)}"]` : ".app > .main .list");
        if (!el) { if (++tries < 60) requestAnimationFrame(fire); return; }
        el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: h.x, clientY: h.y }));
      };
      requestAnimationFrame(fire);
    };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("click", onClick, true);
    window.addEventListener("dblclick", onClick, true);
    window.addEventListener("contextmenu", onMenu, true);
    return () => {
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("dblclick", onClick, true);
      window.removeEventListener("contextmenu", onMenu, true);
    };
  }, []);

  // captura na janela: F5 deixa de atualizar e Tab deixa de andar o foco enquanto há dois painéis
  const live = useRef({ toggle, swap, other, otherPath, chosen, send, open });
  live.current = { toggle, swap, other, otherPath, chosen, send, open };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { toggle, swap, other, otherPath, chosen, send } = live.current;
      const t = e.target as Element | null;
      if (t?.closest?.("[role=dialog], .pane2")) return;
      if (is(e, "dual")) toggle();
      else if (!other || !otherPath) return;
      else if (is(e, "dualSwap") && !(t instanceof HTMLInputElement)) swap();
      else if (is(e, "dualCopy") || is(e, "dualMove")) send(chosen, otherPath, is(e, "dualCopy") ? "copy" : "move");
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
    /** pastas dos dois painéis, da esquerda para a direita */
    pair: otherPath ? (right ? { left: otherPath, right: T.pathOf(T.activeTab(tabs)) } : { left: T.pathOf(T.activeTab(tabs)), right: otherPath }) : null,
    /** o segundo painel como vai para o disco, e a volta (espaços de trabalho) */
    saved: (other ? { other: T.toSaved(other), right } : null) as Saved | null,
    restore: (s: Saved | null) => { otherCursor.current = null; setOther(s ? T.fromSaved(s.other, s.other.paths[0]) : null); setRight(s?.right ?? false); },
    cls: other ? ` dual${right ? " right" : ""}` : "",
    ui: other && <OtherPane tabs={other} showHidden={showHidden} cursor={otherCursor.current} onActivate={activate} />,
  };
}

type MainProps = ComponentProps<typeof Main>;
const noop = () => {};
const nav: MainProps["nav"] = { canBack: false, canForward: false, canUp: false, back: noop, forward: noop, up: noop, go: noop, goTyped: noop, openInNewTab: noop, openFile: noop, reveal: noop };
const noErrors = new Map<string, string>();

function OtherPane({ tabs, showHidden, cursor, onActivate }: { tabs: T.TabsState; showHidden: boolean; cursor: string | null; onActivate: (h: Hit) => void }) {
  const path = T.pathOf(T.activeTab(tabs));
  const folder = useFolder(path, showHidden, "2");
  const layout = useLayout();
  // a mesma ordem e vista que o App lembra para esta pasta
  const [prefs] = usePref<Record<string, FolderPrefs>>("folderPrefs", {});
  const [lastView] = usePref<View>("view", "list");
  const here = prefs[path.toLowerCase()] ?? {};
  const sort = here.sort ?? BY_NAME;
  const view = here.view ?? lastView;
  const sortProps = useProps(folder.items, isExtraSort(sort.col));
  const items = useMemo(() => groupItems(sortItems(folder.items, sort, (it) => extraValue(sort.col, sortProps(it))), view === "list" ? layout.group : "none"), [folder.items, sort, sortProps, view, layout.group]);
  const sel = useMemo(() => single(items.some((it: Item) => it.path === cursor) ? cursor : items[0]?.path ?? null), [items, cursor]);
  // o painel inativo nunca age por conta própria: o clique ativa e é repassado ao painel ativado
  const actions = useMemo(() => new Proxy({ showHidden }, { get: (t, k) => (k in t ? t[k as "showHidden"] : noop) }) as unknown as MainProps["actions"], [showHidden]);
  return (
    <div className="pane2" title="Tab ou clique ativa este painel"
      onMouseDownCapture={(e) => {
        e.preventDefault();
        const el = e.target as HTMLElement;
        const pick = el.closest<HTMLElement>("[data-path]")?.dataset.path;
        onActivate({ pick, item: items.find((it) => it.path === pick), tab: el.closest<HTMLElement>("[data-tab]")?.dataset.tab, button: e.button, x: e.clientX, y: e.clientY });
      }}>
      <Scroll x y={false} area="ptabs-sa" className="ptabs" role="tablist" aria-label="Abas deste painel">
        {tabs.tabs.map((t) => {
          const p = T.pathOf(t);
          return <button key={t.id} role="tab" tabIndex={-1} aria-selected={t.id === tabs.active} className={`ptab${t.id === tabs.active ? " on" : ""}`} title={p} data-tab={t.id}>{crumbsOf(p).slice(-1)[0]?.[0] ?? p}</button>;
        })}
      </Scroll>
      <Main passive folder={folder} nav={nav} unplugged={false} items={items} total={items.length} sort={sort} onSort={noop}
        sel={sel} onPick={noop} onSelectAll={noop} query="" onQuery={noop} errors={noErrors}
        previewOn={false} onTogglePreview={noop} view={view} setView={noop} layout={layout} actions={actions} />
    </div>
  );
}
