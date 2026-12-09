import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Drive, knownFolders, listDrives, openPath } from "./api/system";
import { TitleBar } from "./TitleBar";
import { crumbsOf, type Item, parentOf, type Sort, sortItems } from "./shell/folder";
import { Main, type Nav } from "./shell/Main";
import { Preview } from "./shell/Preview";
import { emptySelection, filterByName, keepOnly, type Mods, moveCursor, pick, type Selection, selectAll, single } from "./shell/selection";
import { type Known, Sidebar } from "./shell/Sidebar";
import { load, save } from "./shell/store";
import * as T from "./shell/tabs";
import { useFolder } from "./shell/useFolder";

const RECENT_MAX = 8;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export default function App() {
  const [known, setKnown] = useState<Known | null>(null);
  const [tabs, setTabs] = useState<T.TabsState | null>(() => {
    const saved = load<{ paths: string[]; active: number } | null>("tabs", null);
    return saved?.paths?.length ? T.fromSaved(saved, saved.paths[0]) : null;
  });
  const [pinned, setPinned] = useState<string[] | null>(() => load<string[] | null>("pinned", null));
  const [recent, setRecent] = useState<string[]>(() => load<string[]>("recent", []));
  const [drives, setDrives] = useState<Drive[]>([]);

  // pastas do Windows: início das abas e fixados padrão na primeira abertura
  useEffect(() => {
    knownFolders().then((k) => {
      setKnown(k);
      setTabs((t) => t ?? T.fromSaved(null, k.home));
      setPinned((p) => p ?? [k.home, k.downloads, k.documents, k.desktop]);
    }).catch(() => setTabs((t) => t ?? T.fromSaved(null, "C:\\")));
  }, []);

  useEffect(() => { if (tabs) save("tabs", T.toSaved(tabs)); }, [tabs]);
  useEffect(() => { if (pinned) save("pinned", pinned); }, [pinned]);
  useEffect(() => save("recent", recent), [recent]);

  // discos: ao abrir, a cada 20 s e quando a janela volta ao foco (pendrive novo aparece logo)
  const refreshDrives = useCallback(() => { listDrives().then(setDrives).catch(() => {}); }, []);
  useEffect(() => {
    refreshDrives();
    const t = setInterval(refreshDrives, 20_000);
    window.addEventListener("focus", refreshDrives);
    return () => { clearInterval(t); window.removeEventListener("focus", refreshDrives); };
  }, [refreshDrives]);

  if (!tabs) return <div className="app" />;
  return <Explorer {...{ tabs, setTabs, known, pinned: pinned ?? [], setPinned, recent, setRecent, drives, refreshDrives }} />;
}

type ExplorerProps = {
  tabs: T.TabsState;
  setTabs: React.Dispatch<React.SetStateAction<T.TabsState | null>>;
  known: Known | null;
  pinned: string[];
  setPinned: React.Dispatch<React.SetStateAction<string[] | null>>;
  recent: string[];
  setRecent: React.Dispatch<React.SetStateAction<string[]>>;
  drives: Drive[];
  refreshDrives: () => void;
};

function Explorer({ tabs, setTabs, known, pinned, setPinned, recent, setRecent, drives, refreshDrives }: ExplorerProps) {
  const tab = T.activeTab(tabs);
  const path = T.pathOf(tab);
  const home = known?.home ?? "C:\\";
  const folder = useFolder(path);

  const [sort, setSort] = useState<Sort>({ col: "name", desc: false });
  const [query, setQuery] = useState("");
  const sorted = useMemo(() => sortItems(folder.items, sort), [folder.items, sort]);
  const items = useMemo(() => filterByName(sorted, query), [sorted, query]);
  const paths = useMemo(() => items.map((it) => it.path), [items]);
  const [sel, setSel] = useState<Selection>(emptySelection);
  const want = useRef<string | null>(null); // item a selecionar quando a pasta carregar (ex.: arquivo recente)

  const upd = (f: (s: T.TabsState) => T.TabsState) => setTabs((s) => (s ? f(s) : s));

  // pasta nova (ou outra aba): limpa o filtro; seleciona o item pedido, a pasta de onde viemos ou o primeiro
  const loadedPath = useRef<string | null>(null);
  useEffect(() => {
    if (folder.loading) return;
    const fresh = loadedPath.current !== path;
    loadedPath.current = path;
    if (!fresh) return;
    setQuery("");
    const from = tab.hist.list[tab.hist.at + 1] ?? tab.hist.list[tab.hist.at - 1];
    const target = [want.current, from].find((p) => p && folder.items.some((it) => same(it.path, p)));
    want.current = null;
    setSel(single(target ? folder.items.find((it) => same(it.path, target!))!.path : sorted[0]?.path ?? null));
  }, [folder.loading, folder.items, path]);

  // o filtro ou uma mudança na pasta tira itens da lista: a seleção acompanha
  useEffect(() => setSel((s) => keepOnly(s, paths)), [paths]);

  // disco desconectado: a pasta some e a raiz dela não está mais entre os discos
  const root = crumbsOf(path)[0]?.[1] ?? path;
  const driveHere = drives.some((d) => same(d.root, root));
  const unplugged = !!folder.error && folder.error.kind === "missing" && drives.length > 0 && !driveHere;
  useEffect(() => { if (folder.error?.kind === "missing") refreshDrives(); }, [folder.error, refreshDrives]);
  // ...e a aba volta sozinha quando ele reaparece
  const wasUnplugged = useRef(false);
  useEffect(() => {
    if (wasUnplugged.current && driveHere) folder.reload();
    wasUnplugged.current = unplugged;
  }, [unplugged, driveHere]);

  const openFile = (p: string) => {
    openPath(p).catch(() => {});
    setRecent((r) => [p, ...r.filter((x) => !same(x, p))].slice(0, RECENT_MAX));
  };
  const nav: Nav = {
    canBack: tab.hist.at > 0,
    canForward: tab.hist.at < tab.hist.list.length - 1,
    canUp: parentOf(path) != null,
    back: () => upd(T.back),
    forward: () => upd(T.forward),
    up: () => { const p = parentOf(path); if (p) upd((s) => T.go(s, p)); },
    go: (p) => upd((s) => T.go(s, p)),
    openInNewTab: (p) => upd((s) => T.open(s, p, true)),
    openFile,
  };

  // atalhos da janela
  const live = useRef({ nav, home, tab, folder });
  live.current = { nav, home, tab, folder };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { nav, home, tab, folder } = live.current;
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "t") upd((s) => T.open(s, home));
      else if (e.ctrlKey && k === "w") upd((s) => T.close(s, tab.id, home));
      else if (e.ctrlKey && k === "tab") upd((s) => T.cycle(s, e.shiftKey ? -1 : 1));
      else if (e.altKey && k === "arrowleft") nav.back();
      else if (e.altKey && k === "arrowright") nav.forward();
      else if (e.altKey && k === "arrowup") nav.up();
      else if (k === "f5") folder.reload();
      else return;
      e.preventDefault();
    };
    // botões laterais do mouse: voltar e avançar
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3) { e.preventDefault(); live.current.nav.back(); }
      if (e.button === 4) { e.preventDefault(); live.current.nav.forward(); }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("mouseup", onMouse); };
  }, []);

  const onPick = (p: string, mods: Mods & { cursorOnly?: boolean } = {}) =>
    setSel((s) => (mods.cursorOnly ? moveCursor(s, p) : pick(s, paths, p, mods)));

  const marked = items.filter((it) => sel.marked.has(it.path));
  const cursorItem = items.find((it) => it.path === sel.cursor);
  const isPinned = (p: string) => pinned.some((x) => same(x, p));

  return (
    <div className="app">
      <Sidebar current={path} known={known} pinned={pinned} recent={recent} drives={drives}
        onGo={nav.go}
        onRecent={(p) => { const dir = parentOf(p); if (dir) { want.current = p; nav.go(dir); } }}
        onUnpin={(p) => setPinned((x) => (x ?? []).filter((y) => !same(y, p)))} />
      <TitleBar tabs={tabs}
        onActivate={(id) => upd((s) => ({ ...s, active: id }))}
        onClose={(id) => upd((s) => T.close(s, id, home))}
        onNew={() => upd((s) => T.open(s, home))} />
      <Main folder={folder} nav={nav} unplugged={unplugged} items={items} total={sorted.length} sort={sort} onSort={setSort}
        sel={sel} onPick={onPick} onSelectAll={() => setSel((s) => selectAll(s, paths))}
        query={query} onQuery={setQuery} />
      <Preview item={marked.length > 1 ? undefined : cursorItem} many={marked.length > 1 ? marked : undefined}
        onOpen={(it: Item) => (it.isDir ? nav.go : openFile)(it.path)}
        pinned={!!cursorItem && isPinned(cursorItem.path)}
        onTogglePin={(p) => setPinned((x) => (isPinned(p) ? (x ?? []).filter((y) => !same(y, p)) : [...(x ?? []), p]))} />
    </div>
  );
}
