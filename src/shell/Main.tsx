import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createVirtualizer } from "@ui-sdk/core";
import { AlertCircle, AlertTriangle, ArrowUp, FolderX, Lock, Unplug, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LayoutGrid, List, PanelRight, Search, SearchX, X } from "lucide-react";
import { crumbsOf, type Item, type Sort, type SortCol } from "./folder";
import { extOf, formatCount, formatSize, splitName } from "./format";
import { KIND_LABEL, KindIcon } from "./icons";
import { Thumb } from "./preview/Thumb";
import type { Mods, Selection } from "./selection";
import type { useFolder } from "./useFolder";

export type Nav = {
  canBack: boolean; canForward: boolean; canUp: boolean;
  back: () => void; forward: () => void; up: () => void;
  go: (path: string) => void;
  openInNewTab: (path: string) => void;
  openFile: (path: string) => void;
};

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
const ROW = 32; // --row-h
const COLS: [SortCol, string][] = [["name", "Nome"], ["modified", "Modificado"], ["kind", "Tipo"], ["size", "Tamanho"]];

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
};

export function Main({ folder, nav, unplugged, items, total, sort, onSort, sel, onPick, onSelectAll, query, onQuery, errors }: Props) {
  const { path, error, loading, fresh } = folder;
  const scroller = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLInputElement>(null);
  const cursor = Math.max(0, items.findIndex((it) => it.path === sel.cursor));
  const live = useRef({ items, cursor });
  live.current = { items, cursor };

  // só as linhas visíveis vão para o DOM; o virtualizador lê os dados atuais pelo ref
  const virtual = useMemo(() => createVirtualizer({
    count: () => live.current.items.length,
    estimate: () => ROW,
    key: (i) => live.current.items[i]?.path ?? String(i),
    overscan: 10,
    scrollMargin: 4,
    keep: () => [live.current.cursor],
  }), []);
  useEffect(() => virtual.connect(scroller.current!), [virtual]);
  useEffect(() => virtual.refresh(), [virtual, items, cursor]);
  const rows = useSyncExternalStore(virtual.subscribe, virtual.items);
  useEffect(() => { if (items.length) virtual.scrollToIndex(cursor, { align: "auto" }); }, [virtual, items, cursor]);

  // Ctrl+F leva ao filtro de qualquer lugar da janela
  useEffect(() => {
    const onDoc = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key.toLowerCase() === "f") { e.preventDefault(); filter.current?.select(); }
    };
    window.addEventListener("keydown", onDoc);
    return () => window.removeEventListener("keydown", onDoc);
  }, []);

  const open = (it: Item | undefined) => { if (it) (it.isDir ? nav.go : nav.openFile)(it.path); };
  const page = Math.max(1, Math.floor((scroller.current?.clientHeight ?? 480) / ROW) - 1);

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    const to = { ArrowDown: cursor + 1, ArrowUp: cursor - 1, PageDown: cursor + page, PageUp: cursor - page, Home: 0, End: items.length - 1 }[k];
    if (to !== undefined && items.length) {
      const it = items[Math.max(0, Math.min(items.length - 1, to))];
      // Shift estende; Ctrl só move o cursor (Ctrl+Espaço marca), como no Explorer
      onPick(it.path, { shift: e.shiftKey, cursorOnly: e.ctrlKey && !e.shiftKey });
    } else if (k === " " && e.ctrlKey && items[cursor]) onPick(items[cursor].path, { ctrl: true });
    else if (k.toLowerCase() === "a" && e.ctrlKey) onSelectAll();
    else if (k === "Enter") open(items[cursor]);
    else if (k === "Backspace") nav.up();
    else if (k === "Escape" && query) onQuery("");
    else return;
    e.preventDefault();
  };

  const onFilterKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { onQuery(""); scroller.current?.focus(); }
    else if (e.key === "ArrowDown" || e.key === "Enter") { scroller.current?.focus(); if (e.key === "Enter") open(items[cursor]); }
    else return;
    e.preventDefault();
  };

  const marked = items.filter((it) => sel.marked.has(it.path));
  const markedSize = marked.reduce((s, it) => s + (it.isDir ? 0 : it.size), 0);

  return (
    <main className="main">
      <div className="toolbar">
        <button className="ib" aria-label="Voltar" disabled={!nav.canBack} onClick={nav.back}><ChevronLeft {...I} /></button>
        <button className="ib" aria-label="Avançar" disabled={!nav.canForward} onClick={nav.forward}><ChevronRight {...I} /></button>
        <button className="ib" aria-label="Pasta acima" disabled={!nav.canUp} onClick={nav.up}><ArrowUp {...I} /></button>
        <nav className="crumbs" aria-label="Caminho">
          {crumbsOf(path).map(([name, to], i) => (
            <span key={to} className="crumb">
              {i > 0 && <span className="sep"><ChevronRight size={12} strokeWidth={1.5} aria-hidden /></span>}
              <button onClick={() => nav.go(to)} onAuxClick={(e) => { if (e.button === 1) nav.openInNewTab(to); }}>{name}</button>
            </span>
          ))}
        </nav>
        <label className="filter">
          <Search {...I} />
          <input ref={filter} value={query} onChange={(e) => onQuery(e.target.value)} onKeyDown={onFilterKey}
            placeholder="Filtrar nesta pasta" aria-label="Filtrar nesta pasta" spellCheck={false} />
          {query && <button className="clear" aria-label="Limpar filtro" onClick={() => { onQuery(""); filter.current?.focus(); }}><X size={14} strokeWidth={1.5} aria-hidden /></button>}
        </label>
        <button className="ib on" aria-label="Lista"><List {...I} /></button>
        <button className="ib" aria-label="Grade"><LayoutGrid {...I} /></button>
        <span className="vsep" />
        <button className="ib on" aria-label="Painel de prévia"><PanelRight {...I} /></button>
      </div>

      <div className="cols" role="row">
        {COLS.map(([col, label]) => {
          const on = sort.col === col;
          return (
            <button key={col} className={on ? "sorted" : ""} role="columnheader"
              aria-sort={on ? (sort.desc ? "descending" : "ascending") : "none"}
              onClick={() => onSort({ col, desc: on ? !sort.desc : col === "modified" || col === "size" })}>
              {label}
              {on && (sort.desc ? <ChevronDown size={12} strokeWidth={1.5} aria-hidden /> : <ChevronUp size={12} strokeWidth={1.5} aria-hidden />)}
            </button>
          );
        })}
      </div>

      <div className="list" ref={scroller} tabIndex={0} role="listbox" aria-label="Arquivos" aria-multiselectable onKeyDown={onKey}
        aria-activedescendant={items[cursor] ? `row-${cursor}` : undefined}>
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
          <div className="rows" style={{ height: virtual.size() }}>
            {rows.map(({ index: i, start }) => {
              const it = items[i];
              if (!it) return null;
              const on = sel.marked.has(it.path);
              const err = errors.get(it.path);
              return (
                <div key={it.path} id={`row-${i}`} className={`row${on ? " sel" : ""}${i === cursor ? " cur" : ""}${fresh.has(it.path) ? " new" : ""}${err ? " err" : ""}`} role="option"
                  aria-selected={on} aria-setsize={items.length} aria-posinset={i + 1}
                  style={{ transform: `translateY(${start}px)` }}
                  onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); /* evita selecionar texto */ }}
                  onClick={(e) => onPick(it.path, { shift: e.shiftKey, ctrl: e.ctrlKey })}
                  onAuxClick={(e) => { if (e.button === 1 && it.isDir) nav.openInNewTab(it.path); }}
                  onDoubleClick={() => open(it)}>
                  <span className="n">
                    {it.kind === "image" || it.kind === "video"
                      ? <Thumb path={it.path} mtime={it.mtime} size={40} className="thumb" fallback={<KindIcon kind={it.kind} />} />
                      : <KindIcon kind={it.kind} />}
                    <Name name={it.name} />{fresh.has(it.path) && <span className="tag">novo</span>}</span>
                  {err
                    // shortcut: linha fica com 32 px (lista virtualizada de altura fixa); a mensagem inteira vai no title
                    ? <span className="errmsg" title={err}><AlertTriangle size={14} aria-hidden />Não converteu: {err}</span>
                    : <><span className="d">{it.modified}</span><span className="t">{kindText(it)}</span></>}
                  <span className="sz">{it.isDir ? "" : formatSize(it.size)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="status">
        <span>{loading ? "Lendo…" : query ? `${formatCount(items.length)} de ${formatCount(total)} itens` : `${formatCount(total)} itens`}</span>
        {marked.length === 1 && !marked[0].isDir && <span>1 selecionado ({formatSize(markedSize)})</span>}
        {marked.length > 1 && <span>{formatCount(marked.length)} selecionados{markedSize ? ` (${formatSize(markedSize)})` : ""}</span>}
      </div>
    </main>
  );
}
