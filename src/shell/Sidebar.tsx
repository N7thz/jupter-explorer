import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronRight, Cloud, Disc, Download, HardDrive, Home, Network, Search, Server, Settings, Smartphone, Trash2, Usb, X } from "lucide-react";
import { listDir } from "../api/fs";
import { type Drive, openPath, runCustom } from "../api/system";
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
  onSftp: () => void;
  /** tira o servidor SFTP da lista (apaga a senha do Windows) */
  onForget: (root: string) => void;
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
const driveName = (d: Drive) => { if (d.kind === "mtp" || d.kind === "sftp") return d.label; const letter = d.root.replace(/\\$/, ""); return d.label ? `${d.label} (${letter})` : letter; };
const driveIcon = (d: Drive) => { const Icon = d.kind === "mtp" ? Smartphone : d.kind === "sftp" ? Server : d.label === GDRIVE ? Cloud : DRIVE_ICON[d.kind]; return <Icon {...I} />; };
const GDRIVE = "Google Drive";
// abre o Google Drive para computador (pede login se preciso); sem ele instalado, a página de download
const connectGDrive = () =>
  openPath("C:\\Program Files\\Google\\Drive File Stream\\launch.bat").catch(() => openUrl("https://www.google.com/drive/download/"));
// iCloud para Windows é app da Store e não cria unidade: a pasta fica em <usuário>\iCloudDrive
const connectICloud = () => runCustom("explorer.exe", ["ms-windows-store://pdp/?productid=9PKTQ5699M62"], "").catch(() => {});
const extOfName = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

export function Sidebar({ current, known, pinned, recent, drives, onSftp, onForget, onGo, onRecent, onUnpin, onSearch, onSettings, onRecycle, onNewTab }: Props) {
  const [treeOpen, setTreeOpen] = useState(() => load<boolean>("tree", true));
  useEffect(() => save("tree", treeOpen), [treeOpen]);
  const icloud = known ? `${known.home}\\iCloudDrive` : null;
  const [hasICloud, setHasICloud] = useState(false);
  // drives muda a cada atualização dos discos (20 s e foco): reaproveita o ritmo para notar o iCloud recém-instalado
  useEffect(() => { if (icloud) listDir(icloud).then(() => setHasICloud(true), () => setHasICloud(false)); }, [icloud, drives]);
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
        if (d.kind === "sftp") return (
          <div key={d.root} className={`nav pin${sameDir(d.root, current) ? " on" : ""}`}>
            <button className="go" title={`${d.label}: servidor SFTP`} onClick={() => onGo(d.root)}>{driveIcon(d)}<span>{d.label}</span></button>
            <button className="unpin" aria-label={`Esquecer ${d.label}`} title="Esquecer o servidor e apagar a senha guardada" onClick={() => onForget(d.root)}><X size={12} strokeWidth={1.5} aria-hidden /></button>
          </div>
        );
        return (
          <button key={d.root} className={`drive${sameDir(d.root, current) ? " on" : ""}`} title={d.root} onClick={() => onGo(d.root)}>
            {driveIcon(d)}
            <span>{driveName(d)}</span>
            {d.total > 0 && <span className={`meter${used >= 90 ? " warn" : ""}`}><i style={{ width: `${used}%` }} /></span>}
            <small>{d.total > 0 ? `${formatSize(d.free)} livres de ${formatSize(d.total)}` : d.kind === "mtp" ? "Celular/câmera" : "Sem mídia"}</small>
          </button>
        );
      })}
      <button className="nav" title="Conecta a um servidor por SFTP; a senha fica no Gerenciador de Credenciais do Windows" onClick={onSftp}>
        <Server {...I} /><span>Conectar servidor SFTP</span>
      </button>
      {!drives.some((d) => d.label === GDRIVE) && (
        <button className="nav" title="Abre o Google Drive para computador; a unidade aparece aqui depois do login" onClick={connectGDrive}>
          <Cloud {...I} /><span>Conectar Google Drive</span>
        </button>
      )}
      {icloud && (hasICloud ? (
        <button className={`nav${sameDir(icloud, current) ? " on" : ""}`} title={icloud} onClick={() => onGo(icloud)}>
          <Cloud {...I} /><span>iCloud Drive</span>
        </button>
      ) : (
        <button className="nav" title="Abre o iCloud para Windows na Microsoft Store; a pasta aparece aqui depois do login" onClick={connectICloud}>
          <Cloud {...I} /><span>Conectar iCloud</span>
        </button>
      ))}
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
