/** "Comparar pastas": o que falta ou difere entre duas pastas e a cópia só disso. Nunca apaga; o substituído vai para a Lixeira. */
import { useState } from "react";
import { Dialog, DialogBackdrop, DialogContent, DialogTitle } from "@ui-sdk/react/dialog";
import { ArrowLeft, ArrowRight, FolderOpen } from "lucide-react";
import { type Compared, type CompareProgress, compareDirs } from "../api/compare";
import { pickFolder } from "../api/content";
import { Check, Seg } from "./controls";
import { formatDate } from "./folder";
import { formatCount } from "./format";
import { Scroll } from "./Scroll";
import { useJob, Working } from "./SpaceViews";
import { type Diff, older, steps, type Step, target, type Way } from "./sync";
import "./space.css";

const nameOf = (p: string) => p.replace(/\\$/, "").split("\\").pop() || p;
const plural = (n: number, one: string, many: string) => `${formatCount(n)} ${n === 1 ? one : many}`;
/** linhas na tela; a cópia vale para todas as marcadas */
const SHOWN = 500;

export type Pair = { left: string; right: string };

export function SyncDialog({ pair, onClose, onCopy }: { pair: Pair | null; onClose: () => void; onCopy: (s: Step[]) => void }) {
  return (
    <Dialog open={!!pair} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogBackdrop className="scrim" />
      <DialogContent className="ask sp dp">{pair && <Body key={`${pair.left}|${pair.right}`} pair={pair} onClose={onClose} onCopy={onCopy} />}</DialogContent>
    </Dialog>
  );
}

function Body({ pair, onClose, onCopy }: { pair: Pair; onClose: () => void; onCopy: (s: Step[]) => void }) {
  const [p, setP] = useState(pair);
  const [go, setGo] = useState(!!pair.left && !!pair.right);
  if (go) return <Result p={p} onBack={() => setGo(false)} onClose={onClose} onCopy={onCopy} />;
  const row = (k: keyof Pair, label: string) => (
    <label>{label}
      <span className="sy-pick">
        <input className="field mono" value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} placeholder="D:\Backup\Fotos" spellCheck={false} />
        <button type="button" className="btn" onClick={() => pickFolder().then((v) => { if (v) setP((x) => ({ ...x, [k]: v })); }).catch(() => {})}><FolderOpen size={14} aria-hidden />Escolher…</button>
      </span>
    </label>
  );
  return (
    <form className="sy-form" onSubmit={(e) => { e.preventDefault(); if (p.left.trim() && p.right.trim()) setGo(true); }}>
      <DialogTitle className="ask-t">Comparar pastas</DialogTitle>
      <p className="ask-b">Mostra o que falta ou é diferente entre as duas. Nada é copiado antes de você escolher.</p>
      {row("left", "Esquerda")}{row("right", "Direita")}
      <div className="ask-a">
        <button type="button" className="btn ghost" onClick={onClose}>Cancelar</button>
        <button type="submit" className="btn primary" disabled={!p.left.trim() || !p.right.trim()}>Comparar</button>
      </div>
    </form>
  );
}

function what(d: Diff): string {
  if (d.clash) return "Pasta de um lado, arquivo do outro";
  if (!d.right) return "Só na esquerda";
  if (!d.left) return "Só na direita";
  return d.left.modified === d.right.modified ? "Diferentes, mesma data" : `Mais novo na ${d.left.modified > d.right.modified ? "esquerda" : "direita"}`;
}

function Result({ p, onBack, onClose, onCopy }: { p: Pair; onBack: () => void; onClose: () => void; onCopy: (s: Step[]) => void }) {
  const job = useJob<Compared, CompareProgress>("compare-progress", (id) => compareDirs(id, p.left.trim(), p.right.trim()));
  const [way, setWay] = useState<Way>("right");
  /** o que a pessoa mudou em relação ao padrão (marcado, menos o que cobriria um arquivo mais novo) */
  const [flip, setFlip] = useState<Set<string>>(new Set());

  if (job.err) return <><DialogTitle className="ask-t">Comparar pastas</DialogTitle><p className="ask-b" role="alert">{job.err}</p><div className="ask-a"><button className="btn ghost" onClick={onClose}>Fechar</button><button className="btn primary" onClick={onBack}>Trocar as pastas</button></div></>;
  if (!job.res) return <Working title={`Comparando ${nameOf(p.left)} e ${nameOf(p.right)}`} line={job.prog ? plural(job.prog.done, "item", "itens") : "Começando…"} sub={job.prog?.current} onCancel={() => { job.cancel(); onClose(); }} />;

  const { diffs, same, denied } = job.res;
  const rows = diffs.filter((d) => target(d, way));
  const isOn = (d: Diff) => !older(d, target(d, way)!) !== flip.has(d.rel);
  const marked = rows.filter(isOn);
  const replaced = marked.filter((d) => d.left && d.right).length;
  const stay = diffs.length - rows.length;
  const toggle = (rel: string) => setFlip((m) => { const n = new Set(m); if (n.has(rel)) n.delete(rel); else n.add(rel); return n; });

  return (
    <>
      <DialogTitle className="ask-t">Comparar pastas</DialogTitle>
      <div className="sy-dirs">{(["left", "right"] as const).map((k) => <p key={k}>{k === "left" ? "Esquerda" : "Direita"}: <b>{nameOf(p[k])}</b><span className="mono" title={p[k]}>{p[k]}</span></p>)}</div>
      {denied.length > 0 && <p className="sy-note bad" role="alert">{plural(denied.length, "pasta não pôde ser lida e ficou", "pastas não puderam ser lidas e ficaram")} de fora: {denied.slice(0, 3).join(", ")}{denied.length > 3 ? "…" : ""}</p>}
      {!diffs.length ? <p className="ask-b">{denied.length ? "Nenhuma diferença no que deu para ler." : `As duas pastas estão iguais (${plural(same, "arquivo", "arquivos")}).`}</p> : <>
        <Seg label="Sentido da cópia" value={way} onChange={(w: Way) => { setWay(w); setFlip(new Set()); }}
          options={[["right", "Atualizar a direita"], ["left", "Atualizar a esquerda"], ["both", "Atualizar os dois lados"]]} />
        <Scroll area="rb-sa" className="rb-list">
          {rows.slice(0, SHOWN).map((d) => {
            const to = target(d, way)!;
            return (
              <div key={d.rel} className={`rb-row sy-row${isOn(d) ? " sel" : ""}`} onClick={() => toggle(d.rel)}>
                <Check checked={isOn(d)} onChange={() => toggle(d.rel)} label={d.rel} />
                <span className="dp-path" title={d.rel}>{d.rel}{d.dir ? "\\" : ""}</span>
                <span className={older(d, to) ? "sy-old" : ""} title={`Esquerda: ${d.left ? formatDate(d.left.modified) : "não existe"}\nDireita: ${d.right ? formatDate(d.right.modified) : "não existe"}`}>{what(d)}</span>
                {to === "right" ? <ArrowRight size={14} aria-label="copia para a direita" /> : <ArrowLeft size={14} aria-label="copia para a esquerda" />}
              </div>
            );
          })}
          {!rows.length && <p className="rb-empty">Nada a copiar neste sentido.</p>}
          {rows.length > SHOWN && <p className="rb-empty">Mostrando {formatCount(SHOWN)} de {formatCount(rows.length)}. A cópia vale para todos os marcados.</p>}
        </Scroll>
        <p className="sy-note">
          {plural(same, "arquivo igual", "arquivos iguais")}.{stay > 0 && ` ${plural(stay, "diferença fica", "diferenças ficam")} como está neste sentido.`} Nada é apagado
          {replaced > 0 ? `: ${plural(replaced, "arquivo substituído vai", "arquivos substituídos vão")} para a Lixeira. Em disco sem Lixeira (pendrive, rede), a versão antiga fica e a cópia avisa.` : "."}
        </p>
      </>}
      <div className="ask-a">
        <button className="btn ghost" onClick={onBack}>Trocar as pastas</button>
        <button className="btn ghost" onClick={onClose}>Fechar</button>
        {rows.length > 0 && <button className="btn primary" disabled={!marked.length} onClick={() => { onClose(); onCopy(steps(marked, way, p.left.trim(), p.right.trim())); }}>Copiar {plural(marked.length, "item", "itens")}</button>}
      </div>
    </>
  );
}
