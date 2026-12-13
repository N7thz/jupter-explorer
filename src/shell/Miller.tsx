import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createVirtualizer } from "@ui-sdk/core";
import { ChevronRight } from "lucide-react";
import { listDir } from "../api/fs";
import { crumbsOf, type Item, sortItems, toItems } from "./folder";
import { KindIcon } from "./icons";
import { Scroll } from "./Scroll";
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
    <Scroll x y={false} className="miller" ref={box}>
      {trail.slice(0, -1).map((dir, i) => <Col key={dir} dir={dir} mark={trail[i + 1]} showHidden={showHidden} onPick={onReveal} onOpen={onOpen} />)}
      <div className="mcol cur">{children}</div>
      {peek && <Col key={peek} dir={peek} showHidden={showHidden} onPick={onReveal} onOpen={onOpen} />}
    </Scroll>
  );
}

const BY_NAME = { col: "name", desc: false } as const;

const ROW_H = 28;

function Col({ dir, mark, showHidden, onPick, onOpen }: { dir: string; mark?: string; showHidden: boolean; onPick: (p: string) => void; onOpen: (it: Item) => void }) {
  const [items, setItems] = useState<Item[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    setItems(null); setError(null);
    listDir(dir).then((e) => live && setItems(sortItems(toItems(e, showHidden), BY_NAME)), (e) => live && setError(String(e)));
    return () => { live = false; };
  }, [dir, showHidden]);
  // virtualizada como a lista principal: só as linhas à vista vão para o DOM
  const list = useRef<Item[]>([]);
  list.current = items ?? [];
  const at = items && mark ? items.findIndex((it) => same(it.path, mark)) : -1;
  const virtual = useMemo(() => createVirtualizer({ count: () => list.current.length, estimate: () => ROW_H, scrollMargin: 4, key: (i) => list.current[i]?.path ?? String(i), overscan: 10 }), []);
  useEffect(() => virtual.connect(box.current!), [virtual]);
  useEffect(() => { virtual.refresh(); if (at >= 0) virtual.scrollToIndex(at, { align: "auto" }); }, [virtual, items, at]);
  const rows = useSyncExternalStore(virtual.subscribe, virtual.items);
  return (
    <Scroll area="mcol" className="mcol-vp" ref={box} aria-label={crumbsOf(dir).slice(-1)[0]?.[0] ?? dir}>
      {error ? <p className="mnote">{error}</p>
        : items && !items.length ? <p className="mnote">Pasta vazia</p>
        : <div className="mrows" style={{ height: virtual.size() }}>
          {rows.map(({ index, start }) => {
            const it = items?.[index];
            if (!it) return null;
            return (
              <button key={it.path} className={`mrow${index === at ? " sel" : ""}${it.hidden ? " hid" : ""}`} title={it.name} style={{ transform: `translateY(${start}px)` }}
                tabIndex={-1} onClick={() => onPick(it.path)} onDoubleClick={() => onOpen(it)}>
                <KindIcon kind={it.kind} /><span className="mn">{it.name}</span>{it.isDir && <ChevronRight className="go" size={12} strokeWidth={1.5} aria-hidden />}
              </button>
            );
          })}
        </div>}
    </Scroll>
  );
}
