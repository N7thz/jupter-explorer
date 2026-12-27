import { MoreHorizontal, ChartPie, Files, ChevronRight, ClipboardPaste, Copy, CopyPlus, Eye, EyeOff, FileArchive, FolderMinus, FolderPlus, PackageOpen, Pencil, Scissors, Trash2, ExternalLink, FolderOpen, FolderSearch, Info, LayoutGrid, List, Pin, PinOff, PlusSquare, RefreshCw, RotateCw, SquareTerminal } from "lucide-react";
import { MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@ui-sdk/react/menu";
import { useEffect, useState } from "react";
import { convertTargets } from "../api/convert";
import { openTerminal } from "../api/nav";
import { shellMenu } from "../api/preview";
import { OpenWithItems } from "./OpenWithMenu";
import { sameFolder } from "./shellmenu";
import { revealInExplorer } from "../api/search";
import { showProperties } from "../api/system";
import type { Item } from "./folder";
import { formatCount } from "./format";
import { LABEL, useTargets } from "./Preview";
import { QuickItems, type QuickActions } from "./Quick";
import { CustomItems } from "./CustomMenu";
import { TagMenu } from "./TagViews";
import { virtualOf } from "./saved";
import { openDupes, openEmpty, openSpace } from "./SpaceViews";

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;

export type MenuActions = {
  open: (it: Item) => void;
  openInNewTab: (path: string) => void;
  reload: () => void;
  isPinned: (path: string) => boolean;
  togglePin: (path: string) => void;
  convert: (paths: string[], to: string) => void;
  converting: boolean;
  view: "list" | "grid";
  setView: (v: "list" | "grid") => void;
  cut: (paths: string[]) => void;
  copyItems: (paths: string[]) => void;
  /** cola na pasta; undefined quando não há nada copiado */
  paste?: (dest: string) => void;
  rename: (items: Item[]) => void;
  trash: (items: Item[]) => void;
  newFolder: (dir: string) => void;
  extract: (it: Item) => void;
  compress: (paths: string[]) => void;
  showHidden: boolean;
  toggleHidden: () => void;
  /** mostra a falha de uma ação (o arquivo sumiu, sem permissão) */
  fail: (msg: string) => void;
  /** girar, juntar PDFs, papel de parede, comparar */
  quick: QuickActions;
};

const copy = (text: string) => navigator.clipboard.writeText(text);
/** o que o extract do Rust sabe abrir */
const EXTRACTABLE = /\.(zip|7z|tar|tgz|tar\.gz)$/i;

/** Menu do clique direito: itens selecionados, ou a pasta quando o clique foi na área vazia. */
/** "Converter todos os .heic (12)" para as extensões conversíveis da pasta, as mais comuns primeiro. */
function FolderConvert({ all, a }: { all: Item[]; a: MenuActions }) {
  const groups = new Map<string, Item[]>();
  for (const it of all) if (!it.isDir && it.ext) groups.set(it.ext, [...(groups.get(it.ext) ?? []), it]);
  const exts = [...groups.keys()].sort((x, y) => groups.get(y)!.length - groups.get(x)!.length).slice(0, 12);
  const key = exts.join(" ");
  const [targets, setTargets] = useState<Record<string, string[]>>({});
  useEffect(() => {
    let live = true;
    Promise.all(exts.map((e) => convertTargets(e).catch(() => [] as string[])))
      .then((t) => live && setTargets(Object.fromEntries(exts.map((e, i) => [e, t[i]]))));
    return () => { live = false; };
  }, [key]);
  const ok = exts.filter((e) => targets[e]?.length).slice(0, 6);
  if (!ok.length) return null;
  return (
    <MenuSub>
      <MenuSubTrigger className="mi" disabled={a.converting} title={a.converting ? "Espere a conversão atual terminar" : undefined}>
        <MenuItemIcon><RefreshCw {...I} /></MenuItemIcon>Converter a pasta<ChevronRight className="more" size={14} strokeWidth={1.5} aria-hidden />
      </MenuSubTrigger>
      <MenuSubContent className="menu">
        {ok.map((e) => (
          <MenuSub key={e}>
            <MenuSubTrigger className="mi">Todos os .{e} ({formatCount(groups.get(e)!.length)})<ChevronRight className="more" size={14} strokeWidth={1.5} aria-hidden /></MenuSubTrigger>
            <MenuSubContent className="menu sub">
              {targets[e].map((f) => <MenuItem key={f} className="mi" onSelect={() => a.convert(groups.get(e)!.map((x) => x.path), f)}>{LABEL[f] ?? f.toUpperCase()}</MenuItem>)}
            </MenuSubContent>
          </MenuSub>
        ))}
      </MenuSubContent>
    </MenuSub>
  );
}

export function ItemMenu({ items, folder, all, a }: { items: Item[]; folder: string; all: Item[]; a: MenuActions }) {
  const run = (p: Promise<unknown>) => p.catch((e) => a.fail(String(e)));
  const files = items.filter((it) => !it.isDir);
  const one = items.length === 1 ? items[0] : undefined;
  const targets = useTargets(files.length === items.length ? files : []);

  const Act = ({ icon, label, onSelect, disabled, title }: { icon: React.ReactNode; label: string; onSelect: () => void; disabled?: boolean; title?: string }) => (
    <MenuItem className="mi" onSelect={onSelect} disabled={disabled} title={title}><MenuItemIcon>{icon}</MenuItemIcon>{label}</MenuItem>
  );

  return (
    <MenuContent className="menu">
      {!items.length ? (
        <>
          {!virtualOf(folder) && <Act icon={<FolderPlus {...I} />} label="Nova pasta" onSelect={() => a.newFolder(folder)} />}
          <Act icon={<RotateCw {...I} />} label="Atualizar" onSelect={a.reload} />
          <Act icon={<PlusSquare {...I} />} label="Abrir em nova aba" onSelect={() => a.openInNewTab(folder)} />
          {a.paste && !virtualOf(folder) && <Act icon={<ClipboardPaste {...I} />} label="Colar" onSelect={() => a.paste!(folder)} />}
          <Act icon={<Copy {...I} />} label="Copiar caminho da pasta" onSelect={() => copy(folder)} />
          <Act icon={<SquareTerminal {...I} />} label="Abrir terminal aqui" onSelect={() => run(openTerminal(folder))} />
          <FolderConvert all={all} a={a} />
          {!virtualOf(folder) && <Act icon={<ChartPie {...I} />} label="Analisar espaço" onSelect={() => openSpace(folder)} />}
          {!virtualOf(folder) && <Act icon={<Files {...I} />} label="Encontrar duplicados" onSelect={() => openDupes(folder)} />}
          {!virtualOf(folder) && <Act icon={<FolderMinus {...I} />} label="Encontrar pastas vazias" onSelect={() => openEmpty(folder)} />}
          <MenuSeparator className="msep" />
          {a.view === "grid"
            ? <Act icon={<List {...I} />} label="Ver como lista" onSelect={() => a.setView("list")} />
            : <Act icon={<LayoutGrid {...I} />} label="Ver como grade" onSelect={() => a.setView("grid")} />}
          <Act icon={a.showHidden ? <EyeOff {...I} /> : <Eye {...I} />} label={a.showHidden ? "Esconder itens ocultos" : "Mostrar itens ocultos"} onSelect={a.toggleHidden} />
        </>
      ) : (
        <>
          {one && <Act icon={one.isDir ? <FolderOpen {...I} /> : <ExternalLink {...I} />} label="Abrir" onSelect={() => a.open(one)} />}
          {one?.isDir && <Act icon={<PlusSquare {...I} />} label="Abrir em nova aba" onSelect={() => a.openInNewTab(one.path)} />}
          {one && !one.isDir && <OpenWithItems path={one.path} onFail={a.fail} />}
          {targets.length > 0 && (
            <MenuSub>
              <MenuSubTrigger className="mi" disabled={a.converting} title={a.converting ? "Espere a conversão atual terminar" : undefined}>
                <MenuItemIcon><RefreshCw {...I} /></MenuItemIcon>Converter {items.length > 1 ? `${formatCount(items.length)} arquivos ` : ""}para<ChevronRight className="more" size={14} strokeWidth={1.5} aria-hidden />
              </MenuSubTrigger>
              <MenuSubContent className="menu sub">
                {targets.map((f) => (
                  <MenuItem key={f} className="mi" onSelect={() => a.convert(files.map((x) => x.path), f)}>{LABEL[f] ?? f.toUpperCase()}</MenuItem>
                ))}
              </MenuSubContent>
            </MenuSub>
          )}
          {one && EXTRACTABLE.test(one.name) && <Act icon={<PackageOpen {...I} />} label="Extrair aqui" onSelect={() => a.extract(one)} />}
          {one?.isDir && <Act icon={<ChartPie {...I} />} label="Analisar espaço" onSelect={() => openSpace(one.path)} />}
          {one?.isDir && <Act icon={<Files {...I} />} label="Encontrar duplicados" onSelect={() => openDupes(one.path)} />}
          {one?.isDir && <Act icon={<FolderMinus {...I} />} label="Encontrar pastas vazias" onSelect={() => openEmpty(one.path)} />}
          <Act icon={<FileArchive {...I} />} label="Compactar em ZIP" onSelect={() => a.compress(items.map((i) => i.path))} />
          <QuickItems items={items} q={a.quick} />
          <CustomItems items={items} onFail={a.fail} />
          <TagMenu items={items} />
          <MenuSeparator className="msep" />
          <Act icon={<Scissors {...I} />} label="Recortar" onSelect={() => a.cut(items.map((i) => i.path))} />
          <Act icon={<CopyPlus {...I} />} label="Copiar" onSelect={() => a.copyItems(items.map((i) => i.path))} />
          {one?.isDir && a.paste && <Act icon={<ClipboardPaste {...I} />} label="Colar dentro" onSelect={() => a.paste!(one.path)} />}
          <Act icon={<Pencil {...I} />} label={one ? "Renomear" : `Renomear ${formatCount(items.length)} itens`} onSelect={() => a.rename(items)} />
          <Act icon={<Trash2 {...I} />} label="Mover para a Lixeira" onSelect={() => a.trash(items)} />
          <MenuSeparator className="msep" />
          <Act icon={<Copy {...I} />} label={one ? "Copiar caminho" : `Copiar ${formatCount(items.length)} caminhos`} onSelect={() => copy(items.map((it) => it.path).join("\r\n"))} />
          {one?.isDir && (a.isPinned(one.path)
            ? <Act icon={<PinOff {...I} />} label="Desafixar da lateral" onSelect={() => a.togglePin(one.path)} />
            : <Act icon={<Pin {...I} />} label="Fixar na lateral" onSelect={() => a.togglePin(one.path)} />)}
          {one && <Act icon={<FolderSearch {...I} />} label="Mostrar no Explorer" onSelect={() => run(revealInExplorer(one.path))} />}
          {sameFolder(items.map((i) => i.path)) && <Act icon={<MoreHorizontal {...I} />} label="Mais opções" onSelect={() => run(shellMenu(items.map((i) => i.path)))} />}
          {one && <Act icon={<Info {...I} />} label="Propriedades" onSelect={() => run(showProperties(one.path))} />}
        </>
      )}
    </MenuContent>
  );
}
