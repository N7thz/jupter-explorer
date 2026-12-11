import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Tabs, TabsIndicator, TabsList, TabsTab } from "@ui-sdk/react/tabs";
import { Copy, HardDrive, Minus, Plus, Square, X } from "lucide-react";
import { crumbsOf, nameOf } from "./shell/folder";
import { KindIcon } from "./shell/icons";
import { pathOf, type TabsState } from "./shell/tabs";

const win = getCurrentWindow();
const I = { strokeWidth: 1.5, "aria-hidden": true } as const;

type Props = {
  tabs: TabsState;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
};

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function TitleBar({ tabs, onActivate, onClose: closeNow, onNew }: Props) {
  const [maximized, setMaximized] = useState(false);
  const [closing, setClosing] = useState<string[]>([]);
  // a aba encolhe antes de sumir; com "reduzir animações" fecha na hora
  const onClose = (id: string) => {
    if (reduced()) return closeNow(id);
    setClosing((c) => [...c, id]);
    setTimeout(() => { setClosing((c) => c.filter((x) => x !== id)); closeNow(id); }, 140);
  };

  useEffect(() => {
    win.isMaximized().then(setMaximized);
    const off = win.onResized(() => win.isMaximized().then(setMaximized));
    return () => { off.then((f) => f()); };
  }, []);

  return (
    <header className="top" data-tauri-drag-region>
      <Tabs value={tabs.active} onValueChange={(v) => onActivate(String(v))}>
        <TabsList aria-label="Pastas abertas" className="tabs">
          {tabs.tabs.map((t) => {
            const p = pathOf(t);
            const isRoot = crumbsOf(p).length === 1;
            return (
              <TabsTab key={t.id} value={t.id} className={`tab${closing.includes(t.id) ? " closing" : ""}`} title={p}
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
      <button className="newtab" aria-label="Nova aba (Ctrl+T)" onClick={onNew}><Plus size={16} {...I} /></button>
      <div className="drag" data-tauri-drag-region />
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
