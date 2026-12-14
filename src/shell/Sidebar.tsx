import { useEffect, useState } from "react";
import { ChevronRight, Cloud, Disc, Download, HardDrive, Home, Network, Search, Settings, Trash2, Usb, X } from "lucide-react";
import type { Drive } from "../api/system";
import { kindOf, nameOf } from "./folder";
import { FolderTree } from "./FolderTree";
import { formatSize } from "./format";
import { KindIcon } from "./icons";
import { load, save } from "./store";
import { Scroll } from "./Scroll";
import { SideTags } from "./TagViews";

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
const DRIVE_ICON = { fixed: HardDrive, removable: Usb, network: Network, cdrom: Disc, other: HardDrive } as const;

export type Known = { home: string; downloads: string; desktop: string; documents: string };

type Props = {
  current: string;
  known: Known | null;
  pinned: string[];
  recent: string[];
  drives: Drive[];
  onGo: (path: string) => void;
  onRecent: (path: string) => void;
  onUnpin: (path: string) => void;
  onSearch: () => void;
  onSettings: () => void;
  onRecycle?: () => void;
  /** clique do meio na árvore */
  onNewTab?: (path: string) => void;
};

const sameDir = (a: string, b: string) => a.replace(/\\+$/, "").toLowerCase() === b.replace(/\\+$/, "").toLowerCase();
const driveName = (d: Drive) => { const letter = d.root.replace(/\\$/, ""); return d.label ? `${d.label} (${letter})` : letter; };
const driveIcon = (d: Drive) => { const Icon = d.label === "Google Drive" ? Cloud : DRIVE_ICON[d.kind]; return <Icon {...I} />; };
const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

export function Sidebar({ current, known, pinned, recent, drives, onGo, onRecent, onUnpin, onSearch, onSettings, onRecycle, onNewTab }: Props) {
  const [treeOpen, setTreeOpen] = useState(() => load<boolean>("tree", true));
  useEffect(() => save("tree", treeOpen), [treeOpen]);
  const label = (p: string) =>
    !known ? nameOf(p)
    : sameDir(p, known.home) ? "Início"
    : sameDir(p, known.documents) ? "Documentos"
    : sameDir(p, known.desktop) ? "Área de trabalho"
    : nameOf(p);
  const icon = (p: string) =>
    known && sameDir(p, known.home) ? <Home {...I} /> : known && sameDir(p, known.downloads) ? <Download {...I} /> : <KindIcon kind="folder" />;

  return (
    <aside className="side">
      <Scroll className="side-vp">
      <div className="brand" data-tauri-drag-region><span className="planet" aria-hidden />Jupter</div>
      <button className="search-trigger" onClick={onSearch}><Search {...I} />Buscar em tudo<span className="kbd">Ctrl K</span></button>

      <div className="sec">Fixados</div>
      {pinned.map((p) => (
        <div key={p} className={`nav pin${sameDir(p, current) ? " on" : ""}`}>
          <button className="go" title={p} onClick={() => onGo(p)}>{icon(p)}<span>{label(p)}</span></button>
          <button className="unpin" aria-label={`Desafixar ${label(p)}`} onClick={() => onUnpin(p)}><X size={12} strokeWidth={1.5} aria-hidden /></button>
        </div>
      ))}

      {recent.length > 0 && <div className="sec">Recentes</div>}
      {recent.map((p) => {
        const n = nameOf(p);
        return (
          <button key={p} className="nav" title={p} onClick={() => onRecent(p)}>
            <KindIcon kind={kindOf(false, extOfName(n))} /><span>{n}</span>
          </button>
        );
      })}

      <SideTags current={current} onGo={onGo} />

      <div className="sec">Discos</div>
      {drives.map((d) => {
        const used = d.total ? Math.round(((d.total - d.free) / d.total) * 100) : 0;
        return (
          <button key={d.root} className={`drive${sameDir(d.root, current) ? " on" : ""}`} title={d.root} onClick={() => onGo(d.root)}>
            {driveIcon(d)}
            <span>{driveName(d)}</span>
            {d.total > 0 && <span className={`meter${used >= 90 ? " warn" : ""}`}><i style={{ width: `${used}%` }} /></span>}
            <small>{d.total > 0 ? `${formatSize(d.free)} livres de ${formatSize(d.total)}` : "Sem mídia"}</small>
          </button>
        );
      })}
      {onRecycle && <button className="nav" onClick={onRecycle}><Trash2 {...I} /><span>Lixeira</span></button>}

      <button className={`sec sec-tog${treeOpen ? " open" : ""}`} aria-expanded={treeOpen} onClick={() => setTreeOpen((o) => !o)}>
        Pastas<ChevronRight size={12} strokeWidth={1.5} aria-hidden />
      </button>
      {treeOpen && <FolderTree current={current} onGo={onGo} onNewTab={onNewTab}
        roots={drives.map((d) => ({ path: d.root, name: driveName(d), icon: driveIcon(d) }))} />}
      <button className="nav side-set" onClick={onSettings}><Settings {...I} /><span>Configurações</span><span className="kbd">Ctrl ,</span></button>
      </Scroll>
    </aside>
  );
}
