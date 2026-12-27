import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createVirtualizer } from "@ui-sdk/core";
import { AlertCircle, AlertTriangle, ArrowDownUp, Check, ArrowUp, FolderX, Lock, Unplug, ChevronLeft, ChevronRight, ChevronUp, Columns3, History, LayoutGrid, List, PanelRight, Rows3, Rows4, Search, SearchX, X } from "lucide-react";
import { Menu, MenuCheckboxItem, MenuContent, MenuContextTrigger, MenuGroup, MenuGroupLabel, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { dragOut } from "../api/system";
import { extraText, type Layout, useProps, ViewMenu } from "./columns";
import { useDirSizes } from "./dirSizes";
import { CrumbMenu } from "./CrumbMenu";
import { crumbsOf, type Item, type Sort, type SortCol } from "./folder";
import { GROUP_LABEL, type GroupBy, gridMove, gridRows, type GridRow, groupRows, type Row } from "./groups";
import { extOf, formatCount, formatSize, splitName } from "./format";
import { KIND_LABEL, KindIcon } from "./icons";
import { ItemMenu, type MenuActions } from "./ItemMenu";
import { Thumb } from "./preview/Thumb";
import { TagDots, VirtualCrumb } from "./TagViews";
import { GitBranchLabel, GitMark, useGit } from "./git";
import { virtualOf } from "./saved";
import { QuickLook } from "./QuickLook";
import type { Mods, Selection } from "./selection";
import { Scroll } from "./Scroll";
import { Miller } from "./Miller";
import { usePref } from "./store";
import { hint, is } from "./keys";
import type { useFolder } from "./useFolder";

export type Nav = {
  canBack: boolean; canForward: boolean; canUp: boolean;
  back: () => void; forward: () => void; up: () => void;
  go: (path: string) => void;
  /** caminho digitado na barra de endereço (pode ser de um arquivo) */
  goTyped: (path: string) => void;
  openInNewTab: (path: string) => void;
  openFile: (path: string) => void;
  /** vai para a pasta do item e o seleciona */
  reveal: (path: string) => void;
};

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
/** altura da linha (--row-h): confortável ou compacta */
const ROW = { comfortable: 32, compact: 24 } as const;
type Density = keyof typeof ROW;
type View = "list" | "grid" | "columns";
/** bloco da grade: largura mínima e altura fixa (miniatura + 2 linhas de nome) */
const TILE_W = 120, TILE_H = 148;
const COLS: [SortCol, string][] = [["name", "Nome"], ["modified", "Modificado"], ["kind", "Tipo"], ["size", "Tamanho"]];
/** altura do cabeçalho de grupo na grade */
const GRP_H = 32;
const isHead = (l: GridRow | Row | undefined) => typeof l === "object" && !Array.isArray(l);

export const kindText = (it: Item) =>
  it.kind === "folder" || it.kind === "pdf" || !extOf(it.name) ? KIND_LABEL[it.kind] : `${KIND_LABEL[it.kind]} ${extOf(it.name)}`;

function Name({ name }: { name: string }) {
  const [a, b] = splitName(name);
  return <span className="nm" title={name}><span className="a">{a}</span>{b && <span className="b">{b}</span>}</span>;
}

type Props = {
  folder: ReturnType<typeof useFolder>;
  nav: Nav;
  /** a pasta sumiu porque o disco foi desconectado */
  unplugged: boolean;
  items: Item[];
  total: number;
  sort: Sort;
  onSort: (s: Sort) => void;
  sel: Selection;
  onPick: (path: string, mods?: Mods & { cursorOnly?: boolean }) => void;
  onSelectAll: () => void;
  query: string;
  onQuery: (q: string) => void;
  /** erro da última conversão, por caminho: aparece na linha do arquivo */
  errors: Map<string, string>;
  previewOn: boolean;
  onTogglePreview: () => void;
  /** vista desta pasta (lembrada por pasta no App) */
  view: View;
  setView: (v: View) => void;
  /** ações do menu de contexto que dependem do app (fixar, converter) */
  /** colunas visíveis e agrupamento (só na lista) */
  layout: Layout;
  actions: Pick<MenuActions, "isPinned" | "togglePin" | "convert" | "converting" | "cut" | "copyItems" | "paste" | "rename" | "trash"
    | "newFolder" | "extract" | "compress" | "showHidden" | "toggleHidden" | "quick">;
  /** painel inativo (dois painéis): não escuta os atalhos da janela */
  passive?: boolean;
  /** abre o histórico de operações (só no painel principal) */
  onHistory?: () => void;
};

export function Main({ folder, nav, unplugged, items, total, sort, onSort, sel, onPick, onSelectAll, query, onQuery, errors, previewOn, onTogglePreview, view, setView, layout: fullLayout, actions, passive, onHistory }: Props) {
  const { path, error, loading, fresh } = folder;
  const git = useGit(path, folder.items);
  const scroller = useRef<HTMLDivElement>(null);
  // a vista Colunas embrulha a lista em outro pai e o React recria o elemento: largura e rolagem seguem o elemento atual
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);
  const listRef = useCallback((el: HTMLDivElement | null) => { scroller.current = el; setListEl(el); }, []);
  const filter = useRef<HTMLInputElement>(null);
  const cursor = Math.max(0, items.findIndex((it) => it.path === sel.cursor));
  const [density, setDensity] = usePref<Density>("density", "comfortable");
  const grid = view === "grid";
  const miller = view === "columns";
  // nas colunas a lista mostra só o nome, sem grupos
  const layout = miller ? { ...fullLayout, cols: [], template: "minmax(0, 1fr)", group: "none" as const, extra: false } : fullLayout;
  // a grade precisa da largura para saber quantos blocos cabem por linha
  const [width, setWidth] = useState(800);
  useEffect(() => {
    if (!listEl) return;
    const ro = new ResizeObserver(() => setWidth(listEl.clientWidth));
    ro.observe(listEl);
    return () => ro.disconnect();
  }, [listEl]);
  const perRow = grid ? Math.max(1, Math.floor((width - 16) / TILE_W)) : 1;
  const rowH = grid ? TILE_H : ROW[density] ?? ROW.comfortable;
  // cada linha virtual é um cabeçalho de grupo ou, na lista, um item e, na grade, uma fileira [início, fim) de blocos (items já vêm agrupados do App)
  const lines: GridRow[] | Row[] = useMemo(() => { const r = groupRows(items, layout.group); return grid ? gridRows(r, perRow) : r; }, [grid, perRow, items, layout.group]);
  const lineOf = useMemo(() => {
    const m: number[] = [];
    lines.forEach((l, r) => { if (typeof l === "number") m[l] = r; else if (Array.isArray(l)) for (let k = l[0]; k < l[1]; k++) m[k] = r; });
    return m;
  }, [lines]);
  const live = useRef({ items, cursor, perRow, path, lines, lineOf });
  live.current = { items, cursor, perRow, path, lines, lineOf };
  const rowOf = (i: number) => lineOf[i] ?? i;

  // só as linhas visíveis vão para o DOM; o virtualizador lê os dados atuais pelo ref
  const virtual = useMemo(() => createVirtualizer({
    count: () => live.current.lines.length,
    // cabeçalho de grupo na grade tem a altura de uma linha da lista, não de um bloco
    estimate: (i) => (grid && isHead(live.current.lines[i]) ? GRP_H : rowH),
    key: (i) => {
      const l = live.current.lines[i];
      const first = Array.isArray(l) ? l[0] : l;
      return typeof first === "number" ? live.current.items[first]?.path ?? String(i) : `#${(l as { head: string } | undefined)?.head}`;
    },
    overscan: grid ? 3 : 10,
    scrollMargin: 4,
    keep: () => [live.current.lineOf[live.current.cursor] ?? 0],
  }), [rowH, perRow, grid]); // trocar densidade, vista ou largura recria o virtualizador
  useEffect(() => (listEl ? virtual.connect(listEl) : undefined), [virtual, listEl]);
  useEffect(() => virtual.refresh(), [virtual, items, cursor, lines]);
  const rows = useSyncExternalStore(virtual.subscribe, virtual.items);
  useEffect(() => { if (items.length) virtual.scrollToIndex(rowOf(cursor), { align: "auto" }); }, [virtual, items, cursor, perRow, lines]);
  // colunas extras: lê só as linhas que estão na tela
  const shownItems = useMemo(() => (grid ? [] : rows.map((r) => lines[r.index]).filter((l): l is number => typeof l === "number").map((l) => items[l]).filter(Boolean)), [grid, rows, lines, items]);
  const propsOf = useProps(shownItems, layout.extra && !grid);
  const dirSizeOf = useDirSizes(shownItems, layout.dirSizes && !grid);

  // barra de endereço: digitar ou colar um caminho (Ctrl+L, Alt+D, F4 ou clique no espaço livre das migalhas)
  const [typing, setTyping] = useState<string | null>(null);
  const addr = useRef<HTMLInputElement>(null);
  useEffect(() => { if (typing !== null) addr.current?.select(); }, [typing !== null]);
  useEffect(() => setTyping(null), [path]);
  const [look, setLook] = useState(false); // Quick Look (Espaço)
  useEffect(() => setLook(false), [path]);
  const submitAddr = () => {
    const p = (typing ?? "").trim().replace(/^"(.*)"$/, "$1").replace(/\//g, "\\");
    setTyping(null);
    scroller.current?.focus();
    if (p) nav.goTyped(/^[a-z]:$/i.test(p) ? `${p}\\` : p);
  };

  // Ctrl+F leva ao filtro de qualquer lugar da janela
  useEffect(() => {
    if (passive) return;
    const onDoc = (e: KeyboardEvent) => {
      if (is(e, "filter")) { e.preventDefault(); filter.current?.select(); }
      else if (is(e, "address")) { e.preventDefault(); setTyping(live.current.path); }
    };
    window.addEventListener("keydown", onDoc);
    return () => window.removeEventListener("keydown", onDoc);
  }, []);

  const open = (it: Item | undefined) => { if (it) (it.isDir ? nav.go : nav.openFile)(it.path); };
  const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 480) / rowH) - 1) * perRow;

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (k === "ContextMenu" || (k === "F10" && e.shiftKey)) { setCtx(items[cursor] ? [items[cursor].path] : []); return; } // o menu abre sozinho
    // na grade ←→ andam um bloco e ↑↓ uma fileira (na mesma coluna, pulando cabeçalhos de grupo)
    const side = grid ? { ArrowRight: cursor + 1, ArrowLeft: cursor - 1 } : {};
    const vert = grid ? { ArrowDown: gridMove(lines as GridRow[], lineOf, cursor, 1), ArrowUp: gridMove(lines as GridRow[], lineOf, cursor, -1) } : { ArrowDown: cursor + 1, ArrowUp: cursor - 1 };
    const to = ({ ...side, ...vert, PageDown: cursor + page, PageUp: cursor - page, Home: 0, End: items.length - 1 } as Record<string, number>)[k];
    if (miller && k === "ArrowRight" && !e.shiftKey) { if (items[cursor]?.isDir) nav.go(items[cursor].path); }
    else if (miller && k === "ArrowLeft" && !e.shiftKey) nav.up();
    else if (to !== undefined && items.length) {
      const it = items[Math.max(0, Math.min(items.length - 1, to))];
      // Shift estende; Ctrl só move o cursor (Ctrl+Espaço marca), como no Explorer
      onPick(it.path, { shift: e.shiftKey, cursorOnly: e.ctrlKey && !e.shiftKey });
    } else if (k === " " && e.ctrlKey && items[cursor]) onPick(items[cursor].path, { ctrl: true });
    else if (k === " " && items[cursor]) setLook(true);
    else if (is(e, "selectAll")) onSelectAll();
    else if (is(e, "copy")) actions.copyItems(chosen().map((i) => i.path));
    else if (is(e, "cut")) actions.cut(chosen().map((i) => i.path));
    else if (is(e, "paste")) actions.paste?.(path);
    else if (is(e, "trash")) actions.trash(chosen());
    else if (is(e, "rename")) actions.rename(chosen());
    else if (k === "Enter") open(items[cursor]);
    else if (k === "Backspace") nav.up();
    else if (k === "Escape" && query) onQuery("");
    else return;
    e.preventDefault();
  };

  // as ações de teclado valem para a seleção, ou para o item do cursor se nada estiver marcado
  const chosen = () => { const m = items.filter((it) => sel.marked.has(it.path)); return m.length ? m : items[cursor] ? [items[cursor]] : []; };

  const onFilterKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { onQuery(""); scroller.current?.focus(); }
    else if (e.key === "ArrowDown" || e.key === "Enter") { scroller.current?.focus(); if (e.key === "Enter") open(items[cursor]); }
    else return;
    e.preventDefault();
  };

  // menu de contexto: os itens clicados (a seleção, se o clique foi nela) ou a pasta (área vazia)
  const [ctx, setCtx] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 6000); return () => clearTimeout(t); }, [note]);
  const onContextMenu = (e: React.MouseEvent) => {
    const p = (e.target as HTMLElement).closest<HTMLElement>("[data-path]")?.dataset.path;
    if (!p) { setCtx([]); return; }
    if (!sel.marked.has(p)) onPick(p);
    setCtx(sel.marked.has(p) ? [...sel.marked] : [p]);
  };
  const ctxItems = items.filter((it) => ctx.includes(it.path));
  const menu: MenuActions = { ...actions, open, openInNewTab: nav.openInNewTab, reload: folder.reload, view: grid ? "grid" : "list", setView, fail: setNote };

  // arrastar para fora: passou de 6 px com o botão apertado, o Windows assume o arrasto
  const press = useRef<{ x: number; y: number; path: string } | null>(null);
  const onDragMove = (e: React.MouseEvent) => {
    const p = press.current;
    if (!p || e.buttons !== 1 || Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
    press.current = null;
    dragOut(sel.marked.has(p.path) ? [...sel.marked] : [p.path]).catch((err) => setNote(String(err)));
  };
  const itemEvents = (it: Item) => ({
    "data-path": it.path,
    "data-dir": it.isDir || undefined, // spring.ts abre a pasta ao segurar um arrasto sobre ela
    onMouseDown: (e: React.MouseEvent) => { if (e.shiftKey) e.preventDefault(); /* evita selecionar texto */ if (e.button === 0) press.current = { x: e.clientX, y: e.clientY, path: it.path }; },
    onClick: (e: React.MouseEvent) => onPick(it.path, { shift: e.shiftKey, ctrl: e.ctrlKey }),
    onAuxClick: (e: React.MouseEvent) => { if (e.button === 1 && it.isDir) nav.openInNewTab(it.path); },
    onDoubleClick: () => open(it),
  });

  const marked = items.filter((it) => sel.marked.has(it.path));
  const markedSize = marked.reduce((s, it) => s + (it.isDir ? 0 : it.size), 0);

  return (
    <main className="main" style={{ "--row-h": `${rowH}px` } as React.CSSProperties}>
      <div className="toolbar">
        <button className="ib" aria-label="Voltar" disabled={!nav.canBack} onClick={nav.back}><ChevronLeft {...I} /></button>
        <button className="ib" aria-label="Avançar" disabled={!nav.canForward} onClick={nav.forward}><ChevronRight {...I} /></button>
        <button className="ib" aria-label="Pasta acima" disabled={!nav.canUp} onClick={nav.up}><ArrowUp {...I} /></button>
        {typing !== null ? (
          <input ref={addr} className="addr" value={typing} onChange={(e) => setTyping(e.target.value)} spellCheck={false} aria-label="Endereço"
            onKeyDown={(e) => { if (e.key === "Enter") submitAddr(); else if (e.key === "Escape") { setTyping(null); scroller.current?.focus(); } else return; e.preventDefault(); }}
            onBlur={() => setTyping(null)} />
        ) : (
        <nav className="crumbs" aria-label="Caminho" title="Clique no espaço livre (ou Ctrl+L) para digitar um caminho"
          onClick={(e) => { if (e.target === e.currentTarget) setTyping(path); }}>
          {virtualOf(path) ? <VirtualCrumb path={path} /> : crumbsOf(path).map(([name, to], i, all) => (
            <span key={to} className="crumb">
              {i > 0 && <CrumbMenu dir={all[i - 1][1]} next={to} onGo={nav.go} />}
              <button title={name} onClick={() => nav.go(to)} onAuxClick={(e) => { if (e.button === 1) nav.openInNewTab(to); }}>{name}</button>
              {i === all.length - 1 && <CrumbMenu dir={to} onGo={nav.go} />}
            </span>
          ))}
        </nav>
        )}
        <label className="filter">
          <Search {...I} />
          <input ref={filter} value={query} onChange={(e) => onQuery(e.target.value)} onKeyDown={onFilterKey}
            placeholder="Filtrar nesta pasta" aria-label="Filtrar nesta pasta" spellCheck={false} />
          {query && <button className="clear" aria-label="Limpar filtro" onClick={() => { onQuery(""); filter.current?.focus(); }}><X size={14} strokeWidth={1.5} aria-hidden /></button>}
        </label>
        <button className={`ib${view === "list" ? " on" : ""}`} aria-label="Lista" title="Lista" aria-pressed={view === "list"} onClick={() => setView("list")}><List {...I} /></button>
        <button className={`ib${grid ? " on" : ""}`} aria-label="Grade" title="Grade" aria-pressed={grid} onClick={() => setView("grid")}><LayoutGrid {...I} /></button>
        <button className={`ib${miller ? " on" : ""}`} aria-label="Colunas" title="Colunas (← → andam entre as pastas)" aria-pressed={miller} onClick={() => setView("columns")}><Columns3 {...I} /></button>
        {grid || miller ? (
          // sem cabeçalho de colunas na grade: a ordem fica neste menu
          <Menu>
            <MenuTrigger className="ib" aria-label="Ordenar por" title="Ordenar por"><ArrowDownUp {...I} /></MenuTrigger>
            <MenuContent className="menu" align="end">
              <MenuRadioGroup value={sort.col} onValueChange={(col) => onSort({ col: col as SortCol, desc: col === "modified" || col === "size" })}>
                {COLS.map(([col, label]) => <MenuRadioItem key={col} value={col} className="mi"><MenuItemIndicator className="mind" keepMounted>{sort.col === col && <Check size={14} strokeWidth={2} />}</MenuItemIndicator>{label}</MenuRadioItem>)}
              </MenuRadioGroup>
              <MenuSeparator className="msep" />
              <MenuCheckboxItem value="desc" className="mi" checked={sort.desc} onCheckedChange={(desc) => onSort({ ...sort, desc })}><MenuItemIndicator className="mind" keepMounted>{sort.desc && <Check size={14} strokeWidth={2} />}</MenuItemIndicator>Ordem decrescente</MenuCheckboxItem>
              {grid && <>
                <MenuSeparator className="msep" />
                <MenuGroup>
                  <MenuGroupLabel className="mlabel">Agrupar por</MenuGroupLabel>
                  <MenuRadioGroup value={layout.group} onValueChange={(g) => layout.setGroup(g as GroupBy)}>
                    {(Object.keys(GROUP_LABEL) as GroupBy[]).map((g) => <MenuRadioItem key={g} value={g} className="mi"><MenuItemIndicator className="mind" keepMounted>{layout.group === g && <Check size={14} strokeWidth={2} />}</MenuItemIndicator>{GROUP_LABEL[g]}</MenuRadioItem>)}
                  </MenuRadioGroup>
                </MenuGroup>
              </>}
            </MenuContent>
          </Menu>
        ) : (<>
          <ViewMenu layout={layout} />
          <button className="ib" aria-label={density === "compact" ? "Linhas confortáveis" : "Linhas compactas"} title={density === "compact" ? "Linhas confortáveis" : "Linhas compactas"}
            onClick={() => setDensity((d) => (d === "compact" ? "comfortable" : "compact"))}>
            {density === "compact" ? <Rows3 {...I} /> : <Rows4 {...I} />}
          </button>
        </>)}
        <span className="vsep" />
        {onHistory && <button className="ib" aria-label="Histórico de operações" title={`Histórico de operações${hint("history") ? ` (${hint("history")})` : ""}`} onClick={onHistory}><History {...I} /></button>}
        <button className={`ib${previewOn ? " on" : ""}`} aria-label="Painel de prévia" title={`${previewOn ? "Esconder" : "Mostrar"} a prévia${hint("preview") ? ` (${hint("preview")})` : ""}`} aria-pressed={previewOn} onClick={onTogglePreview}><PanelRight {...I} /></button>
      </div>

      {view === "list" && <div className="cols" role="row" style={{ gridTemplateColumns: layout.template }}>
        {[{ id: "name", label: "Nome", sort: "name" as SortCol }, ...layout.cols].map(({ id, label, sort: col }) => {
          if (!col) return <span key={id} role="columnheader" className="xh">{label}</span>; // coluna sem ordem
          const on = sort.col === col;
          return (
            <button key={id} className={on ? "sorted" : ""} role="columnheader"
              aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"}
              onClick={() => onSort({ col, desc: on ? !sort.desc : col === "modified" || col === "size" })}>
              {label}
              {on && <ChevronUp className={`arrow${sort.desc ? " desc" : ""}`} size={12} strokeWidth={1.5} aria-hidden />}
            </button>
          );
        })}
      </div>}

      <Miller on={miller} path={path} cursor={items[cursor]} showHidden={actions.showHidden} onReveal={nav.reveal} onOpen={open}>
      <Menu>
      <MenuContextTrigger className="ctx" disabled={!!error} onContextMenuCapture={onContextMenu}>
      <Scroll className={`list${grid ? " grid" : ""}`} ref={listRef} tabIndex={0} role="listbox" aria-label="Arquivos" aria-multiselectable onKeyDown={onKey}
        aria-activedescendant={items[cursor] ? `row-${cursor}` : undefined}
        onMouseMove={onDragMove} onMouseUp={() => { press.current = null; }}>
        {error ? (
          unplugged ? (
            <div className="empty danger">
              <div className="badge"><Unplug size={24} strokeWidth={1.5} aria-hidden /></div>
              <h3>O disco {crumbsOf(path)[0]?.[0]} foi desconectado</h3>
              <p>Conecte-o de novo para continuar em <span className="mono">{path}</span>. A aba volta sozinha quando ele aparecer.</p>
              <div className="acts"><button className="btn ghost" onClick={nav.back} disabled={!nav.canBack}>Voltar</button></div>
            </div>
          ) : error.kind === "denied" ? (
            <div className="empty danger">
              <div className="badge"><Lock size={24} strokeWidth={1.5} aria-hidden /></div>
              <h3>Sem permissão para abrir esta pasta</h3>
              <p>O Windows restringe <span className="mono">{path}</span> a administradores ou a outro usuário.</p>
              <div className="acts"><button className="btn ghost" onClick={nav.back} disabled={!nav.canBack}>Voltar</button><button className="btn ghost" onClick={nav.up} disabled={!nav.canUp}>Pasta acima</button></div>
            </div>
          ) : error.kind === "missing" ? (
            <div className="empty danger">
              <div className="badge"><FolderX size={24} strokeWidth={1.5} aria-hidden /></div>
              <h3>Esta pasta não existe mais</h3>
              <p><span className="mono">{path}</span> foi apagada, movida ou renomeada.</p>
              <div className="acts"><button className="btn ghost" onClick={nav.up} disabled={!nav.canUp}>Ir para a pasta acima</button></div>
            </div>
          ) : (
            <div className="empty danger">
              <div className="badge"><AlertCircle size={24} strokeWidth={1.5} aria-hidden /></div>
              <h3>Não deu para abrir a pasta</h3><p>{error.message}</p>
              <div className="acts"><button className="btn ghost" onClick={folder.reload}>Tentar de novo</button></div>
            </div>
          )
        ) : !loading && items.length === 0 && query ? (
          <div className="empty">
            <div className="badge"><SearchX size={24} strokeWidth={1.5} aria-hidden /></div>
            <h3>Nada com “{query}” nesta pasta</h3>
            <p>O filtro olha só o nome dos itens desta pasta. Para buscar em todos os discos, use Ctrl+K.</p>
            <div className="acts"><button className="btn ghost" onClick={() => onQuery("")}>Limpar filtro</button></div>
          </div>
        ) : !loading && items.length === 0 ? (
          <div className="empty"><div className="badge"><KindIcon kind="folder" size={24} /></div><h3>Esta pasta está vazia</h3></div>
        ) : (
          <div key={folder.shown} className="rows enter" style={{ height: virtual.size() }}>
            {grid ? rows.map(({ index: r, start }) => {
              const l = (lines as GridRow[])[r];
              if (l === undefined) return null;
              if (!Array.isArray(l)) return (
                <div key={`#${l.head}`} className="row grp" role="presentation" style={{ transform: `translateY(${start}px)`, height: GRP_H }}>
                  {l.head}<span className="gc">{formatCount(l.count)}</span>
                </div>
              );
              return (
              <div key={items[l[0]]?.path ?? r} className="tiles" style={{ transform: `translateY(${start}px)`, gridTemplateColumns: `repeat(${perRow}, minmax(0, 1fr))` }}>
                {items.slice(l[0], l[1]).map((it, j) => {
                  const i = l[0] + j;
                  const on = sel.marked.has(it.path);
                  const err = errors.get(it.path);
                  return (
                    <div key={it.path} id={`row-${i}`} className={`tile${on ? " sel" : ""}${it.hidden ? " hid" : ""}${i === cursor ? " cur" : ""}${fresh.has(it.path) ? " new" : ""}`} role="option"
                      aria-selected={on} aria-setsize={items.length} aria-posinset={i + 1} title={err ? `${it.name}\nNão converteu: ${err}` : it.name} {...itemEvents(it)}>
                      <span className="pic">
                        {it.kind === "image" || it.kind === "video" || it.kind === "other"
                          ? <Thumb path={it.path} mtime={it.mtime} size={192} className="gthumb" fallback={<KindIcon kind={it.kind} size={40} />} />
                          : <KindIcon kind={it.kind} size={40} />}
                        {err && <span className="gerr"><AlertTriangle size={14} aria-hidden /></span>}
                        {fresh.has(it.path) && <span className="tag">novo</span>}
                      </span>
                      <span className="gn">{it.name}<GitMark git={git} name={it.name} /><TagDots path={it.path} /></span>
                    </div>
                  );
                })}
              </div>
              );
            }) : rows.map(({ index: r, start }) => {
              const l = (lines as Row[])[r];
              if (l === undefined) return null;
              if (typeof l !== "number") return (
                <div key={`#${l.head}`} className="row grp" role="presentation" style={{ transform: `translateY(${start}px)` }}>
                  {l.head}<span className="gc">{formatCount(l.count)}</span>
                </div>
              );
              const i = l;
              const it = items[i];
              if (!it) return null;
              const on = sel.marked.has(it.path);
              const err = errors.get(it.path);
              return (
                <div key={it.path} id={`row-${i}`} className={`row${on ? " sel" : ""}${it.hidden ? " hid" : ""}${i === cursor ? " cur" : ""}${fresh.has(it.path) ? " new" : ""}${err ? " err" : ""}`} role="option"
                  aria-selected={on} aria-setsize={items.length} aria-posinset={i + 1}
                  style={{ transform: `translateY(${start}px)`, gridTemplateColumns: layout.template }} {...itemEvents(it)}>
                  <span className="n">
                    {it.kind === "image" || it.kind === "video" || it.kind === "other"
                      ? <Thumb path={it.path} mtime={it.mtime} size={40} className="thumb" fallback={<KindIcon kind={it.kind} />} />
                      : <KindIcon kind={it.kind} />}
                    <Name name={it.name} /><GitMark git={git} name={it.name} /><TagDots path={it.path} />{fresh.has(it.path) && <span className="tag">novo</span>}</span>
                  {err && layout.cols.length > 1
                    // shortcut: linha fica com 32 px (lista virtualizada de altura fixa); a mensagem inteira vai no title
                    ? <span className="errmsg" title={err} style={{ gridColumn: `span ${layout.cols.length - 1}` }}><AlertTriangle size={14} aria-hidden />Não converteu: {err}</span>
                    : layout.cols.map((c) => c.id === "size" ? null
                      : c.id === "modified" ? <span key={c.id} className="d">{it.modified}</span>
                      : c.id === "kind" ? <span key={c.id} className="t">{kindText(it)}</span>
                      : <span key={c.id} className="x">{it.isDir ? "" : extraText(c.id, propsOf(it)) ?? "…"}</span>)}
                  {layout.cols.some((c) => c.id === "size") && <span className="sz">{!it.isDir ? formatSize(it.size) : !layout.dirSizes ? "" : dirSizeOf(it) === undefined ? "…" : dirSizeOf(it) === null ? "" : formatSize(dirSizeOf(it))}</span>}
                </div>
              );
            })}
          </div>
        )}
      </Scroll>
      </MenuContextTrigger>
      <ItemMenu items={ctxItems} folder={path} all={items} a={menu} />
      </Menu>
      </Miller>
      {look && items[cursor] && <QuickLook items={items} index={cursor} onMove={(p) => onPick(p)} onOpen={open} onClose={() => setLook(false)} />}

      <div className="status">
        <span>{loading ? "Lendo…" : query ? `${formatCount(items.length)} de ${formatCount(total)} itens` : `${formatCount(total)} itens`}</span>
        {marked.length === 1 && !marked[0].isDir && <span>1 selecionado ({formatSize(markedSize)})</span>}
        {marked.length > 1 && <span>{formatCount(marked.length)} selecionados{markedSize ? ` (${formatSize(markedSize)})` : ""}</span>}
        <GitBranchLabel git={git} />
        {note && <span className="r fail" role="alert" title={note}><AlertTriangle size={12} aria-hidden />{note}</span>}
      </div>
    </main>
  );
}
