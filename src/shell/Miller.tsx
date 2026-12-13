import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { listDir } from "../api/fs";
import { crumbsOf, type Item, sortItems, toItems } from "./folder";
import { KindIcon } from "./icons";
import "./panes.css";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

type Props = {
  on: boolean;
  /** pasta atual: a coluna do meio, que é a lista de verdade (children) */
  path: string;
  /** item no cursor: sendo pasta, o conteúdo dela abre na coluna da direita */
  cursor?: Item;
  showHidden: boolean;
  /** vai para a pasta do item e o seleciona */
  onReveal: (path: string) => void;
  onOpen: (it: Item) => void;
  children: ReactNode;
};

/** Vista em colunas (estilo Finder): as pastas acima à esquerda, a atual no meio e a pasta do cursor à direita. */
export function Miller({ on, path, cursor, showHidden, onReveal, onOpen, children }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const trail = crumbsOf(path).map(([, to]) => to);
  const peek = cursor?.isDir ? cursor.path : null;
  // a coluna atual fica à vista: rola até o fim quando a pasta muda ou abre a da direita
  useEffect(() => { const el = box.current; if (el) el.scrollLeft = el.scrollWidth; }, [on, path, peek]);
  if (!on) return <>{children}</>;
  return (
    <div className="miller" ref={box}>
      {trail.slice(0, -1).map((dir, i) => <Col key={dir} dir={dir} mark={trail[i + 1]} showHidden={showHidden} onPick={onReveal} onOpen={onOpen} />)}
      <div className="mcol cur">{children}</div>
      {peek && <Col key={peek} dir={peek} showHidden={showHidden} onPick={onReveal} onOpen={onOpen} />}
    </div>
  );
}

const BY_NAME = { col: "name", desc: false } as const;

function Col({ dir, mark, showHidden, onPick, onOpen }: { dir: string; mark?: string; showHidden: boolean; onPick: (p: string) => void; onOpen: (it: Item) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const markEl = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let live = true;
    setItems(null); setError(null);
    listDir(dir).then((e) => live && setItems(sortItems(toItems(e, showHidden), BY_NAME)), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [dir, showHidden]);
  useEffect(() => markEl.current?.scrollIntoView({ block: "nearest" }), [items, mark]);
  return (
    <div className="mcol" aria-label={crumbsOf(dir).slice(-1)[0]?.[0] ?? dir}>
      {error ? <p className="mnote">{error}</p>
        : items && !items.length ? <p className="mnote">Pasta vazia</p>
        : items?.map((it) => {
          const on = !!mark && same(it.path, mark);
          return (
            // shortcut: sem virtualizar (content-visibility nas linhas); pasta com centenas de milhares de itens pesa aqui
            <button key={it.path} ref={on ? markEl : undefined} className={`mrow${on ? " sel" : ""}${it.hidden ? " hid" : ""}`} title={it.name}
              tabIndex={-1} onClick={() => onPick(it.path)} onDoubleClick={() => onOpen(it)}>
              <KindIcon kind={it.kind} /><span className="mn">{it.name}</span>{it.isDir && <ChevronRight className="go" size={12} strokeWidth={1.5} aria-hidden />}
            </button>
          );
        })}
    </div>
  );
}
