import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuTrigger } from "@ui-sdk/react/menu";
import { listDir } from "../api/fs";
import { type Item, nameOf, sortItems, toItems } from "./folder";
import { KindIcon } from "./icons";
import { Scroll } from "./Scroll";
import "./nav.css";

/** Subpastas de uma pasta, por nome. */
export const subfolders = (dir: string) =>
  listDir(dir).then((e) => sortItems(toItems(e).filter((it) => it.isDir), { col: "name", desc: false }));

/** Seta entre as migalhas: abre a lista de subpastas de `dir`, com `next` (a que está no caminho) marcada. */
export function CrumbMenu({ dir, next, onGo }: { dir: string; next?: string; onGo: (path: string) => void }) {
  const [subs, setSubs] = useState<Item[] | string | null>(null);
  const load = (open: boolean) => { if (open) subfolders(dir).then(setSubs, (e) => setSubs(String(e))); };
  return (
    <Menu onOpenChange={load}>
      <MenuTrigger className="sep crumb-arrow" aria-label={`Subpastas de ${nameOf(dir)}`} title={`Subpastas de ${nameOf(dir)}`}>
        <ChevronRight size={12} strokeWidth={1.5} aria-hidden />
      </MenuTrigger>
      <MenuContent className="menu crumb-menu">
        <Scroll className="crumb-list">
        {subs === null ? <div className="mi dim">Lendo…</div>
          : typeof subs === "string" ? <div className="mi dim" title={subs}>Não deu para ler a pasta</div>
          : !subs.length ? <div className="mi dim">Sem subpastas</div>
          : subs.map((s) => (
            <MenuItem key={s.path} className={`mi${next && s.path.toLowerCase() === next.toLowerCase() ? " here" : ""}`} onSelect={() => onGo(s.path)}>
              <MenuItemIcon><KindIcon kind="folder" /></MenuItemIcon><span className="crumb-name">{s.name}</span>
            </MenuItem>
          ))}
        </Scroll>
      </MenuContent>
    </Menu>
  );
}
