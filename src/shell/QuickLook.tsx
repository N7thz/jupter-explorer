import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import type { Item } from "./folder";
import { formatCount, formatSize } from "./format";
import { kindText } from "./Main";
import { Media } from "./preview/Media";
import "./nav.css";

const I = { size: 18, strokeWidth: 1.5, "aria-hidden": true } as const;

type Props = {
  items: Item[];
  index: number;
  /** anda para outro item (a seleção da lista acompanha) */
  onMove: (path: string) => void;
  onOpen: (it: Item) => void;
  onClose: () => void;
};

/** Espaço na lista: prévia grande por cima de tudo; ←/→ trocam de arquivo, Espaço/Esc fecham. */
export function QuickLook({ items, index, onMove, onOpen, onClose }: Props) {
  const it = items[index];
  const live = useRef({ items, index, onMove, onOpen, onClose });
  live.current = { items, index, onMove, onOpen, onClose };
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    box.current?.focus();
    // na captura: a lista e os atalhos da janela não veem estas teclas enquanto a prévia está aberta
    const onKey = (e: KeyboardEvent) => {
      const { items, index, onMove, onOpen, onClose } = live.current;
      const step = ({ ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 } as Record<string, number>)[e.key];
      if (step) { const next = items[index + step]; if (next) onMove(next.path); }
      else if (e.key === "Escape" || e.key === " ") onClose();
      else if (e.key === "Enter" && items[index]) { onClose(); onOpen(items[index]); }
      else if (e.key === "Tab") box.current?.focus(); // o foco fica dentro do diálogo
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); back?.focus(); };
  }, []);

  if (!it) return null;
  return createPortal(
    <div className="ql" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="ql-box" role="dialog" aria-modal aria-label={`Prévia de ${it.name}`} tabIndex={-1}>
        <header className="ql-head">
          <div className="ql-title">
            <span className="ql-name" title={it.name}>{it.name}</span>
            <span className="ql-kind">{kindText(it)}{it.isDir ? "" : ` · ${formatSize(it.size)}`} · {formatCount(index + 1)} de {formatCount(items.length)}</span>
          </div>
          <button className="ib" aria-label="Abrir" title="Abrir (Enter)" onClick={() => { onClose(); onOpen(it); }}><ExternalLink {...I} /></button>
          <button className="ib" aria-label="Fechar a prévia" title="Fechar (Esc)" onClick={onClose}><X {...I} /></button>
        </header>
        <div className="ql-stage">
          <button className="ql-nav prev" aria-label="Anterior" disabled={index === 0} onClick={() => onMove(items[index - 1].path)}><ChevronLeft {...I} /></button>
          {/* key: cada arquivo remonta a prévia, como no painel */}
          <div className="pv-media ql-media"><Media key={`${it.path}|${it.mtime}`} item={it} onMeta={() => {}} /></div>
          <button className="ql-nav next" aria-label="Próximo" disabled={index === items.length - 1} onClick={() => onMove(items[index + 1].path)}><ChevronRight {...I} /></button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
