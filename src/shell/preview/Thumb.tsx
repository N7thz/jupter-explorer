import { type ReactNode, useEffect, useRef, useState } from "react";
import { thumbnail } from "../../api/preview";

// null = o Windows não tem miniatura; a chave tem a data, então arquivo alterado tenta de novo
const cache = new Map<string, ImageData | null>();
const CACHE_MAX = 400;
const queue: (() => Promise<void>)[] = [];
let running = 0;

/** Poucas de cada vez, as mais novas primeiro: são as linhas que estão na tela. */
function pump() {
  while (running < 4 && queue.length) {
    running++;
    queue.pop()!().finally(() => { running--; pump(); });
  }
}

type Props = { path: string; mtime: number; size: number; className: string; fallback: ReactNode;
  /** no lugar do `fallback` enquanto o Windows ainda não respondeu */
  loading?: ReactNode };

/** Miniatura do Windows num canvas; mostra `fallback` enquanto não há. */
export function Thumb({ path, mtime, size, className, fallback, loading = fallback }: Props) {
  const key = `${size}|${mtime}|${path}`;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [, redraw] = useState(0);
  const img = cache.get(key);

  useEffect(() => {
    if (cache.has(key)) return;
    let alive = true;
    const job = async () => {
      if (!alive) return; // a linha saiu da tela antes da vez dela
      cache.set(key, await thumbnail(path, size).catch(() => null));
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
      if (alive) redraw((n) => n + 1);
    };
    queue.push(job);
    pump();
    return () => { alive = false; };
  }, [key, path, size]);

  useEffect(() => { if (img) canvas.current?.getContext("2d")?.putImageData(img, 0, 0); }, [img]);

  return img ? <canvas ref={canvas} className={className} width={img.width} height={img.height} aria-hidden /> : <>{img === undefined ? loading : fallback}</>;
}
