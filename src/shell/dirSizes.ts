import { useEffect, useMemo, useRef, useState } from "react";
import { cancelTransfer, dirSize } from "../api/fileops";

/** Tamanho das pastas pedidas (as linhas visíveis), uma por vez, em cache por caminho + data.
 *  O índice de busca não guarda tamanhos: cada pasta é somada pelo `dir_size` do Rust.
 *  shortcut: o cache vale a sessão inteira e a data da pasta não muda quando algo lá no fundo muda;
 *  F5 não recalcula. Ligar no watcher se o número velho incomodar. */
export function useDirSizes(items: { path: string; mtime: number; isDir: boolean }[], on: boolean) {
  const cache = useRef(new Map<string, number | null>()); // null = falhou ou cancelada
  const [n, bump] = useState(0);
  const keyOf = (it: { path: string; mtime: number }) => `${it.path}|${it.mtime}`;
  const want = useMemo(() => (on ? items.filter((it) => it.isDir && !cache.current.has(keyOf(it))) : []), [items, on, n]);
  const first = want[0];
  useEffect(() => {
    if (!first) return;
    const job = (Date.now() % 1e9) | 0;
    let live = true;
    dirSize(job, first.path)
      .then((s) => cache.current.set(keyOf(first), s.bytes), () => { if (live) cache.current.set(keyOf(first), null); })
      .finally(() => { if (live) bump((x) => x + 1); });
    // saiu da tela (rolou, trocou de pasta): para de somar; volta a pedir se aparecer de novo
    return () => { live = false; cancelTransfer(job).catch(() => {}); };
  }, [first && keyOf(first)]);
  return useMemo(() => (it: { path: string; mtime: number }) => cache.current.get(keyOf(it)), [n]);
}
