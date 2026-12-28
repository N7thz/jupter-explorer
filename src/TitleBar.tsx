import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Tabs, TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { Menu, MenuContent, MenuContextTrigger, MenuItem, MenuItemIcon, MenuSeparator } from "@ui-sdk/react/menu";
import { AppWindow, Copy, CopyPlus, HardDrive, Minus, Plus, Square, X } from "lucide-react";
import { crumbsOf, nameOf } from "./shell/folder";
import { KindIcon } from "./shell/icons";
import { UpdateButton } from "./shell/Update";
import { pathOf, type TabsState } from "./shell/tabs";
import "./shell/nav.css";

const win = getCurrentWindow();
const I = { strokeWidth: 1.5, "aria-hidden": true } as const;

type Props = {
  tabs: TabsState;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  onDuplicate: (id: string) => void;
  /** aba solta fora da janela (ou "Abrir em nova janela"): x/y na tela, se veio de arrasto */
  onDetach: (id: string, x?: number, y?: number) => void;
};

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function TitleBar({ tabs, onActivate, onClose: closeNow, onNew, onDuplicate, onDetach }: Props) {
  const [maximized, setMaximized] = useState(false);
  const [closing, setClosing] = useState<string[]>([]);
  // a aba encolhe antes de sumir; com "reduzir animações" fecha na hora
  const onClose = (id: string) => {
    if (reduced()) return closeNow(id);
    setClosing((c) => [...c, id]);
    setTimeout(() => { setClosing((c) => c.filter((x) => x !== id)); closeNow(id); }, 140);
  };

  // arrastar a aba para fora da janela: o WebView continua recebendo o mouse até soltar o botão
  const dragging = useRef<string | null>(null);
  const detach = useRef(onDetach);
  detach.current = onDetach;
  useEffect(() => {
    const up = (e: PointerEvent) => {
      const id = dragging.current;
      dragging.current = null;
      if (id && (e.clientX < 0 || e.clientY < 0 || e.clientX > innerWidth || e.clientY > innerHeight)) detach.current(id, e.screenX, e.screenY);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);
  const [menuFor, setMenuFor] = useState<string | null>(null);

  useEffect(() => {
    win.isMaximized().then(setMaximized);
    const off = win.onResized(() => win.isMaximized().then(setMaximized));
    return () => { off.then((f) => f()); };
  }, []);

  // a biblioteca só rola até a aba ativa na troca; isto cobre a abertura do app
  useEffect(() => { document.querySelector(`[data-tab="${tabs.active}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [tabs.active]);

  return (
    <header className="top" data-tauri-drag-region>
      <Menu>
      <MenuContextTrigger className="tabctx" onContextMenuCapture={(e) => setMenuFor((e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab ?? null)}>
      <Tabs value={tabs.active} onValueChange={(v) => onActivate(String(v))}>
        <TabsList aria-label="Pastas abertas" className="tabs" onWheel={(e) => { e.currentTarget.scrollLeft += e.deltaY; }}>
          {tabs.tabs.map((t) => {
            const p = pathOf(t);
            const isRoot = crumbsOf(p).length === 1;
            return (
              <TabsTab key={t.id} value={t.id} className={`tab${closing.includes(t.id) ? " closing" : ""}`} title={p} data-tab={t.id}
                onPointerDown={(e) => { if (e.button === 0) dragging.current = t.id; }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(t.id); } }}>
                {isRoot ? <HardDrive size={16} {...I} /> : <KindIcon kind="folder" />}
                <span>{nameOf(p)}</span>
                <span className="x" role="button" aria-label="Fechar aba" tabIndex={-1}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => { e.stopPropagation(); onClose(t.id); }}>
                  <X size={12} {...I} />
                </span>
              </TabsTab>
            );
          })}
          <TabsIndicator className="tab-ink" />
        </TabsList>
      </Tabs>
      </MenuContextTrigger>
      <MenuContent className="menu">
        {menuFor ? <>
          <MenuItem className="mi" onSelect={() => onDuplicate(menuFor)}><MenuItemIcon><CopyPlus size={16} {...I} /></MenuItemIcon>Duplicar aba</MenuItem>
          <MenuItem className="mi" onSelect={() => onDetach(menuFor)}><MenuItemIcon><AppWindow size={16} {...I} /></MenuItemIcon>Abrir em nova janela</MenuItem>
          <MenuSeparator className="msep" />
          <MenuItem className="mi" onSelect={() => onClose(menuFor)}><MenuItemIcon><X size={16} {...I} /></MenuItemIcon>Fechar aba</MenuItem>
        </> : <MenuItem className="mi" onSelect={onNew}><MenuItemIcon><Plus size={16} {...I} /></MenuItemIcon>Nova aba</MenuItem>}
      </MenuContent>
      </Menu>
      <button className="newtab" aria-label="Nova aba (Ctrl+T)" onClick={onNew}><Plus size={16} {...I} /></button>
      <div className="drag" data-tauri-drag-region />
      <UpdateButton />
      <div className="winctl">
        <button aria-label="Minimizar" onClick={() => win.minimize()}><Minus size={14} {...I} /></button>
        <button aria-label={maximized ? "Restaurar" : "Maximizar"} onClick={() => win.toggleMaximize()}>
          {maximized ? <Copy size={12} {...I} /> : <Square size={12} {...I} />}
        </button>
        <button className="close" aria-label="Fechar" onClick={() => win.close()}><X size={14} {...I} /></button>
      </div>
    </header>
  );
}
