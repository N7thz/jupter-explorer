import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { MenuItem, MenuItemIcon, MenuSeparator } from "@ui-sdk/react/menu";
import { AlertTriangle, Check, Combine, FileDiff, FileImage, LoaderCircle, RotateCcw, RotateCw, Wallpaper, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cancelTransfer, type OpsProgress, trashItems } from "../api/fileops";
import { type Compared, compareFiles, fileHash, type Hashes, type HashProgress, imagesToPdf, mergePdfs, rotateImages, setWallpaper } from "../api/quick";
import { collapse, diffLines } from "./diff";
import type { Item } from "./folder";
import { formatCount } from "./format";
import { Scroll } from "./Scroll";
import "./quick.css";

const I = { size: 16, strokeWidth: 1.5, "aria-hidden": true } as const;
const nameOf = (p: string) => p.split("\\").pop() ?? p;
const extOf = (p: string) => p.slice(p.lastIndexOf(".") + 1).toLowerCase();
const errText = (e: unknown) => String(e).replace(/^Error: /, "");
const newJob = () => (Date.now() % 1e9) | 0;
/** mesmas listas do quick.rs */
const ROTATABLE = ["png", "jpg", "jpeg", "jfif", "webp", "bmp", "tif", "tiff", "ico"];
const WALLPAPER = ["jpg", "jpeg", "jfif", "png", "bmp", "gif", "tif", "tiff"];
const IMAGE = [...ROTATABLE, "gif", "heic", "heif", "avif"];

type Strip =
  | { state: "running"; id: number; title: string; total: number; progress?: OpsProgress }
  | { state: "done"; title: string; sub?: string; outs?: string[]; error?: string };

type Cmp = { a: string; b: string; id: number; result?: Compared; error?: string };

export type QuickActions = {
  rotate: (paths: string[], left: boolean) => void;
  mergePdfs: (paths: string[]) => void;
  imagesPdf: (paths: string[]) => void;
  wallpaper: (path: string) => void;
  compare: (a: string, b: string) => void;
  busy: boolean;
};

/** Ações rápidas do menu: faixa de progresso (com Cancelar e Desfazer) e a janela de comparar. */
export function useQuick(onReveal: (path: string) => void) {
  const [strip, setStrip] = useState<Strip | null>(null);
  const [cmp, setCmp] = useState<Cmp | null>(null);
  const busy = strip?.state === "running";

  useEffect(() => {
    const un = listen<OpsProgress>("ops-progress", (e) =>
      setStrip((s) => (s?.state === "running" && s.id === e.payload.job ? { ...s, progress: e.payload } : s)));
    return () => { un.then((f) => f()); };
  }, []);

  // sucesso some sozinho; erro fica até dispensar
  useEffect(() => {
    if (strip?.state !== "done" || strip.error) return;
    const t = setTimeout(() => setStrip(null), 8000);
    return () => clearTimeout(t);
  }, [strip]);

  /** trabalho que gera arquivos novos; Desfazer os manda para a Lixeira */
  const make = async (title: string, total: number, work: (job: number) => Promise<string | string[]>, done: (outs: string[]) => string) => {
    if (busy) return;
    const id = newJob();
    setStrip({ state: "running", id, title, total });
    try {
      const outs = [await work(id)].flat();
      setStrip({ state: "done", title: done(outs), sub: `Salvo em ${outs[0].slice(0, outs[0].lastIndexOf("\\"))}`, outs });
    } catch (e) {
      const msg = errText(e);
      setStrip(msg === "Cancelado." ? { state: "done", title: "Cancelado" } : { state: "done", title: "Não deu para concluir", error: msg });
    }
  };

  const undo = (outs: string[]) => trashItems(outs)
    .then(() => setStrip({ state: "done", title: "Desfeito", sub: "Os arquivos novos foram para a Lixeira." }))
    .catch((e) => setStrip({ state: "done", title: "Não deu para desfazer", error: errText(e) }));

  const actions: QuickActions = {
    busy,
    rotate: (paths, left) => make(`Girando ${paths.length === 1 ? nameOf(paths[0]) : `${formatCount(paths.length)} imagens`}`, paths.length,
      (job) => rotateImages(job, paths, left), (o) => (o.length === 1 ? `Girada em ${nameOf(o[0])}` : `${formatCount(o.length)} imagens giradas`)),
    mergePdfs: (paths) => make(`Juntando ${formatCount(paths.length)} PDFs`, paths.length, (job) => mergePdfs(job, paths), (o) => `PDFs juntos em ${nameOf(o[0])}`),
    imagesPdf: (paths) => make(`Criando PDF com ${formatCount(paths.length)} imagens`, paths.length, (job) => imagesToPdf(job, paths), (o) => `PDF criado: ${nameOf(o[0])}`),
    wallpaper: (path) => setWallpaper(path)
      .then(() => setStrip({ state: "done", title: "Papel de parede alterado", sub: nameOf(path) }))
      .catch((e) => setStrip({ state: "done", title: "Não deu para trocar o papel de parede", error: errText(e) })),
    compare: (a, b) => {
      const id = newJob();
      setCmp({ a, b, id });
      compareFiles(id, a, b).then(
        (result) => setCmp((c) => (c?.id === id ? { ...c, result } : c)),
        (e) => setCmp((c) => (c?.id === id ? { ...c, error: errText(e) } : c)));
    },
  };

  const close = <button className="ib" aria-label="Dispensar" onClick={() => setStrip(null)}><X size={16} aria-hidden /></button>;
  const closeCmp = () => { if (cmp && !cmp.result && !cmp.error) cancelTransfer(cmp.id).catch(() => {}); setCmp(null); };
  const ui = <>
    <Dialog open={!!cmp} onOpenChange={(o) => !o && closeCmp()}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask cmp">{cmp && <Comparison c={cmp} onClose={closeCmp} />}</DialogContent>
    </Dialog>
    {strip?.state === "running" && (() => {
      const p = strip.progress;
      const pct = p ? (p.done / Math.max(1, p.total)) * 100 : 0;
      return (
        <div className="job" role="status" aria-live="polite">
          <span className="ico"><LoaderCircle className="spin" size={18} aria-hidden /></span>
          <span className="ttl">{strip.title}</span>
          <span className="sub"><span className="cur">{p?.current ? nameOf(p.current) : "Preparando…"}</span><span className="bar"><i style={{ width: `${pct}%` }} /></span>{Math.round(pct)}%</span>
          <span className="acts"><button className="btn ghost" onClick={() => cancelTransfer(strip.id)}>Cancelar</button></span>
        </div>
      );
    })()}
    {strip?.state === "done" && (
      <div className={`job ${strip.error ? "bad" : "ok"}`} role={strip.error ? "alert" : "status"}>
        <span className="ico">{strip.error ? <AlertTriangle size={18} aria-hidden /> : <Check size={18} aria-hidden />}</span>
        <span className="ttl">{strip.title}</span>
        <span className="sub">{strip.error ?? strip.sub}</span>
        <span className="acts">
          {strip.outs && <button className="btn" onClick={() => onReveal(strip.outs![0])}>Mostrar</button>}
          {strip.outs && <button className="btn ghost" onClick={() => undo(strip.outs!)}>Desfazer</button>}
          {close}
        </span>
      </div>
    )}
  </>;

  return { actions, ui };
}

function Comparison({ c, onClose }: { c: Cmp; onClose: () => void }) {
  const r = c.result;
  const lines = r?.texts ? diffLines(...r.texts) : undefined;
  const changes = lines?.filter((l) => l.op === "-" || l.op === "+").length ?? 0;
  return (
    <>
      <DialogTitle className="ask-t">Comparar arquivos</DialogTitle>
      <p className="ask-b"><span className="cmp-a">− {nameOf(c.a)}</span><br /><span className="cmp-b">+ {nameOf(c.b)}</span></p>
      {!r && !c.error && <p className="pv-busy" role="status"><LoaderCircle className="spin" size={14} aria-hidden /> Comparando…</p>}
      {c.error && <div className="pv-error" role="alert">{c.error}</div>}
      {r?.same && <p className="cmp-same" role="status"><Check size={16} aria-hidden /> Os arquivos são iguais, byte a byte.</p>}
      {r && !r.same && (
        <>
          <p role="status">Os arquivos são diferentes.{lines ? ` ${formatCount(changes)} ${changes === 1 ? "linha mudou" : "linhas mudaram"}.` : r.texts ? " São grandes demais para mostrar as diferenças." : ""}</p>
          {lines && (
            <Scroll x area="diff" className="diff-vp" tabIndex={0} aria-label="Diferenças">
              {collapse(lines).map((l, k) => <div key={k} className={`d${l.op === "…" ? "x" : l.op === "+" ? "a" : l.op === "-" ? "r" : ""}`}>{l.op === "…" ? `… ${l.text}` : `${l.op} ${l.text}`}</div>)}
            </Scroll>
          )}
        </>
      )}
      <div className="ask-a"><button className="btn primary" onClick={onClose}>{r || c.error ? "Fechar" : "Cancelar"}</button></div>
    </>
  );
}

/** Itens do menu do clique direito conforme o tipo da seleção (nada quando não se aplicam). */
export function QuickItems({ items, q }: { items: Item[]; q: QuickActions }) {
  const files = items.filter((it) => !it.isDir);
  if (!files.length || files.length !== items.length) return null;
  const paths = files.map((f) => f.path);
  const all = (list: string[]) => paths.every((p) => list.includes(extOf(p)));
  const n = formatCount(files.length);
  const Act = ({ icon, label, onSelect }: { icon: React.ReactNode; label: string; onSelect: () => void }) => (
    <MenuItem className="mi" onSelect={onSelect} disabled={q.busy} title={q.busy ? "Espere a ação atual terminar" : undefined}><MenuItemIcon>{icon}</MenuItemIcon>{label}</MenuItem>
  );
  const acts = [
    all(ROTATABLE) && <Act key="l" icon={<RotateCcw {...I} />} label="Girar 90° para a esquerda" onSelect={() => q.rotate(paths, true)} />,
    all(ROTATABLE) && <Act key="r" icon={<RotateCw {...I} />} label="Girar 90° para a direita" onSelect={() => q.rotate(paths, false)} />,
    files.length > 1 && all(["pdf"]) && <Act key="m" icon={<Combine {...I} />} label={`Juntar ${n} PDFs em um`} onSelect={() => q.mergePdfs(paths)} />,
    files.length > 1 && all(IMAGE) && <Act key="i" icon={<FileImage {...I} />} label={`Criar um PDF com as ${n} imagens`} onSelect={() => q.imagesPdf(paths)} />,
    files.length === 1 && all(WALLPAPER) && <Act key="w" icon={<Wallpaper {...I} />} label="Usar como papel de parede" onSelect={() => q.wallpaper(paths[0])} />,
    files.length === 2 && <Act key="c" icon={<FileDiff {...I} />} label="Comparar arquivos" onSelect={() => q.compare(paths[0], paths[1])} />,
  ].filter(Boolean);
  return acts.length ? <><MenuSeparator className="msep" />{acts}</> : null;
}

/** Hash sob demanda na prévia; trocar de arquivo cancela. */
export function HashRow({ path }: { path: string }) {
  const [h, setH] = useState<Hashes | number | string | null>(null);
  const job = useRef(0);
  useEffect(() => {
    const un = listen<HashProgress>("hash-progress", (e) => e.payload.job === job.current && setH((x) => (typeof x === "number" ? e.payload.fraction : x)));
    return () => { un.then((f) => f()); if (job.current) cancelTransfer(job.current).catch(() => {}); };
  }, []);
  const run = () => {
    const id = (job.current = newJob());
    setH(0);
    fileHash(id, path).then(setH, (e) => setH(errText(e) === "Cancelado." ? null : errText(e))).finally(() => { if (job.current === id) job.current = 0; });
  };
  if (h === null) return <button className="linkish" onClick={run}>Calcular SHA-256 e MD5</button>;
  if (typeof h === "number") return <span className="pv-busy">Calculando… {Math.round(h * 100)}% <button className="linkish" onClick={() => cancelTransfer(job.current)}>Cancelar</button></span>;
  if (typeof h === "string") return <span title={h}>Não deu para calcular</span>;
  return (
    <span className="hashes">
      {(["sha256", "md5"] as const).map((k) => (
        <button key={k} className="linkish mono" title="Copiar" onClick={() => navigator.clipboard.writeText(h[k])}>{k === "sha256" ? "SHA-256" : "MD5"} {h[k]}</button>
      ))}
    </span>
  );
}
