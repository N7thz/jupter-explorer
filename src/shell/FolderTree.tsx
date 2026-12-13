import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { subfolders } from "./CrumbMenu";
import type { Item } from "./folder";
import { KindIcon } from "./icons";
import "./nav.css";

const strip = (p: string) => p.replace(/\\+$/, "").toLowerCase();
/** `p` fica dentro de `dir` (ou é ela). */
export const isUnder = (p: string, dir: string) => strip(p) === strip(dir) || strip(p).startsWith(`${strip(dir)}\\`);

type NodeProps = { path: string; name: string; icon?: React.ReactNode; depth: number; current: string; onGo: (path: string) => void; onNewTab?: (path: string) => void };

/** Uma pasta da árvore: as subpastas são lidas só quando ela abre; abre sozinha no caminho da pasta atual. */
function Node({ path, name, icon, depth, current, onGo, onNewTab }: NodeProps) {
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState<Item[] | null>(null);
  const onPath = isUnder(current, path);
  useEffect(() => { if (onPath && strip(current) !== strip(path)) setOpen(true); }, [current]);
  // relê a cada abertura: a pasta pode ter mudado
  useEffect(() => { if (open) subfolders(path).then(setKids, () => setKids([])); }, [open, path]);
  const here = strip(current) === strip(path);
  return (
    <>
      <div className={`tree-row${here ? " on" : ""}`} style={{ "--depth": depth } as React.CSSProperties}>
        <button className={`tree-tog${open ? " open" : ""}${kids?.length === 0 ? " leaf" : ""}`} tabIndex={-1}
          aria-label={open ? `Recolher ${name}` : `Expandir ${name}`} onClick={() => setOpen((o) => !o)}>
          <ChevronRight size={12} strokeWidth={1.5} aria-hidden />
        </button>
        <button className="tree-go" title={path} aria-expanded={open} aria-current={here ? "page" : undefined}
          onClick={() => onGo(path)} onAuxClick={(e) => { if (e.button === 1) onNewTab?.(path); }}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" && !open) setOpen(true);
            else if (e.key === "ArrowLeft" && open) setOpen(false);
            else return;
            e.preventDefault();
          }}>
          {icon ?? <KindIcon kind="folder" />}<span>{name}</span>
        </button>
      </div>
      {open && kids?.map((k) => <Node key={k.path} path={k.path} name={k.name} depth={depth + 1} current={current} onGo={onGo} onNewTab={onNewTab} />)}
    </>
  );
}

export type TreeRoot = { path: string; name: string; icon?: React.ReactNode };

export function FolderTree({ roots, current, onGo, onNewTab }: { roots: TreeRoot[]; current: string; onGo: (path: string) => void; onNewTab?: (path: string) => void }) {
  return <div className="tree">{roots.map((r) => <Node key={r.path} {...r} depth={0} current={current} onGo={onGo} onNewTab={onNewTab} />)}</div>;
}
