import { listen } from "@tauri-apps/api/event";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { AlertTriangle, Check, LoaderCircle, X } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { cancelConvert, convert, type ConvertOpts, type ConvertProgress, type ConvertSummary, undoConvert } from "../api/convert";
import { kindOf } from "./folder";
import { formatCount } from "./format";
import { parseTime } from "./preview/parse";
import { Scroll } from "./Scroll";
import { load, save } from "./store";

type Job = { id: number; to: string; total: number; started: number; progress?: ConvertProgress; summary?: ConvertSummary; ended?: number; note?: string };

const nameOf = (p: string) => p.split("\\").pop() ?? p;
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("\\")) || p;
const elapsed = (ms: number) => {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** Conversões: `start` dispara, `errors` (caminho → mensagem) vai para a linha do arquivo, `strip` é a faixa no rodapé. */
/** `onMade` recebe o que cada conversão criou (vai para o histórico de operações). */
export function useConvert(onReveal: (path: string) => void, onMade?: (title: string, outputs: string[]) => void) {
  const [job, setJob] = useState<Job | null>(null);

  // `ask` fica depois de fechar, para a janela sumir ainda com o conteúdo
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    const un = listen<ConvertProgress>("convert-progress", (e) =>
      setJob((j) => (j && j.id === e.payload.job && !j.summary ? { ...j, progress: e.payload } : j)));
    return () => { un.then((f) => f()); };
  }, []);

  const start = (paths: string[], to: string) => {
    if (job && !job.summary) return; // uma conversão por vez
    const media = mediaOf(paths, to);
    if (!media) return run(paths, to);
    setAsk({ paths, to, media, n: Date.now() });
    setAsking(true);
  };

  const run = (paths: string[], to: string, opts?: ConvertOpts) => {
    const id = (Date.now() % 1e9) | 0;
    setJob({ id, to, total: paths.length, started: Date.now() });
    convert(id, paths, to, opts)
      .then((summary) => {
        onMade?.(`${plural(summary.outputs.length, "arquivo convertido", "arquivos convertidos")} para ${to.toUpperCase()}`, summary.outputs);
        setJob((j) => (j?.id === id ? { ...j, summary, ended: Date.now() } : j));
      })
      .catch((e) => setJob((j) => (j?.id === id ? { ...j, summary: { outputs: [], errors: paths.map((path) => ({ path, message: String(e) })), cancelled: false }, ended: Date.now() } : j)));
  };

  const errors = useMemo(() => new Map(job?.summary?.errors.map((e) => [e.path, e.message]) ?? []), [job?.summary]);

  // a janela de opções vai junto da faixa: assim quem usa o hook não precisa saber dela
  const strip = <>
    <Dialog open={asking} onOpenChange={setAsking}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask opts" initialFocus="#conv-go">
        <Scroll area="ask-sa" className="ask-body">
        {ask && <Options key={ask.n} ask={ask} onCancel={() => setAsking(false)}
          onConvert={(opts) => { setAsking(false); run(ask.paths, ask.to, opts); }} />}
        </Scroll>
      </DialogContent>
    </Dialog>
    {job && <Strip job={job} onReveal={onReveal}
      onCancel={() => cancelConvert(job.id)}
      onUndo={() => job.summary && undoConvert(job.summary.outputs)
        .then(() => setJob((j) => j && { ...j, summary: { ...j.summary!, outputs: [] }, note: "Conversão desfeita." }))
        .catch((e) => setJob((j) => j && { ...j, note: String(e) }))}
      onClose={() => setJob(null)} />}
  </>;

  return { start, errors, strip, busy: !!job && !job.summary };
}

type Ask = { paths: string[]; to: string; media: "image" | "video"; n: number };
type Saved = { quality: number; size: "orig" | "half" | "max"; maxWidth: string; height: number; level: number };

const DEFAULTS: Saved = { quality: 85, size: "orig", maxWidth: "1920", height: 0, level: 1 };
const CRF: Record<string, number[]> = { mp4: [18, 23, 28], webm: [24, 32, 40] };

/** Que opções a conversão tem; null = converte direto. */
function mediaOf(paths: string[], to: string): Ask["media"] | null {
  const kinds = paths.map((p) => {
    const ext = p.slice(p.lastIndexOf(".") + 1).toLowerCase();
    return ext === "jfif" ? "image" : kindOf(false, ext);
  });
  if (kinds.every((k) => k === "video")) return "video";
  return kinds.every((k) => k === "image") && ["jpg", "png", "webp", "avif"].includes(to) ? "image" : null;
}

type ChoiceProps<T> = { label: string; value: T; options: [T, string][]; onChange: (v: T) => void };

function Choice<T extends string | number>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="chips">{options.map(([v, text]) => (
        <button type="button" key={v} className={`chip${v === value ? " on" : ""}`} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>
      ))}</div>
    </fieldset>
  );
}

function Options({ ask, onCancel, onConvert }: { ask: Ask; onCancel: () => void; onConvert: (o: ConvertOpts) => void }) {
  const { paths, to, media } = ask;
  const [v, set] = useState<Saved>(() => ({ ...DEFAULTS, ...load<Partial<Saved>>(`convert.${to}`, {}) }));
  // o trecho não é lembrado: cortaria o próximo vídeo sem ninguém pedir
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [error, setError] = useState("");
  const up = (p: Partial<Saved>) => { set((x) => ({ ...x, ...p })); setError(""); };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const o: ConvertOpts = {};
    if (media === "image") {
      if (to !== "png") o.quality = v.quality;
      if (v.size === "half") o.scale = 0.5;
      if (v.size === "max") {
        const w = Number(v.maxWidth);
        if (!Number.isInteger(w) || w < 1) return setError("A largura máxima é um número inteiro de pixels.");
        o.maxWidth = w;
      }
    } else {
      for (const [key, text] of [["start", from], ["end", until]] as const) {
        if (!text.trim()) continue;
        const t = parseTime(text);
        if (t === null) return setError(`“${text}” não é um tempo. Use mm:ss.`);
        o[key] = t;
      }
      if (o.end !== undefined && o.end <= (o.start ?? 0)) return setError("O fim do trecho precisa ser depois do início.");
      if (to !== "mp3" && v.height) o.height = v.height;
      if (CRF[to]) o.crf = CRF[to][v.level];
    }
    save(`convert.${to}`, v);
    onConvert(o);
  };

  const time = (label: string, value: string, onChange: (s: string) => void, placeholder: string) => (
    <label>{label}<input className="field" value={value} placeholder={placeholder} spellCheck={false}
      onChange={(e) => { onChange(e.target.value); setError(""); }} /></label>
  );

  return (
    <form onSubmit={submit} noValidate>
      <DialogTitle className="ask-t">Converter para {to === "webp" ? "WebP" : to === "webm" ? "WebM" : to.toUpperCase()}</DialogTitle>
      <p className="ask-b">{paths.length === 1 ? nameOf(paths[0]) : `${formatCount(paths.length)} arquivos, todos com as mesmas opções`}</p>
      {media === "image" ? (
        <>
          {to !== "png" && (
            <label>
              <span className="opts-val">Qualidade<output>{v.quality}</output></span>
              <input type="range" min={1} max={100} value={v.quality} onChange={(e) => up({ quality: Number(e.target.value) })} />
            </label>
          )}
          <Choice label="Tamanho" value={v.size} onChange={(size) => up({ size })}
            options={[["orig", "Original"], ["half", "50%"], ["max", "Largura máxima"]]} />
          {v.size === "max" && (
            <label>Largura máxima (px)<input className="field" inputMode="numeric" value={v.maxWidth} onChange={(e) => up({ maxWidth: e.target.value })} /></label>
          )}
        </>
      ) : (
        <>
          <div className="row2">{time("Início (mm:ss)", from, setFrom, "00:00")}{time("Fim (mm:ss)", until, setUntil, "até o fim")}</div>
          {to !== "mp3" && <Choice label="Resolução" value={v.height} onChange={(height) => up({ height })}
            options={[[0, "Original"], [1080, "1080p"], [720, "720p"], [480, "480p"]]} />}
          {CRF[to] && <Choice label="Qualidade" value={v.level} onChange={(level) => up({ level })}
            options={[[0, "Alta"], [1, "Média"], [2, "Arquivo menor"]]} />}
        </>
      )}
      {error && <div className="pv-error" role="alert">{error}</div>}
      <div className="ask-a">
        <button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button>
        <button type="submit" id="conv-go" className="btn primary">Converter</button>
      </div>
    </form>
  );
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
