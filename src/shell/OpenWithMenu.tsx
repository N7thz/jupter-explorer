import { AppWindow, ChevronRight } from "lucide-react";
import { Menu, MenuContent, MenuItem, MenuItemIcon, MenuSub, MenuSubContent, MenuSubTrigger, MenuTrigger } from "@ui-sdk/react/menu";
import { useEffect, useState } from "react";
import { type Handler, openHandlers, openWith, openWithHandler } from "../api/preview";

/** Programas reais da extensão, vindos do Windows. */
function useHandlers(path: string) {
  const [list, setList] = useState<Handler[]>([]);
  useEffect(() => {
    let live = true;
    openHandlers(path).then((l) => live && setList(l)).catch(() => live && setList([]));
    return () => { live = false; };
  }, [path]);
  return list;
}

const AppIcon = ({ h }: { h: Handler }) =>
  h.icon ? <img src={h.icon} width={16} height={16} alt="" /> : <AppWindow size={16} strokeWidth={1.5} aria-hidden />;

/** Submenu "Abrir com" (dentro de um Menu): os programas da extensão e, no fim, "Escolher outro aplicativo…". */
export function OpenWithItems({ path, onFail }: { path: string; onFail: (m: string) => void }) {
  const list = useHandlers(path);
  const fail = (e: unknown) => onFail(String(e));
  return (
    <MenuSub>
      <MenuSubTrigger className="mi">
        <MenuItemIcon><AppWindow size={16} strokeWidth={1.5} aria-hidden /></MenuItemIcon>Abrir com<ChevronRight className="more" size={14} strokeWidth={1.5} aria-hidden />
      </MenuSubTrigger>
      <MenuSubContent className="menu sub">
        {list.map((h) => (
          <MenuItem key={h.id} className="mi" onSelect={() => openWithHandler(path, h.id).catch(fail)}>
            <MenuItemIcon><AppIcon h={h} /></MenuItemIcon>{h.name}
          </MenuItem>
        ))}
        <MenuItem className="mi" onSelect={() => openWith(path).catch(fail)}>Escolher outro aplicativo…</MenuItem>
      </MenuSubContent>
    </MenuSub>
  );
}

/** Botão "Abrir com…" da prévia: abre a lista de programas da extensão. */
export function OpenWithButton({ path, onFail }: { path: string; onFail: (m: string) => void }) {
  const list = useHandlers(path);
  const fail = (e: unknown) => onFail(String(e));
  return (
    <Menu>
      <MenuTrigger className="btn"><AppWindow size={16} strokeWidth={1.5} aria-hidden />Abrir com…</MenuTrigger>
      <MenuContent className="menu">
        {list.map((h) => (
          <MenuItem key={h.id} className="mi" onSelect={() => openWithHandler(path, h.id).catch(fail)}>
            <MenuItemIcon><AppIcon h={h} /></MenuItemIcon>{h.name}
          </MenuItem>
        ))}
        <MenuItem className="mi" onSelect={() => openWith(path).catch(fail)}>Escolher outro aplicativo…</MenuItem>
      </MenuContent>
    </Menu>
  );
}
