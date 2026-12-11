import { AppWindow, ChevronRight, Copy, ExternalLink, FolderOpen, FolderSearch, Info, LayoutGrid, List, Pin, PinOff, PlusSquare, RefreshCw, RotateCw } from "lucide-react";
import { MenuContent, MenuItem, MenuItemIcon, MenuSeparator, MenuSub, MenuSubContent, MenuSubTrigger } from "@ui-sdk/react/menu";
import { openWith } from "../api/preview";
import { revealInExplorer } from "../api/search";
import { showProperties } from "../api/system";
import type { Item } from "./folder";
import { formatCount } from "./format";
import { LABEL, useTargets } from "./Preview";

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
  /** mostra a falha de uma ação (o arquivo sumiu, sem permissão) */
  fail: (msg: string) => void;
};

const copy = (text: string) => navigator.clipboard.writeText(text);

/** Menu do clique direito: itens selecionados, ou a pasta quando o clique foi na área vazia. */
export function ItemMenu({ items, folder, a }: { items: Item[]; folder: string; a: MenuActions }) {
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
          <Act icon={<RotateCw {...I} />} label="Atualizar" onSelect={a.reload} />
          <Act icon={<PlusSquare {...I} />} label="Abrir em nova aba" onSelect={() => a.openInNewTab(folder)} />
          <Act icon={<Copy {...I} />} label="Copiar caminho da pasta" onSelect={() => copy(folder)} />
          <MenuSeparator className="msep" />
          {a.view === "grid"
            ? <Act icon={<List {...I} />} label="Ver como lista" onSelect={() => a.setView("list")} />
            : <Act icon={<LayoutGrid {...I} />} label="Ver como grade" onSelect={() => a.setView("grid")} />}
        </>
      ) : (
        <>
          {one && <Act icon={one.isDir ? <FolderOpen {...I} /> : <ExternalLink {...I} />} label="Abrir" onSelect={() => a.open(one)} />}
          {one?.isDir && <Act icon={<PlusSquare {...I} />} label="Abrir em nova aba" onSelect={() => a.openInNewTab(one.path)} />}
          {one && !one.isDir && <Act icon={<AppWindow {...I} />} label="Abrir com…" onSelect={() => run(openWith(one.path))} />}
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
          <MenuSeparator className="msep" />
          <Act icon={<Copy {...I} />} label={one ? "Copiar caminho" : `Copiar ${formatCount(items.length)} caminhos`} onSelect={() => copy(items.map((it) => it.path).join("\r\n"))} />
          {one?.isDir && (a.isPinned(one.path)
            ? <Act icon={<PinOff {...I} />} label="Desafixar da lateral" onSelect={() => a.togglePin(one.path)} />
            : <Act icon={<Pin {...I} />} label="Fixar na lateral" onSelect={() => a.togglePin(one.path)} />)}
          {one && <Act icon={<FolderSearch {...I} />} label="Mostrar no Explorer" onSelect={() => run(revealInExplorer(one.path))} />}
          {one && <Act icon={<Info {...I} />} label="Propriedades" onSelect={() => run(showProperties(one.path))} />}
        </>
      )}
    </MenuContent>
  );
}
