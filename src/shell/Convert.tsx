import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { cancelConvert, convert, type ConvertProgress, type ConvertSummary, undoConvert } from "../api/convert";
import { formatCount } from "./format";

type Job = { id: number; to: string; total: number; started: number; progress?: ConvertProgress; summary?: ConvertSummary; ended?: number; note?: string };

const nameOf = (p: string) => p.split("\\").pop() ?? p;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;
const elapsed = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** Conversões: `start` dispara, `errors` (caminho → mensagem) vai para a linha do arquivo, `strip` é a faixa no rodapé. */
export function useConvert(onReveal: (path: string) => void) {
  const [job, setJob] = useState<Job | null>(null);

  useEffect(() => {
    const un = listen<ConvertProgress>("convert-progress", (e) =>
      setJob((j) => (j && j.id === e.payload.job && !j.summary ? { ...j, progress: e.payload } : j)));
    return () => { un.then((f) => f()); };
  }, []);

  const start = (paths: string[], to: string) => {
    if (job && !job.summary) return; // uma conversão por vez
    const id = (Date.now() % 1e9) | 0;
    setJob({ id, to, total: paths.length, started: Date.now() });
    convert(id, paths, to)
      .then((summary) => setJob((j) => (j?.id === id ? { ...j, summary, ended: Date.now() } : j)))
      .catch((e) => setJob((j) => (j?.id === id ? { ...j, summary: { outputs: [], errors: paths.map((path) => ({ path, message: String(e) })), cancelled: false }, ended: Date.now() } : j)));
  };

  const errors = useMemo(() => new Map(job?.summary?.errors.map((e) => [e.path, e.message]) ?? []), [job?.summary]);

  const strip = job && <Strip job={job} onReveal={onReveal}
    onCancel={() => cancelConvert(job.id)}
    onUndo={() => job.summary && undoConvert(job.summary.outputs)
      .then(() => setJob((j) => j && { ...j, summary: { ...j.summary!, outputs: [] }, note: "Conversão desfeita." }))
      .catch((e) => setJob((j) => j && { ...j, note: String(e) }))}
    onClose={() => setJob(null)} />;

  return { start, errors, strip, busy: !!job && !job.summary };
}

type StripProps = { job: Job; onReveal: (p: string) => void; onCancel: () => void; onUndo: () => void; onClose: () => void };

function Strip({ job, onReveal, onCancel, onUndo, onClose }: StripProps) {
  const TO = job.to.toUpperCase();
  const close = <button className="ib" aria-label="Dispensar" onClick={onClose}><X size={16} aria-hidden /></button>;
  const s = job.summary;

  if (!s) {
    const p = job.progress;
    const pct = p ? ((p.done + (p.fraction ?? 0)) / Math.max(1, p.total)) * 100 : 0;
    return (
      <div className="job" role="status" aria-live="polite">
        <span className="ico"><LoaderCircle className="spin" size={18} aria-hidden /></span>
        <span className="ttl">Convertendo {formatCount(Math.min((p?.done ?? 0) + 1, job.total))} de {formatCount(job.total)} para {TO}</span>
        <span className="sub"><span className="cur">{p?.current ? nameOf(p.current) : "Preparando…"}</span><span className="bar"><i style={{ width: `${pct}%` }} /></span>{Math.round(pct)}%</span>
        <span className="acts"><button className="btn ghost" onClick={onCancel}>Cancelar</button></span>
      </div>
    );
  }

  const ok = s.outputs.length;
  const bad = s.errors.length;
  const took = elapsed((job.ended ?? Date.now()) - job.started);
  const undo = ok > 0 && <button className="btn ghost" onClick={onUndo}>Desfazer</button>;
  if (bad) {
    return (
      <div className="job bad" role="alert">
        <span className="ico"><AlertTriangle size={18} aria-hidden /></span>
        <span className="ttl">{ok ? `${formatCount(ok)} de ${formatCount(job.total)} convertidos · ${plural(bad, "falhou", "falharam")}` : bad === 1 ? "A conversão falhou" : `${formatCount(bad)} conversões falharam`}</span>
        <span className="sub">{job.note ?? (bad === 1 ? `${nameOf(s.errors[0].path)}: ${s.errors[0].message}` : `${nameOf(s.errors[0].path)} e mais ${formatCount(bad - 1)}`)}</span>
        <span className="acts"><button className="btn" onClick={() => onReveal(s.errors[0].path)}>Mostrar erro</button>{undo}{close}</span>
      </div>
    );
  }
  return (
    <div className="job ok" role="status">
      <span className="ico"><Check size={18} aria-hidden /></span>
      <span className="ttl">{s.cancelled ? `Conversão cancelada · ${plural(ok, "convertido", "convertidos")}` : `${plural(ok, "arquivo convertido", "arquivos convertidos")} para ${TO}`}</span>
      <span className="sub">{job.note ?? (ok ? `Salvos em ${dirOf(s.outputs[0])} · ${took}` : took)}</span>
      <span className="acts">{ok > 0 && <button className="btn" onClick={() => onReveal(s.outputs[0])}>Mostrar arquivos</button>}{undo}{close}</span>
    </div>
  );
}
