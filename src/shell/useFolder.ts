import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { listDir } from "../api/fs";
import { type DirChange, unwatchDir, watchDir } from "../api/system";
import { type Item, toItems } from "./folder";
import { listVirtual, searches, virtualOf } from "./saved";
import { tags } from "./tags";

export type FolderError = { kind: "denied" | "missing" | "other"; message: string };

const classify = (msg: string): FolderError => ({
  kind: msg.startsWith("Sem permissão") ? "denied" : msg.startsWith("A pasta não existe") || msg.startsWith("Não é uma pasta") ? "missing" : "other",
  message: msg,
});

const FRESH_MS = 2600; // igual à animação .row.new

/** Lista a pasta, observa mudanças nela e destaca o que aparece enquanto está aberta. */
/** `slot` separa o observador do segundo painel do da lista principal (um por janela e slot). */
export function useFolder(path: string, showHidden = false, slot?: string) {
  const [items, setItems] = useState<Item[]>([]);
  /** pasta dos itens na tela (durante o carregamento ainda é a anterior): chave do fade da lista */
  const [shown, setShown] = useState(path);
  const [error, setError] = useState<FolderError | null>(null);
  const [loading, setLoading] = useState(true);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const known = useRef<Set<string> | null>(null); // o que já estava na pasta; null = primeira leitura
  const req = useRef(0);

  const read = useCallback((live: boolean) => {
    const id = ++req.current;
    if (!live) { setLoading(true); known.current = null; setFresh(new Set()); }
    // "busca:<nome>" e "etiqueta:<cor>" são pastas virtuais (saved.ts)
    (virtualOf(path) ? listVirtual(path) : listDir(path).then((e) => toItems(e, showHidden)))
      .then((next) => {
        if (id !== req.current) return;
        if (live && known.current) {
          const added = next.filter((it) => !known.current!.has(it.path)).map((it) => it.path);
          if (added.length) {
            setFresh((f) => new Set([...f, ...added]));
            setTimeout(() => setFresh((f) => { const n = new Set(f); added.forEach((p) => n.delete(p)); return n; }), FRESH_MS);
          }
        }
        known.current = new Set(next.map((it) => it.path));
        setItems(next);
        setShown(path);
        setError(null);
      })
      .catch((e) => {
        if (id !== req.current) return;
        setItems([]);
        setError(classify(String(e)));
      })
      .finally(() => { if (id === req.current) setLoading(false); });
  }, [path, showHidden]);

  useEffect(() => {
    read(false);
    if (virtualOf(path)) {
      // pasta virtual: muda quando as etiquetas ou as buscas salvas mudam, não há o que observar no disco
      const offs = [tags.subscribe(() => read(true)), searches.subscribe(() => read(true))];
      return () => offs.forEach((off) => off());
    }
    watchDir(path, slot).catch(() => { /* sem observar, a lista só não atualiza sozinha */ });
    const offs = [
      listen<DirChange>("dir-changed", (e) => { if (e.payload.dir === path) read(true); }),
      listen<DirChange>("dir-gone", (e) => {
        if (e.payload.dir !== path) return;
        req.current++;
        setItems([]);
        setError({ kind: "missing", message: `A pasta não existe mais: ${path}` });
      }),
    ];
    return () => { offs.forEach((p) => p.then((off) => off())); unwatchDir(slot).catch(() => {}); };
  }, [path, read, slot]);

  return { path, shown, items, error, loading, fresh, reload: () => read(false) };
}
