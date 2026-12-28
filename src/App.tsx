import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { deviceDrive, sftpForget, sftpRegister, vfsDevices } from "./api/vfs";
import { SftpDialog } from "./shell/SftpDialog";
import type { Server } from "./shell/sftp";
import { type Drive, defaultExplorerState, knownFolders, listDrives, openPath, setDefaultExplorer, startupFolder } from "./api/system";
import { listen } from "@tauri-apps/api/event";
import { TitleBar } from "./TitleBar";
import { listDir } from "./api/fs";
import { crumbsOf, isExtraSort, type Item, parentOf, type Sort, sortItems } from "./shell/folder";
import { Main, type Nav } from "./shell/Main";
import { Preview } from "./shell/Preview";
import { Search, type SearchCommand } from "./shell/Search";
import { useOps } from "./shell/Ops";
import { useQuick } from "./shell/Quick";
import { extraValue, useLayout, useProps } from "./shell/columns";
import { groupItems } from "./shell/groups";
import { RecycleBin } from "./shell/RecycleBin";
import { openDupes, openEmpty, openSpace, SpaceViews } from "./shell/SpaceViews";
import { virtualOf } from "./shell/saved";
import { Settings } from "./shell/Settings";
import type { Theme } from "./shell/theme";
import { useAutoRules } from "./shell/Rules";
import { type Pair, SyncDialog } from "./shell/SyncDialog";
import { isVfs } from "./shell/vfs";
import { useWorkspaces } from "./shell/WorkspaceDialog";
import { ThemeBackdrop, ThemeEditor, useThemeCommands } from "./shell/Themes";
import { requestUpdateCheck } from "./shell/Update";
import { useConvert } from "./shell/Convert";
import { useDual } from "./shell/Dual";
import { emptySelection, filterByName, keepOnly, type Mods, moveCursor, pick, type Selection, selectAll, single } from "./shell/selection";
import { type Known, Sidebar } from "./shell/Sidebar";
import { load, save, usePref } from "./shell/store";
import * as T from "./shell/tabs";
import { useFolder } from "./shell/useFolder";
import { useSpring } from "./shell/spring";
import { isMainWindow, openWindow, windowFolder } from "./shell/windows";
import { expandPath } from "./api/nav";
import { hint, is } from "./shell/keys";

const RECENT_MAX = 8;
const PREFS_MAX = 500;
type View = "list" | "grid" | "columns";
type FolderPrefs = { sort?: Sort; view?: View };
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export default function App() {
  const [known, setKnown] = useState<Known | null>(null);
  const [tabs, setTabs] = useState<T.TabsState | null>(() => {
    if (windowFolder) return T.fromSaved(null, windowFolder); // janela de uma aba arrastada para fora
    const saved = load<{ paths: string[]; active: number } | null>("tabs", null);
    return saved?.paths?.length ? T.fromSaved(saved, saved.paths[0]) : null;
  });
  const [pinned, setPinned] = useState<string[] | null>(() => load<string[] | null>("pinned", null));
  const [recent, setRecent] = useState<string[]>(() => load<string[]>("recent", []));
  const [drives, setDrives] = useState<Drive[]>([]);
  useSpring();

  // pastas do Windows: início das abas e fixados padrão na primeira abertura
  useEffect(() => {
    knownFolders().then((k) => {
      setKnown(k);
      setTabs((t) => t ?? T.fromSaved(null, k.home));
      setPinned((p) => p ?? [k.home, k.downloads, k.documents, k.desktop]);
    }).catch(() => setTabs((t) => t ?? T.fromSaved(null, "C:\\")));
  }, []);

  useEffect(() => { if (tabs && isMainWindow) save("tabs", T.toSaved(tabs)); }, [tabs]);
  useEffect(() => { if (pinned) save("pinned", pinned); }, [pinned]);
  useEffect(() => save("recent", recent), [recent]);

  // discos: ao abrir, a cada 20 s e quando a janela volta ao foco (pendrive novo aparece logo)
  // celulares/câmeras (MTP) entram na mesma lista: sumir da lista dá o aviso de "desconectado" igual ao pendrive
  const refreshDrives = useCallback(() => {
    Promise.all([listDrives(), vfsDevices().catch(() => [])]).then(([d, v]) => setDrives([...d, ...v.map(deviceDrive)])).catch(() => {});
  }, []);
  // servidores SFTP guardados (sem senha: ela fica no Windows); aparecem em Discos como os aparelhos
  const [servers, setServers] = useState<Server[]>(() => load<Server[]>("sftp", []));
  useEffect(() => { save("sftp", servers); servers.forEach(({ name: _n, ...s }) => sftpRegister(s).catch(() => {})); }, [servers]);
  const [sftpOpen, setSftpOpen] = useState(false);
  const allDrives = [...drives, ...servers.map((s) => deviceDrive({ id: s.id, name: s.name, kind: "sftp" }))];
  useEffect(() => {
    refreshDrives();
    const t = setInterval(refreshDrives, 20_000);
    window.addEventListener("focus", refreshDrives);
    return () => { clearInterval(t); window.removeEventListener("focus", refreshDrives); };
  }, [refreshDrives]);

  if (!tabs) return <div className="app" />;
  const forget = (root: string) => { const s = servers.find((x) => root === `sftp://${x.id}/`); if (s) { sftpForget(s.id).catch(() => {}); setServers((l) => l.filter((x) => x !== s)); } };
  return (
    <>
      <Explorer {...{ tabs, setTabs, known, pinned: pinned ?? [], setPinned, recent, setRecent, drives: allDrives, refreshDrives }} onSftp={() => setSftpOpen(true)} onForget={forget} />
      <SftpDialog open={sftpOpen} onClose={() => setSftpOpen(false)} onAdded={(s) => setServers((l) => [...l.filter((x) => x.id !== s.id), s])} />
    </>
  );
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
  onSftp: () => void;
  onForget: (root: string) => void;
  refreshDrives: () => void;
};

function Explorer({ tabs, setTabs, known, pinned, setPinned, recent, setRecent, drives, refreshDrives, onSftp, onForget }: ExplorerProps) {
  const tab = T.activeTab(tabs);
  const path = T.pathOf(tab);
  const home = known?.home ?? "C:\\";
  // tema sendo editado: a janela toda mostra ele até salvar ou cancelar
  const [editTheme, setEditTheme] = useState<Theme | null>(null);
  const [showHidden, setShowHidden] = usePref("hidden", false);
  const folder = useFolder(path, showHidden);

  // ordem e vista lembradas por pasta; pasta nova herda a última vista usada
  // compartilhada com o painel inativo (Dual), que mostra a pasta com a mesma ordem e vista
  const [prefs, setPrefs] = usePref<Record<string, FolderPrefs>>("folderPrefs", {});
  const [lastView, setLastView] = usePref<View>("view", "list");
  const here = prefs[path.toLowerCase()] ?? {};
  const sort: Sort = here.sort ?? { col: "name", desc: false };
  const view: View = here.view ?? lastView;
  const setPref = (p: FolderPrefs) => setPrefs((all) => {
    const key = path.toLowerCase();
    const { [key]: old, ...rest } = all;
    // a mais recente vai para o fim; guarda só as últimas PREFS_MAX pastas
    return Object.fromEntries([...Object.entries(rest).slice(-(PREFS_MAX - 1)), [key, { ...old, ...p }]]);
  });
  const setSort = (s: Sort) => setPref({ sort: s });
  const setView = (v: View) => { setLastView(v); setPref({ view: v }); };
  const [query, setQuery] = useState("");
  const layout = useLayout();
  const [recycle, setRecycle] = useState(false);
  const [settings, setSettings] = useState(false);
  // ordenar por coluna extra lê as propriedades de todos os arquivos da pasta (não só os da tela)
  // shortcut: uma leitura só para a pasta inteira; em pastas enormes demora a reordenar, dividir em lotes se incomodar
  const sortProps = useProps(folder.items, isExtraSort(sort.col));
  // agrupar na lista e na grade (as colunas não têm cabeçalhos de grupo)
  const sorted = useMemo(() => groupItems(sortItems(folder.items, sort, (it) => extraValue(sort.col, sortProps(it))), view === "columns" ? "none" : layout.group),
    [folder.items, sort, view, layout.group, sortProps]);
  const items = useMemo(() => filterByName(sorted, query), [sorted, query]);
  const paths = useMemo(() => items.map((it) => it.path), [items]);
  const [sel, setSel] = useState<Selection>(emptySelection);
  const [searching, setSearching] = useState(false);
  const [previewOn, setPreviewOn] = usePref("preview", true);
  const want = useRef<string | null>(null); // item a selecionar quando a pasta carregar (ex.: arquivo recente)

  const upd = (f: (s: T.TabsState) => T.TabsState) => setTabs((s) => (s ? f(s) : s));

  // o Windows pedindo uma pasta (Jupter como explorador padrão): ao abrir e quando já está aberto
  const [isDefault, setIsDefault] = useState(false);
  useEffect(() => {
    defaultExplorerState().then(setIsDefault).catch(() => {});
    if (!isMainWindow) return;
    startupFolder().then((p) => { if (p) upd((s) => T.open(s, p)); }).catch(() => {});
    const un = listen<string | null>("open-folder", (e) => upd((s) => T.open(s, e.payload ?? home)));
    return () => { un.then((f) => f()); };
  }, []);

  // pasta nova (ou outra aba): limpa o filtro; seleciona o item pedido, a pasta de onde viemos ou o primeiro
  const loadedPath = useRef<string | null>(null);
  useEffect(() => {
    if (folder.loading || (folder.shown !== path && !folder.error)) return; // ainda com os itens da pasta anterior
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
  /** vai para a pasta do item e o seleciona (já estando nela, só seleciona) */
  const reveal = (p: string) => {
    const dir = parentOf(p);
    if (!dir) return;
    if (same(dir, path)) { const it = folder.items.find((x) => same(x.path, p)); if (it) setSel(single(it.path)); return; }
    want.current = p;
    upd((s) => T.go(s, dir));
  };
  const ops = useOps(reveal);
  const conv = useConvert(reveal, ops.recordMade);
  const quick = useQuick(reveal);
  const nav: Nav = {
    canBack: tab.hist.at > 0,
    canForward: tab.hist.at < tab.hist.list.length - 1,
    canUp: parentOf(path) != null,
    back: () => upd(T.back),
    forward: () => upd(T.forward),
    up: () => { const p = parentOf(path); if (p) upd((s) => T.go(s, p)); },
    go: (p) => upd((s) => T.go(s, p)),
    // caminho digitado: pasta abre; arquivo abre a pasta dele com ele selecionado
    goTyped: (typed) => expandPath(typed).catch(() => typed).then((p) => listDir(p).then(() => upd((s) => T.go(s, p)), (e) => (String(e).startsWith("Não é uma pasta") ? reveal(p) : upd((s) => T.go(s, p))))),
    openInNewTab: (p) => upd((s) => T.open(s, p, true)),
    openFile,
    reveal,
  };

  // atalhos da janela
  const live = useRef({ nav, home, tab, folder, ops });
  live.current = { nav, home, tab, folder, ops };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { nav, home, tab, folder } = live.current;
      // os atalhos vêm do mapa único (keys.ts), que a pessoa pode trocar nas Configurações
      if (is(e, "search")) setSearching(true);
      else if (is(e, "settings")) setSettings(true);
      else if (is(e, "history")) live.current.ops.openHistory();
      else if (is(e, "newTab")) upd((s) => T.open(s, home));
      else if (is(e, "closeTab")) upd((s) => T.close(s, tab.id, home));
      else if (is(e, "nextTab") || is(e, "prevTab")) upd((s) => T.cycle(s, is(e, "prevTab") ? -1 : 1));
      else if (is(e, "back")) nav.back();
      else if (is(e, "forward")) nav.forward();
      else if (is(e, "up")) nav.up();
      else if (is(e, "reload")) folder.reload(); // com dois painéis o F5 copia (como no Total Commander) antes de chegar aqui
      else if (is(e, "hidden")) setShowHidden((v) => !v);
      else if (is(e, "newFolder")) live.current.ops.newFolder(T.pathOf(tab));
      else if (is(e, "undo") && !(e.target instanceof HTMLInputElement)) live.current.ops.undo();
      else if (is(e, "redo") && !(e.target instanceof HTMLInputElement)) live.current.ops.redo();
      else if (is(e, "preview")) setPreviewOn((v) => !v); // Ctrl+P também tira a impressão do WebView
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
  const dual = useDual({ tabs, setTabs, showHidden, cursor: sel.cursor, want, setSel, send: ops.send, open: (it) => (it.isDir ? nav.go : openFile)(it.path),
    chosen: (marked.length ? marked : cursorItem ? [cursorItem] : []).map((it) => it.path) });
  useAutoRules(ops.auto, ops.notify);
  const [comparing, setComparing] = useState<Pair | null>(null);
  const themes = useThemeCommands();
  const spaces = useWorkspaces(() => ({ tabs: T.toSaved(tabs), dual: dual.saved }), (s) => { setTabs(T.fromSaved(s.tabs, home)); dual.restore(s.dual); }, ops.notify);
  const isPinned = (p: string) => pinned.some((x) => same(x, p));
  const togglePin = (p: string) => setPinned((x) => (isPinned(p) ? (x ?? []).filter((y) => !same(y, p)) : [...(x ?? []), p]));

  // aba numa janela nova; arrastada para fora (com x/y) ela sai desta, a não ser que seja a única
  const detachTab = (id: string, x?: number, y?: number) => {
    const t = tabs.tabs.find((t) => t.id === id);
    if (!t || (x != null && tabs.tabs.length < 2)) return;
    openWindow(T.pathOf(t), x, y)
      .then(() => { if (x != null) upd((s) => T.close(s, id, home)); })
      .catch((e) => ops.notify("Não deu para abrir a janela", String(e)));
  };

  // ações do Ctrl+K com ">"; pasta virtual (etiqueta:, busca:) não tem Nova pasta nem Colar
  const virtual = !!virtualOf(path);
  const commands: SearchCommand[] = [
    { id: "tab", label: "Nova aba", hint: hint("newTab"), run: () => upd((s) => T.open(s, home)) },
    { id: "close", label: "Fechar aba", hint: hint("closeTab"), run: () => upd((s) => T.close(s, tab.id, home)) },
    { id: "dup-tab", label: "Duplicar aba", keywords: "copiar", run: () => upd((s) => T.duplicate(s, tab.id)) },
    { id: "new-window", label: "Nova janela", keywords: "abrir", run: () => detachTab(tab.id) },
    { id: "dual", label: dual.on ? "Voltar a um painel" : "Dois painéis", hint: hint("dual"), keywords: "dividir lado a lado copiar mover", run: dual.toggle },
    { id: "preview", label: previewOn ? "Esconder a prévia" : "Mostrar a prévia", hint: hint("preview"), run: () => setPreviewOn((v) => !v) },
    { id: "reload", label: "Atualizar a pasta", hint: dual.on ? "Ctrl+R" : "F5", run: folder.reload },
    ...(virtual ? [] : [{ id: "new-folder", label: "Nova pasta", hint: hint("newFolder"), keywords: "criar", run: () => ops.newFolder(path) }]),
    { id: "hidden", label: showHidden ? "Esconder itens ocultos" : "Mostrar itens ocultos", hint: hint("hidden"), keywords: "sistema", run: () => setShowHidden((v) => !v) },
    { id: "up", label: "Pasta acima", hint: hint("up"), keywords: "subir", run: nav.up },
    { id: "undo", label: "Desfazer a última operação", hint: hint("undo"), run: ops.undo },
    { id: "redo", label: "Refazer o que foi desfeito", hint: hint("redo"), run: ops.redo },
    { id: "history", label: "Histórico de operações", hint: hint("history"), keywords: "desfazer operações recentes", run: ops.openHistory },
    ...(virtual ? [] : [
      { id: "space", label: "Analisar espaço desta pasta", keywords: "disco tamanho ocupa mapa maiores", run: () => openSpace(path) },
      { id: "dupes", label: "Encontrar duplicados nesta pasta", keywords: "repetidos iguais cópias hash", run: () => openDupes(path) },
      { id: "empty", label: "Encontrar pastas vazias nesta pasta", keywords: "limpar sem arquivos", run: () => openEmpty(path) },
    ]),
    ...(virtual || isVfs(path) ? [] : [{ id: "compare", label: dual.on ? "Comparar os dois painéis" : "Comparar esta pasta com outra", keywords: "sincronizar backup diferenças copiar pastas", run: () => setComparing(dual.pair ?? { left: path, right: "" }) }]),
    { id: "recycle", label: "Abrir a Lixeira", keywords: "restaurar apagar excluídos lixo", run: () => setRecycle(true) },
    { id: "settings", label: "Configurações", hint: hint("settings"), keywords: "preferências opções ajustes tema cores aparência", run: () => setSettings(true) },
    ...(import.meta.env.PROD ? [{ id: "update", label: "Procurar atualizações", keywords: "versão nova atualizar instalar", run: requestUpdateCheck }] : []),
    { id: "default-explorer", label: isDefault ? "Voltar a abrir pastas no Explorer do Windows" : "Usar o Jupter como explorador padrão",
      keywords: "win+e padrão pastas windows explorer", hint: isDefault ? "ligado" : undefined,
      run: () => setDefaultExplorer(!isDefault)
        .then((on) => { setIsDefault(on); ops.notify(on ? "Pastas, discos e Win+E agora abrem no Jupter" : "Pastas voltam a abrir no Explorer do Windows"); })
        .catch((e) => ops.notify("Não deu para trocar o explorador padrão", String(e))) },
    ...(ops.clip && !virtual ? [{ id: "paste", label: `Colar ${ops.clip.paths.length} ${ops.clip.paths.length === 1 ? "item" : "itens"} aqui`, hint: "Ctrl+V", run: () => ops.paste(path) }] : []),
    ...(known ? ([["home", "Início", known.home], ["downloads", "Downloads", known.downloads], ["documents", "Documentos", known.documents], ["desktop", "Área de trabalho", known.desktop]] as const)
      .map(([id, name, p]) => ({ id: `go-${id}`, label: `Ir para ${name}`, keywords: "abrir pasta", run: () => nav.go(p) })) : []),
    ...drives.map((d) => ({ id: `drive-${d.root}`, label: `Ir para o disco ${d.root.replace(/\\$/, "")}${d.label ? ` (${d.label})` : ""}`, keywords: "disco unidade", run: () => nav.go(d.root) })),
    ...spaces.commands,
    ...themes,
  ];

  return (
    <>
    <ThemeBackdrop edit={editTheme} />
    <div className={`app${previewOn || editTheme ? "" : " nopv"}${dual.cls}`}>
      <Sidebar current={path} known={known} pinned={pinned} recent={recent} drives={drives} onSftp={onSftp} onForget={onForget}
        onGo={nav.go}
        onRecycle={() => setRecycle(true)}
        onRecent={reveal}
        onUnpin={(p) => setPinned((x) => (x ?? []).filter((y) => !same(y, p)))}
        onSearch={() => setSearching(true)} onSettings={() => setSettings(true)} onNewTab={nav.openInNewTab} />
      <TitleBar tabs={tabs}
        onActivate={(id) => upd((s) => ({ ...s, active: id }))}
        onClose={(id) => upd((s) => T.close(s, id, home))}
        onNew={() => upd((s) => T.open(s, home))}
        onDuplicate={(id) => upd((s) => T.duplicate(s, id))} onDetach={detachTab} />
      <Main folder={folder} nav={nav} unplugged={unplugged} items={items} total={sorted.length} sort={sort} onSort={setSort}
        sel={sel} onPick={onPick} onSelectAll={() => setSel((s) => selectAll(s, paths))}
        query={query} onQuery={setQuery} errors={conv.errors}
        previewOn={previewOn} onTogglePreview={() => setPreviewOn((v) => !v)} view={view} setView={setView} layout={layout} onHistory={ops.openHistory}
        actions={{ isPinned, togglePin, convert: conv.start, converting: conv.busy,
          cut: ops.cut, copyItems: ops.copy, paste: ops.clip ? ops.paste : undefined, rename: ops.rename, trash: ops.trash,
          newFolder: ops.newFolder, extract: ops.extract, compress: ops.compress, showHidden, toggleHidden: () => setShowHidden((v) => !v), quick: quick.actions }} />
      {editTheme ? <ThemeEditor key={editTheme.id} t={editTheme} onChange={setEditTheme} onDone={() => { setEditTheme(null); setSettings(true); }} />
        : previewOn && <Preview item={marked.length > 1 ? undefined : cursorItem} many={marked.length > 1 ? marked : undefined}
        onOpen={(it: Item) => (it.isDir ? nav.go : openFile)(it.path)}
        pinned={!!cursorItem && isPinned(cursorItem.path)}
        onTogglePin={togglePin}
        onConvert={conv.start} converting={conv.busy} />}
      {dual.ui}
      <Search open={searching} onOpenChange={setSearching} recent={recent}
        onOpen={(h) => (h.isDir ? nav.go : openFile)(h.path)}
        onReveal={(h) => reveal(h.path)} commands={commands} />
      {conv.strip}
      {ops.ui}
      {quick.ui}
      {spaces.ui}
      <RecycleBin open={recycle} onClose={() => setRecycle(false)} onReveal={(p) => { setRecycle(false); reveal(p); }} />
      <Settings open={settings} onClose={() => setSettings(false)} dual={dual} isDefault={isDefault} onDefault={setIsDefault}
        onEditTheme={(t) => { setSettings(false); setEditTheme(t); }}
        onApplyRule={(paths, dest) => { setSettings(false); ops.send(paths, dest, "move"); }} />
      <SyncDialog pair={comparing} onClose={() => setComparing(null)} onCopy={ops.sync} />
      <SpaceViews go={nav.go} openFile={openFile} reveal={reveal} trash={ops.trashNow} />
    </div>
    </>
  );
}
